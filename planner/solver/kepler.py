"""
Kepler MILP Solver

Mixed-Integer Linear Programming solver for optimal battery scheduling.
Migrated from backend/kepler/solver.py during Rev K13 modularization.
"""

import logging
from collections import defaultdict
from dataclasses import dataclass, replace
from datetime import timedelta
from pathlib import Path
from typing import Any, cast

import pulp  # type: ignore[import,no-redef]
import pytz

from backend.core.water_heating import water_quota_window
from planner.errors import PlannerError, PlannerErrorCode

from .types import (
    MIN_FIRST_SLOT_H,
    EVChargerInput,
    KeplerConfig,
    KeplerInput,
    KeplerResult,
    KeplerResultSlot,
    WaterHeaterInput,
)

logger = logging.getLogger("darkstar.kepler")

# LP dump written when the solver does not reach an optimal solution. Anchored to the
# project's data dir, never the working directory. A module constant so tests can redirect it.
DEBUG_LP_PATH = Path(__file__).resolve().parents[2] / "data" / "kepler_debug.lp"

# A solve that ends within this margin of the time limit is treated as limit-hit.
TIME_LIMIT_HIT_MARGIN_S = 0.5


def is_time_limit_hit(solve_duration_s: float, time_limit_s: float) -> bool:
    """True when a solve ran into the configured solver time limit."""
    return solve_duration_s >= time_limit_s - TIME_LIMIT_HIT_MARGIN_S


EV_SHORTFALL_PENALTY_DEFAULT = 50.0  # SEK/kWh — soft target-by-time penalty

# Below-minimum recovery window (min-soc-floor-tracking D4/D5): an initial SoC at
# most MIN_SOC_RECOVERY_MAX_DEFICIT_PERCENT points below min_soc becomes the lower
# bound for states earlier than start + MIN_SOC_RECOVERY_HOURS, so the solver
# refills the deficit at the cheapest time. Deeper deficits refill immediately.
MIN_SOC_RECOVERY_HOURS = 6.0
MIN_SOC_RECOVERY_MAX_DEFICIT_PERCENT = 5.0
# Absorbs float rounding in the kWh / hour comparisons of the recovery window.
_RECOVERY_EPS = 1e-6


def min_soc_floor_kwh(
    slot_hours: list[float],
    initial_soc_kwh: float,
    min_soc_kwh: float,
    capacity_kwh: float,
    *,
    recovery_enabled: bool,
) -> list[float]:
    """Per-state SoC lower bound for states 0..T (min-soc-floor-tracking D4/D6).

    The window is anchored at the start of the first slot on every solve
    (stateless). The terminal state always uses ``min_soc_kwh``.
    """
    T = len(slot_hours)
    max_deficit_kwh = capacity_kwh * MIN_SOC_RECOVERY_MAX_DEFICIT_PERCENT / 100.0
    recovery = (
        recovery_enabled
        and initial_soc_kwh < min_soc_kwh
        and initial_soc_kwh >= min_soc_kwh - max_deficit_kwh - _RECOVERY_EPS
    )
    if not recovery:
        return [min_soc_kwh] * (T + 1)

    floors: list[float] = []
    elapsed_h = 0.0
    for k in range(T + 1):
        in_window = k < T and elapsed_h < MIN_SOC_RECOVERY_HOURS - _RECOVERY_EPS
        floors.append(initial_soc_kwh if in_window else min_soc_kwh)
        if k < T:
            elapsed_h += slot_hours[k]
    return floors


@dataclass(frozen=True)
class WaterFlowPlan:
    """Per-heater structure of the water flow graph (mirrors the water rules exactly)."""

    spacing_slots: int  # S: off slots required before a block start (0 = rule off)
    gap_active: bool  # cumulative gap-comfort penalty applies
    cap_slots: int  # block cap in slots
    flow_overshoot: bool  # block overshoot priced by an over-cap state
    window_overshoot: bool  # block overshoot priced by sliding-window rows
    start_penalty: float

    @property
    def needs_flow(self) -> bool:
        return (
            self.spacing_slots > 0
            or self.start_penalty > 0
            or self.gap_active
            or self.flow_overshoot
        )


def plan_water_flow(
    heater: WaterHeaterInput, config: KeplerConfig, avg_slot_hours: float
) -> WaterFlowPlan:
    """Decide which water rules a heater models in the flow graph.

    Per-window overshoot equals per-slot overshoot (L - cap)+ per block only when no
    window of cap+1 slots can hold two blocks, i.e. spacing >= cap. Otherwise the
    heater keeps the sliding-window overshoot rows.
    """
    spacing = (
        max(1, int(heater.min_spacing_hours / avg_slot_hours))
        if heater.min_spacing_hours > 0
        else 0
    )
    gap_active = (
        config.water_heating_max_gap_hours > 0
        and heater.max_hours_between_heating > 0
        and config.water_gap_penalty_sek > 0
    )
    cap = max(1, int(config.max_block_hours / avg_slot_hours))
    priced = config.water_block_penalty_sek > 0
    flow_overshoot = priced and spacing >= cap
    return WaterFlowPlan(
        spacing_slots=spacing,
        gap_active=gap_active,
        cap_slots=cap,
        flow_overshoot=flow_overshoot,
        window_overshoot=priced and not flow_overshoot,
        start_penalty=config.water_block_start_penalty_sek,
    )


def add_water_source_isolation(
    prob: Any,
    discharge_t: Any,
    water_heat: dict[str, dict[int, Any]],
    water_boost: dict[str, dict[int, Any]],
    t: int,
    max_discharge_kwh: float,
    water_plus_ev_kwh: Any | None,
    grid_and_pv_kwh: Any,
) -> None:
    """Block battery discharge in any slot where a heater heats (normal or boost).

    Reuses the per-heater binaries, so the per-heater form implies "any heater
    heats". ``water_plus_ev_kwh`` (None without EV chargers) is the combined water
    and EV energy of the slot, limited to grid import plus PV like the EV alone.
    """
    for heater_id, heat in water_heat.items():
        prob += discharge_t <= (1 - heat[t]) * max_discharge_kwh
        if heater_id in water_boost:
            prob += discharge_t <= (1 - water_boost[heater_id][t]) * max_discharge_kwh
    if water_heat and water_plus_ev_kwh is not None:
        prob += water_plus_ev_kwh <= grid_and_pv_kwh


def build_water_flow(
    prob: Any,
    name: str,
    heat: dict[int, Any],
    slot_hours: list[float],
    flow_plan: WaterFlowPlan,
    gap_penalty: float,
    max_gap_hours: float,
    block_penalty: float,
) -> tuple[list[tuple[Any, float]], dict[int, list[Any]]]:
    """Add the state-expanded arc-flow DAG of one heater to ``prob``.

    A unit of flow traverses the slots; ``heat[t]`` (binary) equals the flow entering
    any on-state at slot t and arc flows are continuous in [0, 1]. States:
    N(t) never heated (off since plan start), F(t, k) k off slots since the last heat
    (uncapped while the gap rule is active because its cost is cumulative, otherwise
    saturating at max(spacing, 1)), O(t, l) on with block length l (l = cap + 1 is an
    absorbing over-cap state when overshoot is priced by flow, otherwise a single
    on-state). An off-to-on arc is allowed from N or from F(k >= spacing).

    Returns the (flow variable, cost) terms of the arcs with a positive cost and the
    flow variables entering the off-to-on arcs per slot (block starts).
    """
    spacing = flow_plan.spacing_slots
    gap_active = flow_plan.gap_active
    cap = flow_plan.cap_slots
    flow_overshoot = flow_plan.flow_overshoot
    start_penalty = flow_plan.start_penalty
    T = len(slot_hours)
    on_levels = cap + 1 if flow_overshoot else 1
    max_off = T if gap_active else max(spacing, 1)
    cum_hours = [0.0]
    for hours in slot_hours:
        cum_hours.append(cum_hours[-1] + hours)

    def gap_cost(off_hours: float) -> float:
        return gap_penalty * max(0.0, off_hours - max_gap_hours) if gap_active else 0.0

    # Node ids: ("S",) source, ("N", t), ("F", t, k), ("O", t, l); value = arc cost.
    arcs: dict[tuple[tuple[Any, ...], tuple[Any, ...]], float] = {}
    starts: set[tuple[tuple[Any, ...], tuple[Any, ...]]] = set()

    def add(src: tuple[Any, ...], dst: tuple[Any, ...], cost: float, *, start: bool = False):
        arcs[(src, dst)] = cost
        if start:
            starts.add((src, dst))

    add(("S",), ("N", 0), gap_cost(cum_hours[1]))
    add(("S",), ("O", 0, 1), start_penalty, start=True)
    for t in range(1, T):
        add(("N", t - 1), ("N", t), gap_cost(cum_hours[t + 1]))
        add(("N", t - 1), ("O", t, 1), start_penalty, start=True)
        for k in range(1, min(t - 1, max_off) + 1):
            src = ("F", t - 1, k)
            if gap_active:
                off = k + 1
                add(src, ("F", t, off), gap_cost(cum_hours[t + 1] - cum_hours[t + 1 - off]))
            else:
                add(src, ("F", t, min(k + 1, max_off)), 0.0)
            if k >= spacing:
                add(src, ("O", t, 1), start_penalty, start=True)
        for level in range(1, min(on_levels, t) + 1):
            nxt = min(level + 1, on_levels)
            over_cost = block_penalty if flow_overshoot and nxt == cap + 1 else 0.0
            add(("O", t - 1, level), ("O", t, nxt), over_cost)
            add(("O", t - 1, level), ("F", t, 1), gap_cost(slot_hours[t]))

    flow_vars: dict[tuple[tuple[Any, ...], tuple[Any, ...]], Any] = {}
    incoming: dict[tuple[Any, ...], list[Any]] = {}
    outgoing: dict[tuple[Any, ...], list[Any]] = {}
    for i, arc in enumerate(arcs):
        var = pulp.LpVariable(f"flow_{name}_{i}", lowBound=0.0, upBound=1.0)
        flow_vars[arc] = var
        outgoing.setdefault(arc[0], []).append(var)
        incoming.setdefault(arc[1], []).append(var)

    prob += pulp.lpSum(outgoing[("S",)]) == 1
    heat_inflow: dict[int, list[Any]] = {t: [] for t in range(T)}
    for node, ins in incoming.items():
        if node[0] == "O":
            heat_inflow[node[1]].extend(ins)
        if node[1] != T - 1:
            prob += pulp.lpSum(ins) == pulp.lpSum(outgoing.get(node, []))
    for t in range(T):
        prob += heat[t] == pulp.lpSum(heat_inflow[t])

    start_flows: dict[int, list[Any]] = {t: [] for t in range(T)}
    for arc in starts:
        start_flows[arc[1][1]].append(flow_vars[arc])
    cost_terms = [(flow_vars[arc], cost) for arc, cost in arcs.items() if cost > 0]
    return cost_terms, start_flows


class KeplerSolver:
    def solve(self, input_data: KeplerInput, config: KeplerConfig) -> KeplerResult:
        """Solve the energy scheduling problem using MILP.

        Args:
            input_data: Input data containing slots, initial SoC, etc.
            config: Solver configuration parameters

        Returns:
            KeplerResult with optimized schedule slots and cost information
        """
        """
        Solve the energy scheduling problem using MILP.
        """
        slots = input_data.slots
        T = len(slots)
        benchmark = input_data.benchmark
        relaxation = benchmark.relaxation if benchmark is not None else None
        if benchmark is not None:
            # Battery only, priced on recorded flows: no devices, no policy terms.
            config = replace(
                config,
                water_heaters=[],
                ev_chargers=[],
                excess_pv_slots=[],
                excess_pv_priority=[],
                target_soc_kwh=None,
                target_soc_penalty_sek=0.0,
                curtailment_penalty_sek=0.0,
                ramping_cost_sek_per_kw=0.0,
                export_threshold_sek_per_kwh=0.0,
            )
        if T == 0:
            return KeplerResult(
                slots=[],
                total_cost_sek=0.0,
                is_optimal=True,
                status_msg="No slots to schedule",
            )

        # Calculate slot duration in hours
        slot_hours: list[float] = []
        for s in slots:
            duration = (s.end_time - s.start_time).total_seconds() / 3600.0
            slot_hours.append(duration)

        # In-progress slot 0 only has the time left in it: every flow, limit and
        # cost of that slot (energy balance, battery/grid/fuse limits, surplus
        # sink, EV) uses this one remaining duration, so the reported kW is
        # energy / remaining time. The adapter scales the slot-0 forecast
        # energy to the same basis. Floored so the model stays well-posed in
        # the last seconds of a slot.
        if input_data.first_slot_remaining_h is not None:
            slot_hours[0] = min(
                slot_hours[0], max(MIN_FIRST_SLOT_H, input_data.first_slot_remaining_h)
            )
        ev_slot_hours: list[float] = slot_hours

        # Problem Definition
        prob: Any = pulp.LpProblem("KeplerSchedule", pulp.LpMinimize)

        # Variables (all in kWh per slot)
        charge: dict[int, Any] = pulp.LpVariable.dicts("charge_kwh", range(T), lowBound=0.0)  # type: ignore[reportUnknownMemberType]
        discharge: dict[int, Any] = pulp.LpVariable.dicts("discharge_kwh", range(T), lowBound=0.0)  # type: ignore[reportUnknownMemberType]
        grid_import: dict[int, Any] = pulp.LpVariable.dicts("import_kwh", range(T), lowBound=0.0)  # type: ignore[reportUnknownMemberType]
        grid_export: dict[int, Any] = pulp.LpVariable.dicts("export_kwh", range(T), lowBound=0.0)  # type: ignore[reportUnknownMemberType]
        curtailment: dict[int, Any] = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
            "curtailment_kwh", range(T), lowBound=0.0
        )
        load_shedding: dict[int, Any] = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
            "load_shedding_kwh", range(T), lowBound=0.0
        )

        # Water heating as deferrable load (per-device)
        water_heaters: list[WaterHeaterInput] = config.water_heaters
        water_enabled: bool = len(water_heaters) > 0

        # Per-device indexed variables: water_heat[device_id][t]. Start, spacing, gap
        # and (cap-spaced) overshoot rules live in a per-heater flow graph.
        water_heat: dict[str, dict[int, Any]] = {}
        water_flow: dict[str, WaterFlowPlan] = {}
        # Per-device boost variables: water_boost[device_id][t]
        water_boost: dict[str, dict[int, Any]] = {}
        boost_entry = next(
            (e for e in config.excess_pv_priority if e.type == "water_heater_boost"), None
        )
        boost_enabled = boost_entry is not None
        if water_enabled:
            for heater in water_heaters:
                d = heater.id
                safe_d = d.replace("-", "_").replace(".", "_")
                water_heat[d] = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
                    f"water_heat_{safe_d}", range(T), cat="Binary"
                )
                if boost_enabled:
                    water_boost[d] = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
                        f"water_boost_{safe_d}", range(T), cat="Binary"
                    )

        # EV Charging as deferrable load (per-device, multi-charger support)
        # Variables for plugged-in chargers and for assumed-plugged ones
        # (unplugged with an active goal; see EVChargerInput.assumed_plugged).
        plugged_chargers: list[EVChargerInput] = [
            c for c in config.ev_chargers if c.plugged_in or c.assumed_plugged
        ]
        ev_any_enabled: bool = len(plugged_chargers) > 0
        # Per-phase fuse constraint scope: current chargers and water heaters
        # wired to fewer than 3 lines (water-heater-phase-aware-planning).
        phase_limit_kw: float | None = None if benchmark is not None else config.max_phase_import_kw
        phase_limited_chargers: list[EVChargerInput] = [
            c for c in plugged_chargers if c.control_type == "current" and len(c.phases) < 3
        ]
        phase_limited_heaters: list[WaterHeaterInput] = [
            w for w in water_heaters if len(w.phases) < 3
        ]
        phase_limit_lines: list[int] = sorted(
            {p for c in phase_limited_chargers for p in c.phases}
            | {p for w in phase_limited_heaters for p in w.phases}
        )
        house_limit_kw: float | None = None if benchmark is not None else config.max_house_phase_kw
        if not phase_limited_chargers and not phase_limited_heaters:
            phase_limit_kw = None
            house_limit_kw = None
        # Slack on per-phase rows of slots with a forced-on phase-limited heater
        phase_slack: list[Any] = []
        # Only live-plugged chargers block battery discharge. An away car's plan
        # is a preview and must not idle the house battery.
        live_plugged_ids: list[str] = [c.id for c in plugged_chargers if c.plugged_in]
        ev_block_discharge: bool = len(live_plugged_ids) > 0

        # Per-device indexed variables: ev_charge[device_id][t], ev_energy[device_id][t]
        # dict[charger_id -> dict[t -> lp_var]]
        ev_charge: dict[str, dict[int, Any]] = {}
        ev_energy: dict[str, dict[int, Any]] = {}
        # Per-device shortfall variable for soft target-by-time requirement
        ev_shortfall: dict[str, Any] = {}

        for charger in plugged_chargers:
            d = charger.id
            safe_d = d.replace("-", "_").replace(".", "_")
            effective_deadline = charger.deadline or (slots[-1].end_time if slots else None)
            if charger.deadline:
                logger.info(
                    "EV %s: deadline constraint active at %s",
                    d,
                    charger.deadline.strftime("%Y-%m-%d %H:%M"),
                )
            else:
                logger.info("EV %s: no explicit deadline, using end of horizon", d)

            ev_charge[d] = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
                f"ev_charge_{safe_d}", range(T), cat="Binary"
            )
            ev_energy[d] = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
                f"ev_energy_{safe_d}_kwh", range(T), lowBound=0.0
            )
            if charger.required_kwh is not None and effective_deadline is not None:
                ev_shortfall[d] = pulp.LpVariable(f"ev_shortfall_{safe_d}_kwh", lowBound=0.0)

        # any_ev_charging[t]: auxiliary binary - 1 if ANY live-plugged charger is active in slot t
        any_ev_charging: dict[int, Any]
        if ev_block_discharge:
            any_ev_charging = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
                "any_ev_charging", range(T), cat="Binary"
            )
        else:
            any_ev_charging = dict.fromkeys(range(T), 0)

        # SoC state variables (T+1 states for T slots)

        # SoC state variables (T+1 states for T slots)
        min_soc_kwh: float = config.capacity_kwh * config.min_soc_percent / 100.0
        max_soc_kwh: float = config.capacity_kwh * config.max_soc_percent / 100.0
        if benchmark is not None:
            # A recorded day may start or end outside the configured window.
            ends = (input_data.initial_soc_kwh, benchmark.terminal_soc_kwh)
            min_soc_kwh = min(min_soc_kwh, *ends)
            max_soc_kwh = max(max_soc_kwh, *ends)

        soc: dict[int, Any] = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
            "soc_kwh", range(T + 1), lowBound=0.0, upBound=config.capacity_kwh
        )

        # Slack variables
        soc_violation: dict[int, Any] = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
            "soc_violation_kwh", range(T + 1), lowBound=0.0
        )
        soc_overshoot: dict[int, Any] = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
            "soc_overshoot_kwh", range(T + 1), lowBound=0.0
        )
        target_under_violation: Any = pulp.LpVariable(
            "target_under_violation_kwh", lowBound=0.0
        )  # Penalty for being BELOW target at end of horizon
        import_breach: dict[int, Any] = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
            "import_breach_kwh", range(T), lowBound=0.0
        )
        ramp_up: dict[int, Any] = pulp.LpVariable.dicts("ramp_up_kwh", range(T), lowBound=0.0)  # type: ignore[reportUnknownMemberType]
        ramp_down: dict[int, Any] = pulp.LpVariable.dicts("ramp_down_kwh", range(T), lowBound=0.0)  # type: ignore[reportUnknownMemberType]

        # Export floor SoC constraint (gated on enable_export and export_floor_soc_percent)
        export_floor_active = config.enable_export and config.export_floor_soc_percent is not None
        is_exporting: dict[int, Any]
        export_floor_violation: dict[int, Any]
        export_floor_kwh: float = 0.0
        if export_floor_active:
            assert config.export_floor_soc_percent is not None
            export_floor_kwh = config.capacity_kwh * config.export_floor_soc_percent / 100.0
            is_exporting = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
                "is_exporting", range(T), cat="Binary"
            )
            export_floor_violation = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
                "export_floor_violation_kwh", range(T), lowBound=0.0
            )
        else:
            is_exporting = dict.fromkeys(range(T), 0)
            export_floor_violation = dict.fromkeys(range(T), 0)

        # PV routing variables — only created when an AC limit is configured
        pv_routing_active: bool = config.max_inverter_ac_kw is not None
        pv_to_battery: dict[int, Any] = {}
        pv_to_ac: dict[int, Any] = {}
        if pv_routing_active:
            pv_to_battery = cast(
                "dict[int, Any]",
                pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
                    "pv_to_battery_kwh", range(T), lowBound=0.0
                ),
            )
            pv_to_ac = cast(
                "dict[int, Any]",
                pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
                    "pv_to_ac_kwh", range(T), lowBound=0.0
                ),
            )

        # Per-device "Block Overshoot" variables (soft penalty for massive blocks), only
        # for heaters whose overshoot is priced by sliding-window rows (spacing < cap).
        avg_slot_hours: float = sum(slot_hours) / len(slot_hours) if slot_hours else 0.25
        block_overshoot: dict[str, dict[int, Any]] = {}
        if water_enabled:
            for heater in water_heaters:
                d = heater.id
                safe_d = d.replace("-", "_").replace(".", "_")
                water_flow[d] = plan_water_flow(heater, config, avg_slot_hours)
                if water_flow[d].window_overshoot:
                    block_overshoot[d] = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
                        f"block_overshoot_{safe_d}", range(T), lowBound=0.0
                    )

        # Per-device slack variables for daily minimum soft constraints
        water_min_kwh_violation: dict[str, dict[int, Any]] = {}
        if water_enabled:
            for heater in water_heaters:
                d = heater.id
                safe_d = d.replace("-", "_").replace(".", "_")
                water_min_kwh_violation[d] = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
                    f"water_min_kwh_violation_{safe_d}", range(100), lowBound=0.0
                )
        # Per-device soft ready-by shortfall (vacation preheat before the return)
        water_ready_shortfall: dict[str, Any] = {}
        if water_enabled:
            for heater in water_heaters:
                if heater.ready_slots and heater.ready_kwh > 0:
                    safe_d = heater.id.replace("-", "_").replace(".", "_")
                    water_ready_shortfall[heater.id] = pulp.LpVariable(
                        f"water_ready_shortfall_{safe_d}", lowBound=0.0
                    )

        # Initial SoC Constraint
        initial_soc: float = max(0.0, min(config.capacity_kwh, input_data.initial_soc_kwh))
        prob += soc[0] == initial_soc

        # Per-state min-SoC lower bound with the below-minimum recovery window.
        # Benchmark solves keep their own relaxed scalar bound.
        floor_kwh: list[float] = min_soc_floor_kwh(
            slot_hours,
            initial_soc,
            min_soc_kwh,
            config.capacity_kwh,
            recovery_enabled=benchmark is None,
        )

        # Excess PV slot flags (pre-calculated from forecasts)
        excess_pv_flags: list[bool] = config.excess_pv_slots
        if excess_pv_flags and len(excess_pv_flags) != T:
            logger.warning(
                "Excess PV flags length (%d) != slot count (%d), ignoring", len(excess_pv_flags), T
            )
            excess_pv_flags = []
        if not excess_pv_flags:
            excess_pv_flags = [False] * T

        # Custom-entity sinks: one variable family per priority-list entry, keyed
        # by str(rank) so the id is stable across a single solve (task 2.4).
        custom_entity_items: list[tuple[str, Any]] = [
            (str(rank), entry)
            for rank, entry in enumerate(config.excess_pv_priority)
            if entry.type == "custom_entity"
        ]
        custom_entity_enabled = len(custom_entity_items) > 0

        # EV surplus sinks: one continuous variable per `ev` priority entry whose
        # charger is plugged in and current-controlled (task 2.5). Assumed-plugged
        # chargers never get surplus: it is opportunistic and needs a real plug.
        ev_surplus_items: list[tuple[str, EVChargerInput, float]] = []
        for entry in config.excess_pv_priority:
            if entry.type != "ev" or not entry.charger_id:
                continue
            matched_charger = next(
                (
                    c
                    for c in plugged_chargers
                    if c.id == entry.charger_id
                    and c.control_type == "current"
                    and not c.assumed_plugged
                ),
                None,
            )
            if matched_charger is None:
                continue
            ev_surplus_items.append(
                (entry.charger_id, matched_charger, entry.effective_reward_sek_per_kwh)
            )
        ev_surplus_enabled = len(ev_surplus_items) > 0

        # SoC threshold binary: 1 when battery SoC >= threshold% (gates all sink activation)
        any_sink_active = boost_enabled or custom_entity_enabled or ev_surplus_enabled
        soc_above_threshold: dict[int, Any]
        if any_sink_active:
            soc_above_threshold = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
                "soc_above_threshold", range(T), cat="Binary"
            )
        else:
            soc_above_threshold = dict.fromkeys(range(T), 0)

        custom_entity_active: dict[str, dict[int, Any]] = {}
        for rank_str, _entry in custom_entity_items:
            custom_entity_active[rank_str] = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
                f"custom_entity_active_{rank_str}", range(T), cat="Binary"
            )

        ev_surplus_kw: dict[str, dict[int, Any]] = {}
        ev_surplus_on: dict[str, dict[int, Any]] = {}
        # Objective Function Terms
        total_cost: list[Any] = []
        for charger_id, charger, _reward in ev_surplus_items:
            safe_id = charger_id.replace("-", "_").replace(".", "_")
            ev_surplus_kw[charger_id] = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
                f"ev_surplus_kw_{safe_id}", range(T), lowBound=0.0, upBound=charger.max_power_kw
            )
            # Surplus charging on/off, so it pays the charging overhead and
            # start loss like scheduled charging (ev-charging-losses D2).
            ev_surplus_on[charger_id] = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
                f"ev_surplus_on_{safe_id}", range(T), cat="Binary"
            )

        # Charging-on indicator per plugged charger: scheduled or surplus.
        def ev_on(d: str, t: int) -> Any:
            if d in ev_surplus_on:
                return ev_charge[d][t] + ev_surplus_on[d][t]
            return ev_charge[d][t]

        # ev_start[d][t] >= on[t] - on[t-1]; continuous suffices because it is
        # only ever penalised (goal debit + start-loss import cost).
        ev_start: dict[str, dict[int, Any]] = {}
        for charger in plugged_chargers:
            if charger.start_loss_kwh <= 0:
                continue
            d = charger.id
            safe_d = d.replace("-", "_").replace(".", "_")
            ev_start[d] = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
                f"ev_start_{safe_d}", range(T), lowBound=0.0, upBound=1.0
            )
            for t in range(T):
                prev: Any = ev_on(d, t - 1) if t > 0 else (1 if charger.charging_now else 0)
                prob += ev_start[d][t] >= ev_on(d, t) - prev
                total_cost.append(
                    charger.start_loss_kwh * slots[t].import_price_sek_kwh * ev_start[d][t]
                )

        # Penalty constants
        # Soft lower bound: penalised below the per-state floor (min_soc, or the
        # initial SoC inside the recovery window). The BMS is the hard floor.
        MIN_SOC_PENALTY = 1000.0
        MAX_SOC_PENALTY = 1000.0  # Soft constraint - prefer to stay below max_soc
        EXPORT_FLOOR_PENALTY = 1000.0  # Soft constraint - don't export below floor
        BOOST_REWARD_SEK = boost_entry.effective_reward_sek_per_kwh if boost_entry else 0.0
        # Target penalty comes from config (derived from risk_appetite in pipeline)
        target_soc_penalty = config.target_soc_penalty_sek
        curtailment_penalty = config.curtailment_penalty_sek
        LOAD_SHEDDING_PENALTY = 10000.0
        # SEK per kWh over the per-phase limit in slots where a heater is forced on.
        # Above the highest water reliability penalty, below LOAD_SHEDDING_PENALTY.
        PHASE_OVERLOAD_PENALTY = 1000.0
        IMPORT_BREACH_PENALTY = 5000.0

        for t in range(T):
            s: Any = slots[t]
            h: float = slot_hours[t]

            # Water heating load for this slot (kWh) — sum across all per-device heaters
            # Includes both normal and boost heating
            water_load_kwh: Any = (
                pulp.lpSum(
                    (
                        water_heat[heater.id][t]
                        + (water_boost[heater.id][t] if heater.id in water_boost else 0)
                    )
                    * heater.power_kw
                    * h
                    for heater in water_heaters
                )
                if water_enabled
                else 0
            )

            # Boost constrained to excess PV slots only, gated by SoC threshold
            if water_enabled and boost_enabled:
                for heater in water_heaters:
                    if heater.id not in water_boost:
                        continue
                    if not excess_pv_flags[t]:
                        prob += water_boost[heater.id][t] == 0
                    else:
                        prob += water_boost[heater.id][t] <= soc_above_threshold[t]
                        total_cost.append(
                            -BOOST_REWARD_SEK * water_boost[heater.id][t] * heater.power_kw * h
                        )

            # Custom entity: one MILP variable per priority-list entry (task 2.4),
            # each gated by excess PV flag and SoC threshold with its own reward/power_kw.
            if custom_entity_enabled:
                for rank_str, entry in custom_entity_items:
                    var_t = custom_entity_active[rank_str][t]
                    if not excess_pv_flags[t]:
                        prob += var_t == 0
                    else:
                        prob += var_t <= soc_above_threshold[t]
                        total_cost.append(
                            -entry.effective_reward_sek_per_kwh * var_t * entry.power_kw * h
                        )

            # EV surplus: continuous kW per `ev` priority entry (task 2.5), mutually
            # exclusive with scheduled (price-based) charging on the same charger (task 2.6).
            if ev_surplus_enabled:
                for charger_id, charger, reward in ev_surplus_items:
                    var_t = ev_surplus_kw[charger_id][t]
                    prob += var_t <= charger.max_power_kw * ev_surplus_on[charger_id][t]
                    prob += ev_surplus_on[charger_id][t] + ev_charge[charger_id][t] <= 1
                    if not excess_pv_flags[t]:
                        prob += var_t == 0
                    else:
                        prob += var_t <= charger.max_power_kw * soc_above_threshold[t]
                        # EV energy in a partial first slot uses the remaining time.
                        total_cost.append(-reward * var_t * ev_slot_hours[t])

            # SoC threshold big-M constraint (after soc[t] is defined via battery dynamics)
            # Placed here so soc[t] is available, then linked to boost/custom_entity above.
            # soc_above_threshold[t] = 1  =>  soc[t] >= threshold_kWh
            # soc_above_threshold[t] = 0  =>  no constraint on soc[t]
            if any_sink_active:
                threshold_kwh = config.capacity_kwh * config.excess_pv_soc_threshold_percent / 100.0
                M_soc = config.capacity_kwh
                prob += soc[t] >= threshold_kwh - M_soc * (1 - soc_above_threshold[t])

            # Per-device EV constraints
            h_ev: float = ev_slot_hours[t]
            for charger in plugged_chargers:
                d = charger.id
                if charger.control_type == "current":
                    # Semi-continuous: off => 0, on => any power in
                    # [min_power_kw, max_power_kw]. min_power_kw is derived
                    # by the adapter from min_current_a x phases (design D1/D2).
                    prob += ev_energy[d][t] >= charger.min_power_kw * h_ev * ev_charge[d][t]
                    prob += ev_energy[d][t] <= charger.max_power_kw * h_ev * ev_charge[d][t]
                else:
                    # Binary ON/OFF at max power (unchanged)
                    prob += ev_energy[d][t] == ev_charge[d][t] * charger.max_power_kw * h_ev

                # Deadline constraint: zero charging after deadline
                if charger.deadline is not None and s.end_time > charger.deadline:
                    prob += ev_energy[d][t] == 0.0

                # Grid-only constraint: EV cannot charge from battery discharge
                prob += ev_energy[d][t] <= grid_import[t] + s.pv_kwh + 1e-6

            # any_ev_charging[t] linking constraints
            if ev_block_discharge:
                for d in live_plugged_ids:
                    prob += any_ev_charging[t] >= ev_charge[d][t]
                prob += any_ev_charging[t] <= pulp.lpSum(ev_charge[d][t] for d in live_plugged_ids)
                # Discharge blocking: block when any live-plugged charger active
                M_discharge = config.max_discharge_power_kw * h
                prob += discharge[t] <= (1 - any_ev_charging[t]) * M_discharge

            # Total EV energy in this slot (sum across all plugged-in chargers)
            total_ev_energy_t: Any = (
                pulp.lpSum(ev_energy[d][t] for d in ev_energy) if ev_any_enabled else 0.0
            )

            # Water heating never runs on battery, and water plus EV energy share
            # the grid-and-PV source limit (no new variables).
            add_water_source_isolation(
                prob,
                discharge[t],
                water_heat,
                water_boost,
                t,
                config.max_discharge_power_kw * h,
                water_load_kwh + total_ev_energy_t if ev_any_enabled else None,
                grid_import[t] + s.pv_kwh + 1e-6,
            )

            # Energy Balance Constraint (water, EV, custom entity, and EV surplus loads
            # added to demand side)
            custom_entity_load_kwh: Any = (
                pulp.lpSum(
                    custom_entity_active[rank_str][t] * entry.power_kw * h
                    for rank_str, entry in custom_entity_items
                )
                if custom_entity_enabled
                else 0.0
            )
            ev_surplus_load_kwh: Any = (
                pulp.lpSum(
                    ev_surplus_kw[charger_id][t] * ev_slot_hours[t]
                    for charger_id, _, _ in ev_surplus_items
                )
                if ev_surplus_enabled
                else 0.0
            )

            # Limit total excess PV priority sink energy to net excess PV (PV minus
            # house load minus planned battery charging) to prevent grid imports
            # from powering these sinks while appearing to be "free" surplus, and
            # to stop sinks from collecting the surplus reward while grid power
            # covers the battery (economic loophole).
            if excess_pv_flags[t]:
                net_excess_kwh = max(0.0, s.pv_kwh - s.load_kwh)
                sink_terms: list[Any] = []
                if water_enabled:
                    for heater in water_heaters:
                        if heater.id in water_boost:
                            sink_terms.append(water_boost[heater.id][t] * heater.power_kw * h)
                if custom_entity_enabled:
                    for rank_str, entry in custom_entity_items:
                        sink_terms.append(custom_entity_active[rank_str][t] * entry.power_kw * h)
                if ev_surplus_enabled:
                    for charger_id, _, _ in ev_surplus_items:
                        sink_terms.append(ev_surplus_kw[charger_id][t] * ev_slot_hours[t])

                if sink_terms:
                    prob += pulp.lpSum(sink_terms) + charge[t] <= net_excess_kwh
            prob += (
                s.load_kwh
                + water_load_kwh
                + total_ev_energy_t
                + custom_entity_load_kwh
                + ev_surplus_load_kwh
                + charge[t]
                + grid_export[t]
                + curtailment[t]
                == s.pv_kwh + discharge[t] + grid_import[t] + load_shedding[t]
            )

            # Per-device mid-block locking (task 2.8)
            if water_enabled:
                for heater in water_heaters:
                    d = heater.id
                    blocked_set = set(heater.blocked_slots or ())
                    if t in blocked_set:
                        # Blocked wins over a mid-block lock on the same slot.
                        prob += water_heat[d][t] == 0
                        if d in water_boost:
                            prob += water_boost[d][t] == 0
                    if heater.force_on_slots:
                        for t_idx in heater.force_on_slots:
                            if 0 <= t_idx < T and t_idx not in blocked_set:
                                prob += water_heat[d][t_idx] == 1

            # Battery Dynamics Constraint
            prob += soc[t + 1] == soc[t] + charge[t] * config.charge_efficiency - discharge[t] / (
                config.discharge_efficiency if config.discharge_efficiency > 0 else 1.0
            )

            # Power Limits
            max_chg_kwh: float = config.max_charge_power_kw * h
            max_dis_kwh: float = config.max_discharge_power_kw * h

            prob += charge[t] <= max_chg_kwh
            prob += discharge[t] <= max_dis_kwh

            if config.max_export_power_kw is not None:
                prob += grid_export[t] <= max(
                    config.max_export_power_kw * h,
                    relaxation.export_kwh[t] if relaxation is not None else 0.0,
                )

            if config.max_import_power_kw is not None:
                prob += grid_import[t] <= max(
                    config.max_import_power_kw * h,
                    relaxation.import_kwh[t] if relaxation is not None else 0.0,
                )

            # Per-phase fuse limit on phase-limited EV charger and water heater lines.
            # Base load is spread evenly over 3 phases (net import / 3 already holds
            # each device at 1/3 per line); each device's power is corrected to its
            # real share, power / len(phases) on its own lines. Hard, but the EV and
            # heater can drop to 0 and load_shedding absorbs any remainder. Rows of
            # slots with a forced-on heater (force_on_slots) get a penalised slack.
            if phase_limit_kw is not None or house_limit_kw is not None:
                # Only chargers that can draw in this slot (not past deadline,
                # time left in the slot). Heaters have no deadline. With no active
                # device, the remainder (net import / 3) is not a phase risk.
                active_chargers: list[EVChargerInput] = [
                    c
                    for c in phase_limited_chargers
                    if ev_slot_hours[t] > 0
                    and not (c.deadline is not None and s.end_time > c.deadline)
                ]
                forced_heater_in_slot: bool = any(
                    w.force_on_slots is not None and t in w.force_on_slots
                    for w in phase_limited_heaters
                )
                seen_rows: set[tuple[str, tuple[float, ...]]] = set()
                # Grid row: net import (includes battery grid charging). House row:
                # the modelled house load only (battery charge excluded), whatever
                # supplies it (grid, PV or battery).
                limit_rows: list[tuple[str, float, Any]] = []
                if phase_limit_kw is not None:
                    limit_rows.append(("phase", phase_limit_kw, grid_import[t] - grid_export[t]))
                if house_limit_kw is not None:
                    limit_rows.append(
                        (
                            "house",
                            house_limit_kw,
                            s.load_kwh
                            + water_load_kwh
                            + total_ev_energy_t
                            + custom_entity_load_kwh
                            + ev_surplus_load_kwh,
                        )
                    )
                for line in phase_limit_lines:
                    ev_shares: tuple[float, ...] = tuple(
                        1.0 / len(c.phases) if line in c.phases else 0.0 for c in active_chargers
                    )
                    wh_shares: tuple[float, ...] = tuple(
                        1.0 / len(w.phases) if line in w.phases else 0.0
                        for w in phase_limited_heaters
                    )
                    row_key: tuple[float, ...] = ev_shares + wh_shares
                    # No device on this line: no row
                    if not any(row_key):
                        continue
                    phase_terms: list[Any] = []
                    for charger, share in zip(active_chargers, ev_shares, strict=True):
                        d = charger.id
                        # Average kW over the EV window, scaled to the slot's h
                        kw_expr: Any = ev_energy[d][t] * (1.0 / ev_slot_hours[t])
                        if d in ev_surplus_kw:
                            kw_expr = kw_expr + ev_surplus_kw[d][t]
                        phase_terms.append((share - 1.0 / 3.0) * h * kw_expr)
                    for heater, share in zip(phase_limited_heaters, wh_shares, strict=True):
                        wh_on: Any = water_heat[heater.id][t] + (
                            water_boost[heater.id][t] if heater.id in water_boost else 0
                        )
                        phase_terms.append((share - 1.0 / 3.0) * heater.power_kw * h * wh_on)
                    for row_kind, row_limit_kw, row_base in limit_rows:
                        # Identical coefficients: no new row
                        if (row_kind, row_key) in seen_rows:
                            continue
                        seen_rows.add((row_kind, row_key))
                        row_slack: Any = 0
                        # The base load alone may exceed the house limit: keep the
                        # row feasible with a penalised slack (as for forced heaters).
                        if forced_heater_in_slot or (
                            row_kind == "house" and s.load_kwh / 3.0 > row_limit_kw * h
                        ):
                            row_slack = pulp.LpVariable(  # type: ignore[reportUnknownMemberType]
                                f"{row_kind}_slack_{t}_{line}", lowBound=0.0
                            )
                            phase_slack.append(row_slack)
                        prob += (
                            row_base / 3.0 + pulp.lpSum(phase_terms) <= row_limit_kw * h + row_slack
                        )

            # Inverter AC output limit with PV routing (dc_coupled / ac_coupled)
            if pv_routing_active:
                inverter_ac_kwh: float = cast("float", config.max_inverter_ac_kw) * h
                if relaxation is not None:
                    inverter_ac_kwh = max(inverter_ac_kwh, relaxation.inverter_ac_kwh[t])
                # PV balance: all forecast PV routes to battery (DC), AC, or curtailment
                prob += pv_to_battery[t] + pv_to_ac[t] + curtailment[t] == s.pv_kwh
                # pv_to_battery is a sub-flow of total charge (can't exceed what the battery accepts)
                prob += pv_to_battery[t] <= charge[t]
                if config.inverter_topology == "ac_coupled":
                    # All battery charging (PV and grid) crosses the AC inverter
                    prob += pv_to_ac[t] + charge[t] + discharge[t] <= inverter_ac_kwh
                else:
                    # DC-coupled (default): PV-to-battery bypasses the AC stage, but
                    # grid-to-battery charging (charge - pv_to_battery) is rectified
                    # by it. Flows are summed (conservative; simultaneous discharge
                    # and grid charge is never economic).
                    prob += (
                        pv_to_ac[t] + discharge[t] + (charge[t] - pv_to_battery[t])
                        <= inverter_ac_kwh
                    )

            # Soft Grid Import Limit
            if config.grid_import_limit_kw is not None:
                limit_kwh: float = config.grid_import_limit_kw * h
                prob += grid_import[t] <= limit_kwh + import_breach[t]

            # Rev E4: Strict Export Toggle
            export_limits_off: bool = relaxation is not None and relaxation.export_limits_off[t]
            if not config.enable_export and not export_limits_off:
                prob += grid_export[t] == 0

            # Export floor SoC constraint (big-M formulation)
            if export_floor_active:
                M_export = (
                    config.max_export_power_kw
                    if config.max_export_power_kw is not None
                    else config.max_discharge_power_kw
                ) * h
                if relaxation is not None:
                    M_export = max(M_export, relaxation.export_kwh[t])
                prob += grid_export[t] <= M_export * is_exporting[t]
                if not export_limits_off:
                    prob += soc[t + 1] >= (
                        export_floor_kwh * is_exporting[t]
                        + floor_kwh[t + 1] * (1 - is_exporting[t])
                        - export_floor_violation[t]
                    )

            # Ramping Constraints
            if t > 0:
                prob += (charge[t] - discharge[t]) - (charge[t - 1] - discharge[t - 1]) == ramp_up[
                    t
                ] - ramp_down[t]
            else:
                prob += ramp_up[t] == 0
                prob += ramp_down[t] == 0

            # Objective Terms
            # Wear cost modeling: Apply 50% of config value per action (charge OR discharge)
            # so that a full cycle (charge + discharge) costs exactly config.wear_cost_sek_per_kwh
            slot_wear_cost: Any = (charge[t] + discharge[t]) * config.wear_cost_sek_per_kwh * 0.5
            slot_import_cost: Any = grid_import[t] * s.import_price_sek_kwh
            effective_export_price: float = (
                s.export_price_sek_kwh - config.export_threshold_sek_per_kwh
            )
            slot_export_revenue: Any = grid_export[t] * effective_export_price
            slot_ramping_cost: Any = (
                (ramp_up[t] + ramp_down[t]) / h
            ) * config.ramping_cost_sek_per_kw
            # Decision 6 (#16): prefer curtailment over loss-making export — when
            # exporting would cost money (effective_export_price <= 0), curtailing
            # is free so the solver never pays the grid to export. Only relevant
            # when export is actually possible; otherwise curtailment cost keeps
            # steering surplus PV toward battery/EV/water use as before.
            slot_curtailment_cost: Any = (
                curtailment[t] * curtailment_penalty
                if not config.enable_export or effective_export_price > 0
                else 0.0
            )
            slot_shedding_cost: Any = load_shedding[t] * LOAD_SHEDDING_PENALTY
            slot_import_breach_cost: Any = import_breach[t] * IMPORT_BREACH_PENALTY

            # NOTE: Rev K20 stored_energy_cost was removed - it incorrectly made
            # charging unprofitable by adding cost on discharge without offsetting
            # credit on charge. wear_cost and the SoC target penalty are sufficient
            # for arbitrage decisions.

            slot_ev_cost: float = 0.0  # EV incentive handled in aggregate objective below

            total_cost.append(
                slot_import_cost
                - slot_export_revenue
                + slot_wear_cost
                + slot_ramping_cost
                + slot_curtailment_cost
                + slot_shedding_cost
                + slot_import_breach_cost
                + slot_ev_cost
            )

            # Soft Min/Max SoC Constraints
            prob += soc[t] >= floor_kwh[t] - soc_violation[t]
            prob += soc[t] <= max_soc_kwh + soc_overshoot[t]

        # Terminal constraints
        prob += soc[T] >= floor_kwh[T] - soc_violation[T]
        prob += soc[T] <= max_soc_kwh + soc_overshoot[T]

        # Terminal SoC Target (BIDIRECTIONAL soft constraint)
        # Penalize both being UNDER target (risk) AND OVER target (missed discharge opportunity)
        target_soc_kwh: float = (
            config.target_soc_kwh if config.target_soc_kwh is not None else min_soc_kwh
        )

        if config.target_soc_kwh is not None:
            # Under target: soc[T] >= target - under_violation
            prob += soc[T] >= target_soc_kwh - target_under_violation

            # Penalize UNDER target (important)
            total_cost.append(target_soc_penalty * target_under_violation)
        else:
            # If no target, we don't care where we end up (within min_soc limits)
            pass

        # EV goal constraints: soft target-by-time requirement. Energy the
        # solver leaves undelivered in-horizon is either deferred into
        # post-horizon slots (priced per tier from forecast/fallback import
        # prices) or becomes shortfall at the near-mandatory penalty. There are
        # no per-day quota caps: inside the known horizon the optimiser alone
        # decides when to charge.
        ev_shortfall_penalty = getattr(
            config, "ev_shortfall_penalty_sek_per_kwh", EV_SHORTFALL_PENALTY_DEFAULT
        )
        ev_deferred: dict[str, list[Any]] = {}
        for charger in plugged_chargers:
            d = charger.id
            effective_deadline = charger.deadline or (slots[-1].end_time if slots else None)
            if charger.required_kwh is None or effective_deadline is None:
                continue
            if charger.required_kwh <= 0:
                continue

            surplus_kw_for_charger = ev_surplus_kw.get(d)
            eligible_t = [t for t in range(T) if slots[t].end_time <= effective_deadline]

            # Delivered to the car in-horizon by the deadline: scheduled +
            # planned surplus wallbox energy, after charging losses
            # (ev-charging-losses D1). Grid import keeps the full wall energy.
            delivered_terms: list[Any] = []
            for t in eligible_t:
                wall_kwh: Any = ev_energy[d][t]
                if surplus_kw_for_charger is not None:
                    wall_kwh = wall_kwh + surplus_kw_for_charger[t] * ev_slot_hours[t]
                delivered_terms.append(charger.charge_efficiency * wall_kwh)
                if charger.charge_overhead_kw > 0:
                    delivered_terms.append(
                        -charger.charge_overhead_kw * ev_slot_hours[t] * ev_on(d, t)
                    )
                if d in ev_start:
                    delivered_terms.append(-charger.start_loss_kwh * ev_start[d][t])

            safe_d = d.replace("-", "_").replace(".", "_")
            deferred_vars: list[Any] = []
            for k, (tier_price, tier_cap) in enumerate(charger.deferral_tiers):
                var = pulp.LpVariable(
                    f"ev_deferred_{safe_d}_{k}", lowBound=0.0, upBound=max(0.0, tier_cap)
                )
                deferred_vars.append(var)
                total_cost.append(tier_price * var)
            ev_deferred[d] = deferred_vars

            # Soft requirement: delivered + deferred + shortfall >= required
            prob += (
                pulp.lpSum(delivered_terms) + pulp.lpSum(deferred_vars) + ev_shortfall[d]
                >= charger.required_kwh
            )
            charger_penalty = (
                charger.shortfall_penalty_sek_per_kwh
                if charger.shortfall_penalty_sek_per_kwh is not None
                else ev_shortfall_penalty
            )
            total_cost.append(charger_penalty * ev_shortfall[d])

        # Water Heating Constraints — per-device (tasks 2.4-2.6)
        sorted_days: list[Any] = []  # Initialize to avoid unbound error
        flow_costs: list[tuple[Any, float]] = []
        if water_enabled:
            # Each local-time bucket is shared by every heater and measured at
            # the same configured deferral boundary, including across DST.
            slots_by_day: defaultdict[Any, list[tuple[int, float]]] = defaultdict(list)
            defer_hours: float = config.defer_up_to_hours
            local_timezone = pytz.timezone(config.timezone_name)
            for t in range(T):
                cursor = slots[t].start_time
                end = slots[t].end_time
                if cursor.tzinfo is None:
                    cursor = local_timezone.localize(cursor)
                if end.tzinfo is None:
                    end = local_timezone.localize(end)
                if t == 0 and input_data.first_slot_remaining_h is not None:
                    # Slot 0 is planned over its remaining time only; the elapsed
                    # part is already in heated_today, so credit just the rest.
                    cursor = max(cursor, end - timedelta(hours=slot_hours[0]))
                while cursor < end:
                    bucket_start, bucket_end = water_quota_window(
                        cursor, defer_hours, local_timezone
                    )
                    segment_end = min(bucket_end, end)
                    hours = (segment_end - cursor).total_seconds() / 3600.0
                    slots_by_day[bucket_start.date()].append((t, hours))
                    cursor = segment_end
            sorted_days = sorted(slots_by_day.keys())

            for heater in water_heaters:
                d = heater.id
                blocked_slot_set = set(heater.blocked_slots or ())
                # Per-device kWh per slot (power differs between heaters)

                # Constraint 1: Per-device, per-day daily minimum (task 2.4)
                for i, day in enumerate(sorted_days):
                    day_slots = slots_by_day[day]
                    if i == 0:
                        # First day: deduct per-device heated-today progress
                        day_min_kwh: float = max(
                            0.0, heater.min_kwh_per_day - heater.heated_today_kwh
                        )
                    else:
                        day_min_kwh = heater.min_kwh_per_day

                    # A quota day with a blocked slot (vacation) has no minimum.
                    day_has_blocked = any(t in blocked_slot_set for t, _ in day_slots)
                    if day_min_kwh > 0 and not day_has_blocked:
                        prob += (  # type: ignore[operator]
                            pulp.lpSum(
                                water_heat[d][t] * heater.power_kw * hours for t, hours in day_slots
                            )
                            >= day_min_kwh - water_min_kwh_violation[d][i]
                        )

                # Soft ready-by: heat at least ready_kwh in the given slots.
                if d in water_ready_shortfall and heater.ready_slots:
                    prob += (  # type: ignore[operator]
                        pulp.lpSum(
                            water_heat[d][t] * heater.power_kw * slot_hours[t]
                            for t in heater.ready_slots
                            if 0 <= t < T
                        )
                        + water_ready_shortfall[d]
                        >= heater.ready_kwh
                    )

                # Constraint 2: Per-device soft block breaker (task 2.5). Only for
                # heaters with spacing < cap; otherwise the flow graph prices overshoot.
                if d in block_overshoot:
                    max_block_slots: int = water_flow[d].cap_slots
                    window_size: int = max_block_slots + 1
                    for t in range(T - window_size + 1):
                        prob += (  # type: ignore[operator]
                            pulp.lpSum(water_heat[d][j] for j in range(t, t + window_size))
                            <= max_block_slots + block_overshoot[d][t]
                        )

                # Constraints 3-4: start penalty, hard spacing and gap-comfort deadband
                # as an exact arc-flow graph over water_heat (see build_water_flow).
                if water_flow[d].needs_flow:
                    flow_costs.extend(
                        build_water_flow(
                            prob,
                            d.replace("-", "_").replace(".", "_"),
                            water_heat[d],
                            slot_hours,
                            water_flow[d],
                            config.water_gap_penalty_sek,
                            heater.max_hours_between_heating,
                            config.water_block_penalty_sek,
                        )[0]
                    )

        # Terminal SoC Target (BIDIRECTIONAL soft constraint)
        # - min_soc violation: near-hard penalty (1000 SEK/kWh) below the per-state
        #   floor (initial SoC inside the recovery window, min_soc otherwise)
        # - target violation: SOFT penalty (from config, derived from risk_appetite)
        #   * UNDER target: Risk penalty (configurable)
        #   * OVER target: Opportunity cost penalty (same as under)
        # - gap violation: SOFT comfort penalty (Rev K18)
        prob += (  # type: ignore[operator]
            pulp.lpSum(total_cost)
            + MIN_SOC_PENALTY * pulp.lpSum(soc_violation)
            + MAX_SOC_PENALTY * pulp.lpSum(soc_overshoot)
            + (PHASE_OVERLOAD_PENALTY * pulp.lpSum(phase_slack) if phase_slack else 0.0)
            + (
                EXPORT_FLOOR_PENALTY * pulp.lpSum(export_floor_violation[t] for t in range(T))
                if export_floor_active
                else 0.0
            )
            # Per-device flow arc costs: gap comfort, block start, block overshoot
            + (pulp.lpSum(var * cost for var, cost in flow_costs) if flow_costs else 0.0)
            # Per-device window block overshoot penalty (heaters with spacing < cap)
            + (
                pulp.lpSum(block_overshoot[d][t] for d in block_overshoot for t in range(T))
                * config.water_block_penalty_sek
                if block_overshoot
                else 0.0
            )
            # Per-device symmetry breaker (task 2.9)
            + (
                pulp.lpSum(water_heat[d][t] * (t * 1e-5) for d in water_heat for t in range(T))
                if water_enabled
                else 0.0
            )
            # Per-device reliability penalties (task 2.9)
            + (
                pulp.lpSum(
                    water_min_kwh_violation[d][i]
                    for d in water_min_kwh_violation
                    for i in range(len(sorted_days))
                )
                * config.water_reliability_penalty_sek
                if water_enabled
                else 0.0
            )
            + (
                pulp.lpSum(water_ready_shortfall.values()) * config.water_reliability_penalty_sek
                if water_ready_shortfall
                else 0.0
            )
        )

        if benchmark is not None:
            # Hard physics only: no slacks, no curtailment, end at the actual stock.
            prob += soc[T] == benchmark.terminal_soc_kwh
            battery_charging: dict[int, Any] = pulp.LpVariable.dicts(  # type: ignore[reportUnknownMemberType]
                "battery_charging", range(T), cat="Binary"
            )
            for t in range(T):
                prob += curtailment[t] == 0
                prob += load_shedding[t] == 0
                prob += (
                    charge[t] <= config.max_charge_power_kw * slot_hours[t] * battery_charging[t]
                )
                prob += discharge[t] <= config.max_discharge_power_kw * slot_hours[t] * (
                    1 - battery_charging[t]
                )
                if benchmark.no_discharge_slots[t]:
                    prob += discharge[t] == 0
                if export_floor_active:
                    prob += export_floor_violation[t] == 0
            for t in range(T + 1):
                prob += soc_violation[t] == 0
                prob += soc_overshoot[t] == 0

        # Solve using GLPK (available in Alpine) or CBC as fallback
        import time

        build_start: float = time.time()
        # Solver setup is fast, but let's track the overhead of calling the solver command
        # Note: pulp.LpProblem construction happened above, so 'build_time' here is mostly
        # just the overhead of writing the LP file in prob.solve()

        time_limit_s: int = config.solver_time_limit_s
        try:
            # Try GLPK first (installed in Alpine Docker image) with timeout
            solver_cmd: Any = pulp.GLPK_CMD(msg=False, timeLimit=time_limit_s)
            prob.solve(solver_cmd)  # type: ignore[reportUnknownMemberType]
        except Exception:
            # Fall back to CBC if GLPK not available, also with timeout
            threads: int = max(1, config.solver_threads)
            logger.info("CBC solve: %d thread(s), time limit %ds", threads, time_limit_s)
            solver_cmd: Any = pulp.PULP_CBC_CMD(msg=False, timeLimit=time_limit_s, threads=threads)
            prob.solve(solver_cmd)  # type: ignore[reportUnknownMemberType]

        solve_end: float = time.time()

        # Extract Results
        status: str = pulp.LpStatus[prob.status]  # type: ignore[index]
        is_optimal: bool = status == "Optimal"

        if is_optimal and phase_slack:
            slack_kwh: float = sum(float(v.varValue or 0.0) for v in phase_slack)
            if slack_kwh > 1e-6:
                logger.warning(
                    "Per-phase limit exceeded by %.2f kWh in slots where a water heater is "
                    "forced on (running block); the load balancer is the runtime safety net",
                    slack_kwh,
                )

        # Log Performance Metrics
        solve_duration: float = solve_end - build_start  # This is just the solve() call duration
        # Count stats
        var_count: int = len(prob.variables())  # type: ignore[reportUnknownMemberType,arg-type]
        const_count: int = len(prob.constraints)  # type: ignore[reportUnknownMemberType,arg-type]

        # CBC returns its incumbent as "Optimal" when it stops at the limit, so
        # detect limit hits from the duration rather than the status.
        time_limit_hit: bool = is_time_limit_hit(solve_duration, time_limit_s)
        if time_limit_hit:
            logger.warning(
                "Kepler solver hit its time limit (%.0fs): solve took %.1fs, status %s — "
                "the plan may be suboptimal",
                time_limit_s,
                solve_duration,
                status,
            )

        if not is_optimal:
            debug_lp = DEBUG_LP_PATH
            try:
                prob.writeLP(str(debug_lp))  # type: ignore[reportUnknownMemberType]
                logger.warning("Solver failed: %s. LP written to %s", status, debug_lp)
            except OSError as exc:
                logger.warning("Solver failed: %s. Could not write debug LP: %s", status, exc)

            # Map PuLP status to structured PlannerError
            details = {"solver_status": status, "solve_duration_s": round(solve_duration, 3)}
            if prob.status == pulp.LpStatusInfeasible:  # type: ignore[reportUnknownMemberType,reportAttributeAccessIssue]
                raise PlannerError(code=PlannerErrorCode.SOLVER_INFEASIBLE, details=details)
            elif time_limit_hit:
                raise PlannerError(code=PlannerErrorCode.SOLVER_TIMEOUT, details=details)
            elif prob.status == pulp.LpStatusUndefined:  # type: ignore[reportUnknownMemberType,reportAttributeAccessIssue]
                raise PlannerError(code=PlannerErrorCode.SOLVER_UNDEFINED, details=details)

        result_slots: list[KeplerResultSlot] = []
        final_total_cost: float = 0.0
        ev_deferred_by_charger: dict[str, list[float]] = {}
        ev_shortfall_by_charger: dict[str, float] = {}

        if is_optimal:
            # Per-charger shortfall vs required_kwh (carried once on the result)
            for charger in plugged_chargers:
                d = charger.id
                if charger.required_kwh is not None and d in ev_shortfall:
                    shortfall_val: float | None = pulp.value(ev_shortfall[d])  # type: ignore[assignment]
                    ev_shortfall_by_charger[d] = shortfall_val if shortfall_val is not None else 0.0

            for d, deferred_vars in ev_deferred.items():
                if deferred_vars:
                    ev_deferred_by_charger[d] = [
                        float(pulp.value(v) or 0.0)  # type: ignore[arg-type]
                        for v in deferred_vars
                    ]

            for t in range(T):
                s: Any = slots[t]
                h: float = slot_hours[t]

                c_val: float | None = pulp.value(charge[t])  # type: ignore[assignment]
                d_val: float | None = pulp.value(discharge[t])  # type: ignore[assignment]
                i_val: float | None = pulp.value(grid_import[t])  # type: ignore[assignment]
                e_val: float | None = pulp.value(grid_export[t])  # type: ignore[assignment]
                soc_val: float | None = pulp.value(soc[t + 1])  # type: ignore[assignment]

                # Per-device water heating results (task 2.10)
                water_heater_results: dict[str, float] = {}
                total_water_kw: float = 0.0
                water_heating_boost: dict[str, bool] = {}
                if water_enabled:
                    for heater in water_heaters:
                        d_wh = heater.id
                        w_val: float | None = pulp.value(water_heat[d_wh][t])  # type: ignore[assignment]
                        b_val: float | None = (
                            pulp.value(water_boost[d_wh][t])  # type: ignore[assignment]
                            if d_wh in water_boost
                            else None
                        )
                        device_kw: float = (
                            heater.power_kw if w_val is not None and w_val > 0.5 else 0.0
                        )
                        # Boost is active when boost variable is on (even if normal is also on)
                        is_boost: bool = b_val is not None and b_val > 0.5
                        if is_boost:
                            device_kw = heater.power_kw
                            water_heating_boost[d_wh] = True
                        water_heater_results[d_wh] = device_kw
                        total_water_kw += device_kw
                w_kw: float = total_water_kw  # aggregate (backward compat)

                # Per-device EV charging results
                ev_charger_results: dict[str, float] = {}
                total_ev_kw: float = 0.0
                for charger in plugged_chargers:
                    d = charger.id
                    ev_val: float | None = pulp.value(ev_energy[d][t])  # type: ignore[assignment]
                    h_ev_t = ev_slot_hours[t]
                    device_kw: float = ev_val / h_ev_t if ev_val is not None and h_ev_t > 0 else 0.0
                    ev_charger_results[d] = device_kw
                    total_ev_kw += device_kw
                ev_kw = total_ev_kw

                # Per-entry custom-entity results, keyed by priority-list rank (task 2.7)
                custom_entity_active_result: dict[str, bool] = {}
                for rank_str, _entry in custom_entity_items:
                    cev_val: float | None = pulp.value(custom_entity_active[rank_str][t])  # type: ignore[assignment]
                    custom_entity_active_result[rank_str] = cev_val is not None and cev_val > 0.5

                # Per-charger EV surplus results (task 2.7)
                ev_surplus_result: dict[str, float] = {}
                for charger_id, _charger, _reward in ev_surplus_items:
                    surplus_val: float | None = pulp.value(ev_surplus_kw[charger_id][t])  # type: ignore[assignment]
                    ev_surplus_result[charger_id] = surplus_val if surplus_val is not None else 0.0

                wear: float = (
                    (c_val + d_val) * config.wear_cost_sek_per_kwh * 0.5
                    if c_val is not None and d_val is not None
                    else 0.0
                )
                effective_export_price_result: float = (
                    s.export_price_sek_kwh - config.export_threshold_sek_per_kwh
                )
                cost: float = (
                    (i_val * s.import_price_sek_kwh)
                    - (e_val * effective_export_price_result)
                    + wear
                    if i_val is not None and e_val is not None
                    else 0.0
                )
                final_total_cost += cost

                result_slots.append(
                    KeplerResultSlot(
                        start_time=s.start_time,
                        end_time=s.end_time,
                        charge_kwh=c_val,  # type: ignore[arg-type]
                        discharge_kwh=d_val,  # type: ignore[arg-type]
                        grid_import_kwh=i_val,  # type: ignore[arg-type]
                        grid_export_kwh=e_val,  # type: ignore[arg-type]
                        soc_kwh=soc_val,  # type: ignore[arg-type]
                        cost_sek=cost,
                        import_price_sek_kwh=s.import_price_sek_kwh,
                        export_price_sek_kwh=s.export_price_sek_kwh,
                        water_heat_kw=w_kw,
                        water_heater_results=water_heater_results,
                        water_heating_boost=water_heating_boost,
                        custom_entity_active=custom_entity_active_result,
                        ev_charge_kw=ev_kw,
                        ev_charger_results=ev_charger_results,
                        ev_surplus_kw=ev_surplus_result,
                        duration_h=h,
                        is_optimal=True,
                    )
                )

            # Update the log with correct cost (since we calculated it in the loop)
            logger_perf = logging.getLogger("darkstar.performance")
            logger_perf.setLevel(logging.INFO)  # Ensure we see it
            logger_perf.info(
                "Kepler Solved: %d slots in %.3fs (Vars: %d, Const: %d) | Cost: %.2f",
                T,
                solve_duration,
                var_count,
                const_count,
                final_total_cost,
            )

        return KeplerResult(
            slots=result_slots,
            total_cost_sek=final_total_cost,
            is_optimal=is_optimal,
            status_msg=status,
            time_limit_hit=time_limit_hit,
            ev_deferred_kwh=ev_deferred_by_charger,
            ev_shortfall_kwh=ev_shortfall_by_charger,
        )
