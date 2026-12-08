"""复用 AI 模型凭据的 OpenAI / GLM / MiniMax 云端 ASR 客户端。"""
from __future__ import annotations

import io
import json
import logging
import math
import wave
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

logger = logging.getLogger(__name__)


class ConfiguredAsrError(RuntimeError):
    """云端 ASR 调用或响应解析失败。"""


@dataclass(slots=True)
class ConfiguredAsrConfig:
    protocol: str
    model: str
    endpoint: str
    api_key: str = field(repr=False)
    chunk_seconds: int = 30
    language: str | None = None
    timeout_seconds: int = 3600
    hotwords: list[str] = field(default_factory=list)


class ConfiguredAsrClient:
    """上传单个 WAV 分片并返回归一化文本。"""

    def __init__(self, config: ConfiguredAsrConfig) -> None:
        self.config = config

    @staticmethod
    def silent_wav() -> bytes:
        """生成 1 秒、16kHz、单声道静音 WAV。"""
        output = io.BytesIO()
        with wave.open(output, "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(16000)
            wav.writeframes(b"\x00\x00" * 16000)
        return output.getvalue()

    @staticmethod
    def _text(payload: Any, protocol: str) -> str:
        if not isinstance(payload, dict):
            raise ConfiguredAsrError("云端 ASR 返回了无效的 JSON 对象")
        text = payload.get("text")
        if protocol == "minimax" and not text and isinstance(payload.get("result"), dict):
            text = payload["result"].get("text")
        if text is None:
            if protocol == "openai" and isinstance(payload.get("segments"), list):
                return ""
            raise ConfiguredAsrError("云端 ASR 响应缺少 text 字段")
        if not isinstance(text, str):
            raise ConfiguredAsrError("云端 ASR 返回的 text 不是字符串")
        return text.strip()

    @staticmethod
    def parse_segments(payload: Any, protocol: str, *, offset: float = 0.0, duration: float = 0.0) -> list[dict[str, Any]]:
        """解析时间戳分段；纯文本响应按分片偏移生成近似时间轴。"""
        text = ConfiguredAsrClient._text(payload, protocol)
        raw_segments = payload.get("segments") if protocol == "openai" and isinstance(payload, dict) else None
        out: list[dict[str, Any]] = []
        if isinstance(raw_segments, list):
            for item in raw_segments:
                if not isinstance(item, dict):
                    raise ConfiguredAsrError("云端 ASR 返回了无效的分段对象")
                try:
                    relative_start = float(item.get("start") or 0.0)
                    relative_end = float(item.get("end") or item.get("start") or 0.0)
                except (TypeError, ValueError) as exc:
                    raise ConfiguredAsrError("云端 ASR 返回了无效的分段时间戳") from exc
                if not math.isfinite(relative_start) or not math.isfinite(relative_end):
                    raise ConfiguredAsrError("云端 ASR 返回了无效的分段时间戳")
                if not str(item.get("text") or "").strip():
                    continue
                start = offset + max(0.0, relative_start)
                end = offset + max(start - offset, relative_end)
                out.append({"start": round(start, 3), "end": round(max(start, end), 3), "text": str(item["text"]).strip(), "confidence": item.get("confidence")})
        if not out and text:
            end = offset + (duration if duration > 0 else max(1.0, len(text) / 4.0))
            out.append({"start": offset, "end": round(end, 3), "text": text, "confidence": None})
        return out

    async def transcribe_chunk(self, file_path: Path, *, offset: float = 0.0, duration: float = 0.0) -> list[dict[str, Any]]:
        """以 multipart 调用当前协议；OpenAI 不支持详细时间戳时重试普通 JSON。"""
        payload = await self._post(file_path, verbose=self.config.protocol == "openai")
        segments = self.parse_segments(payload, self.config.protocol, offset=offset, duration=duration)
        return segments

    async def _post(self, file_path: Path, *, verbose: bool) -> Any:
        protocol = self.config.protocol
        data: dict[str, str] = {"model": self.config.model}
        if protocol == "openai" and self.config.language:
            data["language"] = self.config.language
        if protocol == "openai" and verbose:
            data.update({"response_format": "verbose_json", "timestamp_granularities[]": "segment"})
        if protocol == "glm" and self.config.hotwords:
            data["hotwords"] = json.dumps(self.config.hotwords[:100], ensure_ascii=False)
        timeout = httpx.Timeout(connect=30.0, read=float(self.config.timeout_seconds), write=120.0, pool=30.0)
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                async def send() -> httpx.Response:
                    return await client.post(
                        self.config.endpoint,
                        headers={"Authorization": f"Bearer {self.config.api_key}"},
                        data=data,
                        files={"file": (file_path.name, file_path.read_bytes(), "audio/wav")},
                    )
                response = await send()
                if protocol == "openai" and verbose and response.status_code == 400:
                    data.pop("response_format", None)
                    data.pop("timestamp_granularities[]", None)
                    response = await send()
        except httpx.TimeoutException as exc:
            raise ConfiguredAsrError(f"云端 ASR 请求超时（{self.config.timeout_seconds} 秒）") from exc
        except httpx.HTTPError as exc:
            raise ConfiguredAsrError("云端 ASR 网络请求失败") from exc
        if response.status_code in (401, 403):
            raise ConfiguredAsrError(f"云端 ASR 凭据鉴权失败（HTTP {response.status_code}）")
        if response.status_code >= 400:
            detail = response.text[:300]
            if self.config.api_key:
                detail = detail.replace(self.config.api_key, "***")
            raise ConfiguredAsrError(f"云端 ASR 请求失败（HTTP {response.status_code}）：{detail}")
        try:
            return response.json()
        except ValueError as exc:
            raise ConfiguredAsrError("云端 ASR 返回了非 JSON 内容") from exc
