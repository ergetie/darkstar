"""add protection_point_samples table

Per-minute phase current and fuse heat per protection point
(fuse-protection-points).

Revision ID: e5c7a9b1d3f4
Revises: d4b8f2a6c1e9
Create Date: 2026-12-08 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e5c7a9b1d3f4"
down_revision: str | Sequence[str] | None = "d4b8f2a6c1e9"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLE = "protection_point_samples"
INDEX = "ix_protection_point_samples_sampled_at"


def upgrade() -> None:
    """Upgrade schema."""
    inspector = sa.inspect(op.get_bind())
    if TABLE in inspector.get_table_names():
        return
    op.create_table(
        TABLE,
        sa.Column("sampled_at", sa.String(), nullable=False),
        sa.Column("point_id", sa.String(), nullable=False),
        sa.Column("current_l1_a", sa.Float(), nullable=True),
        sa.Column("current_l2_a", sa.Float(), nullable=True),
        sa.Column("current_l3_a", sa.Float(), nullable=True),
        sa.Column("peak_l1_a", sa.Float(), nullable=True),
        sa.Column("peak_l2_a", sa.Float(), nullable=True),
        sa.Column("peak_l3_a", sa.Float(), nullable=True),
        sa.Column("heat_l1_pct", sa.Float(), nullable=True),
        sa.Column("heat_l2_pct", sa.Float(), nullable=True),
        sa.Column("heat_l3_pct", sa.Float(), nullable=True),
        sa.Column("rating_a", sa.Float(), nullable=False),
        sa.Column("safety_percent", sa.Float(), nullable=False),
        sa.Column("relief_active", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("relief_max_a", sa.Float(), nullable=True),
        sa.Column("stale", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.PrimaryKeyConstraint("sampled_at", "point_id"),
    )
    op.create_index(INDEX, TABLE, ["sampled_at"])


def downgrade() -> None:
    """Downgrade schema."""
    inspector = sa.inspect(op.get_bind())
    if TABLE in inspector.get_table_names():
        op.drop_table(TABLE)
