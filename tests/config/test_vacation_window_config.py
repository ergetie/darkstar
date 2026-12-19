"""Vacation window config: default template, end_date migration, validation."""

from pathlib import Path

import pytest
import yaml

from backend.config_migration import _migrate_config, _migrate_vacation_window
from backend.core.water_heating import validate_water_heating_config

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_PATH = str(REPO_ROOT / "config.default.yaml")


def _cfg(vacation):
    return {"water_heating": {"vacation_mode": vacation}}


def test_template_has_start_end_and_no_end_date() -> None:
    defaults = yaml.safe_load(Path(DEFAULT_PATH).read_text(encoding="utf-8"))
    vac = defaults["water_heating"]["vacation_mode"]
    assert vac["start"] == "" and vac["end"] == ""
    assert "end_date" not in vac
    assert defaults["executor"]["notifications"]["on_vacation_change"] is True


def test_dated_end_date_becomes_end_of_day() -> None:
    cfg, changed = _migrate_vacation_window(_cfg({"enabled": True, "end_date": "2026-12-30"}))
    vac = cfg["water_heating"]["vacation_mode"]
    assert changed is True
    assert vac["end"] == "2026-12-30T23:59" and vac["start"] == "" and vac["enabled"] is True
    assert "end_date" not in vac


@pytest.mark.parametrize("legacy", ["", None, "garbage", "2026-13-45", 5])
def test_empty_or_invalid_end_date_becomes_empty_end(legacy) -> None:
    cfg, changed = _migrate_vacation_window(_cfg({"enabled": True, "end_date": legacy}))
    vac = cfg["water_heating"]["vacation_mode"]
    assert changed is True and vac["end"] == "" and vac["enabled"] is True


def test_already_migrated_is_unchanged() -> None:
    original = _cfg({"enabled": True, "start": "", "end": "2026-12-30T23:59"})
    cfg, changed = _migrate_vacation_window(original)
    assert changed is False
    assert cfg["water_heating"]["vacation_mode"]["end"] == "2026-12-30T23:59"
    assert _migrate_vacation_window({})[1] is False
    assert _migrate_vacation_window({"water_heating": {"vacation_mode": None}})[1] is False


def test_full_migration_converts_and_is_idempotent(tmp_path: Path) -> None:
    path = tmp_path / "config.yaml"
    path.write_text(
        yaml.safe_dump(
            {"water_heating": {"vacation_mode": {"enabled": True, "end_date": "2026-12-30"}}}
        ),
        encoding="utf-8",
    )
    _migrate_config(str(path), DEFAULT_PATH, False)
    vac = yaml.safe_load(path.read_text())["water_heating"]["vacation_mode"]
    assert vac["end"] == "2026-12-30T23:59" and vac["enabled"] is True
    assert "end_date" not in vac
    assert _migrate_vacation_window(yaml.safe_load(path.read_text()))[1] is False


def _validate(**vacation):
    validate_water_heating_config(
        {"timezone": "Europe/Stockholm", "water_heating": {"vacation_mode": vacation}}
    )


def test_validation_accepts_valid_and_empty_windows() -> None:
    _validate(enabled=True, start="2026-12-20T08:00", end="2026-12-30T18:00")
    _validate(enabled=False, start="", end="")


def test_validation_rejects_unparseable_end_and_start() -> None:
    with pytest.raises(ValueError, match=r"water_heating\.vacation_mode\.end"):
        _validate(enabled=True, end="tomorrow")
    with pytest.raises(ValueError, match=r"water_heating\.vacation_mode\.start"):
        _validate(enabled=True, start="2026-12-20", end="")


def test_validation_rejects_end_before_start() -> None:
    with pytest.raises(ValueError, match=r"water_heating\.vacation_mode\.end"):
        _validate(enabled=True, start="2026-12-30T08:00", end="2026-12-20T08:00")


def test_validation_skipped_without_water_heater() -> None:
    validate_water_heating_config(
        {
            "system": {"has_water_heater": False},
            "water_heating": {"vacation_mode": {"enabled": True, "end": "garbage"}},
        }
    )
