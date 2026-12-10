"""/api/status (dashboard bundle status) carries every live field the Dashboard uses."""

from unittest.mock import AsyncMock, patch

import pytest

from backend.api.routers import system as system_router

POWERS = {
    "sensor.pv": 1.0,
    "sensor.load": 2.0,
    "sensor.batt": 0.5,
    "sensor.grid": 0.25,
    "sensor.vvb": 3.0,
    "sensor.vvb2": 1.5,
    "sensor.import": 2.0,
    "sensor.export": 0.5,
}


async def _read_power(entity_id: str, **_kwargs: object) -> float:
    return POWERS[entity_id]


async def _status(config: dict) -> system_router.StatusResponse:
    with (
        patch.object(system_router, "load_yaml", lambda _path: config),
        patch(
            "backend.api.routers.system.get_ha_sensor_kw_normalized",
            new=AsyncMock(side_effect=_read_power),
        ),
        patch("backend.api.routers.system.get_ha_sensor_float", new=AsyncMock(return_value=40.0)),
    ):
        return await system_router.get_system_status()


SENSORS = {
    "battery_soc": "sensor.soc",
    "pv_power": "sensor.pv",
    "load_power": "sensor.load",
    "battery_power": "sensor.batt",
    "grid_power": "sensor.grid",
}


@pytest.mark.asyncio
async def test_water_kw_sums_distinct_heater_sensors():
    result = await _status(
        {
            "system": {"has_water_heater": True},
            "input_sensors": SENSORS,
            "water_heaters": [
                {"id": "a", "enabled": True, "sensor": "sensor.vvb"},
                {"id": "b", "enabled": True, "sensor": "sensor.vvb2"},
                {"id": "dup", "enabled": True, "sensor": "sensor.vvb"},
                {"id": "off", "enabled": False, "sensor": "sensor.pv"},
                {"id": "nosensor", "enabled": True},
            ],
        }
    )

    assert result.water_kw == 4.5
    assert result.pv_power_kw == 1.0  # other fields keep their positions


@pytest.mark.asyncio
async def test_water_kw_is_zero_without_water_heater():
    result = await _status(
        {
            "system": {"has_water_heater": False},
            "input_sensors": SENSORS,
            "water_heaters": [{"id": "a", "enabled": True, "sensor": "sensor.vvb"}],
        }
    )

    assert result.water_kw == 0.0


@pytest.mark.asyncio
async def test_dual_meter_grid_is_import_minus_export():
    sensors = {k: v for k, v in SENSORS.items() if k != "grid_power"}
    sensors |= {"grid_import_power": "sensor.import", "grid_export_power": "sensor.export"}
    result = await _status(
        {"system": {"grid_meter_type": "dual"}, "input_sensors": sensors, "water_heaters": []}
    )

    assert result.grid_power_kw == 1.5
