"""Readiness checks the phase sensors of every protection point, by point name."""

import copy
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock, patch

import pytest

from backend.core import readiness
from backend.core.secrets import load_yaml


@pytest.fixture
def config():
    cfg = copy.deepcopy(load_yaml("config.default.yaml"))
    cfg["system"].update(
        has_battery=False,
        has_solar=False,
        has_water_heater=False,
        has_ev_charger=False,
        grid_meter_type="net",
    )
    cfg["input_sensors"].update({"load_power": "sensor.load", "grid_power": "sensor.grid"})
    cfg["load_balancing"].update(
        enabled=True,
        sensor_stale_after_s=30,
        protection_points=[
            {
                "id": "main",
                "name": "Grid",
                "position": "grid",
                "phase_sensors": {"l1": "sensor.g1", "l2": "sensor.g2", "l3": "sensor.g3"},
            },
            {
                "id": "house",
                "name": "House",
                "position": "house",
                "rating_a": 20,
                "phase_sensors": {"l1": "sensor.h1", "l2": "", "l3": "sensor.h3"},
            },
        ],
    )
    return cfg


def entity(eid, state="5", unit="A", device_class=None):
    return {
        "entity_id": eid,
        "domain": "sensor",
        "state": state,
        "unit_of_measurement": unit,
        "device_class": device_class,
    }


def base_states():
    return [
        entity("sensor.load", "500", "W"),
        entity("sensor.grid", "500", "W"),
        entity("sensor.g1"),
        entity("sensor.g2", "300", "W"),
        entity("sensor.g3", "0.4", "kW"),
        entity("sensor.h1"),
        entity("sensor.h3"),
    ]


def reported(seconds_ago):
    stamp = (datetime.now(UTC) - timedelta(seconds=seconds_ago)).isoformat()
    return {"last_reported": stamp}


async def readiness_with(config, states, ages=None):
    ages = ages or {}

    async def ha_state(entity_id):
        return reported(ages.get(entity_id, 2))

    with (
        patch(
            "backend.core.readiness.load_home_assistant_config",
            return_value={"url": "http://ha", "token": "t"},
        ),
        patch("backend.health.HealthChecker.check_ha_connection", new=AsyncMock(return_value=[])),
        patch(
            "backend.core.readiness.discover_entities",
            new=AsyncMock(return_value={"entities": states}),
        ),
        patch("backend.core.readiness.get_ha_entity_state", new=ha_state),
        patch("backend.core.prices.get_nordpool_data", new=AsyncMock(return_value=[{}])),
        patch("backend.core.readiness.run_isolated_plan", new=AsyncMock(return_value=3)),
    ):
        return await readiness.check_readiness(config)


def point_checks(result):
    return {c["id"]: c for c in result["checks"] if c["id"].startswith("lb_point_")}


@pytest.mark.asyncio
async def test_each_sensor_is_checked_and_named_by_point(config):
    checks = point_checks(await readiness_with(config, base_states()))
    assert set(checks) == {
        f"lb_point_{p}_{k}" for p in ("main", "house") for k in ("l1", "l2", "l3")
    }
    assert checks["lb_point_main_l1"]["status"] == "pass"
    assert checks["lb_point_main_l1"]["message"] == "Grid L1: 5 A."
    assert checks["lb_point_main_l3"]["message"] == "Grid L3: 0.4 kW."
    assert checks["lb_point_main_l1"]["group"] == "load_balancing"
    assert checks["lb_point_main_l1"]["settings_path"] == (
        "load_balancing.protection_points.0.phase_sensors.l1"
    )


@pytest.mark.asyncio
async def test_missing_selection_and_missing_entity_fail_by_name(config):
    states = [e for e in base_states() if e["entity_id"] != "sensor.h3"]
    result = await readiness_with(config, states)
    checks = point_checks(result)
    assert checks["lb_point_house_l2"]["status"] == "fail"
    assert checks["lb_point_house_l2"]["message"] == "House L2: no sensor selected."
    assert checks["lb_point_house_l3"]["status"] == "fail"
    assert checks["lb_point_house_l3"]["message"] == "House L3: entity missing."
    assert result["ready"] is False


@pytest.mark.asyncio
async def test_unavailable_state_fails(config):
    states = base_states()
    states[2] = entity("sensor.g1", "unavailable")
    checks = point_checks(await readiness_with(config, states))
    assert checks["lb_point_main_l1"]["status"] == "fail"
    assert "unavailable or non-numeric" in checks["lb_point_main_l1"]["message"]


@pytest.mark.asyncio
async def test_unusable_unit_fails(config):
    states = base_states()
    states[2] = entity("sensor.g1", "5", "lux")
    checks = point_checks(await readiness_with(config, states))
    assert checks["lb_point_main_l1"]["status"] == "fail"
    assert "not A, W or kW" in checks["lb_point_main_l1"]["message"]


@pytest.mark.asyncio
async def test_unitless_sensor_asks_for_a_unit_and_a_choice_passes(config):
    states = base_states()
    states[2] = entity("sensor.g1", "700", None)
    result = await readiness_with(config, states)
    check = point_checks(result)["lb_point_main_l1"]
    assert check["status"] == "warn"
    assert check["action"] == {
        "kind": "set_sensor_unit",
        "entity_id": "sensor.g1",
        "path": "load_balancing.protection_points.0.phase_sensors.l1",
    }
    assert {u["entity_id"] for u in result["unit_needed"]} == {"sensor.g1"}

    config["sensor_unit_overrides"] = {"sensor.g1": "W"}
    chosen = point_checks(await readiness_with(config, states))["lb_point_main_l1"]
    assert chosen["status"] == "pass"
    assert "(set manually)" in chosen["message"]


@pytest.mark.asyncio
async def test_stale_sensor_warns_with_its_age(config):
    result = await readiness_with(config, base_states(), ages={"sensor.h1": 95})
    check = point_checks(result)["lb_point_house_l1"]
    assert check["status"] == "warn"
    assert check["message"].startswith("House L1: last update 9")
    assert "limit 30 s" in check["message"]
    assert point_checks(result)["lb_point_main_l1"]["status"] == "pass"


@pytest.mark.asyncio
async def test_stale_limit_follows_the_configured_value(config):
    config["load_balancing"]["sensor_stale_after_s"] = 120
    checks = point_checks(await readiness_with(config, base_states(), ages={"sensor.h1": 95}))
    assert checks["lb_point_house_l1"]["status"] == "pass"


@pytest.mark.asyncio
async def test_disabled_load_balancing_is_skipped(config):
    config["load_balancing"]["enabled"] = False
    result = await readiness_with(config, base_states())
    assert point_checks(result) == {}
    skipped = next(c for c in result["checks"] if c["id"] == "load_balancing")
    assert skipped["status"] == "skipped"


@pytest.mark.asyncio
async def test_enabled_without_points_fails(config):
    config["load_balancing"]["protection_points"] = []
    result = await readiness_with(config, base_states())
    check = next(c for c in result["checks"] if c["id"] == "load_balancing")
    assert check["status"] == "fail"
