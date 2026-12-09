"""fuse-protection-points: legacy migration, parsing, carries semantics, validation."""

from pathlib import Path

import pytest
import yaml

from backend.config_migration import _migrate_config, _migrate_protection_points
from executor.config import (
    ProtectionPointConfig,
    load_executor_config,
    validate_protection_points,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_PATH = str(REPO_ROOT / "config.default.yaml")
SENSORS = {"l1": "sensor.a", "l2": "sensor.b", "l3": "sensor.c"}


def _legacy(**lb):
    return {
        "system": {"grid": {"main_fuse_a": 25}},
        "input_sensors": {
            "grid_current_l1": "sensor.a",
            "grid_current_l2": "sensor.b",
            "grid_current_l3": "sensor.c",
        },
        "load_balancing": {"enabled": True, **lb},
    }


class TestMigration:
    def test_always_main_unspecified_with_effective_rating(self):
        out, changed = _migrate_protection_points(_legacy())
        assert changed
        (point,) = out["load_balancing"]["protection_points"]
        assert point["id"] == "main"
        assert point["position"] == "unspecified"
        assert point["rating_a"] == 25
        assert point["phase_sensors"] == SENSORS
        assert point["not_carried"] == []

    def test_explicit_protected_fuse_wins(self):
        out, _ = _migrate_protection_points(_legacy(protected_fuse_a=16))
        assert out["load_balancing"]["protection_points"][0]["rating_a"] == 16

    def test_copies_curve_sign_and_custom_points(self):
        custom = [
            {"overload_percent": 150, "time_s": 600},
            {"overload_percent": 400, "time_s": 5},
        ]
        out, _ = _migrate_protection_points(
            _legacy(
                fuse_preset="custom",
                fuse_safety_percent=70,
                fuse_custom_points=custom,
                phase_sign="import_negative",
            )
        )
        point = out["load_balancing"]["protection_points"][0]
        assert point["fuse_preset"] == "custom"
        assert point["fuse_safety_percent"] == 70
        assert point["fuse_custom_points"] == custom
        assert point["phase_sign"] == "import_negative"

    def test_legacy_keys_are_removed(self):
        out, _ = _migrate_protection_points(_legacy(protected_fuse_a=16, fuse_preset="typ_c"))
        lb = out["load_balancing"]
        assert not {"protected_fuse_a", "fuse_preset", "phase_sign"} & set(lb)
        assert not any(k.startswith("grid_current") for k in out["input_sensors"])

    def test_never_configured_install_gets_no_point(self):
        cfg = {"load_balancing": {"enabled": False, "fuse_preset": "typ_c", "phase_sign": "import_positive"}}
        out, changed = _migrate_protection_points(cfg)
        assert changed
        assert out["load_balancing"]["protection_points"] == []

    def test_existing_list_wins_and_leftovers_are_dropped(self):
        point = {"id": "x", "name": "X", "position": "grid", "phase_sensors": SENSORS}
        cfg = _legacy(protected_fuse_a=10, protection_points=[point])
        out, changed = _migrate_protection_points(cfg)
        assert changed
        assert out["load_balancing"]["protection_points"] == [point]
        assert "protected_fuse_a" not in out["load_balancing"]

    def test_idempotent(self):
        out, _ = _migrate_protection_points(_legacy())
        _, changed = _migrate_protection_points(out)
        assert changed is False

    def test_full_migration_is_stable_and_keeps_comments_out_of_the_way(self, tmp_path):
        path = tmp_path / "config.yaml"
        path.write_text(yaml.safe_dump(_legacy(protected_fuse_a=20)), encoding="utf-8")
        _migrate_config(str(path), DEFAULT_PATH, False)
        migrated = yaml.safe_load(path.read_text())
        assert migrated["load_balancing"]["protection_points"][0]["rating_a"] == 20
        assert "protected_fuse_a" not in migrated["load_balancing"]
        _migrate_config(str(path), DEFAULT_PATH, False)
        first = path.read_text()
        mtime = path.stat().st_mtime_ns
        _migrate_config(str(path), DEFAULT_PATH, False)
        assert path.read_text() == first
        assert path.stat().st_mtime_ns == mtime


def _load(tmp_path, lb, grid=25):
    data = {"system": {"grid": {"main_fuse_a": grid}}, "load_balancing": {"enabled": True, **lb}}
    path = tmp_path / "config.yaml"
    path.write_text(yaml.safe_dump(data), encoding="utf-8")
    return load_executor_config(str(path)).load_balancing


class TestParsing:
    def test_grid_point_rating_comes_from_main_fuse(self, tmp_path):
        lb = _load(
            tmp_path,
            {"protection_points": [{"id": "m", "name": "M", "position": "grid", "phase_sensors": SENSORS}]},
        )
        assert lb.protection_points[0].rating_a == 25
        assert lb.unconfigured_reason is None

    def test_carries_semantics(self):
        base = {"id": "p", "name": "P", "phase_sensors": ("a", "b", "c"), "rating_a": 16}
        none_listed = ProtectionPointConfig(position="unspecified", not_carried=None, **base)
        assert none_listed.carries("ev:goe")
        assert none_listed.carries("battery")
        house = ProtectionPointConfig(position="house", not_carried=None, **base)
        assert not house.carries("battery")
        assert house.carries("ev:goe")
        explicit = ProtectionPointConfig(position="grid", not_carried=("water:tank",), **base)
        assert explicit.carries("battery")
        assert not explicit.carries("water:tank")

    def test_legacy_keys_left_behind_report_unconfigured(self, tmp_path):
        lb = _load(tmp_path, {"protected_fuse_a": 16})
        assert lb.protection_points == []
        assert lb.unconfigured_reason
        assert "protected_fuse_a" in lb.unconfigured_reason


class TestValidation:
    def _point(self, **over):
        point = {"id": "a", "name": "A", "position": "house", "rating_a": 16, "phase_sensors": SENSORS}
        point.update(over)
        return point

    def test_valid(self):
        assert validate_protection_points([self._point()], 25) == []

    def test_empty_is_an_error_when_required(self):
        assert validate_protection_points([], 25)

    def test_duplicate_id(self):
        errors = validate_protection_points([self._point(), self._point(position="grid")], 25)
        assert any("duplicate" in e for e in errors)

    def test_two_house_points_rejected(self):
        errors = validate_protection_points([self._point(), self._point(id="b")], 25)
        assert any("only one house" in e for e in errors)

    def test_two_grid_points_rejected(self):
        a = self._point(position="grid")
        errors = validate_protection_points([a, {**a, "id": "b"}], 25)
        assert any("only one grid" in e for e in errors)

    def test_more_than_four_rejected(self):
        points = [self._point(id=f"p{i}", position="unspecified") for i in range(5)]
        assert validate_protection_points(points, 25)

    @pytest.mark.parametrize("rating", [0, 126, 10.5, None])
    def test_bad_rating(self, rating):
        errors = validate_protection_points([self._point(rating_a=rating)], 25)
        assert any("rating_a" in e for e in errors)

    def test_missing_sensor(self):
        errors = validate_protection_points(
            [self._point(phase_sensors={"l1": "x", "l2": "", "l3": "z"})], 25
        )
        assert any("phase_sensors.l2" in e for e in errors)

    def test_grid_point_needs_main_fuse(self):
        errors = validate_protection_points([self._point(position="grid")], None)
        assert any("main_fuse_a" in e for e in errors)
