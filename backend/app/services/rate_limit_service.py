"""轻量级进程内滑动窗口限流与登录失败熔断服务（零外部依赖，有界内存）。

shortcut: 单进程内存限流（与当前 uvicorn --workers 1 拓扑一致），多实例横向扩展时迁入 Redis。
"""
from __future__ import annotations

import time
from collections import deque

from app.exceptions import AppException

_MAX_TRACKED_KEYS = 10_000
# key -> deque[monotonic_timestamp]
_sliding_windows: dict[str, deque[float]] = {}
# key -> (failure_count, lockout_until_monotonic)
_login_failures: dict[str, tuple[int, float]] = {}


def _evict_expired_windows(now: float, max_window_seconds: float) -> None:
    if len(_sliding_windows) < _MAX_TRACKED_KEYS:
        return
    cutoff = now - max_window_seconds
    stale_keys = [k for k, q in _sliding_windows.items() if not q or q[-1] < cutoff]
    for k in stale_keys:
        _sliding_windows.pop(k, None)
    if len(_sliding_windows) >= _MAX_TRACKED_KEYS:
        # 淘汰最早写入的一半键，保证最坏情况下内存有界
        for k in list(_sliding_windows.keys())[: _MAX_TRACKED_KEYS // 2]:
            _sliding_windows.pop(k, None)


def _evict_expired_lockouts(now: float) -> None:
    if len(_login_failures) < _MAX_TRACKED_KEYS:
        return
    stale = [k for k, (_cnt, until) in _login_failures.items() if until and until < now]
    for k in stale:
        _login_failures.pop(k, None)
    if len(_login_failures) >= _MAX_TRACKED_KEYS:
        for k in list(_login_failures.keys())[: _MAX_TRACKED_KEYS // 2]:
            _login_failures.pop(k, None)


def enforce_rate_limit(
    bucket: str,
    subject: str,
    *,
    limit: int,
    window_seconds: float,
    message: str = "请求过于频繁，请稍后再试",
) -> None:
    """校验并在滑动窗口内记一次请求；超限时抛出 429 AppException。limit <= 0 表示不限制。"""
    if limit <= 0:
        return
    now = time.monotonic()
    _evict_expired_windows(now, max(window_seconds, 3600.0))
    key = f"{bucket}:{subject}"
    q = _sliding_windows.get(key)
    if q is None:
        q = deque()
        _sliding_windows[key] = q
    cutoff = now - window_seconds
    while q and q[0] <= cutoff:
        q.popleft()
    if len(q) >= limit:
        retry_after = max(1, int(q[0] + window_seconds - now))
        raise AppException(f"{message}（请 {retry_after} 秒后重试）", status_code=429)
    q.append(now)


def check_login_lockout(subject: str) -> None:
    """检查登录主体是否处于失败锁定期；锁定时抛出 429 AppException。"""
    now = time.monotonic()
    _count, until = _login_failures.get(subject, (0, 0.0))
    remaining = int(until - now)
    if remaining > 0:
        raise AppException(f"登录尝试过于频繁，请 {remaining} 秒后再试", status_code=429)


def record_login_failure(subject: str, *, max_failures: int, lockout_seconds: int) -> None:
    """记录一次密码错误；达到阈值时进入锁定期。"""
    if max_failures <= 0 or lockout_seconds <= 0:
        return
    now = time.monotonic()
    _evict_expired_lockouts(now)
    count, until = _login_failures.get(subject, (0, 0.0))
    if until and until < now:
        count = 0
        until = 0.0
    count += 1
    if count >= max_failures:
        _login_failures[subject] = (0, now + lockout_seconds)
    else:
        _login_failures[subject] = (count, 0.0)


def clear_login_failures(subject: str) -> None:
    """登录成功后清除累计失败记录。"""
    _login_failures.pop(subject, None)


def reset_rate_limits() -> None:
    """清空全部限流与失败计数（供测试隔离使用）。"""
    _sliding_windows.clear()
    _login_failures.clear()
