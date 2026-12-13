"""Water heater source isolation: battery never feeds a heater (water-heater-battery-isolation)."""

import logging
from datetime import datetime
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from backend.loads.service import LoadDisaggregator
from executor.config import (
    ControllerConfig,
    ExecutorConfig,
    InverterConfig,
    WaterHeaterDeviceConfig,
    WaterHeaterGlobalConfig,
)
from executor.controller import (
    EV_ISOLATION_REASON,
    EV_WATER_ISOLATION_REASON,
    HOLD_REASON,
    MIN_SOC_GUARD_REASON,
    WATER_ISOLATION_REASON,
    Controller,
    make_decision,
)
from executor.engine import ExecutorEngine
from executor.override import OverrideResult, OverrideType, SlotPlan, SystemState


@pytest.fixture
def controller():
    return Controller(ControllerConfig(), InverterConfig())


def _decide(controller, slot, soc=50.0):
    state = SystemState(current_soc_percent=soc, min_soc_percent=10.0)
    return make_decision(
        slot, state, None, controller.config, controller.inverter_config, None, None
    )


def _pv_charge_slot(**kwargs):
    return SlotPlan(
        charge_kw=3.0,
        grid_charge_kw=0.0,
        discharge_kw=0.0,
        export_kw=0.0,
        soc_target=80,
        **kwargs,
    )


class TestControllerWaterIsolation:
    def test_pv_charge_with_water_flag_idles_with_water_reason(self, controller):
        decision = _decide(controller, _pv_charge_slot(discharge_blocked_by_water=True))
        assert decision.mode_intent == "idle"
        assert WATER_ISOLATION_REASON in decision.reason

    def test_pv_charge_without_flag_is_self_consumption(self, controller):
        decision = _decide(controller, _pv_charge_slot())
        assert decision.mode_intent == "self_consumption"

    def test_hold_slot_with_water_flag_uses_water_reason(self, controller):
        slot = SlotPlan(discharge_kw=0.0, soc_target=60, discharge_blocked_by_water=True)
        decision = _decide(controller, slot, soc=65.0)
        assert decision.mode_intent == "idle"
        assert WATER_ISOLATION_REASON in decision.reason
        assert HOLD_REASON not in decision.reason

    def test_water_isolation_at_floor_keeps_soc_target(self, controller):
        slot = SlotPlan(discharge_kw=0.0, soc_target=30, discharge_blocked_by_water=True)
        decision = _decide(controller, slot, soc=30.0)
        assert decision.mode_intent == "idle"
        assert decision.soc_target == 30

    def test_grid_charge_below_target_is_kept(self, controller):
        slot = SlotPlan(
            charge_kw=3.0,
            grid_charge_kw=3.0,
            discharge_kw=0.0,
            soc_target=80,
            discharge_blocked_by_water=True,
        )
        assert _decide(controller, slot, soc=40.0).mode_intent == "charge"

    def test_composes_with_min_soc_guard(self, controller):
        state = SystemState(current_soc_percent=10.0, min_soc_percent=10.0)
        slot = _pv_charge_slot(discharge_blocked_by_water=True)
        decision = make_decision(
            slot, state, None, controller.config, controller.inverter_config, None, None
        )
        assert decision.mode_intent == "idle"
        assert WATER_ISOLATION_REASON in decision.reason
        assert MIN_SOC_GUARD_REASON not in decision.reason

    def test_ev_only_reason_unchanged(self, controller):
        decision = _decide(controller, _pv_charge_slot(discharge_blocked_by_ev=True))
        assert EV_ISOLATION_REASON in decision.reason
        assert WATER_ISOLATION_REASON not in decision.reason

    def test_combined_reason_names_both(self, controller):
        slot = _pv_charge_slot(discharge_blocked_by_ev=True, discharge_blocked_by_water=True)
        decision = _decide(controller, slot)
        assert decision.mode_intent == "idle"
        assert EV_WATER_ISOLATION_REASON in decision.reason

    def test_ev_planned_plus_water_flag_is_combined(self, controller):
        slot = _pv_charge_slot(ev_charging_kw=6.0, discharge_blocked_by_water=True)
        assert EV_WATER_ISOLATION_REASON in _decide(controller, slot).reason

    def test_manual_boost_override_unchanged(self, controller):
        state = SystemState(current_soc_percent=50.0, min_soc_percent=10.0)
        boost = OverrideResult(
            override_needed=True,
            override_type=OverrideType.FORCE_HEAT,
            priority=8.0,
            reason="Water Boost active",
            actions={"soc_target": 50, "water_temp": 65},
        )

        def run(slot):
            return make_decision(
                slot, state, boost, controller.config, controller.inverter_config, None, None
            )

        plain = run(SlotPlan(soc_target=50))
        flagged = run(SlotPlan(soc_target=50, discharge_blocked_by_water=True))
        assert plain.mode_intent == flagged.mode_intent == "idle"
        assert plain.soc_target == flagged.soc_target
        assert plain.discharge_value == flagged.discharge_value == 0.0
        assert plain.source == flagged.source == "override"


class _StopTick(Exception):
    """Raised by the make_decision spy to end the tick after capturing."""


class TestEngineWaterIsolation:
    @pytest.fixture
    def engine(self):
        with (
            patch("executor.engine.load_executor_config"),
            patch("executor.engine.load_yaml") as mock_yaml,
            patch("executor.engine.ExecutionHistory"),
            patch("executor.engine.LoadDisaggregator") as mock_disagg,
        ):
            mock_yaml.return_value = {
                "system": {"has_battery": True, "has_water_heater": True},
                "ev_chargers": [],
                "water_heaters": [],
            }
            eng = ExecutorEngine()
        eng.config = ExecutorConfig(
            water_heater=WaterHeaterGlobalConfig(temp_normal=60, temp_off=40),
            water_heater_devices=[
                WaterHeaterDeviceConfig(id="vvb", target_entity="switch.vvb", control_type="switch")
            ],
        )
        eng.ha_client = None
        eng._has_ev_charger = False
        eng._has_battery = True
        eng._load_disaggregator = mock_disagg.return_value
        eng._load_disaggregator.update_current_power = AsyncMock()
        eng._load_disaggregator.has_water_loads.return_value = True
        eng._load_disaggregator.get_total_water_power.return_value = 0.0
        eng._load_disaggregator.get_total_ev_power.return_value = 0.0
        eng._gather_system_state = AsyncMock(
            return_value=SystemState(current_soc_percent=65.0, min_soc_percent=10.0)
        )
        eng._maybe_request_ev_manual_replan = MagicMock()
        return eng

    async def _tick(self, engine, slot, water_kw=0.0, ev_kw=0.0):
        engine._load_current_slot = MagicMock(return_value=(slot, "slot"))
        engine._load_disaggregator.get_total_water_power.return_value = water_kw
        engine._load_disaggregator.get_total_ev_power.return_value = ev_kw
        captured: dict = {}

        def spy(passed_slot, *args, **kwargs):
            captured["slot"] = passed_slot
            captured["decision"] = make_decision(passed_slot, *args, **kwargs)
            raise _StopTick

        with patch("executor.engine.make_decision", side_effect=spy):
            await engine._tick()
        return captured["slot"], captured["decision"]

    @pytest.mark.parametrize(
        ("power", "blocked"),
        [(0.099, False), (0.100, False), (0.101, True), (2.0, True)],
    )
    @pytest.mark.asyncio
    async def test_detection_threshold(self, engine, power, blocked):
        slot, _ = await self._tick(
            engine, SlotPlan(discharge_kw=1.0, soc_target=50), water_kw=power
        )
        assert slot.discharge_blocked_by_water is blocked
        assert (slot.discharge_kw == 0.0) is blocked

    @pytest.mark.asyncio
    async def test_unplanned_heating_blocks_with_water_reason(self, engine):
        _, decision = await self._tick(
            engine, SlotPlan(discharge_kw=1.0, soc_target=50), water_kw=2.0
        )
        assert decision.mode_intent == "idle"
        assert WATER_ISOLATION_REASON in decision.reason

    @pytest.mark.parametrize(
        "slot",
        [
            SlotPlan(discharge_kw=1.0, water_heater_plans={"vvb": 3.0}),
            SlotPlan(discharge_kw=1.0, water_kw=3.0),
            SlotPlan(discharge_kw=1.0, water_heating_boost={"vvb": True}),
        ],
    )
    @pytest.mark.asyncio
    async def test_planned_heating_blocks_even_with_zero_actual(self, engine, slot):
        passed, _ = await self._tick(engine, slot, water_kw=0.0)
        assert passed.discharge_blocked_by_water is True
        assert passed.discharge_kw == 0.0

    @pytest.mark.asyncio
    async def test_planned_below_threshold_does_not_block(self, engine):
        slot = SlotPlan(discharge_kw=1.0, water_heater_plans={"vvb": 0.05}, water_kw=0.05)
        passed, _ = await self._tick(engine, slot)
        assert passed.discharge_blocked_by_water is False
        assert passed.discharge_kw == 1.0

    @pytest.mark.asyncio
    async def test_unavailable_power_does_not_block(self, engine):
        # An unreadable heater reads 0.0 (disaggregator), so nothing is detected.
        passed, _ = await self._tick(engine, SlotPlan(discharge_kw=1.0, soc_target=50))
        assert passed.discharge_blocked_by_water is False

    @pytest.mark.asyncio
    async def test_exception_does_not_block_and_logs_once(self, engine, caplog):
        caplog.set_level(logging.INFO)
        engine._load_disaggregator.update_current_power = AsyncMock(
            side_effect=RuntimeError("boom")
        )
        for _ in range(2):
            passed, _ = await self._tick(engine, SlotPlan(discharge_kw=1.0, soc_target=50))
            assert passed.discharge_blocked_by_water is False
            assert passed.discharge_kw == 1.0
        assert caplog.text.count("Water heater power monitoring failed") == 1
        # Planned heating still blocks while the read fails.
        passed, _ = await self._tick(
            engine, SlotPlan(discharge_kw=1.0, water_heater_plans={"vvb": 3.0})
        )
        assert passed.discharge_blocked_by_water is True

    @pytest.mark.asyncio
    async def test_no_battery_no_isolation_and_no_poll(self, engine):
        engine._has_battery = False
        passed, _ = await self._tick(
            engine, SlotPlan(discharge_kw=1.0, water_heater_plans={"vvb": 3.0}), water_kw=3.0
        )
        assert passed.discharge_blocked_by_water is False
        engine._load_disaggregator.update_current_power.assert_not_called()

    @pytest.mark.asyncio
    async def test_start_and_end_logged_once(self, engine, caplog):
        caplog.set_level(logging.INFO)
        for _ in range(3):
            await self._tick(engine, SlotPlan(discharge_kw=1.0), water_kw=2.0)
        await self._tick(engine, SlotPlan(discharge_kw=1.0), water_kw=0.0)
        await self._tick(engine, SlotPlan(discharge_kw=1.0), water_kw=0.0)
        assert caplog.text.count("Water heating detected") == 1
        assert caplog.text.count("Water heating ended") == 1

    @pytest.mark.asyncio
    async def test_ev_and_water_combined_then_ev_ends(self, engine):
        engine._has_ev_charger = True
        slot = SlotPlan(discharge_kw=2.0, soc_target=50)
        passed, decision = await self._tick(engine, slot, water_kw=2.0, ev_kw=7.0)
        assert passed.discharge_blocked_by_ev is True
        assert passed.discharge_blocked_by_water is True
        assert passed.discharge_kw == 0.0
        assert EV_WATER_ISOLATION_REASON in decision.reason

        passed, decision = await self._tick(engine, slot, water_kw=2.0, ev_kw=0.0)
        assert passed.discharge_blocked_by_ev is False
        assert passed.discharge_blocked_by_water is True
        assert WATER_ISOLATION_REASON in decision.reason
        assert EV_WATER_ISOLATION_REASON not in decision.reason

    @pytest.mark.asyncio
    async def test_ev_only_unchanged(self, engine):
        engine._has_ev_charger = True
        passed, decision = await self._tick(
            engine, SlotPlan(discharge_kw=2.0, soc_target=50), ev_kw=7.0
        )
        assert passed.discharge_blocked_by_water is False
        assert EV_ISOLATION_REASON in decision.reason

    @pytest.mark.asyncio
    async def test_only_discharge_and_flag_change(self, engine):
        original = SlotPlan(
            discharge_kw=2.0,
            charge_kw=0.5,
            load_kw=1.7,
            soc_target=44,
            soc_entry=40,
            slot_start=datetime(2026, 12, 1, 18, 0),
            water_heater_plans={"vvb": 3.0},
        )
        passed, _ = await self._tick(engine, original)
        expected = SlotPlan(
            **{**original.__dict__, "discharge_kw": 0.0, "discharge_blocked_by_water": True}
        )
        assert passed == expected


class TestTotalWaterPower:
    @staticmethod
    def _disagg():
        config = {
            "config_version": 2,
            "system": {"has_battery": True},
            "battery": {"capacity_kwh": 10.0},
            "ev_chargers": [],
            "water_heaters": [
                {"id": "wh1", "enabled": True, "sensor": "sensor.wh1", "power_kw": 3.0},
                {
                    "id": "wh2",
                    "enabled": True,
                    "sensor": "sensor.wh2",
                    "power_kw": 3.0,
                    "idle_power_threshold_kw": 0.5,
                },
                {"id": "nosensor", "enabled": True, "power_kw": 3.0},
            ],
            "input_sensors": {},
        }
        return LoadDisaggregator(config)

    @pytest.mark.asyncio
    async def test_sums_heaters_and_applies_idle_cutoff(self):
        disagg = self._disagg()
        assert disagg.has_water_loads()
        readings = {"sensor.wh1": 1.5, "sensor.wh2": 0.3}
        with patch(
            "backend.loads.service.get_ha_sensor_kw_normalized",
            new=AsyncMock(side_effect=lambda key, path_key=None: readings[key]),
        ):
            await disagg.update_current_power()
        # wh2 is below its 0.5 kW idle threshold, so it counts as zero.
        assert disagg.get_total_water_power() == pytest.approx(1.5)

    @pytest.mark.asyncio
    async def test_unhealthy_heater_counts_zero_and_logs_transitions(self, caplog):
        caplog.set_level(logging.INFO, logger="loads")
        disagg = self._disagg()
        values = {"sensor.wh1": None, "sensor.wh2": 2.0}
        with patch(
            "backend.loads.service.get_ha_sensor_kw_normalized",
            new=AsyncMock(side_effect=lambda key, path_key=None: values[key]),
        ):
            await disagg.update_current_power()
            await disagg.update_current_power()
            assert disagg.get_total_water_power() == pytest.approx(2.0)
            assert caplog.text.count("wh1 power sensor unavailable") == 1
            values["sensor.wh1"] = 1.0
            await disagg.update_current_power()
        assert disagg.get_total_water_power() == pytest.approx(3.0)
        assert caplog.text.count("wh1 power sensor restored") == 1

    def test_no_heaters_registered(self):
        disagg = LoadDisaggregator(
            {
                "config_version": 2,
                "system": {},
                "battery": {"capacity_kwh": 10.0},
                "ev_chargers": [],
                "water_heaters": [],
                "input_sensors": {},
            }
        )
        assert not disagg.has_water_loads()
        assert disagg.get_total_water_power() == 0.0
