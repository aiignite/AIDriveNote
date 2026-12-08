"""Auth API routes."""
from __future__ import annotations

import secrets

from pydantic import BaseModel, EmailStr, Field
from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import extract_client_ip, get_current_user
from app.config import get_settings
from app.database import get_db
from app.exceptions import BadRequestException, ConflictException, ForbiddenException
from app.models.guest_event import GuestEventType
from app.models.user import User
from app.services.admin_bootstrap import AdminBootstrap
from app.services.auth_service import AuthService
from app.services.email_verification_service import EmailVerificationService
from app.services.guest_event_service import GuestEventService
from app.services.guest_purge_service import GuestPurgeService
from app.services.guest_quota_service import GuestQuotaService
from app.services.guest_service import GuestService

router = APIRouter(prefix="/auth", tags=["Authentication"])


def _require_registration_enabled() -> None:
    """公网测试部署防护：未开放自助注册时拒绝注册三步流程。

    账号一律由管理员在后台创建；前端通过 ``GET /auth/config`` 隐藏注册入口。
    """
    if not get_settings().SELF_REGISTRATION_ENABLED:
        raise ForbiddenException("当前未开放注册，请联系管理员开通账号")


def _require_guest_enabled() -> None:
    """未开放匿名登录时拒绝 ``/auth/guest``。

    与 ``_require_registration_enabled`` 同构：前端通过 ``GET /auth/config``
    的 ``guest_login_enabled`` 隐藏匿名入口。
    """
    if not get_settings().GUEST_LOGIN_ENABLED:
        raise ForbiddenException("当前未开放匿名登录")


class RegisterCodeRequest(BaseModel):
    email: EmailStr
    name: str = Field(min_length=1, max_length=100)


class VerifyCodeRequest(BaseModel):
    email: EmailStr
    code: str = Field(min_length=4, max_length=8)


class CompleteRegisterRequest(BaseModel):
    email: EmailStr
    code: str = Field(min_length=4, max_length=8)
    # 与现有前端 minLength 6 保持一致
    new_password: str = Field(min_length=6, max_length=72)


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


class RefreshRequest(BaseModel):
    refresh_token: str


class UserOut(BaseModel):
    model_config = {"from_attributes": True}
    id: str
    email: str
    name: str
    status: str
    role: str
    # 匿名登录标记：前端据此隐藏令牌/录音/同步等入口并提示数据不长期保存
    is_guest: bool = False


def _to_user_out(user: User) -> UserOut:
    """User → UserOut，统一补齐 ``is_guest``。"""
    return UserOut(
        id=str(user.id), email=user.email, name=user.name,
        status=user.status, role=user.role,
        is_guest=bool(getattr(user, "is_guest", False)),
    )


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
    access_token_expires_in: int
    # 登录时一并返回用户信息，前端可省去一次 /auth/me 往返（refresh 无用户上下文，为 None）
    user: UserOut | None = None


@router.get("/config")
async def auth_config():
    """公开的认证配置：前端据此显示/隐藏注册与匿名登录入口（无需登录）。"""
    settings = get_settings()
    return {
        "registration_enabled": settings.SELF_REGISTRATION_ENABLED,
        "guest_login_enabled": settings.GUEST_LOGIN_ENABLED,
        "guest_idle_timeout_minutes": settings.GUEST_IDLE_TIMEOUT_MINUTES,
    }


@router.post("/guest", response_model=TokenResponse, dependencies=[Depends(_require_guest_enabled)])
async def guest_login(
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """匿名登录：为本次会话创建一条**独立**账号并签发标准 JWT。

    每次调用都新建一条 ``users`` 行（``is_guest=true`` / ``role=guest``），
    而不是复用某个共享账号——笔记按 ``created_by`` 隔离，共用账号会导致
    匿名访客互相看到对方的笔记。

    由于签发的是普通 JWT 且账号状态为 Active，笔记与 AI 全部接口无需任何
    改动即可使用；账号数据在超过 ``GUEST_IDLE_TIMEOUT_MINUTES`` 无请求后
    由后台任务物理清除。
    """
    from app.services.rate_limit_service import enforce_rate_limit

    client_ip = extract_client_ip(request) or "unknown"
    enforce_rate_limit(
        "auth_guest",
        client_ip,
        limit=get_settings().AUTH_GUEST_RATE_LIMIT_PER_HOUR,
        window_seconds=3600.0,
        message="匿名试用账号创建过于频繁",
    )
    user = await GuestService.create_guest(db)
    await db.commit()
    await db.refresh(user)

    access_token, expires_in = AuthService.create_access_token(user.id)
    refresh_token = AuthService.create_refresh_token(user.id)

    # 记录匿名登录信息（仅元数据：IP / UA，不含任何用户内容）
    await GuestEventService.record_in_new_session(
        db=db,
        guest_id=user.id,
        event_type=GuestEventType.LOGIN,
        ip_address=extract_client_ip(request),
        user_agent=request.headers.get("user-agent"),
    )

    return TokenResponse(
        access_token=access_token,
        refresh_token=refresh_token,
        access_token_expires_in=expires_in,
        user=_to_user_out(user),
    )


@router.post("/guest/logout")
async def guest_logout(
    request: Request,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """匿名用户主动退出：立即清除其数据，不必再等宽限期到期。

    普通用户调用时仅记一次 logout 事件并正常返回——前端对所有用户共用同一个
    登出入口，服务端无需为此区分调用方。
    """
    if not getattr(user, "is_guest", False):
        return {"ok": True, "purged": False}

    await GuestEventService.record_in_new_session(
        guest_id=user.id,
        event_type=GuestEventType.LOGOUT,
        ip_address=extract_client_ip(request),
        user_agent=request.headers.get("user-agent"),
    )
    # 走独立会话清除，避免与当前请求的事务互相干扰
    await GuestPurgeService.purge_guest(user.id, reason="logout")
    return {"ok": True, "purged": True}


@router.get("/guest/quota")
async def guest_quota(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    """匿名体验配额与到期时间；正式账号调用返回 400。"""
    if not getattr(user, "is_guest", False):
        raise BadRequestException("仅匿名账号可用")
    summary = await GuestQuotaService.summary(db, user)
    return {
        "idle_timeout_minutes": summary.idle_timeout_minutes,
        "purge_after": summary.purge_after.isoformat() if summary.purge_after else None,
        "storage_used_bytes": summary.storage_used_bytes,
        "storage_limit_bytes": summary.storage_limit_bytes,
        "notes_used": summary.notes_used,
        "max_notes": summary.max_notes,
        "skills_used": summary.skills_used,
        "max_skills": summary.max_skills,
        "daily_distill_limit": summary.daily_distill_limit,
        "daily_distill_used": summary.daily_distill_used,
    }


@router.post("/register/request", dependencies=[Depends(_require_registration_enabled)])
async def register_request(body: RegisterCodeRequest, db: AsyncSession = Depends(get_db)):
    """第一步：校验邮箱并发送注册验证码。

    已注册邮箱返回 409 引导去登录；未注册邮箱创建 Pending 占位用户后发码。
    发码失败（SMTP 异常）时整体回滚，不残留占位用户与验证码记录。
    """
    email = EmailVerificationService.normalize_email(body.email)
    name = body.name.strip()

    result = await db.execute(
        select(User).where(User.email == email, User.is_deleted == False)  # noqa: E712
    )
    user = result.scalar_one_or_none()
    if user is not None and user.status == "Active":
        raise ConflictException("该邮箱已注册，请直接登录")

    if user is None:
        user = User(
            email=email,
            # 占位密码为不可能命中的随机串，确保 Pending 账号无法凭密码登录
            password_hash=AuthService.hash_password(secrets.token_urlsafe(32)),
            name=name,
            role="admin" if AdminBootstrap.is_admin_email(email) else "user",
            status="Pending",
        )
        db.add(user)
        await db.flush()
    else:
        # 中途放弃后重新注册：复用 Pending 占位并同步最新姓名
        user.name = name

    await EmailVerificationService.send_register_code(db, email=email)
    await db.commit()
    return {"message": "验证码已发送，请查收邮件"}


@router.post("/register/verify-code", dependencies=[Depends(_require_registration_enabled)])
async def register_verify_code(body: VerifyCodeRequest, db: AsyncSession = Depends(get_db)):
    """第二步：独立验码（不消费），供前端在设置密码前确认。"""
    await EmailVerificationService.verify_code(
        db, email=body.email, code=body.code, consume=False,
    )
    await db.commit()
    return {"valid": True}


@router.post("/register/complete", response_model=UserOut, dependencies=[Depends(_require_registration_enabled)])
async def register_complete(body: CompleteRegisterRequest, db: AsyncSession = Depends(get_db)):
    """第三步：验码并消费，设置密码后激活账号。"""
    email = EmailVerificationService.normalize_email(body.email)

    result = await db.execute(
        select(User).where(User.email == email, User.is_deleted == False)  # noqa: E712
    )
    user = result.scalar_one_or_none()
    if user is None:
        raise BadRequestException("注册请求不存在，请重新开始注册")
    if user.status == "Active":
        raise ConflictException("该邮箱已注册，请直接登录")

    await EmailVerificationService.verify_code(
        db, email=email, code=body.code, consume=True,
    )
    user.password_hash = AuthService.hash_password(body.new_password)
    user.status = "Active"
    await db.commit()
    await db.refresh(user)
    return _to_user_out(user)


@router.post("/login", response_model=TokenResponse)
async def login(request: Request, body: LoginRequest, db: AsyncSession = Depends(get_db)):
    from app.services.rate_limit_service import (
        check_login_lockout,
        clear_login_failures,
        record_login_failure,
    )

    settings = get_settings()
    subject = f"{extract_client_ip(request) or 'unknown'}:{body.email.strip().lower()}"
    check_login_lockout(subject)
    user = await AuthService.authenticate(db, body.email, body.password)
    if user is None:
        record_login_failure(
            subject,
            max_failures=settings.AUTH_LOGIN_MAX_FAILURES,
            lockout_seconds=settings.AUTH_LOGIN_LOCKOUT_SECONDS,
        )
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Incorrect email or password")
    clear_login_failures(subject)
    access_token, expires_in = AuthService.create_access_token(user.id)
    refresh_token = AuthService.create_refresh_token(user.id)
    return TokenResponse(
        access_token=access_token,
        refresh_token=refresh_token,
        access_token_expires_in=expires_in,
        user=_to_user_out(user),
    )


@router.post("/refresh", response_model=TokenResponse)
async def refresh(body: RefreshRequest, db: AsyncSession = Depends(get_db)):
    result = await AuthService.refresh_access_token(db, body.refresh_token)
    if result is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid refresh token")
    access_token, expires_in = result
    return TokenResponse(
        access_token=access_token,
        refresh_token=body.refresh_token,
        access_token_expires_in=expires_in,
    )


@router.get("/me", response_model=UserOut)
async def me(user: User = Depends(get_current_user)):
    return _to_user_out(user)
