"""解耦录音转写与整理，并增加云端 ASR 配置。"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "028_recording_asr_pipeline"
down_revision = "027_skill_ownership"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "note_asr_settings",
        sa.Column("credential_model_id", postgresql.UUID(as_uuid=True), nullable=True),
    )
    op.add_column("note_asr_settings", sa.Column(
        "asr_protocol", sa.String(16), nullable=False, server_default=sa.text("'openai'"),
    ))
    op.add_column("note_asr_settings", sa.Column(
        "asr_model", sa.String(128), nullable=False, server_default=sa.text("'whisper-1'"),
    ))
    op.add_column("note_asr_settings", sa.Column(
        "chunk_seconds", sa.Integer(), nullable=False, server_default=sa.text("30"),
    ))
    op.add_column("note_asr_settings", sa.Column(
        "auto_transcribe", sa.Boolean(), nullable=False, server_default=sa.text("false"),
    ))
    op.add_column("note_asr_settings", sa.Column("asr_endpoint", sa.String(1024), nullable=True))

    for name, default in (("refinement_status", "idle"), ("asr_source", None)):
        op.add_column(
            "note_recordings",
            sa.Column(name, sa.String(16), nullable=name == "asr_source",
                      server_default=sa.text(f"'{default}'") if default else None),
        )
    op.add_column("note_recordings", sa.Column("refinement_error", sa.Text(), nullable=True))
    op.add_column("note_recordings", sa.Column("asr_checkpoint", postgresql.JSONB(), nullable=True))
    op.add_column("note_recordings", sa.Column("asr_run_id", postgresql.UUID(as_uuid=True), nullable=True))
    op.add_column("note_recordings", sa.Column("refinement_run_id", postgresql.UUID(as_uuid=True), nullable=True))
    op.alter_column("note_recordings", "model_size", existing_type=sa.String(32), type_=sa.String(128))

    op.add_column("note_transcripts", sa.Column("raw_text", sa.Text(), nullable=True))
    op.add_column(
        "note_transcripts", sa.Column("is_draft", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )
    op.execute("UPDATE note_transcripts SET raw_text = text")
    op.execute("UPDATE note_recordings SET refinement_status = 'completed', asr_source = 'legacy' WHERE status = 'Transcribed'")


def downgrade() -> None:
    op.drop_column("note_transcripts", "is_draft")
    op.drop_column("note_transcripts", "raw_text")
    op.alter_column("note_recordings", "model_size", existing_type=sa.String(128), type_=sa.String(32))
    op.drop_column("note_recordings", "asr_checkpoint")
    op.drop_column("note_recordings", "refinement_run_id")
    op.drop_column("note_recordings", "asr_run_id")
    op.drop_column("note_recordings", "refinement_error")
    op.drop_column("note_recordings", "asr_source")
    op.drop_column("note_recordings", "refinement_status")
    op.drop_column("note_asr_settings", "asr_endpoint")
    for name in ("auto_transcribe", "chunk_seconds", "asr_model", "asr_protocol", "credential_model_id"):
        op.drop_column("note_asr_settings", name)
