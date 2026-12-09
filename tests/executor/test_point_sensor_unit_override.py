"""Protection point phase sensors read as the user-chosen unit when Home Assistant gives none."""

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from executor.config import ProtectionPointConfig
from executor.engine import ExecutorEngine

NOW = datetime.now(UTC).isoformat()


def _point() -> ProtectionPointConfig:
    return ProtectionPointConfig(
        id="main",
        name="Main",
        position="unspecified",
        rating_a=20,
        phase_sensors=("sensor.l1", "", ""),
    )


def _read(unit, override):
    state = {
        "state": "2300",
        "last_reported": NOW,
        "attributes": {"unit_of_measurement": unit} if unit else {},
    }
    fake = SimpleNamespace(_safe_float=lambda _entity, value: float(value))
    overrides = {"sensor.l1": override} if override else {}
    with patch("backend.core.ha_client.get_sensor_unit_overrides", return_value=overrides):
        reading, _ = ExecutorEngine._parse_point_reading(  # type: ignore[attr-defined]
            fake, _point(), {"phase_entity:sensor.l1": state}, {}, 230.0
        )
    return reading.current_a


@pytest.mark.parametrize(
    ("unit", "override", "amps"),
    [
        (None, "W", {1: 10.0}),  # chosen W: 2300 W at 230 V
        (None, "kW", {1: 10000.0}),  # chosen kW: 2300 kW
        ("W", "kW", {1: 10.0}),  # a reported unit wins over the choice
        (None, None, {}),  # still unrecognised: skipped (stale fail-safe)
    ],
)
def test_unitless_sensor_uses_the_chosen_unit(unit, override, amps):
    assert _read(unit, override) == amps
