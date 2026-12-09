"""Explicit participation survives legacy migration, saves and reloads."""

import copy

import pytest
import yaml

from executor.config import effective_load_balancing_selection, load_executor_config
from tests.executor.lb_config import lb_config


def legacy_config():
    return {
        "system": {"has_battery": False, "grid": {"main_fuse_a": 20}},
        "ev_chargers": [{"id": "car", "type": "current", "enabled": True}],
        "load_balancing": {
            "enabled": True,
            "loads": [{"device_type": "custom_entity", "device_id": "pump", "phases": [1]}],
            "give_way_order": [],
        },
    }


def test_effective_legacy_selection_preserves_auto_participation_without_mutation():
    config = legacy_config()
    before = copy.deepcopy(config)
    result = effective_load_balancing_selection(config)
    assert result["auto_include_devices"] is False
    assert result["give_way_order"] == [
        {"kind": "charger", "id": "car"},
        {"kind": "shed", "id": "pump"},
    ]
    assert config == before


@pytest.mark.parametrize("order", [[], [{"kind": "charger", "id": "car"}]])
def test_explicit_selection_is_preserved_on_load_and_repeated_heal(tmp_path, order):
    from executor.config import heal_give_way_order

    config = legacy_config()
    config["load_balancing"].update(auto_include_devices=False, give_way_order=order)
    path = tmp_path / "config.yaml"
    path.write_text(yaml.safe_dump(config))
    for _ in range(2):
        loaded = load_executor_config(str(path)).load_balancing
        heal_give_way_order(loaded, ["car"], battery_available=True)
        assert [{"kind": e.kind, "id": e.id} for e in loaded.give_way_order] == order
        assert effective_load_balancing_selection(config)["give_way_order"] == order


def test_selection_migration_materializes_legacy_order_and_is_idempotent(tmp_path):
    from backend.config_migration import _migrate_config

    config = legacy_config()
    template = copy.deepcopy(config)
    template["load_balancing"]["auto_include_devices"] = False
    path = tmp_path / "config.yaml"
    default_path = tmp_path / "default.yaml"
    path.write_text(yaml.safe_dump(config))
    default_path.write_text(yaml.safe_dump(template))
    _migrate_config(str(path), str(default_path), False)
    migrated = yaml.safe_load(path.read_text())
    assert migrated["load_balancing"]["auto_include_devices"] is False
    assert migrated["load_balancing"]["give_way_order"][0] == {"kind": "charger", "id": "car"}
    before = path.read_bytes()
    _migrate_config(str(path), str(default_path), False)
    assert path.read_bytes() == before


def _point(**extra):
    return {
        "id": "main",
        "phase_sensors": {"l1": "sensor.a", "l2": "sensor.b", "l3": "sensor.c"},
        **extra,
    }


@pytest.mark.parametrize(
    "point,expected",
    [({"position": "grid"}, 20), ({"position": "unspecified", "rating_a": 16}, 16)],
)
def test_point_rating_is_separate_from_planner_grid_limit(tmp_path, point, expected):
    from planner.solver.adapter import resolve_max_phase_import_kw

    config = legacy_config()
    config["load_balancing"]["protection_points"] = [_point(**point)]
    path = tmp_path / "config.yaml"
    path.write_text(yaml.safe_dump(config))
    assert load_executor_config(str(path)).load_balancing.protection_points[0].rating_a == expected
    assert resolve_max_phase_import_kw(config) == pytest.approx(20 * 230 / 1000)
    assert config["system"]["grid"]["main_fuse_a"] == 20


@pytest.mark.parametrize("rating", [0, 126, -1, True, "16", 16.5, float("inf")])
def test_invalid_point_rating_is_rejected(rating):
    from executor.config import validate_protection_points

    errors = validate_protection_points([_point(rating_a=rating)], 20)
    assert any("protection_points[main].rating_a" in error for error in errors)


def test_remove_and_readd_does_not_resurrect_device_limits_or_pending_grants():
    from datetime import datetime

    from executor.config import GiveWayOrderEntry
    from executor.load_balancer import LoadBalancer

    now = datetime(2026, 10, 21)
    entries = [GiveWayOrderEntry("charger", "car"), GiveWayOrderEntry("battery", "battery")]
    lb = LoadBalancer(lb_config(main_fuse_a=20, auto_include_devices=False, give_way_order=entries))
    lb._ev_paused_at["car"] = now
    lb._battery_paused_at = now
    lb._ledger.grant("charger:car", {1: 5}, 5, 0, now)
    lb._ledger.grant("battery", {1: 5}, 5, 0, now)
    lb.points[0].awaiting[1] = now
    lb._fuse_model.relief_needed(1, 100, now, False)
    heat = lb._fuse_model.heat(1)
    lb.configure(lb_config(main_fuse_a=20, auto_include_devices=False), 15)
    lb.configure(lb_config(main_fuse_a=20, auto_include_devices=False, give_way_order=entries), 15)
    assert lb._ev_paused_at == {}
    assert lb._battery_paused_at is None
    assert lb._ledger.pending_a(1) == 0
    assert lb.points[0].awaiting == {}
    assert lb._fuse_model.heat(1) == heat


def test_enabled_empty_selection_is_valid_without_configured_devices():
    from backend.api.routers.config import _validate_config_for_save

    config = legacy_config()
    config["ev_chargers"] = []
    config["load_balancing"].update(auto_include_devices=False, give_way_order=[], loads=[])
    config["input_sensors"] = {
        f"grid_current_l{phase}": f"sensor.phase_{phase}" for phase in (1, 2, 3)
    }
    issues = _validate_config_for_save(config)
    assert not any("loads is empty" in issue["message"] for issue in issues)


def wizard_config():
    """The shape the setup wizard's Fuse protection step saves (charger, binary charger, heater, battery)."""
    return {
        "system": {"has_battery": True, "grid": {"main_fuse_a": 25}},
        "ev_chargers": [
            {"id": "tesla", "type": "current", "enabled": True},
            {"id": "old", "type": "binary", "enabled": True, "phases": [2]},
        ],
        "water_heaters": [{"id": "tank", "enabled": True}],
        "input_sensors": {},
        "executor": {"interval_seconds": 5},
        "load_balancing": {
            "enabled": True,
            "auto_include_devices": False,
            "protection_points": [
                {
                    "id": "main",
                    "name": "Grid",
                    "position": "grid",
                    "phase_sensors": {f"l{p}": f"sensor.phase_{p}" for p in (1, 2, 3)},
                }
            ],
            "give_way_order": [
                {"kind": "battery", "id": "battery"},
                {"kind": "shed", "id": "tank"},
                {"kind": "shed", "id": "old"},
                {"kind": "charger", "id": "tesla"},
            ],
            "loads": [
                {"device_type": "water_heater", "device_id": "tank", "phases": []},
                {"device_type": "ev_charger", "device_id": "old", "phases": [2]},
            ],
        },
    }


def test_wizard_give_way_order_passes_save_validation_and_survives_load(tmp_path):
    from backend.api.routers.config import _validate_config_for_save
    from executor.config import heal_give_way_order

    config = wizard_config()
    issues = _validate_config_for_save(config)
    assert [i for i in issues if "give_way_order" in i["message"] or "loads" in i["message"]] == []
    assert [
        i for i in issues if i["severity"] == "error" and "load_balancing" in i["message"]
    ] == []

    path = tmp_path / "config.yaml"
    path.write_text(yaml.safe_dump(config))
    loaded = load_executor_config(str(path)).load_balancing
    heal_give_way_order(loaded, ["tesla"], battery_available=True)
    assert [(e.kind, e.id) for e in loaded.give_way_order] == [
        ("battery", "battery"),
        ("shed", "tank"),
        ("shed", "old"),
        ("charger", "tesla"),
    ]
