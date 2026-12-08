"""Persist MCP tool annotations for fail-closed Agent write policies.

Revision ID: 030_mcp_tool_annotations
Revises: 029_smart_note_foundations
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "030_mcp_tool_annotations"
down_revision = "029_smart_note_foundations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "mcp_server_tools",
        sa.Column(
            "annotations",
            postgresql.JSONB(),
            nullable=False,
            server_default=sa.text("'{}'"),
        ),
    )


def downgrade() -> None:
    op.drop_column("mcp_server_tools", "annotations")
