"""笔记录音 ASR 设置与常用词库测试。

覆盖：环境默认值兜底、设置 Upsert 与 API Key 加密/掩码保留、
常用词 CRUD，以及 admin 权限依赖。
"""
from __future__ import annotations

import importlib.util
import json
import uuid
from pathlib import Path

import pytest
import pytest_asyncio
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

# 注册 PostgreSQL 专用类型到 SQLite 的编译器
_sqlite_types_path = Path(__file__).parent / "sqlite_types.py"
_spec = importlib.util.spec_from_file_location("_aidrive_sqlite_types", _sqlite_types_path)
_mod = importlib.util.module_from_spec(_spec)
assert _spec.loader is not None
_spec.loader.exec_module(_mod)

from app.exceptions import ForbiddenException  # noqa: E402
from app.models.ai import AIModel  # noqa: E402
from app.models.note.asr import NoteAsrSettings, NoteCommonTerm  # noqa: E402
from app.models.user import User  # noqa: E402
from app.routers.note.asr import _build_settings_out  # noqa: E402
from app.services.note.recording import (  # noqa: E402
    NoteAsrSettingsService,
    NoteCommonTermService,
)
from app.services.note.recording.secret_crypto import (  # noqa: E402
    MASKED_SECRET_PLACEHOLDER,
    decrypt_secret,
    encrypt_secret,
)

ASR_TEST_DB_URL = "sqlite+aiosqlite:///:memory:"
asr_test_engine = create_async_engine(ASR_TEST_DB_URL, echo=False)
AsrTestSession = async_sessionmaker(asr_test_engine, class_=AsyncSession, expire_on_commit=False)

_TABLES = [User, AIModel, NoteAsrSettings, NoteCommonTerm]


@pytest_asyncio.fixture
async def asr_db() -> AsyncSession:
    """仅创建 ASR 设置与常用词表的最小数据库会话。"""
    async with asr_test_engine.begin() as conn:
        for table in _TABLES:
            await conn.run_sync(lambda sync, t=table: t.__table__.create(sync, checkfirst=True))
    async with AsrTestSession() as session:
        yield session
    async with asr_test_engine.begin() as conn:
        for table in reversed(_TABLES):
            await conn.run_sync(lambda sync, t=table: t.__table__.drop(sync, checkfirst=True))


@pytest.mark.asyncio
async def test_effective_settings_falls_back_to_env(asr_db):
    """无数据库行时，生效设置来自环境变量默认值。"""
    effective = await NoteAsrSettingsService.get_effective_settings(asr_db)

    assert effective["mode"] in {"local", "remote", "configured"}
    assert effective["model"]
    assert effective["asr_protocol"] == "openai"
    assert effective["asr_model"] == "whisper-1"
    assert 5 <= effective["chunk_seconds"] <= 600
    assert effective["auto_transcribe"] is False
    assert effective["remote_timeout_seconds"] >= 30


@pytest.mark.asyncio
async def test_save_settings_encrypts_and_masks_api_key(asr_db):
    """保存设置：API Key 加密落库，读取接口只回传掩码。"""
    await NoteAsrSettingsService.save_settings(
        asr_db,
        {
            "mode": "remote",
            "remote_url": "http://192.168.1.10:8090",
            "remote_api_key": "secret-key-123",
            "model": "small",
            "language": "zh",
            "fallback_to_local": True,
        },
        user_name="admin",
    )

    row = await NoteAsrSettingsService.get_settings(asr_db)
    assert row is not None
    # 落库为密文，解密后应还原明文
    assert row.remote_api_key != "secret-key-123"
    assert decrypt_secret(row.remote_api_key) == "secret-key-123"
    assert row.updated_by == "admin"

    out = await _build_settings_out(asr_db)
    assert out["mode"] == "remote"
    assert out["remote_url"] == "http://192.168.1.10:8090"
    assert out["model"] == "small"
    assert out["remote_api_key"] == MASKED_SECRET_PLACEHOLDER
    assert out["credential_model_id"] is None
    assert out["asr_protocol"] == "openai"
    assert out["asr_model"] == "whisper-1"
    assert out["chunk_seconds"] == 30
    assert out["auto_transcribe"] is False


@pytest.mark.asyncio
async def test_save_settings_masked_key_keeps_existing(asr_db):
    """回传掩码占位符时，应保留原有密钥而不覆盖为空。"""
    await NoteAsrSettingsService.save_settings(
        asr_db, {"remote_api_key": "original-key"}, user_name="admin"
    )
    await NoteAsrSettingsService.save_settings(
        asr_db, {"remote_api_key": MASKED_SECRET_PLACEHOLDER}, user_name="admin"
    )

    row = await NoteAsrSettingsService.get_settings(asr_db)
    assert decrypt_secret(row.remote_api_key) == "original-key"


@pytest.mark.asyncio
async def test_common_term_crud(asr_db):
    """常用词库：创建、查询、更新、软删。"""
    created = await NoteCommonTermService.create_term(
        asr_db, {"term": "爱捷云", "alias": "爱捷韵,爱结云", "remark": "专有名词"}, user_name="u1"
    )
    assert created.term == "爱捷云"
    assert created.is_enabled is True

    found = await NoteCommonTermService.list_terms(asr_db, keyword="爱捷")
    assert len(found) == 1

    updated = await NoteCommonTermService.update_term(
        asr_db, created.id, {"term": "爱捷云科技", "is_enabled": False}
    )
    assert updated.term == "爱捷云科技"
    assert updated.is_enabled is False

    # 已禁用词条不出现在「启用词条」列表中
    assert await NoteCommonTermService.list_enabled_terms(asr_db) == []

    assert await NoteCommonTermService.delete_term(asr_db, created.id) is True
    assert await NoteCommonTermService.list_terms(asr_db) == []
    # 重复删除应返回 False
    assert await NoteCommonTermService.delete_term(asr_db, created.id) is False


@pytest.mark.asyncio
async def test_common_term_count_and_filter(asr_db):
    """常用词：关键词过滤与总数统计一致。"""
    await NoteCommonTermService.create_term(asr_db, {"term": "甲词"})
    await NoteCommonTermService.create_term(asr_db, {"term": "乙词"})

    items = await NoteCommonTermService.list_terms(asr_db, keyword="甲")
    total = await NoteCommonTermService.count_terms(asr_db, keyword="甲")
    assert len(items) == 1
    assert total == 1


def test_get_current_admin_permission() -> None:
    """admin 依赖：非管理员抛 Forbidden，管理员放行。"""
    import asyncio

    from app.auth import get_current_admin

    normal = User(email="n@test.com", password_hash="x", name="N")
    normal.role = "user"
    with pytest.raises(ForbiddenException):
        asyncio.run(get_current_admin(normal))

    admin = User(email="a@test.com", password_hash="x", name="A")
    admin.role = "admin"
    assert asyncio.run(get_current_admin(admin)).id == admin.id


@pytest.mark.asyncio
@pytest.mark.parametrize("protocol,model,endpoint,chunk,expected_endpoint", [
    ("openai", "whisper-1", "https://api.openai.com/v1", 30, "https://api.openai.com/v1/audio/transcriptions"),
    ("openai", "whisper-1", "https://proxy.test/custom/audio/transcriptions", 30, "https://proxy.test/custom/audio/transcriptions"),
    ("glm", "glm-asr-2512", "", 90, "https://open.bigmodel.cn/api/paas/v4/audio/transcriptions"),
    ("minimax", "asr-1.0", "", 90, "https://api.minimax.cn/v1/speech_to_text"),
])
async def test_configured_resolver_reuses_model_credentials(asr_db, protocol, model, endpoint, chunk, expected_endpoint):
    credential_endpoint = {
        "openai": "https://api.openai.com/v1",
        "glm": "https://open.bigmodel.cn/api/paas/v4",
        "minimax": "https://api.minimax.cn/v1",
    }[protocol]
    credential = AIModel(name="ASR", model_id="llm", provider=protocol.upper(), endpoint=credential_endpoint, api_key=encrypt_secret("configured-secret"))
    asr_db.add(credential)
    await asr_db.commit()
    effective = {
        "credential_model_id": credential.id, "asr_protocol": protocol,
        "asr_model": model, "asr_endpoint": endpoint if endpoint and endpoint != "https://api.openai.com/v1" else None,
        "chunk_seconds": chunk, "language": "zh", "remote_timeout_seconds": 90,
    }
    resolved = await NoteAsrSettingsService.resolve_configured_asr(asr_db, effective)
    assert "api_key" not in resolved
    config = resolved["client"].config
    assert config.api_key == "configured-secret"
    assert config.endpoint == expected_endpoint
    assert config.chunk_seconds == (30 if protocol == "glm" else chunk)
    assert config.timeout_seconds == 90
    assert "configured-secret" not in repr(resolved)
    assert "configured-secret" not in repr(config)
    assert "configured-secret" not in resolved["signature"]


@pytest.mark.asyncio
@pytest.mark.parametrize("data", [
    {"asr_protocol": "bad"}, {"asr_model": ""}, {"asr_endpoint": "file:///tmp/a"},
    {"asr_endpoint": "http://example.test/v1/audio/transcriptions"},
    {"asr_endpoint": "https://user:secret@example.test/v1/audio/transcriptions"},
    {"asr_protocol": "glm", "asr_endpoint": "https://api.openai.com/v1/audio/transcriptions"},
    {"asr_protocol": "minimax", "asr_endpoint": "https://api.minimax.cn/v1/audio/transcriptions"},
    {"chunk_seconds": 4}, {"chunk_seconds": 601},
])
async def test_configured_settings_validation(asr_db, data):
    with pytest.raises(ValueError):
        await NoteAsrSettingsService.save_settings(asr_db, {"mode": "configured", **data})


@pytest.mark.asyncio
async def test_save_configured_settings_and_missing_credential(asr_db):
    await NoteAsrSettingsService.save_settings(asr_db, {
        "mode": "configured", "asrProtocol": "minimax", "asrModel": "asr-1.0",
        "chunkSeconds": 500, "autoTranscribe": True,
    })
    out = await _build_settings_out(asr_db)
    assert out["mode"] == "configured" and out["asr_protocol"] == "minimax"
    assert out["asr_model"] == "asr-1.0" and out["chunk_seconds"] == 500
    assert out["auto_transcribe"] is True
    with pytest.raises(ValueError, match="凭据"):
        await NoteAsrSettingsService.resolve_configured_asr(asr_db)


@pytest.mark.asyncio
async def test_openai_client_verbose_fallback_and_parser(tmp_path, monkeypatch):
    from app.services.note.recording.configured_asr_client import ConfiguredAsrClient, ConfiguredAsrConfig

    calls = []

    class Response:
        status_code = 400
        text = "unsupported"

        def json(self):
            return {"segments": [{"start": 1, "end": 2, "text": "识别文本"}]}

    class Client:
        def __init__(self, **kwargs):
            self.count = 0

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def post(self, url, **kwargs):
            calls.append({**kwargs, "data": dict(kwargs["data"])})
            self.count += 1
            if self.count == 1:
                return Response()
            class Success(Response):
                status_code = 200
            return Success()

    monkeypatch.setattr("app.services.note.recording.configured_asr_client.httpx.AsyncClient", Client)
    path = tmp_path / "chunk.wav"
    path.write_bytes(b"wav")
    config = ConfiguredAsrConfig(protocol="openai", model="whisper-1", endpoint="https://example.test/v1/audio/transcriptions", api_key="secret")
    result = await ConfiguredAsrClient(config).transcribe_chunk(path, offset=30, duration=10)
    assert len(calls) == 2
    assert calls[0]["data"]["response_format"] == "verbose_json"
    assert calls[0]["data"]["timestamp_granularities[]"] == "segment"
    assert "response_format" not in calls[1]["data"]
    assert calls[0]["headers"]["Authorization"] == "Bearer secret"
    assert result == [{"start": 31.0, "end": 32.0, "text": "识别文本", "confidence": None}]


@pytest.mark.asyncio
@pytest.mark.parametrize("protocol,payload,expected", [
    ("glm", {"text": "智谱文本"}, "智谱文本"),
    ("minimax", {"result": {"text": "MiniMax 文本"}}, "MiniMax 文本"),
])
async def test_text_only_protocols(protocol, payload, expected):
    from app.services.note.recording.configured_asr_client import ConfiguredAsrClient
    result = ConfiguredAsrClient.parse_segments(payload, protocol, offset=10, duration=5)
    assert result == [{"start": 10, "end": 15.0, "text": expected, "confidence": None}]
    assert ConfiguredAsrClient.parse_segments({"text": ""}, protocol) == []


@pytest.mark.asyncio
async def test_configured_error_does_not_expose_key(tmp_path, monkeypatch):
    from app.services.note.recording.configured_asr_client import ConfiguredAsrClient, ConfiguredAsrConfig, ConfiguredAsrError

    class Response:
        status_code = 500
        text = "upstream echoed never-output-this"

    class Client:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def post(self, url, **kwargs):
            return Response()

    monkeypatch.setattr("app.services.note.recording.configured_asr_client.httpx.AsyncClient", Client)
    path = tmp_path / "chunk.wav"
    path.write_bytes(b"wav")
    config = ConfiguredAsrConfig(protocol="openai", model="whisper-1", endpoint="https://example.test", api_key="never-output-this")
    with pytest.raises(ConfiguredAsrError) as error:
        await ConfiguredAsrClient(config).transcribe_chunk(path)
    assert "never-output-this" not in str(error.value)
    assert "***" in str(error.value)


def test_configured_parser_rejects_non_finite_timestamps():
    from app.services.note.recording.configured_asr_client import ConfiguredAsrClient, ConfiguredAsrError

    payload = {"text": "fallback", "segments": [{"start": "nan", "end": 2, "text": "bad"}]}
    with pytest.raises(ConfiguredAsrError, match="时间戳"):
        ConfiguredAsrClient.parse_segments(payload, "openai", offset=10, duration=5)


@pytest.mark.asyncio
async def test_glm_hotwords_are_json_array(tmp_path, monkeypatch):
    from app.services.note.recording.configured_asr_client import ConfiguredAsrClient, ConfiguredAsrConfig

    calls = []

    class Response:
        status_code = 200

        def json(self):
            return {"text": ""}

    class Client:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def post(self, url, **kwargs):
            calls.append(dict(kwargs["data"]))
            return Response()

    monkeypatch.setattr("app.services.note.recording.configured_asr_client.httpx.AsyncClient", Client)
    path = tmp_path / "chunk.wav"
    path.write_bytes(b"wav")
    config = ConfiguredAsrConfig(
        protocol="glm", model="glm-asr-2512", endpoint="https://open.bigmodel.cn/api/paas/v4/audio/transcriptions",
        api_key="secret", hotwords=["爱捷云", "AIDrive"],
    )
    assert await ConfiguredAsrClient(config).transcribe_chunk(path) == []
    assert json.loads(calls[0]["hotwords"]) == ["爱捷云", "AIDrive"]


@pytest.mark.asyncio
async def test_configured_resolver_rejects_mismatched_credential_vendor(asr_db):
    credential = AIModel(name="ASR", model_id="llm", provider="OPENAI", endpoint="https://api.openai.com/v1", api_key=encrypt_secret("configured-secret"))
    asr_db.add(credential)
    await asr_db.commit()
    effective = {
        "credential_model_id": credential.id, "asr_protocol": "glm", "asr_model": "glm-asr-2512",
        "asr_endpoint": None, "chunk_seconds": 30, "language": "zh", "remote_timeout_seconds": 90,
    }
    with pytest.raises(ValueError, match="不匹配"):
        await NoteAsrSettingsService.resolve_configured_asr(asr_db, effective)


@pytest.mark.asyncio
async def test_configured_connection_sends_glm_hotwords_json(asr_db, monkeypatch):
    from app.routers.note.asr import test_configured_asr

    credential = AIModel(
        name="ASR", model_id="llm", provider="GLM",
        endpoint="https://open.bigmodel.cn/api/paas/v4", api_key=encrypt_secret("configured-secret"),
    )
    asr_db.add(credential)
    asr_db.add_all([
        NoteCommonTerm(term="爱捷云", usage_count=10),
        NoteCommonTerm(term="AIDrive", usage_count=5),
        NoteCommonTerm(term="停用词", is_enabled=False),
    ])
    await asr_db.commit()
    await NoteAsrSettingsService.save_settings(asr_db, {
        "mode": "configured", "credential_model_id": credential.id,
        "asr_protocol": "glm", "asr_model": "glm-asr-2512", "asr_endpoint": "",
    })
    calls = []

    class Response:
        status_code = 200

        def json(self):
            return {"text": ""}

    class Client:
        def __init__(self, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            pass

        async def post(self, url, **kwargs):
            calls.append(dict(kwargs["data"]))
            return Response()

    monkeypatch.setattr("app.services.note.recording.configured_asr_client.httpx.AsyncClient", Client)
    admin = User(email="admin-glm@test.com", password_hash="x", role="admin")
    result = await test_configured_asr(db=asr_db, _admin=admin)
    assert result["ok"] is True
    assert len(calls) == 1
    assert calls[0]["hotwords"] == json.dumps(["爱捷云", "AIDrive"], ensure_ascii=False)


@pytest.mark.asyncio
async def test_test_configured_accepts_empty_text_and_hides_key(asr_db, monkeypatch):
    from unittest.mock import AsyncMock
    from app.routers.note.asr import test_configured_asr
    from app.services.note.recording.configured_asr_client import ConfiguredAsrClient, ConfiguredAsrConfig

    config = ConfiguredAsrConfig(protocol="openai", model="whisper-1", endpoint="https://example.test", api_key="never-output-this")
    monkeypatch.setattr(NoteAsrSettingsService, "resolve_configured_asr", AsyncMock(return_value={"client": ConfiguredAsrClient(config), "signature": "sig"}))
    monkeypatch.setattr("app.services.note.recording.configured_asr_client.ConfiguredAsrClient.transcribe_chunk", AsyncMock(return_value=[]))
    admin = User(email="admin-asr@test.com", password_hash="x", role="admin")
    result = await test_configured_asr(db=asr_db, _admin=admin)
    assert result["ok"] is True and result["latencyMs"] >= 0
    assert "never-output-this" not in json.dumps(result)
