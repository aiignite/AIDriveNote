"""Add optional names to user-owned canvases.

Revision ID: 032_canvas_management
Revises: 031_collab_spaces
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "032_canvas_management"
down_revision = "031_collab_spaces"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "note_canvases",
        sa.Column("name", sa.String(length=120), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("note_canvases", "name")
