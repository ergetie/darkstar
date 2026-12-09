"""universal-load-balancing 8.2: scripted end-to-end dry run through the real
ExecutorEngine (shadow-mode style, HA fully mocked).

Drives a realistic timeline — stove spike, sustained overload beyond the EV
floor (shed), recovery (restore after delay), and a stale sensor — asserting
the exact setpoints/commands the pipeline emits at each tick match the spec
scenarios. Wall-clock is faked so delay-based anti-flap logic (120s) doesn't
require the test to actually sleep.
"""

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
from executor.actions import ActionDispatcher, HAClient
from executor.config import (
    BalancedLoadConfig,
    BalancedLoadType,
    ControllerConfig,
    EVChargerDeviceConfig,
    ExecutorConfig,
    GiveWayOrderEntry,
    InverterConfig,
    NotificationConfig,
    WaterHeaterConfig,
    WaterHeaterDeviceConfig,
)
from executor.engine import EVChargerState, ExecutorEngine
from tests.executor.fake_relief import InstantRelief
from tests.executor.lb_config import lb_config

TZ = pytz.timezone("Europe/Stockholm")


@pytest.fixture
def temp_schedule():
    with tempfile.NamedTemporaryFile(mode="w", suffix=".json", delete=False, encoding="utf-8") as f:
        schedule_path = f.name
    yield schedule_path
    with contextlib.suppress(OSError):
        Path(schedule_path).unlink()


@pytest.fixture
def temp_db():
    with tempfile.NamedTemporaryFile(suffix=".db", delete=False) as f:
        db_path = f.name
    db_engine = create_engine(f"sqlite:///{db_path}")
    Base.metadata.create_all(db_engine)
    yield db_path
    with contextlib.suppress(OSError):
        Path(db_path).unlink()


class _FakeDateTime(datetime):
    """Lets the test advance executor._tick's wall-clock deterministically."""

    _current: datetime

    @classmethod
    def now(cls, tz=None):  # type: ignore[override]
        return cls._current.astimezone(tz) if tz else cls._current


def make_schedule(slots: list) -> dict:
    return {"schedule": slots, "meta": {"generated_at": datetime.now(pytz.UTC).isoformat()}}


def make_slot(start: datetime, ev_kw: float) -> dict:
    end = start + timedelta(minutes=15)
    return {
        "start_time": start.isoformat(),
        "end_time": end.isoformat(),
        "end_time_kepler": end.isoformat(),
        "battery_charge_kw": 0,
        "battery_discharge_kw": 0,
        "export_kwh": 0,
        "water_heating_kw": 2.0,
        "water_heaters": {"main_tank": {"heating_kw": 2.0}},
        "soc_target_percent": 50,
        "projected_soc_percent": 50,
        "ev_chargers": {"goe": ev_kw},
    }


@pytest.mark.asyncio
async def test_scripted_dry_run(temp_schedule, temp_db):
    charger = EVChargerDeviceConfig(
        id="goe",
        type="current",
        current_entity="number.goe_current",
        switch_entity="switch.goe_allow",
        min_current_a=6,
        max_current_a=16,
        phases=[1, 2, 3],
    )
    # 2 kW: the restore needs room for the heater's power (about 8.7 A).
    water_heater = WaterHeaterDeviceConfig(
        id="main_tank",
        name="Main Tank",
        target_entity="input_number.water_heater_target",
        power_kw=2.0,
    )
    load_balancing = lb_config(
        enabled=True,
        main_fuse_a=20,
        resume_delay_s=120,
        target_margin_percent=90,
        # Legacy momentary semantics (immediate pause, no averaging window)
        ramp_up_window_s=0,
        increase_step_a=1,
        sensor_stale_after_s=30,
        loads=[
            BalancedLoadConfig(
                device_type=BalancedLoadType.WATER_HEATER,
                device_id="main_tank",
                phases=[2],
            )
        ],
        # No give_way_order set: the engine self-heals it to the default
        # order (chargers first, then shed loads) — the migrated two-tier
        # equivalent this test proves unchanged behavior for.
    )
    config = ExecutorConfig(
        enabled=True,
        schedule_path=temp_schedule,
        timezone="Europe/Stockholm",
        inverter=InverterConfig(),
        water_heater=WaterHeaterConfig(),
        water_heater_devices=[water_heater],
        notifications=NotificationConfig(),
        controller=ControllerConfig(),
        ev_chargers=[charger],
        load_balancing=load_balancing,
        has_water_heater=True,
    )

    t0 = TZ.localize(datetime(2026, 6, 1, 12, 0, 0))
    _FakeDateTime._current = t0

    with (
        patch("executor.engine.load_executor_config", return_value=config),
        patch(
            "executor.engine.load_yaml",
            return_value={
                "input_sensors": {
                    "grid_current_l1": "sensor.grid_l1",
                    "grid_current_l2": "sensor.grid_l2",
                    "grid_current_l3": "sensor.grid_l3",
                },
                "system": {"has_water_heater": True},
            },
        ),
        patch.object(ExecutorEngine, "_get_db_path", return_value=temp_db),
    ):
        engine = ExecutorEngine("config.yaml")
        engine._load_balancer._relief_trigger = InstantRelief(config.load_balancing)

    engine._has_ev_charger = True
    engine._has_water_heater = True

    grid = {"1": 5.0, "2": 5.0, "3": 5.0}

    def phase_state(phase: str) -> dict:
        return {
            "state": str(grid[phase]),
            "attributes": {"unit_of_measurement": "A"},
            "last_updated": _FakeDateTime._current.isoformat(),
        }

    stale_phase: str | None = None

    async def fake_get_state(entity_id):
        mapping = {"sensor.grid_l1": "1", "sensor.grid_l2": "2", "sensor.grid_l3": "3"}
        phase = mapping.get(entity_id)
        if phase is None:
            return None
        if phase == stale_phase:
            # Freeze this sensor's last_updated far in the past
            return {
                "state": str(grid[phase]),
                "attributes": {"unit_of_measurement": "A"},
                "last_updated": (t0 - timedelta(hours=1)).isoformat(),
            }
        return phase_state(phase)

    async def fake_get_state_value(entity_id):
        if "water_heater_target" in entity_id:
            return "60"
        if entity_id == "number.goe_current":
            # Never coincidentally match a commanded target, so idempotent-skip
            # logic never masks a real write in this test.
            return "99"
        return "0"

    mock_ha = MagicMock(spec=HAClient)

    async def get_state_with_writables(entity_id):
        # Writable number entities report their value (and no range limits).
        if entity_id.startswith(("number.", "input_number.")):
            return {"state": await fake_get_state_value(entity_id), "attributes": {}}
        return await fake_get_state(entity_id)

    mock_ha.get_state = AsyncMock(side_effect=get_state_with_writables)
    mock_ha.get_state_value = AsyncMock(side_effect=fake_get_state_value)
    mock_ha.set_number = AsyncMock(return_value=True)
    mock_ha.set_input_number = AsyncMock(return_value=True)
    mock_ha.set_switch = AsyncMock(return_value=True)
    mock_ha.set_select_option = AsyncMock(return_value=True)
    engine.ha_client = mock_ha
    engine.dispatcher = ActionDispatcher(mock_ha, config, shadow_mode=False)

    slot_start = t0 - timedelta(minutes=5)
    with Path(temp_schedule).open("w", encoding="utf-8") as f:
        json.dump(make_schedule([make_slot(slot_start, 11.0)]), f)

    def goe_calls() -> list[float]:
        return [
            c.args[1]
            for c in mock_ha.set_number.call_args_list
            if c.args[0] == "number.goe_current"
        ]

    def water_heater_writes() -> list[float]:
        return [
            c.args[1]
            for c in mock_ha.set_number.call_args_list
            if c.args[0] == "input_number.water_heater_target"
        ]

    def goe_switch_off_calls() -> int:
        return sum(
            1
            for c in mock_ha.set_switch.call_args_list
            if c.args[0] == "switch.goe_allow" and c.args[1] is False
        )

    with patch("executor.engine.datetime", _FakeDateTime):
        # --- Stage 1: mid-session at 16A, stove spike hits (headroom -6) ---
        engine._ev_charger_states["goe"] = EVChargerState(
            charging_active=True, current_setpoint_a=16
        )
        grid["1"] = 26.0
        await engine.run_once()

        assert goe_calls(), "expected an EV setpoint write on the spike tick"
        assert goe_calls()[-1] <= 10.0
        assert engine._last_balancer_status.state == "throttling"
        written = engine.get_balancer_trace()[-1]["written"]
        assert written["charger:goe"] == engine._ev_charger_states["goe"].current_setpoint_a
        assert "shed:main_tank" in written

        # --- Stage 2: sustained overload beyond the EV floor -> pause + shed ---
        _FakeDateTime._current = t0 + timedelta(seconds=15)
        grid["2"] = 40.0  # water heater's phase, deeply over fuse
        mock_ha.set_number.reset_mock()
        mock_ha.set_number.reset_mock()
        mock_ha.set_switch.reset_mock()
        await engine.run_once()

        assert engine._last_balancer_status.state in ("paused", "shedding")
        assert goe_calls() == []  # pause never writes amps (no 0 A)
        assert goe_switch_off_calls() == 1  # commanded stop via the switch
        assert not any(o.shed for o in engine._last_balancer_status.shed_outputs)
        # The next fresh sample can shed once the EV response wait expires.

        # A couple more overloaded ticks confirm the shed holds (EV is fully
        # paused here too, so the summary state reports "paused" — shedding
        # is still active underneath, per shed_outputs)
        for i in range(2):
            _FakeDateTime._current = t0 + timedelta(seconds=30 + i * 5)
            mock_ha.set_number.reset_mock()
            await engine.run_once()
            assert engine._last_balancer_status.state in ("paused", "shedding")
            assert any(o.shed for o in engine._last_balancer_status.shed_outputs)

        # --- Stage 3: recovery — grid healthy again, wait out resume_delay_s ---
        grid["1"] = 5.0
        grid["2"] = 5.0
        _FakeDateTime._current = t0 + timedelta(seconds=45)
        mock_ha.set_number.reset_mock()
        mock_ha.set_number.reset_mock()
        await engine.run_once()
        # Too soon: still shed/paused
        assert engine._last_balancer_status.state in ("paused", "shedding")

        # Past resume_delay_s and the heater's default 300 s minimum off time.
        _FakeDateTime._current = t0 + timedelta(seconds=30 + 305)
        mock_ha.set_number.reset_mock()
        mock_ha.set_number.reset_mock()
        await engine.run_once()
        # The charger (above the heater in the order) now waits for the restored
        # heater's draw to be measured before it takes room again.
        assert engine._last_balancer_status.state != "shedding"
        # Water heater restored — the balancer no longer reports it as shed
        # (its temperature happens to still be temp_off here too, since this
        # test's slot has no real water-heating demand configured)
        assert not any(o.shed for o in engine._last_balancer_status.shed_outputs)

        # --- Stage 4: stale sensor two-stage fail-safe ---
        engine._ev_charger_states["goe"] = EVChargerState(
            charging_active=True, current_setpoint_a=16
        )
        stale_phase = "1"
        t_stale_start = _FakeDateTime._current
        mock_ha.set_number.reset_mock()
        await engine.run_once()

        assert engine._last_balancer_status.state == "stale_fallback"
        assert goe_calls()[-1] == 6.0  # forced to the floor immediately

        _FakeDateTime._current = t_stale_start + timedelta(seconds=125)
        mock_ha.set_number.reset_mock()
        mock_ha.set_switch.reset_mock()
        await engine.run_once()

        assert engine._last_balancer_status.state == "paused"
        assert goe_calls() == []
        assert goe_switch_off_calls() == 1  # stale beyond resume_delay_s -> stopped


@pytest.mark.asyncio
async def test_power_sensor_phase_end_to_end(temp_schedule, temp_db):
    """load-balancing-power-sensors 8.6: a phase configured with a power
    sensor (+ voltage entity) converts to current via I = P / V and drives
    the same throttle/stale-fail-safe behavior as a native current sensor —
    including the rule that a stale *voltage* entity must trigger the
    fail-safe rather than silently falling back to the nominal voltage.
    """
    charger = EVChargerDeviceConfig(
        id="goe",
        type="current",
        current_entity="number.goe_current",
        switch_entity="switch.goe_allow",
        min_current_a=6,
        max_current_a=16,
        phases=[1, 2, 3],
    )
    load_balancing = lb_config(
        enabled=True,
        main_fuse_a=20,
        resume_delay_s=120,
        target_margin_percent=90,
        # Legacy momentary semantics (immediate pause, no averaging window)
        ramp_up_window_s=0,
        increase_step_a=1,
        sensor_stale_after_s=30,
        nominal_voltage_v=220,
        loads=[],
        sensors=("sensor.grid_l1_power", "sensor.grid_l2", "sensor.grid_l3"),
    )
    config = ExecutorConfig(
        enabled=True,
        schedule_path=temp_schedule,
        timezone="Europe/Stockholm",
        inverter=InverterConfig(),
        water_heater=WaterHeaterConfig(),
        notifications=NotificationConfig(),
        controller=ControllerConfig(),
        ev_chargers=[charger],
        load_balancing=load_balancing,
    )

    t0 = TZ.localize(datetime(2026, 6, 1, 12, 0, 0))
    _FakeDateTime._current = t0

    with (
        patch("executor.engine.load_executor_config", return_value=config),
        patch(
            "executor.engine.load_yaml",
            return_value={
                "input_sensors": {
                    "grid_current_l1": "sensor.grid_l1_power",
                    "grid_voltage_l1": "sensor.grid_l1_voltage",
                    "grid_current_l2": "sensor.grid_l2",
                    "grid_current_l3": "sensor.grid_l3",
                },
                "system": {},
            },
        ),
        patch.object(ExecutorEngine, "_get_db_path", return_value=temp_db),
    ):
        engine = ExecutorEngine("config.yaml")
        engine._load_balancer._relief_trigger = InstantRelief(config.load_balancing)

    engine._has_ev_charger = True

    # 5980W / 230V = 26A -> same overload as the native-current-sensor stove
    # spike scenario above (headroom 20-26 = -6).
    l1_power = {"value": 5980.0, "updated_at": t0}
    l1_voltage = {"value": 230.0, "updated_at": t0}

    async def fake_get_state(entity_id):
        if entity_id == "sensor.grid_l1_power":
            return {
                "state": str(l1_power["value"]),
                "attributes": {"unit_of_measurement": "W", "device_class": "power"},
                "last_updated": l1_power["updated_at"].isoformat(),
            }
        if entity_id == "sensor.grid_l1_voltage":
            return {
                "state": str(l1_voltage["value"]),
                "attributes": {"unit_of_measurement": "V", "device_class": "voltage"},
                "last_updated": l1_voltage["updated_at"].isoformat(),
            }
        if entity_id in ("sensor.grid_l2", "sensor.grid_l3"):
            return {
                "state": "5.0",
                "attributes": {"unit_of_measurement": "A"},
                "last_updated": _FakeDateTime._current.isoformat(),
            }
        return None

    async def fake_get_state_value(entity_id):
        if entity_id == "number.goe_current":
            return "99"
        return "0"

    mock_ha = MagicMock(spec=HAClient)

    async def get_state_with_writables(entity_id):
        # Writable number entities report their value (and no range limits).
        if entity_id.startswith(("number.", "input_number.")):
            return {"state": await fake_get_state_value(entity_id), "attributes": {}}
        return await fake_get_state(entity_id)

    mock_ha.get_state = AsyncMock(side_effect=get_state_with_writables)
    mock_ha.get_state_value = AsyncMock(side_effect=fake_get_state_value)
    mock_ha.set_number = AsyncMock(return_value=True)
    mock_ha.set_switch = AsyncMock(return_value=True)
    mock_ha.set_select_option = AsyncMock(return_value=True)
    mock_ha.set_input_number = AsyncMock(return_value=True)
    engine.ha_client = mock_ha
    engine.dispatcher = ActionDispatcher(mock_ha, config, shadow_mode=False)

    slot_start = t0 - timedelta(minutes=5)
    with Path(temp_schedule).open("w", encoding="utf-8") as f:
        json.dump(make_schedule([make_slot(slot_start, 11.0)]), f)

    def goe_calls() -> list[float]:
        return [
            c.args[1]
            for c in mock_ha.set_number.call_args_list
            if c.args[0] == "number.goe_current"
        ]

    with patch("executor.engine.datetime", _FakeDateTime):
        # --- Stage 1: power+voltage sensor resolves to the same 26A overload ---
        engine._ev_charger_states["goe"] = EVChargerState(
            charging_active=True, current_setpoint_a=16
        )
        await engine.run_once()

        assert engine._last_balancer_status.phase_current_a[1] == pytest.approx(26.0, abs=0.01)
        assert goe_calls(), "expected an EV setpoint write on the power-sensor-derived overload"
        assert goe_calls()[-1] <= 10.0
        assert engine._last_balancer_status.state == "throttling"
        written = engine.get_balancer_trace()[-1]["written"]
        assert written["charger:goe"] == engine._ev_charger_states["goe"].current_setpoint_a

        # --- Stage 2: voltage entity goes stale, power reading stays fresh ---
        # Must trigger the stale fail-safe, NOT silently substitute
        # nominal_voltage_v in place of the stale voltage entity.
        mock_ha.set_number.reset_mock()
        _FakeDateTime._current = t0 + timedelta(seconds=40)  # > sensor_stale_after_s=30
        l1_power["updated_at"] = _FakeDateTime._current  # power itself is fresh
        # l1_voltage["updated_at"] intentionally left at t0 (now 40s old)
        await engine.run_once()

        assert engine._last_balancer_status.state == "stale_fallback"
        assert goe_calls()[-1] == 6.0  # forced to floor, not a plausible nominal-voltage guess


@pytest.mark.asyncio
async def test_shed_ordered_above_charger_end_to_end(temp_schedule, temp_db):
    """load-balancing-completion 3.5: a shed entry ordered above the charger
    gives way first — the water heater is switched off while the charger's
    setpoint is held, and the charger only slows if the deficit persists
    after the shed is exhausted.
    """
    charger = EVChargerDeviceConfig(
        id="goe",
        type="current",
        current_entity="number.goe_current",
        switch_entity="switch.goe_allow",
        min_current_a=6,
        max_current_a=16,
        phases=[1, 2, 3],
    )
    water_heater = WaterHeaterDeviceConfig(
        id="main_tank", name="Main Tank", target_entity="input_number.water_heater_target"
    )
    load_balancing = lb_config(
        enabled=True,
        main_fuse_a=20,
        resume_delay_s=120,
        target_margin_percent=90,
        # Legacy momentary semantics (immediate pause, no averaging window)
        ramp_up_window_s=0,
        increase_step_a=1,
        sensor_stale_after_s=30,
        loads=[
            BalancedLoadConfig(
                device_type=BalancedLoadType.WATER_HEATER,
                device_id="main_tank",
                phases=[2],
            )
        ],
        give_way_order=[
            GiveWayOrderEntry(kind="shed", id="main_tank"),
            GiveWayOrderEntry(kind="charger", id="goe"),
        ],
    )
    config = ExecutorConfig(
        enabled=True,
        schedule_path=temp_schedule,
        timezone="Europe/Stockholm",
        inverter=InverterConfig(),
        water_heater=WaterHeaterConfig(),
        water_heater_devices=[water_heater],
        notifications=NotificationConfig(),
        controller=ControllerConfig(),
        ev_chargers=[charger],
        load_balancing=load_balancing,
        has_water_heater=True,
    )

    t0 = TZ.localize(datetime(2026, 6, 1, 12, 0, 0))
    _FakeDateTime._current = t0

    with (
        patch("executor.engine.load_executor_config", return_value=config),
        patch(
            "executor.engine.load_yaml",
            return_value={
                "input_sensors": {
                    "grid_current_l1": "sensor.grid_l1",
                    "grid_current_l2": "sensor.grid_l2",
                    "grid_current_l3": "sensor.grid_l3",
                },
                "system": {"has_water_heater": True},
            },
        ),
        patch.object(ExecutorEngine, "_get_db_path", return_value=temp_db),
    ):
        engine = ExecutorEngine("config.yaml")
        engine._load_balancer._relief_trigger = InstantRelief(config.load_balancing)

    engine._has_ev_charger = True
    engine._has_water_heater = True

    # L2 headroom = -4 on WH's phase, below the 25 A severe line (125 % of
    # 20 A) — above it the charger would pause instead of holding (D16).
    grid = {"1": 5.0, "2": 24.0, "3": 5.0}

    async def fake_get_state(entity_id):
        mapping = {"sensor.grid_l1": "1", "sensor.grid_l2": "2", "sensor.grid_l3": "3"}
        phase = mapping.get(entity_id)
        if phase is None:
            return None
        return {
            "state": str(grid[phase]),
            "attributes": {"unit_of_measurement": "A"},
            "last_updated": _FakeDateTime._current.isoformat(),
        }

    async def fake_get_state_value(entity_id):
        if "water_heater_target" in entity_id:
            return "60"
        if entity_id == "number.goe_current":
            return "99"
        return "0"

    mock_ha = MagicMock(spec=HAClient)

    async def get_state_with_writables(entity_id):
        # Writable number entities report their value (and no range limits).
        if entity_id.startswith(("number.", "input_number.")):
            return {"state": await fake_get_state_value(entity_id), "attributes": {}}
        return await fake_get_state(entity_id)

    mock_ha.get_state = AsyncMock(side_effect=get_state_with_writables)
    mock_ha.get_state_value = AsyncMock(side_effect=fake_get_state_value)
    mock_ha.set_number = AsyncMock(return_value=True)
    mock_ha.set_input_number = AsyncMock(return_value=True)
    mock_ha.set_switch = AsyncMock(return_value=True)
    mock_ha.set_select_option = AsyncMock(return_value=True)
    engine.ha_client = mock_ha
    engine.dispatcher = ActionDispatcher(mock_ha, config, shadow_mode=False)

    slot_start = t0 - timedelta(minutes=5)
    with Path(temp_schedule).open("w", encoding="utf-8") as f:
        json.dump(make_schedule([make_slot(slot_start, 11.0)]), f)

    def goe_calls() -> list[float]:
        return [
            c.args[1]
            for c in mock_ha.set_number.call_args_list
            if c.args[0] == "number.goe_current"
        ]

    def water_heater_writes() -> list[float]:
        return [
            c.args[1]
            for c in mock_ha.set_number.call_args_list
            if c.args[0] == "input_number.water_heater_target"
        ]

    with patch("executor.engine.datetime", _FakeDateTime):
        # --- Tick 1: L2 overloaded, WH listed above the charger -> WH sheds,
        # charger holds its 16A setpoint (never slowed, never stopped) ---
        engine._ev_charger_states["goe"] = EVChargerState(
            charging_active=True, current_setpoint_a=16
        )
        await engine.run_once()

        assert water_heater_writes() == [40.0]  # temp_off: WH shed first
        status = engine._last_balancer_status
        assert any(o.shed for o in status.shed_outputs)
        ev_out = status.ev_outputs[0]
        # Held at the planned level (11kW/3ph -> 16A (ceil)), not reduced below it
        assert ev_out.target_a == 16
        assert 0.0 not in goe_calls()  # never commanded to stop

        # --- Tick 2: shed relieved L2 -> charger still untouched at 16A ---
        grid["2"] = 10.0
        _FakeDateTime._current = t0 + timedelta(seconds=5)
        mock_ha.set_number.reset_mock()
        await engine.run_once()

        status = engine._last_balancer_status
        assert any(o.shed for o in status.shed_outputs)  # WH stays shed (anti-flap)
        assert status.ev_outputs[0].target_a == 16
        assert 0.0 not in goe_calls()
