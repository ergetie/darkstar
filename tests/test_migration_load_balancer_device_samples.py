"""Alembic migration f7a9c1d3e5b2: load_balancer_device_samples table."""

import sqlite3
from collections.abc import Callable
from pathlib import Path

from alembic.config import Config

from alembic import command

PREV_REVISION = "e5c7a9b1d3f4"
REVISION = "f7a9c1d3e5b2"
TABLE = "load_balancer_device_samples"
AlembicDbFactory = Callable[[str], tuple[Config, Path]]


def _tables(db_path: Path) -> set[str]:
    with sqlite3.connect(db_path) as conn:
        return {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def test_upgrade_creates_table_with_key_and_index(alembic_db: AlembicDbFactory) -> None:
    cfg, db_path = alembic_db(PREV_REVISION)
    assert TABLE not in _tables(db_path)

    command.upgrade(cfg, REVISION)

    assert TABLE in _tables(db_path)
    with sqlite3.connect(db_path) as conn:
        pk = [row[1] for row in conn.execute(f"PRAGMA table_info({TABLE})") if row[5]]
        indexes = {row[1] for row in conn.execute(f"PRAGMA index_list({TABLE})")}
    assert set(pk) == {"sampled_at", "device_key"}
    assert "ix_load_balancer_device_samples_sampled_at" in indexes


def test_second_run_is_noop(alembic_db: AlembicDbFactory) -> None:
    cfg, db_path = alembic_db(REVISION)
    command.stamp(cfg, PREV_REVISION)

    command.upgrade(cfg, REVISION)

    assert TABLE in _tables(db_path)


def test_downgrade_drops_table(alembic_db: AlembicDbFactory) -> None:
    cfg, db_path = alembic_db(REVISION)

    command.downgrade(cfg, PREV_REVISION)

    assert TABLE not in _tables(db_path)
