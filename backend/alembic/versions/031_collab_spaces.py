"""Collaboration spaces and member roles.

Revision ID: 031_collab_spaces
Revises: 030_mcp_tool_annotations
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "031_collab_spaces"
down_revision = "030_mcp_tool_annotations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "spaces",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("user_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.CheckConstraint("name <> ''", name="ck_spaces_name_not_empty"),
        sa.UniqueConstraint("user_id", "name", name="uq_spaces_user_name"),
    )
    op.create_index("ix_spaces_user_id", "spaces", ["user_id"])

    op.create_table(
        "space_members",
        sa.Column("id", postgresql.UUID(as_uuid=True), primary_key=True),
        sa.Column("space_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("member_id", postgresql.UUID(as_uuid=True), nullable=False),
        sa.Column("role", sa.String(20), nullable=False, server_default="viewer"),
        sa.Column("invited_by", postgresql.UUID(as_uuid=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()),
        sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("deleted_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(["space_id"], ["spaces.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["member_id"], ["users.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["invited_by"], ["users.id"], ondelete="SET NULL"),
        sa.CheckConstraint("role IN ('owner', 'editor', 'viewer')", name="ck_space_members_role"),
        sa.UniqueConstraint("space_id", "member_id", name="uq_space_members_space_member"),
    )
    op.create_index("ix_space_members_member_space", "space_members", ["member_id", "space_id"])


def downgrade() -> None:
    op.drop_index("ix_space_members_member_space", table_name="space_members")
    op.drop_table("space_members")
    op.drop_index("ix_spaces_user_id", table_name="spaces")
    op.drop_table("spaces")
