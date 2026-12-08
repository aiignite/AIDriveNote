"""笔记录音 ASR 设置服务。

提供单行配置表 ``note_asr_settings`` 的持久化、读取与运行时合并
（以数据库行覆盖环境变量默认值）。敏感字段（远程 API Key）加密落库，
只以掩码形式回传给调用方。
"""
from __future__ import annotations

import hashlib
import logging
from typing import Any
from urllib.parse import urlsplit, urlunsplit

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.models.note.asr import NoteAsrSettings
from app.services.note.recording.secret_crypto import (
    decrypt_secret,
    encrypt_secret,
    is_masked_secret_placeholder,
)

logger = logging.getLogger(__name__)


class NoteAsrSettingsService:
    """单行笔记 ASR 设置的静态服务类。

    设置表预期至多包含一条未删除记录。当记录不存在时，
    ``app.config`` 的环境变量作为默认值。
    """

    #: 可由数据库行在运行时覆盖的字段。
    _OVERRIDE_FIELDS: tuple[str, ...] = (
        "mode",
        "credential_model_id",
        "asr_protocol",
        "asr_model",
        "asr_endpoint",
        "chunk_seconds",
        "auto_transcribe",
        "remote_url",
        "remote_api_key",
        "remote_timeout_seconds",
        "model",
        "language",
        "device",
        "compute_type",
        "fallback_to_local",
    )

    @staticmethod
    def _base_query() -> select:  # type: ignore[reportGeneralTypeIssues]  类型修复
        """返回过滤掉已删除行的基础查询。"""
        return select(NoteAsrSettings).where(NoteAsrSettings.is_deleted == False)  # noqa: E712

    @staticmethod
    async def get_settings(db: AsyncSession) -> NoteAsrSettings | None:
        """返回唯一未删除的设置行（若存在）。"""
        result = await db.execute(NoteAsrSettingsService._base_query())
        return result.scalar_one_or_none()

    @staticmethod
    def _env_defaults() -> dict[str, Any]:
        """从环境变量构造默认设置字典。"""
        settings = get_settings()
        return {
            "mode": (settings.NOTE_ASR_MODE or "local").strip().lower(),
            "credential_model_id": None,
            "asr_protocol": (settings.NOTE_ASR_PROTOCOL or "openai").strip().lower(),
            "asr_model": (settings.NOTE_ASR_MODEL or "whisper-1").strip(),
            "asr_endpoint": (settings.NOTE_ASR_ENDPOINT or "").strip() or None,
            "chunk_seconds": NoteAsrSettingsService.validate_chunk_seconds(settings.NOTE_ASR_CHUNK_SECONDS),
            "auto_transcribe": bool(settings.NOTE_ASR_AUTO_TRANSCRIBE),
            "remote_url": settings.NOTE_ASR_REMOTE_URL or None,
            "remote_api_key": settings.NOTE_ASR_REMOTE_API_KEY or None,
            "remote_timeout_seconds": max(30, int(settings.NOTE_ASR_REMOTE_TIMEOUT or 3600)),
            "model": settings.NOTE_WHISPER_MODEL or "medium",
            "language": settings.NOTE_WHISPER_LANGUAGE or "zh",
            "device": (settings.NOTE_WHISPER_DEVICE or "cpu").strip() or "cpu",
            "compute_type": (settings.NOTE_WHISPER_COMPUTE_TYPE or "int8").strip() or "int8",
            "fallback_to_local": bool(settings.NOTE_ASR_FALLBACK_LOCAL),
        }

    @staticmethod
    async def get_effective_settings(db: AsyncSession) -> dict[str, Any]:
        """返回合并后的设置（数据库值覆盖环境默认值）。

        返回的 ``remote_api_key`` 是加密存储值（或环境值）；需要明文做
        出站 HTTP 调用时请用 :meth:`decrypt_remote_api_key`。
        """
        effective = NoteAsrSettingsService._env_defaults()
        row = await NoteAsrSettingsService.get_settings(db)
        if row is None:
            NoteAsrSettingsService.validate_configured(effective)
            return effective

        for field in NoteAsrSettingsService._OVERRIDE_FIELDS:
            value = getattr(row, field, None)
            if field == "remote_api_key":
                # 空/None 的数据库 Key 不能清空环境默认值（UI 以掩码/空值保存后常见）。
                if value is None or (isinstance(value, str) and not value.strip()):
                    continue
                effective[field] = value
                continue
            if value is not None or field == "remote_url":
                effective[field] = value
        # 即使数据库行异常也强制一个合理的最小超时。
        effective["remote_timeout_seconds"] = max(
            30, int(effective.get("remote_timeout_seconds") or 3600)
        )
        NoteAsrSettingsService.validate_configured(effective)
        return effective

    @staticmethod
    def validate_chunk_seconds(value: Any) -> int:
        try:
            chunk = int(value)
        except (TypeError, ValueError) as exc:
            raise ValueError("分片时长必须是 5..600 的整数") from exc
        if not 5 <= chunk <= 600:
            raise ValueError("分片时长必须是 5..600 的整数")
        return chunk

    @staticmethod
    def _validate_endpoint_protocol(endpoint: str, protocol: str) -> None:
        """拒绝已知供应商地址与协议不匹配，避免把凭据发往其他厂商。"""
        parsed = urlsplit(endpoint)
        host = (parsed.hostname or "").lower().rstrip(".")
        path = parsed.path.rstrip("/")
        known_hosts = {
            "api.openai.com": "openai",
            "open.bigmodel.cn": "glm",
            "api.minimax.cn": "minimax",
        }
        expected = known_hosts.get(host)
        if expected is not None and expected != protocol:
            raise ValueError(f"ASR 端点供应商与 {protocol} 协议不匹配，请显式配置对应厂商地址")
        if path.endswith("/speech_to_text") and protocol != "minimax":
            raise ValueError("ASR 端点路径与所选协议不匹配")
        if path.endswith("/audio/transcriptions") and protocol == "minimax":
            raise ValueError("MiniMax ASR 端点应使用 /speech_to_text 路径")

    @staticmethod
    def validate_configured(data: dict[str, Any]) -> None:
        protocol = str(data.get("asr_protocol") or "openai").strip().lower()
        if protocol not in {"openai", "glm", "minimax"}:
            raise ValueError("ASR 协议仅支持 openai、glm、minimax")
        model = str(data.get("asr_model") or "").strip()
        if not model or len(model) > 128:
            raise ValueError("ASR 模型不能为空且不得超过 128 个字符")
        endpoint = str(data.get("asr_endpoint") or "").strip()
        if len(endpoint) > 1024:
            raise ValueError("ASR 端点不得超过 1024 个字符")
        if endpoint:
            parsed = urlsplit(endpoint)
            if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
                raise ValueError("ASR 端点必须是不含凭据的有效 HTTPS URL")
            NoteAsrSettingsService._validate_endpoint_protocol(endpoint, protocol)
        NoteAsrSettingsService.validate_chunk_seconds(data.get("chunk_seconds", 30))

    @staticmethod
    def _audio_endpoint(base_url: str, protocol: str) -> str:
        base = (base_url or "").strip().rstrip("/")
        if not base:
            return "https://open.bigmodel.cn/api/paas/v4/audio/transcriptions" if protocol == "glm" else "https://api.minimax.cn/v1/speech_to_text" if protocol == "minimax" else "https://api.openai.com/v1/audio/transcriptions"
        parsed = urlsplit(base)
        path = parsed.path.rstrip("/")
        for suffix in ("/chat/completions", "/responses", "/embeddings"):
            if path.endswith(suffix):
                path = path[:-len(suffix)]
                base = urlunsplit((parsed.scheme, parsed.netloc, path, "", ""))
                break
        if path.endswith("/audio/transcriptions") or path.endswith("/speech_to_text"):
            return base
        if protocol == "minimax":
            if not path:
                return "https://api.minimax.cn/v1/speech_to_text"
            return base + ("/speech_to_text" if path.endswith("/v1") else "")
        if not path and parsed.hostname == "api.openai.com":
            return base + "/v1/audio/transcriptions"
        return base + "/audio/transcriptions"

    @staticmethod
    async def resolve_configured_asr(
        db: AsyncSession, effective: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """解析云端 ASR；返回内部客户端与公开元数据，不返回密钥字段。"""
        from app.models.ai import AIModel
        from app.services.note.recording.configured_asr_client import ConfiguredAsrClient, ConfiguredAsrConfig

        effective = effective or await NoteAsrSettingsService.get_effective_settings(db)
        NoteAsrSettingsService.validate_configured(effective)
        protocol = effective["asr_protocol"]
        model_id = effective.get("credential_model_id")
        if not model_id:
            raise ValueError("请先选择提供云端 ASR 凭据的 AI 模型")
        try:
            import uuid
            model_id = uuid.UUID(str(model_id))
        except (TypeError, ValueError, AttributeError) as exc:
            raise ValueError("ASR 凭据模型 ID 无效") from exc
        model = (await db.execute(select(AIModel).where(AIModel.id == model_id, AIModel.is_deleted == False))).scalar_one_or_none()  # noqa: E712
        if model is None:
            raise ValueError("ASR 凭据模型不存在或已删除")
        api_key = (decrypt_secret(model.api_key) or "").strip()
        if not api_key:
            raise ValueError("所选 AI 模型未配置 API Key")
        endpoint = (effective.get("asr_endpoint") or "").strip()
        if not endpoint:
            credential_base = model.endpoint or ""
            if credential_base:
                # 凭据模型地址已知属于其他厂商时不能静默改用默认地址。
                NoteAsrSettingsService._validate_endpoint_protocol(credential_base, protocol)
            endpoint = NoteAsrSettingsService._audio_endpoint(credential_base, protocol)
        NoteAsrSettingsService.validate_configured({**effective, "asr_endpoint": endpoint})
        chunk = NoteAsrSettingsService.validate_chunk_seconds(effective.get("chunk_seconds"))
        if protocol == "glm":
            chunk = min(chunk, 30)
        elif protocol == "minimax":
            chunk = min(chunk, 500)
        asr_model = effective["asr_model"]
        signature_data = f"{protocol}|{model_id}|{asr_model}|{endpoint}|{chunk}|{effective.get('language') or ''}|{hashlib.sha256(api_key.encode()).hexdigest()[:12]}"

        hotwords: list[str] = []
        if protocol == "glm":
            from app.models.note.asr import NoteCommonTerm
            rows = (await db.execute(
                select(NoteCommonTerm).where(
                    NoteCommonTerm.is_deleted == False,  # noqa: E712
                    NoteCommonTerm.is_enabled == True,  # noqa: E712
                ).order_by(NoteCommonTerm.usage_count.desc()).limit(100)
            )).scalars().all()
            hotwords = [row.term for row in rows]

        config = ConfiguredAsrConfig(
            protocol=protocol, model=asr_model, endpoint=endpoint,
            api_key=api_key, chunk_seconds=chunk, language=effective.get("language") or None,
            timeout_seconds=max(30, int(effective.get("remote_timeout_seconds") or 3600)),
            hotwords=hotwords,
        )
        return {
            "client": ConfiguredAsrClient(config),
            "signature": hashlib.sha256(signature_data.encode()).hexdigest(),
            "protocol": protocol, "model": asr_model, "endpoint": endpoint,
            "chunk_seconds": chunk,
        }

    @staticmethod
    async def save_settings(
        db: AsyncSession,
        data: dict[str, Any],
        user_name: str | None = None,
    ) -> NoteAsrSettings:
        """Upsert 单行设置。

        ``remote_api_key`` 加密落库；若传入值等于掩码占位符，则保留原 Key。
        """
        row = await NoteAsrSettingsService.get_settings(db)
        is_create = row is None
        if is_create:
            row = NoteAsrSettings(mode=NoteAsrSettingsService._env_defaults()["mode"])

        # 首次建行时，用当前环境值补齐缺失字段（包括前端回显的掩码 Key 占位符），
        # 让保存的行与 .env 默认值保持一致。
        env_defaults = NoteAsrSettingsService._env_defaults()
        if is_create:
            for field in ("credential_model_id", "asr_protocol", "asr_model", "asr_endpoint", "chunk_seconds", "auto_transcribe"):
                setattr(row, field, env_defaults[field])

        # 把 camelCase 输入映射到 snake_case 模型字段。
        field_map: dict[str, str] = {
            "mode": "mode",
            "credentialModelId": "credential_model_id",
            "asrProtocol": "asr_protocol",
            "asrModel": "asr_model",
            "asrEndpoint": "asr_endpoint",
            "chunkSeconds": "chunk_seconds",
            "autoTranscribe": "auto_transcribe",
            "remoteUrl": "remote_url",
            "remoteApiKey": "remote_api_key",
            "remoteTimeoutSeconds": "remote_timeout_seconds",
            "model": "model",
            "language": "language",
            "device": "device",
            "computeType": "compute_type",
            "fallbackToLocal": "fallback_to_local",
        }
        for camel, snake in field_map.items():
            if camel not in data and snake not in data:
                continue
            value = data.get(camel, data.get(snake))
            if snake == "remote_api_key":
                if is_masked_secret_placeholder(value):
                    if is_create:
                        # 首次保存时保留环境配置的 Key。
                        value = encrypt_secret(env_defaults.get("remote_api_key"))
                    else:
                        # 保留现有的加密 Key。
                        continue
                else:
                    value = encrypt_secret(value)
            elif snake in {
                "remote_timeout_seconds",
            }:
                value = max(30, int(value)) if value is not None else 3600
            elif snake in {"fallback_to_local", "auto_transcribe"}:
                value = bool(value)
            elif snake == "chunk_seconds":
                value = NoteAsrSettingsService.validate_chunk_seconds(value)
            elif snake == "credential_model_id":
                import uuid
                if value in (None, ""):
                    value = None
                else:
                    try:
                        value = uuid.UUID(str(value))
                    except (TypeError, ValueError, AttributeError) as exc:
                        raise ValueError("ASR 凭据模型 ID 无效") from exc
            elif snake == "mode":
                value = (value or "local").strip().lower()
            elif snake in {"model", "language", "device", "compute_type", "asr_protocol", "asr_model"}:
                value = (value or "").strip()
            elif snake in {"remote_url", "asr_endpoint"}:
                value = (value or "").strip() or None
            setattr(row, snake, value)

        if row.mode not in {"local", "remote", "configured"}:
            raise ValueError("ASR 模式仅支持 local、remote、configured")
        NoteAsrSettingsService.validate_configured({
            "asr_protocol": row.asr_protocol, "asr_model": row.asr_model,
            "asr_endpoint": row.asr_endpoint, "chunk_seconds": row.chunk_seconds,
        })

        if is_create:
            row.created_by = user_name
            db.add(row)
        row.updated_by = user_name
        await db.commit()

        # 重新查询返回新实例。
        result = await db.execute(NoteAsrSettingsService._base_query())
        return result.scalar_one()

    @staticmethod
    def decrypt_remote_api_key(row: NoteAsrSettings | None) -> str | None:
        """返回用于出站 HTTP 调用的明文远程 API Key。"""
        if row is None:
            return None
        return decrypt_secret(row.remote_api_key)

    @staticmethod
    async def resolve_plaintext_api_key(db: AsyncSession) -> str:
        """优先使用数据库存储的 Key，回退到环境 ``NOTE_ASR_REMOTE_API_KEY``。"""
        row = await NoteAsrSettingsService.get_settings(db)
        key = NoteAsrSettingsService.decrypt_remote_api_key(row)
        if (key or "").strip():
            return str(key).strip()
        env_key = NoteAsrSettingsService._env_defaults().get("remote_api_key") or ""
        return str(env_key).strip()

    @staticmethod
    async def test_remote_connection(db: AsyncSession) -> dict[str, Any]:
        """探测已配置的远程 ASR 网关并汇报可达性。

        返回：
            ``{"reachable": bool, "detail": str}``
        """
        from app.services.note.recording.asr_remote_client import NoteAsrRemoteClient

        effective = await NoteAsrSettingsService.get_effective_settings(db)
        if effective.get("mode") != "remote":
            return {
                "reachable": False,
                "detail": "ASR mode is not remote",
            }
        url = effective.get("remote_url") or ""
        if not url.strip():
            return {
                "reachable": False,
                "detail": "remote_url is empty",
            }
        api_key = await NoteAsrSettingsService.resolve_plaintext_api_key(db)
        try:
            client = NoteAsrRemoteClient(
                url=url,
                api_key=api_key,
                timeout_seconds=int(effective.get("remote_timeout_seconds") or 3600),
            )
            ok, detail = await client.health_check_detail()
            return {
                "reachable": ok,
                "detail": detail,
            }
        except Exception as exc:  # noqa: BLE001
            logger.debug("remote ASR connection test failed: %s", exc)
            return {
                "reachable": False,
                "detail": f"remote ASR connection test failed: {exc}",
            }