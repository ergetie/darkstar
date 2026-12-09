"""add load_balancer_device_samples table

Per-minute balancer action per controlled device (load-balancer-executor-redesign).

Revision ID: f7a9c1d3e5b2
Revises: e5c7a9b1d3f4
Create Date: 2026-12-09 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "f7a9c1d3e5b2"
down_revision: str | Sequence[str] | None = "e5c7a9b1d3f4"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLE = "load_balancer_device_samples"
INDEX = "ix_load_balancer_device_samples_sampled_at"


def upgrade() -> None:
    """Upgrade schema."""
    inspector = sa.inspect(op.get_bind())
    if TABLE in inspector.get_table_names():
        return
    op.create_table(
        TABLE,
        sa.Column("sampled_at", sa.String(), nullable=False),
        sa.Column("device_key", sa.String(), nullable=False),
        sa.Column("device_type", sa.String(), nullable=False),
        sa.Column("name", sa.String(), nullable=False),
        sa.Column("state", sa.String(), nullable=True),
        sa.Column("planned", sa.Float(), nullable=True),
        sa.Column("applied", sa.Float(), nullable=True),
        sa.Column("measured", sa.Float(), nullable=True),
        sa.Column("phase_mode", sa.Integer(), nullable=True),
        sa.Column("relief_1p", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("phase_1_line", sa.Integer(), nullable=True),
        sa.Column("failsafe", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("paused", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("reason", sa.String(), nullable=True),
        sa.PrimaryKeyConstraint("device_key", "sampled_at"),
    )
    op.create_index(INDEX, TABLE, ["sampled_at"])


def downgrade() -> None:
    """Downgrade schema."""
    inspector = sa.inspect(op.get_bind())
    if TABLE in inspector.get_table_names():
        op.drop_table(TABLE)
