"""ev-fail-safes-respect-plan-relevance: writes to unavailable entities are
skipped, and EV charge start/stop notifications follow their settings."""

import contextlib
import json
import tempfile
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
import pytz
from sqlalchemy import create_engine

from backend.learning.models import Base
from executor.actions import ENTITY_UNAVAILABLE_ERROR, ActionDispatcher, ActionResult, HAClient
from executor.config import (
    ControllerConfig,
    EVChargerDeviceConfig,
    ExecutorConfig,
    InverterConfig,
    NotificationConfig,
    WaterHeaterConfig,
    load_executor_config,
)
from executor.controller import ControllerDecision
from executor.engine import ACTION_FAILURE_NOTIFY_STREAK, EVChargerState, ExecutorEngine
from executor.override import SlotPlan
from executor.profiles import load_profile

TZ = pytz.timezone("Europe/Stockholm")


class FakeHA:
    """Minimal HA stand-in. `states` maps entity -> state; writes land in it."""

    def __init__(self, states):
        self.states = dict(states)
        self.calls: list[tuple] = []
        self.notifications: list[str] = []
        self.fail_writes = False

    async def get_state(self, entity_id):
        if entity_id not in self.states:
            return None
        return {"state": self.states[entity_id], "attributes": {}}

    async def get_state_value(self, entity_id):
        return self.states.get(entity_id)

    def _write(self, kind, entity_id, value, stored):
        from executor.actions import HACallError

        self.calls.append((kind, entity_id, value))
        if self.fail_writes:
            raise HACallError("HTTP 500", status_code=500)
        self.states[entity_id] = stored
        return True

    async def set_select_option(self, entity_id, option):
        return self._write("select", entity_id, option, option)

    async def set_switch(self, entity_id, state):
        return self._write("switch", entity_id, state, "on" if state else "off")

    async def set_number(self, entity_id, value):
        return self._write("number", entity_id, value, str(value))

    async def set_input_number(self, entity_id, value):
        return self._write("number", entity_id, value, str(value))

    async def send_notification(self, service, title, message):
        self.notifications.append(message)
        return True


def _dispatcher(states, **config_kwargs):
    ha = FakeHA(states)
    config = ExecutorConfig(
        inverter=InverterConfig(),
        controller=ControllerConfig(),
        water_heater=WaterHeaterConfig(),
        notifications=config_kwargs.pop("notifications", NotificationConfig(service="notify.x")),
        **config_kwargs,
    )
    return ActionDispatcher(ha, config, shadow_mode=False), ha


# --- dispatcher: unavailable skip ------------------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("raw", ["unavailable", "unknown"])
async def test_ev_switch_unavailable_makes_no_call(raw):
    dispatcher, ha = _dispatcher({"select.goe_frc": raw})
    result = await dispatcher.set_ev_charger_switch(
        "select.goe_frc", turn_on=False, enabled_value="charge", disabled_value="dont_charge"
    )
    assert ha.calls == []
    assert (result.success, result.skipped) == (False, False)
    assert "unavailable" in result.message
    assert result.previous_value == raw
    assert result.error_details == ENTITY_UNAVAILABLE_ERROR


@pytest.mark.asyncio
async def test_ev_current_and_phase_mode_unavailable_make_no_call():
    dispatcher, ha = _dispatcher({"number.goe_current": "unavailable", "select.goe_psm": "unknown"})
    current = await dispatcher.set_ev_charger_current("number.goe_current", 10)
    phase = await dispatcher.set_ev_phase_mode("select.goe_psm", 1, "1")
    assert ha.calls == []
    for result in (current, phase):
        assert (result.success, result.skipped) == (False, False)
        assert result.error_details == ENTITY_UNAVAILABLE_ERROR


@pytest.mark.asyncio
async def test_water_writes_unavailable_make_no_call():
    dispatcher, ha = _dispatcher(
        {"input_number.water_target": "unavailable", "switch.water": "unknown"}
    )
    temp = await dispatcher.set_water_temp(60, "input_number.water_target")
    switch = await dispatcher.set_water_switch("switch.water", True)
    assert ha.calls == []
    for result in (temp, switch):
        assert (result.success, result.skipped) == (False, False)
        assert result.error_details == ENTITY_UNAVAILABLE_ERROR


@pytest.mark.asyncio
async def test_inverter_profile_write_unavailable_makes_no_call():
    ha = FakeHA({"select.inverter_work_mode": "unavailable"})
    dispatcher = ActionDispatcher(
        ha, ExecutorConfig(), shadow_mode=False, profile=load_profile("deye")
    )
    results = await dispatcher.execute(ControllerDecision(mode_intent="self_consumption"))
    work_mode = next(r for r in results if r.entity_id == "select.inverter_work_mode")
    assert (work_mode.success, work_mode.skipped) == (False, False)
    assert work_mode.error_details == ENTITY_UNAVAILABLE_ERROR
    assert not [c for c in ha.calls if c[1] == "select.inverter_work_mode"]


@pytest.mark.asyncio
async def test_writes_resume_when_entity_returns():
    dispatcher, ha = _dispatcher({"select.goe_frc": "unavailable"})
    kwargs = {"enabled_value": "charge", "disabled_value": "dont_charge"}
    assert not (await dispatcher.set_ev_charger_switch("select.goe_frc", True, **kwargs)).success
    ha.states["select.goe_frc"] = "dont_charge"
    result = await dispatcher.set_ev_charger_switch("select.goe_frc", True, **kwargs)
    assert result.success
    assert ha.calls == [("select", "select.goe_frc", "charge")]


@pytest.mark.asyncio
async def test_missing_state_read_keeps_previous_behaviour():
    """A None state (HA unreachable) is not 'unavailable': the write is attempted."""
    dispatcher, ha = _dispatcher({})
    result = await dispatcher.set_ev_charger_switch("switch.goe", turn_on=True)
    assert ha.calls  # attempted
    assert result.error_details != ENTITY_UNAVAILABLE_ERROR


# --- engine: backoff, logging, unreachable, failure streak ------------------------


def _ev_engine(tmp_path, notifications=None):
    schedule = tmp_path / "schedule.json"
    schedule.write_text("{}", encoding="utf-8")
    db_path = str(tmp_path / "t.db")
    Base.metadata.create_all(create_engine(f"sqlite:///{db_path}"))
    charger = EVChargerDeviceConfig(
        id="goe",
        type="current",
        current_entity="number.goe_current",
        switch_entity="select.goe_frc",
        charge_enabled_value="charge",
        charge_disabled_value="dont_charge",
        min_current_a=6,
        max_current_a=16,
        phases=[1, 2, 3],
    )
    config = ExecutorConfig(
        schedule_path=str(schedule),
        timezone="Europe/Stockholm",
        ev_chargers=[charger],
        notifications=notifications or NotificationConfig(service="notify.x"),
    )
    with patch("executor.engine.load_executor_config", return_value=config):
        with (
            patch("executor.engine.load_yaml", return_value={}),
            patch.object(ExecutorEngine, "_get_db_path", return_value=db_path),
        ):
            engine = ExecutorEngine("config.yaml")
    engine._has_ev_charger = True
    ha = FakeHA({"select.goe_frc": "unavailable", "number.goe_current": "unavailable"})
    engine.ha_client = ha
    engine.dispatcher = ActionDispatcher(ha, config, shadow_mode=False)
    engine.history = MagicMock()
    return engine, ha


def _stop_slot() -> SlotPlan:
    return SlotPlan(ev_charging_kw=0.0, ev_charger_plans={"goe": 0.0})


@pytest.mark.asyncio
async def test_ev_unavailable_backs_off_logs_once_and_marks_unreachable(tmp_path):
    engine, ha = _ev_engine(tmp_path)
    now = datetime.now(TZ)
    await engine._control_ev_charger(_stop_slot(), now)
    assert ha.calls == []
    assert engine._ev_write_backoff["goe"].failures == 1
    assert engine._ev_charger_states["goe"].unreachable is True

    # Inside the backoff window: no attempt, no extra log record.
    await engine._control_ev_charger(_stop_slot(), now + timedelta(seconds=30))
    # After the window: attempted (skipped again), backoff grows, log deduplicated.
    await engine._control_ev_charger(_stop_slot(), now + timedelta(seconds=61))
    assert ha.calls == []
    assert engine._ev_write_backoff["goe"].failures == 2
    assert engine.history.log_execution.call_count == 1
    record = engine.history.log_execution.call_args.args[0]
    assert record.success == 0
    assert "unavailable" in record.error_message or "unavailable" in str(record.action_results)


@pytest.mark.asyncio
async def test_ev_write_resumes_and_resets_backoff(tmp_path):
    engine, ha = _ev_engine(tmp_path)
    engine._ev_charger_states["goe"] = EVChargerState(charging_active=True, current_setpoint_a=10)
    now = datetime.now(TZ)
    await engine._control_ev_charger(_stop_slot(), now)
    assert "goe" in engine._ev_write_backoff

    ha.states["select.goe_frc"] = "charge"
    await engine._control_ev_charger(_stop_slot(), now + timedelta(seconds=61))
    assert ha.calls == [("select", "select.goe_frc", "dont_charge")]
    assert "goe" not in engine._ev_write_backoff
    assert engine._ev_charger_states["goe"].unreachable is False


def _make_schedule(slot_start):
    return {
        "schedule": [
            {
                "start_time": slot_start.isoformat(),
                "end_time": (slot_start + timedelta(minutes=15)).isoformat(),
                "end_time_kepler": (slot_start + timedelta(minutes=15)).isoformat(),
                "battery_charge_kw": 0,
                "battery_discharge_kw": 0,
                "export_kwh": 0,
                "water_heating_kw": 0,
                "soc_target_percent": 50,
                "projected_soc_percent": 45,
            }
        ],
        "meta": {"generated_at": datetime.now(pytz.UTC).isoformat()},
    }


@pytest.mark.asyncio
async def test_unavailable_skips_do_not_feed_failure_streak(tmp_path):
    schedule = tmp_path / "schedule.json"
    db_path = str(tmp_path / "t.db")
    Base.metadata.create_all(create_engine(f"sqlite:///{db_path}"))
    schedule.write_text(json.dumps(_make_schedule(datetime.now(TZ) - timedelta(minutes=5))))
    config = ExecutorConfig(
        enabled=True,
        schedule_path=str(schedule),
        timezone="Europe/Stockholm",
        automation_toggle_entity="input_boolean.automation",
        inverter=InverterConfig(),
        water_heater=WaterHeaterConfig(),
        notifications=NotificationConfig(),
        controller=ControllerConfig(),
    )
    with patch("executor.engine.load_executor_config", return_value=config):
        with (
            patch("executor.engine.load_yaml", return_value={"input_sensors": {}}),
            patch.object(ExecutorEngine, "_get_db_path", return_value=db_path),
        ):
            engine = ExecutorEngine("config.yaml")
    mock_ha = MagicMock(spec=HAClient)
    mock_ha.get_state_value.side_effect = lambda entity_id: "on"
    engine.ha_client = mock_ha
    engine.dispatcher = ActionDispatcher(mock_ha, config, shadow_mode=False)
    engine.dispatcher.notify_error = AsyncMock()

    unavailable = ActionResult(
        action_type="work_mode",
        success=False,
        message="Entity select.inverter unavailable",
        error_details=ENTITY_UNAVAILABLE_ERROR,
    )
    real_failure = ActionResult(action_type="work_mode", success=False, message="HTTP 500")
    engine.dispatcher.execute = AsyncMock(return_value=[unavailable])
    for _ in range(ACTION_FAILURE_NOTIFY_STREAK + 3):
        await engine.run_once()
    engine.dispatcher.notify_error.assert_not_called()
    assert "work_mode" not in engine._action_fail_counts

    # An unavailable skip neither increments nor resets a real streak.
    engine.dispatcher.execute = AsyncMock(return_value=[real_failure])
    await engine.run_once()
    await engine.run_once()
    assert engine._action_fail_counts["work_mode"] == 2
    engine.dispatcher.execute = AsyncMock(return_value=[unavailable])
    await engine.run_once()
    assert engine._action_fail_counts["work_mode"] == 2
    engine.dispatcher.notify_error.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("raw", ["unavailable", "unknown"])
async def test_max_export_power_unavailable_makes_no_call_and_resumes(raw):
    entity = "number.inverter_export_surplus_power"
    dispatcher, ha = _dispatcher({entity: raw})
    dispatcher.config.inverter.grid_max_export_power = entity
    result = await dispatcher._set_max_export_power(5000)
    assert ha.calls == []
    assert (result.success, result.skipped) == (False, False)
    assert result.previous_value == raw
    assert result.error_details == ENTITY_UNAVAILABLE_ERROR
    assert result.entity_id == entity

    ha.states[entity] = "0"
    resumed = await dispatcher._set_max_export_power(5000)
    assert resumed.success
    assert [c[1] for c in ha.calls] == [entity]


@pytest.mark.asyncio
async def test_max_export_power_switch_unavailable_is_not_written():
    entity = "number.inverter_export_surplus_power"
    switch = "switch.export_limit"
    dispatcher, ha = _dispatcher({entity: "0", switch: "unavailable"})
    dispatcher.config.inverter.grid_max_export_power = entity
    dispatcher.config.inverter.grid_max_export_power_switch = switch
    result = await dispatcher._set_max_export_power(5000)
    assert result.success
    assert [c[1] for c in ha.calls] == [entity]

    ha.states[switch] = "off"
    await dispatcher._set_max_export_power(4000)
    assert (("switch", switch, True)) in ha.calls


@pytest.mark.asyncio
async def test_max_export_power_shadow_and_idempotent_checks_come_first():
    entity = "number.inverter_export_surplus_power"
    dispatcher, ha = _dispatcher({entity: "unavailable"})
    dispatcher.config.inverter.grid_max_export_power = entity
    dispatcher.shadow_mode = True
    result = await dispatcher._set_max_export_power(5000)
    assert result.skipped and result.success
    assert ha.calls == []


@pytest.mark.asyncio
async def test_balanced_entity_unavailable_makes_no_call_and_leaves_state():
    dispatcher, ha = _dispatcher({"switch.pump": "unavailable"})
    result = await dispatcher.set_balanced_entity("switch.pump", "off")
    assert ha.calls == []
    assert (result.success, result.skipped) == (False, False)
    assert result.previous_value == "unavailable"
    assert result.error_details == ENTITY_UNAVAILABLE_ERROR
    # Nothing was written, so the entity keeps its raw state (not marked switched).
    assert ha.states["switch.pump"] == "unavailable"

    # The balancer re-sends the desired value every tick; it lands once available.
    ha.states["switch.pump"] = "on"
    resumed = await dispatcher.set_balanced_entity("switch.pump", "off")
    assert resumed.success and not resumed.skipped
    assert ha.states["switch.pump"] == "off"


@pytest.mark.asyncio
async def test_balanced_entity_shadow_and_idempotent_before_unavailable():
    dispatcher, ha = _dispatcher({"switch.pump": "unknown"})
    dispatcher.shadow_mode = True
    shadow = await dispatcher.set_balanced_entity("switch.pump", "off")
    assert shadow.success and shadow.skipped
    assert ha.calls == []


@pytest.mark.asyncio
async def test_balanced_and_export_unavailable_results_carry_streak_exclusion_category():
    entity = "switch.pump"
    config = ExecutorConfig(
        inverter=InverterConfig(), controller=ControllerConfig(), water_heater=WaterHeaterConfig()
    )
    config.inverter.grid_max_export_power = "number.export"
    ha = FakeHA({entity: "unavailable", "number.export": "unavailable"})
    dispatcher = ActionDispatcher(ha, config, shadow_mode=False)
    results = [
        await dispatcher.set_balanced_entity(entity, "off"),
        await dispatcher._set_max_export_power(3000),
    ]
    # The engine's failure-streak counter skips exactly this error category.
    assert all(
        not r.success and not r.skipped and r.error_details == ENTITY_UNAVAILABLE_ERROR
        for r in results
    )


# --- EV charge start/stop notifications --------------------------------------------


def test_notification_defaults_and_loader():
    assert NotificationConfig().on_ev_charge_start is True
    assert NotificationConfig().on_ev_charge_stop is False


def test_loader_reads_keys_with_and_without(tmp_path):
    base = tmp_path / "c.yaml"
    base.write_text("executor:\n  notifications:\n    service: notify.x\n", encoding="utf-8")
    cfg = load_executor_config(str(base))
    assert (cfg.notifications.on_ev_charge_start, cfg.notifications.on_ev_charge_stop) == (
        True,
        False,
    )
    base.write_text(
        "executor:\n  notifications:\n    on_ev_charge_start: false\n    on_ev_charge_stop: true\n",
        encoding="utf-8",
    )
    cfg = load_executor_config(str(base))
    assert (cfg.notifications.on_ev_charge_start, cfg.notifications.on_ev_charge_stop) == (
        False,
        True,
    )


async def _switch(notifications, state, turn_on, shadow=False, fail=False):
    ha = FakeHA({"switch.goe": state})
    ha.fail_writes = fail
    config = ExecutorConfig(notifications=notifications)
    dispatcher = ActionDispatcher(ha, config, shadow_mode=shadow)
    with patch("executor.actions.asyncio.sleep", new_callable=AsyncMock):
        await dispatcher.set_ev_charger_switch("switch.goe", turn_on=turn_on, charging_kw=4.0)
    return ha.notifications


@pytest.mark.asyncio
async def test_start_notifies_by_default_stop_does_not():
    notif = NotificationConfig(service="notify.x")
    assert await _switch(notif, "off", True) == ["EV charging started (4.0 kW)"]
    assert await _switch(notif, "on", False) == []


@pytest.mark.asyncio
async def test_toggles_enable_and_disable_each_direction():
    assert await _switch(NotificationConfig(service="notify.x", on_ev_charge_stop=True), "on", False) == [
        "EV charging stopped"
    ]
    assert (
        await _switch(NotificationConfig(service="notify.x", on_ev_charge_start=False), "off", True)
        == []
    )


@pytest.mark.asyncio
async def test_skips_and_failures_do_not_notify():
    notif = NotificationConfig(service="notify.x", on_ev_charge_stop=True)
    assert await _switch(notif, "on", True) == []  # idempotent
    assert await _switch(notif, "on", False, shadow=True) == []
    assert await _switch(notif, "on", False, fail=True) == []
    assert await _switch(notif, "unavailable", False) == []


@pytest.mark.asyncio
async def test_notifications_get_exposes_ev_charge_keys(tmp_path, monkeypatch):
    from types import SimpleNamespace

    import yaml

    from backend.api.routers import executor as executor_router
    from executor.config import NotificationConfig

    cfg = NotificationConfig(on_ev_charge_start=False, on_ev_charge_stop=True)
    executor = SimpleNamespace(config=SimpleNamespace(notifications=cfg))
    monkeypatch.setattr(executor_router, "get_executor_instance", lambda: executor)
    live = await executor_router.get_notifications()
    assert live["on_ev_charge_start"] is False
    assert live["on_ev_charge_stop"] is True

    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(executor_router, "get_executor_instance", lambda: None)
    (tmp_path / "config.yaml").write_text(
        yaml.safe_dump({"executor": {"notifications": {}}}), encoding="utf-8"
    )
    fallback = await executor_router.get_notifications()
    assert fallback["on_ev_charge_start"] is True
    assert fallback["on_ev_charge_stop"] is False
