"""MigrationResult outcomes of migrate_config / _migrate_config."""

from pathlib import Path

import pytest
from ruamel.yaml import YAML

import backend.config_migration as cm
from backend.config_migration import MigrationResult, migrate_config

TEMPLATE = """\
config_version: 2
system:
  system_id: tmpl
  has_solar: false
water_heaters:
  - id: default_heater
    name: Default
"""


def _setup(tmp_path: Path, user: str, template: str | None = TEMPLATE) -> tuple[Path, Path]:
    config = tmp_path / "config.yaml"
    config.write_text(user, encoding="utf-8")
    default = tmp_path / "config.default.yaml"
    if template is not None:
        default.write_text(template, encoding="utf-8")
    return config, default


async def _run(config: Path, default: Path, strict: bool = False) -> MigrationResult:
    return await migrate_config(str(config), str(default), strict_validation=strict)


@pytest.mark.asyncio
async def test_missing_config_is_skipped(tmp_path):
    _, default = _setup(tmp_path, "x: 1\n")
    result = await _run(tmp_path / "nope.yaml", default)
    assert result is MigrationResult.SKIPPED
    assert not (tmp_path / "nope.yaml").exists()


@pytest.mark.asyncio
async def test_missing_ruamel_is_skipped(tmp_path, monkeypatch):
    config, default = _setup(tmp_path, "system:\n  has_solar: true\n")
    monkeypatch.setattr(cm, "YAML", None)
    assert await _run(config, default) is MigrationResult.SKIPPED


@pytest.mark.asyncio
async def test_malformed_yaml_fails_and_leaves_file_untouched(tmp_path):
    content = "system: [unclosed\n  - : :\n"
    config, default = _setup(tmp_path, content)
    assert await _run(config, default) is MigrationResult.FAILED
    assert config.read_text(encoding="utf-8") == content


@pytest.mark.asyncio
@pytest.mark.parametrize("content", ["", "- a\n- b\n"])
async def test_empty_or_non_mapping_fails(tmp_path, content):
    config, default = _setup(tmp_path, content)
    assert await _run(config, default) is MigrationResult.FAILED
    assert config.read_text(encoding="utf-8") == content


@pytest.mark.asyncio
async def test_failed_structure_validation_fails(tmp_path):
    content = "system:\n  has_solar: true\n"
    config, default = _setup(tmp_path, content)
    assert await _run(config, default, strict=True) is MigrationResult.FAILED
    assert config.read_text(encoding="utf-8") == content


@pytest.mark.asyncio
async def test_failed_write_fails(tmp_path, monkeypatch):
    config, default = _setup(tmp_path, "system:\n  has_solar: true\n")
    monkeypatch.setattr(cm, "_write_config", lambda *a, **k: False)
    assert await _run(config, default) is MigrationResult.FAILED


@pytest.mark.asyncio
async def test_failed_write_without_template_fails(tmp_path, monkeypatch):
    config, default = _setup(tmp_path, "system:\n  has_solar: true\n", template=None)
    monkeypatch.setattr(cm, "_write_config", lambda *a, **k: False)
    assert await _run(config, default) is MigrationResult.FAILED


@pytest.mark.asyncio
async def test_missing_template_without_changes_is_skipped(tmp_path):
    config, default = _setup(tmp_path, "config_version: 2\nsystem:\n  has_solar: true\n", None)
    assert await _run(config, default) is MigrationResult.SKIPPED


@pytest.mark.asyncio
async def test_template_merge_exception_fails(tmp_path, monkeypatch):
    config, default = _setup(tmp_path, "system:\n  has_solar: true\n")

    def boom(*_a, **_k):
        raise RuntimeError("merge exploded")

    monkeypatch.setattr(cm, "template_aware_merge", boom)
    assert await _run(config, default) is MigrationResult.FAILED


@pytest.mark.asyncio
async def test_aborted_critical_value_check_fails_and_leaves_file_untouched(tmp_path, monkeypatch):
    user = "system:\n  has_solar: true\n"
    config, default = _setup(tmp_path, user)
    monkeypatch.setattr(cm, "_validate_critical_values_preserved", lambda *_a, **_k: False)
    assert await _run(config, default) is MigrationResult.FAILED
    assert config.read_text(encoding="utf-8") == user


@pytest.mark.asyncio
async def test_successful_migration_is_migrated_then_unchanged(tmp_path):
    config, default = _setup(tmp_path, "system:\n  has_solar: true\n")
    assert await _run(config, default) is MigrationResult.MIGRATED
    assert YAML().load(config.read_text(encoding="utf-8"))["config_version"] == 2
    assert await _run(config, default) is MigrationResult.UNCHANGED


@pytest.mark.asyncio
@pytest.mark.parametrize("key", ["water_heaters", "ev_chargers"])
async def test_explicit_empty_equipment_list_is_normal_migration(tmp_path, key):
    config, default = _setup(
        tmp_path, f"config_version: 2\nsystem:\n  has_solar: true\n{key}: []\n"
    )
    first = await _run(config, default)
    assert first in (MigrationResult.MIGRATED, MigrationResult.UNCHANGED)
    assert YAML().load(config.read_text(encoding="utf-8"))[key] == []
    # Repeat run on the settled file is a clean no-op, never SKIPPED/FAILED
    assert await _run(config, default) is MigrationResult.UNCHANGED
