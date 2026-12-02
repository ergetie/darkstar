"""Add-on bootstrap reports the real migration outcome and keeps starting."""

import json
from pathlib import Path

import yaml

import backend.config_migration as cm
from backend.addon_bootstrap import _run_migration, main

MALFORMED = "system: [unclosed\n  - : :\n"
TEMPLATE = "config_version: 2\nsystem:\n  has_solar: false\n"
SUCCESS = "Config migration completed"


def _paths(tmp_path: Path, content: str) -> tuple[Path, Path]:
    config = tmp_path / "config.yaml"
    config.write_text(content, encoding="utf-8")
    default = tmp_path / "config.default.yaml"
    default.write_text(TEMPLATE, encoding="utf-8")
    return config, default


def test_malformed_yaml_not_reported_as_success(tmp_path, capsys):
    config, default = _paths(tmp_path, MALFORMED)
    _run_migration(config, default)
    out = capsys.readouterr().out
    assert SUCCESS not in out
    assert "config migration failed" in out
    assert config.read_text(encoding="utf-8") == MALFORMED


def test_empty_config_not_reported_as_success(tmp_path, capsys):
    config, default = _paths(tmp_path, "")
    _run_migration(config, default)
    out = capsys.readouterr().out
    assert SUCCESS not in out
    assert "config migration failed" in out


def test_missing_config_reported_as_skipped(tmp_path, capsys):
    _, default = _paths(tmp_path, "x: 1\n")
    _run_migration(tmp_path / "absent.yaml", default)
    out = capsys.readouterr().out
    assert SUCCESS not in out
    assert "config migration skipped" in out


def test_failed_validation_not_reported_as_success(tmp_path, capsys, monkeypatch):
    config, default = _paths(tmp_path, "system:\n  has_solar: true\n")
    monkeypatch.setattr(cm, "_validate_config_structure", lambda *a, **k: False)
    _run_migration(config, default)
    out = capsys.readouterr().out
    assert SUCCESS not in out
    assert "config migration failed" in out


def test_failed_write_not_reported_as_success(tmp_path, capsys, monkeypatch):
    config, default = _paths(tmp_path, "system:\n  has_solar: true\n")
    monkeypatch.setattr(cm, "_write_config", lambda *a, **k: False)
    _run_migration(config, default)
    out = capsys.readouterr().out
    assert SUCCESS not in out
    assert "config migration failed" in out


def test_successful_migration_reported(tmp_path, capsys):
    config, default = _paths(tmp_path, "system:\n  has_solar: true\n")
    _run_migration(config, default)
    assert SUCCESS in capsys.readouterr().out


def test_unchanged_config_reported_as_completed(tmp_path, capsys):
    config, default = _paths(tmp_path, "config_version: 2\nsystem:\n  has_solar: true\n")
    _run_migration(config, default)
    capsys.readouterr()
    _run_migration(config, default)
    assert SUCCESS in capsys.readouterr().out


def test_main_continues_and_returns_zero_after_failed_migration(tmp_path, capsys, monkeypatch):
    config, default = _paths(tmp_path, MALFORMED)
    secrets = tmp_path / "secrets.yaml"
    options = tmp_path / "options.json"
    options.write_text(json.dumps({"timezone": "Europe/Oslo"}), encoding="utf-8")
    monkeypatch.setenv("SUPERVISOR_TOKEN", "sup-tok")
    code = main(
        [
            "--config",
            str(config),
            "--default-config",
            str(default),
            "--secrets",
            str(secrets),
            "--options",
            str(options),
            "--version-file",
            str(tmp_path / "VERSION"),
        ]
    )
    out = capsys.readouterr().out
    assert code == 0
    assert SUCCESS not in out
    assert yaml.safe_load(secrets.read_text(encoding="utf-8"))["home_assistant"]["token"] == (
        "sup-tok"
    )
    assert "Darkstar Energy Manager" in out


def test_unexpected_exception_is_logged_not_raised(tmp_path, capsys, monkeypatch):
    config, default = _paths(tmp_path, "system:\n  has_solar: true\n")

    async def explode(*_a, **_k):
        raise RuntimeError("boom")

    monkeypatch.setattr(cm, "migrate_config", explode)
    _run_migration(config, default)
    out = capsys.readouterr().out
    assert SUCCESS not in out
    assert "config migration failed: RuntimeError" in out
