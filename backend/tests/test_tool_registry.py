"""Tests for AI tool registry."""
from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.ai_tools.registry import ToolRegistry


async def _sample_handler(
    db: AsyncSession,
    user_id: UUID,
    *,
    search: str | None = None,
    limit: int = 50,
) -> dict[str, Any]:
    return {"success": True, "search": search, "limit": limit}


def test_filter_handler_kwargs_static_method():
    filtered = ToolRegistry._filter_handler_kwargs(
        _sample_handler,
        {"search": "hello", "limit": 10, "bogus": "drop"},
    )
    assert filtered == {"search": "hello", "limit": 10}

def test_every_internal_tool_declares_all_four_annotation_hints():
    """设计第五章要求 18 个内部工具全部显式声明四类注解，不得依赖默认值。"""
    from app.ai_tools import knowledge_tools, note_tools, web_tools  # noqa: F401 - register
    from app.ai_tools.registry import ToolRegistry

    definitions = ToolRegistry.get_all_definitions()
    assert len(definitions) == 18
    missing = [
        item["name"] for item in definitions
        if not item.get("annotations") or set(item["annotations"]) != {
            "readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint",
        }
    ]
    assert missing == []
    search = next(item for item in definitions if item["name"] == "search_knowledge")
    assert search["annotations"]["readOnlyHint"] is True
    assert search["annotations"]["destructiveHint"] is False
