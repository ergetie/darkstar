"""ev-fail-safes-respect-plan-relevance 1.4: stale phase readings must not make
an idle, unplanned charger charge (incident 2026-12-03)."""

import json
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
import pytz

from executor.engine import EVChargerState
from tests.executor.test_load_balancer_wiring import (  # noqa: F401
    make_engine,
    make_ev_slot,
    make_schedule,
    temp_db,
    temp_schedule,
)

UNAVAILABLE_PHASES = {
    f"sensor.grid_l{n}": {"state": "unavailable", "attributes": {"unit_of_measurement": "A"}}
    for n in (1, 2, 3)
}


def _engine(temp_schedule, temp_db):
    engine = make_engine(
        temp_schedule,
        temp_db,
        load_balancing_enabled=True,
        grid_currents={},
        state_overrides=UNAVAILABLE_PHASES,
    )

    async def state_value(entity_id):
        if entity_id == "switch.goe_allow":
            return "off"
        return "0.0"

    engine.ha_client.get_state_value = AsyncMock(side_effect=state_value)
    engine.dispatcher.notify_error = AsyncMock()
    engine.dispatcher.notify_balancer_intervention = AsyncMock()
    engine._request_ev_failure_replan = lambda *a, **k: pytest.fail("unexpected failure replan")
    return engine


def _write_schedule(path, slots):
    with Path(path).open("w", encoding="utf-8") as f:
        json.dump(make_schedule(slots), f)


def _idle_slot():
    now = datetime.now(pytz.timezone("Europe/Stockholm"))
    return [make_ev_slot(now - timedelta(minutes=5), "goe", 0.0)]


def _ev_failure_alerts(engine) -> list:
    return [c for c in engine.dispatcher.notify_error.call_args_list if "EV charge" in str(c)]


def _written(engine) -> bool:
    ha = engine.ha_client
    return bool(ha.set_number.called or ha.set_switch.called or ha.set_select_option.called)


@pytest.mark.asyncio
async def test_idle_charger_is_not_written_during_phase_outage(temp_schedule, temp_db):
    engine = _engine(temp_schedule, temp_db)
    _write_schedule(temp_schedule, _idle_slot())
    for _ in range(18):  # ~90 s of 5 s ticks, past the 5-tick failure threshold
        await engine.run_once()

    assert not _written(engine)
    assert engine._last_balancer_status.state != "stale_fallback"
    assert not _ev_failure_alerts(engine)
    engine.dispatcher.notify_balancer_intervention.assert_not_called()
    assert engine._ev_zero_power_ticks == 0


@pytest.mark.asyncio
async def test_start_wanted_waits_for_fresh_readings(temp_schedule, temp_db):
    engine = _engine(temp_schedule, temp_db)
    now = datetime.now(pytz.timezone("Europe/Stockholm"))
    _write_schedule(temp_schedule, [make_ev_slot(now - timedelta(minutes=5), "goe", 11.0)])
    for _ in range(8):
        await engine.run_once()

    assert not engine.ha_client.set_number.called
    assert not engine.ha_client.set_switch.called
    assert not engine._ev_charger_states["goe"].charging_active
    assert engine._ev_zero_power_ticks == 0
    assert not _ev_failure_alerts(engine)


@pytest.mark.asyncio
async def test_plan_ended_while_charging_stops(temp_schedule, temp_db):
    engine = _engine(temp_schedule, temp_db)
    _write_schedule(temp_schedule, _idle_slot())
    engine._ev_charger_states["goe"] = EVChargerState(charging_active=True, current_setpoint_a=10)

    async def state_value(entity_id):
        return "on" if entity_id == "switch.goe_allow" else "0.0"

    engine.ha_client.get_state_value = AsyncMock(side_effect=state_value)
    await engine.run_once()

    engine.ha_client.set_switch.assert_called()
    assert not engine._ev_charger_states["goe"].charging_active
    assert not engine.ha_client.set_number.called
