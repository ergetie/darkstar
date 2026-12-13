"""
Override Logic

Real-time override detection and handling, ported from the n8n
Helios Executor "Override" code node.

Overrides take precedence over the scheduled plan when real-time
conditions require immediate action (e.g., low SoC protection).
"""

import logging
from dataclasses import dataclass, field
from datetime import datetime
from enum import Enum
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from .load_balancer import PointReading

logger = logging.getLogger(__name__)


class OverrideType(Enum):
    """Types of overrides that can be activated."""

    NONE = "none"
    SLOT_FAILURE_FALLBACK = "slot_failure_fallback"
    MANUAL_OVERRIDE = "manual_override"
    # User-initiated quick actions
    FORCE_CHARGE = "force_charge"
    FORCE_STOP = "force_stop"
    FORCE_HEAT = "force_heat"


@dataclass
class OverrideResult:
    """Result of override evaluation."""

    override_needed: bool = False
    override_type: OverrideType = OverrideType.NONE
    priority: float = 0.0
    reason: str = ""
    actions: dict[str, Any] | None = None

    def __post_init__(self):
        if self.actions is None:
            self.actions = {}


@dataclass
class SystemState:
    """Current system state for override evaluation.

    Note: min_soc_percent is a planning/optimization target, not a safety limit.
    The battery BMS has a hard safety limit below Darkstar's soft limit.
    """

    # SoC
    current_soc_percent: float = 50.0
    # False when the SoC sensor could not be read (current_soc_percent is then a placeholder).
    soc_available: bool = True
    min_soc_percent: float = 10.0

    # Power flows
    current_pv_kw: float = 0.0
    current_load_kw: float = 0.0
    current_export_kw: float = 0.0
    current_import_kw: float = 0.0
    # Battery charge power (kW, >= 0) from input_sensors.battery_power, after
    # battery_power_inverted (positive = discharge). None when unconfigured
    # or unreadable. battery-load-balancing D4
    current_battery_charge_kw: float | None = None

    # Inverter state
    current_work_mode: str = ""
    grid_charging_enabled: bool = False

    # Water heater
    has_water_heater: bool = True
    current_water_temp: float | None = None
    water_temp_target: float = 60.0

    # Price info
    current_import_price: float = 0.0
    current_export_price: float = 0.0

    # Slot info
    slot_exists: bool = True
    slot_valid: bool = True

    # Manual override toggle
    manual_override_active: bool = False

    # Per-phase grid current (A, magnitude), phase number -> amps. None when
    # load balancing sensors are unconfigured. universal-load-balancing
    grid_current_a: dict[int, float] | None = None
    grid_current_updated_at: dict[int, datetime] | None = None
    # Phases whose reading was negative after the phase_sign convention
    # (exporting) on any point; counted as 0 A in the readings.
    grid_export_phases: list[int] | None = None
    # Per protection point id: phase readings and times (grid_current_a /
    # grid_current_updated_at mirror the first point). None when unconfigured.
    point_readings: "dict[str, PointReading] | None" = None
    # Fresh measured grid voltage (V) per phase, from input_sensors.grid_voltage_l*.
    grid_voltage_v: dict[int, float] | None = None
    # Live power (W) of balanced shed loads with a readable power sensor
    # (custom_entity power_sensor), by load id.
    shed_load_power_w: dict[str, float] | None = None
    # Actual per-device on/off target of custom loads, heaters and binary EVs.
    # Unreadable targets stay absent, so first starts use the shared room gate.
    shed_load_on: dict[str, bool] | None = None


@dataclass
class SlotPlan:
    """The current slot's planned values."""

    charge_kw: float = 0.0
    discharge_kw: float = 0.0
    export_kw: float = 0.0
    load_kw: float = 0.0
    water_kw: float = 0.0
    ev_charging_kw: float = 0.0
    soc_target: int = 50
    soc_projected: int = 50
    ev_charger_plans: dict[str, float] = field(default_factory=lambda: {})
    water_heater_plans: dict[str, float] = field(default_factory=lambda: {})
    water_heating_boost: dict[str, bool] = field(default_factory=lambda: {})
    # Per-entry: str(excess_pv.priority[] rank) -> whether that custom entity sink should be on
    custom_entity_active: dict[str, bool] = field(default_factory=lambda: {})
    # Per-charger: charger_id -> surplus-eligible kW this slot (eligibility only, not a hard target)
    ev_surplus_kw: dict[str, float] = field(default_factory=lambda: {})
    # Per-charger: charger_id -> switch held on past target, no planned energy
    ev_keep_on: dict[str, bool] = field(default_factory=lambda: {})
    # Separate from total battery charging; None preserves legacy schedules that
    # do not identify the charging source. Explicit zero means solar-only.
    grid_charge_kw: float | None = None
    # Set by EV source isolation when it zeroed discharge_kw; such a slot is not a
    # planned hold.
    discharge_blocked_by_ev: bool = False
    # Same for water-heater source isolation (planned or detected heating).
    discharge_blocked_by_water: bool = False
    # Plan SoC at the start of the slot (previous slot's projection) and the slot
    # bounds, for the SoC-deviation check. None when unknown.
    soc_entry: int | None = None
    slot_start: datetime | None = None
    slot_end: datetime | None = None


class OverrideEvaluator:
    """
    Evaluates real-time conditions and determines if overrides are needed.

    Ported from n8n Helios Executor "Override" JavaScript node.

    NOTE: Emergency charge override was removed in REV E6.
    The battery BMS has a hard safety limit below Darkstar's soft planning limit.
    min_soc_percent is a planning/optimization target, not a safety floor.
    """

    def __init__(
        self,
        water_temp_boost: int = 70,
        water_temp_max: int = 85,
        water_temp_off: int = 40,
    ):
        self.water_temp_boost = water_temp_boost
        self.water_temp_max = water_temp_max
        self.water_temp_off = water_temp_off

    def evaluate(self, state: SystemState, slot: SlotPlan | None = None) -> OverrideResult:
        """
        Evaluate current state and slot plan for override conditions.

        Overrides are evaluated in priority order (highest first):
        1. Manual override (user explicitly took control) - Priority 10
        2. Slot failure fallback - Priority 8
        """
        # Priority 10: Manual override
        if state.manual_override_active:
            return OverrideResult(
                override_needed=True,
                override_type=OverrideType.MANUAL_OVERRIDE,
                priority=10.0,
                reason="Manual override is active - executor will not change settings",
                actions={},  # No actions, let user control
            )

        # Priority 8: Slot failure fallback
        # If no valid slot exists, preserve current battery state
        if not state.slot_exists or not state.slot_valid:
            actions: dict[str, Any] = {
                "grid_charging": False,
                "soc_target": round(state.current_soc_percent),  # Keep current SoC
            }
            if state.has_water_heater:
                actions["water_temp"] = self.water_temp_off
            return OverrideResult(
                override_needed=True,
                override_type=OverrideType.SLOT_FAILURE_FALLBACK,
                priority=8.0,
                reason="No valid slot plan found - preserving current battery state",
                actions=actions,
            )

        # No override needed
        return OverrideResult(
            override_needed=False,
            override_type=OverrideType.NONE,
            priority=0.0,
            reason="",
            actions={},
        )


def evaluate_overrides(
    state: SystemState,
    slot: SlotPlan | None = None,
    config: dict[str, Any] | None = None,
) -> OverrideResult:
    """
    Convenience function to evaluate overrides with default or custom config.

    Args:
        state: Current system state
        slot: Current slot plan (optional)
        config: Override configuration parameters (optional)

    Returns:
        OverrideResult with override decision
    """
    config = config or {}
    evaluator = OverrideEvaluator(
        water_temp_boost=config.get("water_temp_boost", 70),
        water_temp_max=config.get("water_temp_max", 85),
        water_temp_off=config.get("water_temp_off", 40),
    )
    return evaluator.evaluate(state, slot)
