"""
Planner Pipeline

Main orchestrator for the modular planner pipeline.
Coordinates Input → Strategy → Solver → Output flow.
"""

from __future__ import annotations

import asyncio
import copy
import logging
from dataclasses import replace
from pathlib import Path
from typing import TYPE_CHECKING, Any, cast

import pandas as pd
import pytz

if TYPE_CHECKING:
    from collections.abc import Mapping
    from datetime import datetime

    from ml.price_accuracy import ForecastAccuracy


from backend.core.ev_goal import (
    backfill_anchor_date,
    resolve_next_ready_by,
    resolve_previous_ready_by,
)
from backend.core.ev_power import (
    DEFAULT_NOMINAL_VOLTAGE_V,
    charger_power_limits,
    nominal_voltage_v,
)
from backend.core.vacation import resolve_vacation, vacation_slot_indices
from backend.core.version import get_version
from backend.core.water_heating import active_water_heaters, validate_water_heating_config
from backend.learning.learned_parameters import (
    ResolvedBattery,
    apply_to_config,
    resolve_effective_config,
)
from backend.learning.store import LearningStore
from backend.services import plan_archive
from ml.price_accuracy import load_forecast_accuracy
from planner.battery_limits import resolve_battery_power_limits
from planner.errors import PlannerError, PlannerErrorCode
from planner.inputs.data_prep import apply_safety_margins, normalize_timestamp, prepare_df
from planner.inputs.weather import fetch_temperature_forecast
from planner.output.schedule import DEFAULT_SCHEDULE_PATH, save_schedule_to_json
from planner.output.soc_target import apply_soc_target_percent
from planner.plan_store_status import clear_plan_store_failure, record_plan_store_failure
from planner.preflight import PRICE_HORIZON_MIN_HOURS, run_preflight
from planner.solver.adapter import (
    config_to_kepler_config,
    kepler_result_to_dataframe,
    planner_to_kepler_input,
    scale_first_slot_to_remaining,
)
from planner.solver.kepler import KeplerSolver
from planner.strategy.ev_deferral import (
    SLOT_MINUTES,
    DeferralPlan,
    build_deferral_plan,
    fetch_forecast_spot_sync,
    fetch_forecast_spot_with_horizon_sync,
    fetch_trailing_import_avg_sync,
    planned_by_day,
    read_deferral_settings,
    spot_to_import_price,
)
from planner.strategy.manual_plan import apply_manual_plan
from planner.strategy.price_reserve import PriceReserveInputs, ReserveSlot
from planner.strategy.s_index import (
    calculate_dynamic_s_index,
    calculate_probabilistic_s_index,
    calculate_safety_floor,
)
from planner.vacation_state import load_last_anti_legionella, save_last_anti_legionella


def _ev_delivered_today_kwh(
    db_path: str,
    charger_id: str,
    tz: pytz.BaseTzInfo,
    now: datetime,
    efficiency: float = 1.0,
) -> float | None:
    """One charger's energy delivered to the car since local midnight of ``now``.

    Per slot this is the recorded car-side energy where present, else the
    wallbox energy x ``efficiency`` (ev-charging-losses D3).

    Reads the per-charger ``ev_charger_observations`` rows (ev-per-charger-energy)
    for slots starting in ``[local midnight, now)``. ``now`` is the planner's
    effective time, so ``now_override`` is honoured. Returns None (unknown)
    when the charger has no rows in that window or the table is unreadable;
    there is no fallback to the unattributable ``slot_observations`` aggregate.
    """
    import sqlite3
    from datetime import datetime as _datetime, time

    local_now = now.astimezone(tz) if now.tzinfo else tz.localize(now)
    start_local = tz.localize(_datetime.combine(local_now.date(), time.min))
    try:
        conn = sqlite3.connect(db_path, timeout=10)
    except Exception:
        return None
    try:
        row = conn.execute(
            "SELECT SUM(COALESCE("
            "MIN(car_energy_kwh, energy_kwh + MAX(0.05, 0.05 * energy_kwh)), "
            "energy_kwh * ?)), COUNT(*) "
            "FROM ev_charger_observations "
            "WHERE charger_id = ? AND slot_start >= ? AND slot_start < ?",
            (efficiency, charger_id, start_local.isoformat(), local_now.isoformat()),
        ).fetchone()
    except Exception as exc:
        logger.debug("EV %s: per-charger delivered energy unavailable: %s", charger_id, exc)
        return None
    finally:
        conn.close()
    if not row or not row[1]:
        return None
    return float(row[0] or 0.0)


def _charge_efficiency(charger_cfg: dict[str, Any]) -> float:
    """Configured wall-to-car efficiency of a charger (ev-charging-losses)."""
    return float(charger_cfg.get("charge_efficiency", 0.95))


def _load_previous_schedule(schedule_path: Path = DEFAULT_SCHEDULE_PATH) -> list[dict[str, Any]]:
    """Load the previous schedule used for water-heater mid-block locking."""
    try:
        if not schedule_path.exists():
            logger.warning(
                "Previous schedule at %s is missing or empty; mid-block locking is unavailable",
                schedule_path,
            )
            return []

        import json

        with schedule_path.open(encoding="utf-8") as f:
            data = json.load(f)
        previous_schedule = data.get("schedule", [])
        if not previous_schedule:
            logger.warning(
                "Previous schedule at %s is missing or empty; mid-block locking is unavailable",
                schedule_path,
            )
        return previous_schedule
    except Exception as exc:
        logger.warning(
            "Failed to load previous schedule at %s for water locking: %s", schedule_path, exc
        )
        return []


def _detect_mid_block_slots(
    previous_schedule: list[dict[str, Any]],
    enabled_heater_ids: list[str],
    now_slot: pd.Timestamp,
    tz: pytz.BaseTzInfo,
    water_heater_states: list[dict[str, Any]] | None = None,
) -> dict[str, set[pd.Timestamp]]:
    """Return remaining scheduled slots for heaters active in the current block."""
    force_water_by_heater: dict[str, set[pd.Timestamp]] = {
        heater_id: set() for heater_id in enabled_heater_ids
    }
    if not previous_schedule or not enabled_heater_ids:
        return force_water_by_heater

    now_iso = now_slot.isoformat()
    current_idx = next(
        (
            index
            for index, slot in enumerate(previous_schedule)
            if slot["start_time"].startswith(now_iso[:16])
        ),
        -1,
    )
    if current_idx < 0:
        return force_water_by_heater

    active_state_by_id = {
        str(state.get("id")): state.get("active_heating")
        for state in (water_heater_states or [])
        if state.get("id")
    }
    current_slot = previous_schedule[current_idx]
    current_water_heaters: dict[str, Any] = current_slot.get("water_heaters", {})
    for heater_id in enabled_heater_ids:
        if active_state_by_id.get(heater_id) is False:
            continue
        heater_data: dict[str, Any] = current_water_heaters.get(heater_id, {})
        currently_heating = float(heater_data.get("heating_kw", 0.0)) > 0
        if not currently_heating:
            continue

        locked_slots = 0
        for slot_data in previous_schedule[current_idx:]:
            slot_water_heaters: dict[str, Any] = slot_data.get("water_heaters", {})
            slot_heater: dict[str, Any] = slot_water_heaters.get(heater_id, {})
            if float(slot_heater.get("heating_kw", 0.0)) <= 0:
                break
            ts = pd.Timestamp(slot_data["start_time"]).astimezone(tz)
            force_water_by_heater[heater_id].add(ts)
            locked_slots += 1

        logger.info(
            "Mid-block lock: heater %s is active - locking %d remaining slots.",
            heater_id,
            locked_slots,
        )

    return force_water_by_heater


MISSED_GOAL_GRACE_HOURS_DEFAULT = 4.0
# Percentage points below the target within which a missed goal is not chased
# by the grace window (0 = off). Applies only to the catch-up grace.
MISSED_GOAL_TOLERANCE_PERCENT_DEFAULT = 5.0
# SoC drop (percentage points) since the missed deadline that is still sensor
# jitter; a larger drop means the car was driven (no plug continuity).
EV_SOC_DROP_NOISE_PERCENT = 1.0


def _missed_goal_grace_hours(charger_cfg: dict[str, Any]) -> float:
    """Configured grace window in hours (absent/invalid -> default)."""
    raw = charger_cfg.get("missed_goal_grace_hours")
    try:
        return float(raw) if raw is not None else MISSED_GOAL_GRACE_HOURS_DEFAULT
    except (TypeError, ValueError):
        return MISSED_GOAL_GRACE_HOURS_DEFAULT


def _missed_goal_tolerance_percent(charger_cfg: dict[str, Any]) -> float:
    """Configured tolerance in percentage points (absent/invalid -> default, negative -> 0)."""
    raw = charger_cfg.get("missed_goal_tolerance_percent")
    try:
        value = float(raw) if raw is not None else MISSED_GOAL_TOLERANCE_PERCENT_DEFAULT
    except (TypeError, ValueError):
        return MISSED_GOAL_TOLERANCE_PERCENT_DEFAULT
    if value != value:  # NaN
        return MISSED_GOAL_TOLERANCE_PERCENT_DEFAULT
    return max(0.0, value)


def _soc_below_grace_threshold(charger_cfg: dict[str, Any], ha_state: dict[str, Any]) -> bool:
    """True when a live, non-stale SoC is below ``target - tolerance``."""
    current_soc = ha_state.get("soc_percent")
    target_soc = charger_cfg.get("target_soc_percent")
    if current_soc is None or target_soc is None or ha_state.get("soc_status") == "stale":
        return False
    return float(current_soc) < float(target_soc) - _missed_goal_tolerance_percent(charger_cfg)


def resolve_ev_grace_missed_deadline(
    charger_cfg: dict[str, Any],
    ha_state: dict[str, Any],
    now: datetime,
    tz: pytz.BaseTzInfo,
) -> datetime | None:
    """The missed ready-by a grace window could apply to, or None.

    Covers every grace precondition that does not depend on plug continuity:
    grace enabled, plugged (or last known plugged), live non-stale SoC below
    ``target - tolerance``, a previous ready-by inside the grace window, the
    goal not saved after it, and the grace not reaching the next regular
    ready-by.
    """
    from datetime import datetime as _datetime, timedelta

    grace_h = _missed_goal_grace_hours(charger_cfg)
    if grace_h <= 0 or not ha_state.get("plugged_in", False):
        return None
    if not _soc_below_grace_threshold(charger_cfg, ha_state):
        return None

    missed = resolve_previous_ready_by(charger_cfg, now, tz)
    if missed is None:
        return None
    if now.tzinfo is None:
        now = tz.localize(now)
    grace_end = missed + timedelta(hours=grace_h)
    if now >= grace_end:
        return None

    # A goal set after the deadline it would have "missed" never missed it.
    last_updated = charger_cfg.get("last_updated")
    if last_updated:
        try:
            updated_dt = _datetime.fromisoformat(str(last_updated))
            if updated_dt.tzinfo is None:
                updated_dt = tz.localize(updated_dt)
            if updated_dt > missed:
                return None
        except (TypeError, ValueError):
            pass

    next_deadline = resolve_next_ready_by(charger_cfg, now, tz)
    if next_deadline is not None and next_deadline <= grace_end:
        return None
    return missed


def resolve_ev_effective_deadline(
    charger_cfg: dict[str, Any],
    ha_state: dict[str, Any],
    now: datetime,
    tz: pytz.BaseTzInfo,
) -> tuple[datetime | None, bool]:
    """Resolve a plugged-in charger's deadline, honouring the missed-goal grace.

    Returns ``(deadline, in_grace)``. Normally this is the goal's next regular
    ready-by. When the most recent ready-by has passed less than
    ``missed_goal_grace_hours`` ago, the live (non-stale) SoC is below
    ``target - missed_goal_tolerance_percent`` and the charger was plugged in
    continuously across that deadline, the goal stays active with
    ``missed + grace`` as the effective deadline, capped at the next regular
    ready-by (ev-missed-goal-recovery).

    Continuity: a ``ha_state["plug_session_start"]`` later than ``missed`` is a
    replug (car left and returned) and gets no grace. Otherwise (start
    ``<= missed``, or unknown) ``ha_state["soc_at_missed_deadline"]`` decides: a
    drop beyond ``EV_SOC_DROP_NOISE_PERCENT`` means the car was driven (a saved
    session restored after a restart can look continuous even if the car left
    while Darkstar was down); without that value the plugged state alone decides. An unreachable charger reports its last
    known plug state in ``plugged_in``. ``missed_goal_grace_hours: 0`` disables
    the grace window.
    """
    next_deadline = resolve_next_ready_by(charger_cfg, now, tz)

    missed = resolve_ev_grace_missed_deadline(charger_cfg, ha_state, now, tz)
    if missed is None:
        return next_deadline, False

    session_start = ha_state.get("plug_session_start")
    if session_start is not None:
        if session_start.tzinfo is None:
            session_start = tz.localize(session_start)
        if session_start > missed:
            return next_deadline, False
    deadline_soc = ha_state.get("soc_at_missed_deadline")
    if (
        deadline_soc is not None
        and float(deadline_soc) - float(ha_state["soc_percent"]) > EV_SOC_DROP_NOISE_PERCENT
    ):
        return next_deadline, False

    from datetime import timedelta

    return missed + timedelta(hours=_missed_goal_grace_hours(charger_cfg)), True


async def _load_soc_at_missed_deadline(
    charger_cfg: dict[str, Any],
    ha_state: dict[str, Any],
    now: datetime,
    tz: pytz.BaseTzInfo,
) -> dict[str, Any]:
    """Add ``soc_at_missed_deadline`` to ``ha_state`` when the grace decision needs it.

    Only when a grace window would otherwise apply (a replug after the missed
    deadline already denies it), so the common path makes no HA call. A failed or empty
    history read leaves the key absent (legacy behaviour).
    """
    if "soc_at_missed_deadline" in ha_state:
        return ha_state
    soc_sensor = charger_cfg.get("soc_sensor")
    if not soc_sensor:
        return ha_state
    missed = resolve_ev_grace_missed_deadline(charger_cfg, ha_state, now, tz)
    if missed is None:
        return ha_state
    session_start = ha_state.get("plug_session_start")
    if session_start is not None:
        if session_start.tzinfo is None:
            session_start = tz.localize(session_start)
        if session_start > missed:
            return ha_state
    from backend.core.ha_client import get_sensor_value_at

    try:
        soc_then = await get_sensor_value_at(str(soc_sensor), missed)
    except Exception as exc:
        logger.warning("EV %s: SoC history read failed: %s", charger_cfg.get("id", ""), exc)
        return ha_state
    if soc_then is None:
        return ha_state
    return {**ha_state, "soc_at_missed_deadline": soc_then}


def _ev_plannable(state: dict[str, Any]) -> bool:
    """A charger the solver plans goal charging for: plugged, or assumed plugged.

    Assumed-plugged chargers (unplugged, active goal, known last SoC) are
    planned as if connected so the plan shows what will happen once the car
    is plugged in; the executor never acts on them until it is.
    """
    return bool(state.get("plugged_in") or state.get("assumed_plugged"))


def _resolve_ev_charger_plan_state(
    ev_cfg_item: dict[str, Any],
    ha_state: dict[str, Any],
    persisted_goal: dict[str, Any],
    now_dt: datetime,
    tz: pytz.BaseTzInfo,
    sqlite_path: str,
) -> dict[str, Any]:
    """Per-charger planning state (deadline, required kWh, plug/assumed flags).

    Plugged chargers resolve their deadline (with the missed-goal grace). A
    plugged charger whose SoC sensor is configured but whose resolved SoC is
    ``stale`` (ev-soc-staleness) gets no required energy: goal charging is
    suspended until a valid reading returns.
    Unplugged chargers with an active goal and a known last SoC (live or
    carried, else ``persisted_goal["current_soc_percent"]``, regardless of
    its age) are planned as assumed plugged (ev-goal-lifecycle-feedback D7);
    without a known SoC they are not planned. The executor never acts on an
    unplugged charger, and the plug-in replan re-plans from the real SoC.
    """
    charger_id = ev_cfg_item.get("id", "")
    plugged_in = bool(ha_state.get("plugged_in", False))
    deadline: datetime | None = None
    required_kwh: float | None = None
    keep_on_after_target = bool(ev_cfg_item.get("keep_on_after_target", False))
    soc_for_plan = ha_state.get("soc_percent")
    soc_status = ha_state.get("soc_status")
    assumed_plugged = False
    soc_suspended = False

    in_grace = False
    if plugged_in:
        deadline, in_grace = resolve_ev_effective_deadline(ev_cfg_item, ha_state, now_dt, tz)
        if in_grace and deadline is not None:
            logger.info(
                "EV %s: goal %s%% by %s missed (SoC=%.1f%%), still plugged in - "
                "grace window active, effective deadline %s",
                charger_id,
                ev_cfg_item.get("target_soc_percent"),
                ev_cfg_item.get("ready_by"),
                float(ha_state.get("soc_percent") or 0.0),
                deadline.strftime("%Y-%m-%d %H:%M"),
            )
        if deadline is not None:
            required_kwh = _calculate_required_kwh(ev_cfg_item, ha_state, sqlite_path, tz, now_dt)
        if deadline is not None and required_kwh is None:
            soc_suspended = True
            logger.warning(
                "EV %s: SoC unavailable (status=%s, last reading %s min ago) - "
                "goal charging suspended",
                charger_id,
                soc_status or "stale",
                f"{float(ha_state['soc_age_minutes']):.0f}"
                if ha_state.get("soc_age_minutes") is not None
                else "n/a",
            )
        elif deadline is not None:
            logger.info(
                "EV %s: SoC=%.1f%%, Plugged=%s, Target=%d%%, "
                "Required=%.2f kWh, ReadyBy=%s, Deadline=%s",
                charger_id,
                ha_state.get("soc_percent") or 0.0,
                plugged_in,
                ev_cfg_item.get("target_soc_percent"),
                required_kwh or 0.0,
                ev_cfg_item.get("ready_by"),
                deadline.strftime("%Y-%m-%d %H:%M"),
            )
        else:
            logger.info(
                "EV %s: SoC=%.1f%%, Plugged=%s, no active deadline",
                charger_id,
                ha_state.get("soc_percent") or 0.0,
                plugged_in,
            )
    elif ev_cfg_item.get("target_soc_percent") is not None:
        # Assumed-plugged planning (ev-goal-lifecycle-feedback D7):
        # plan the goal as if connected, from the live SoC if HA still
        # reports it, else the last persisted reading. No SoC known ->
        # not planned (never a fabricated SoC).
        if soc_for_plan is None:
            soc_for_plan = persisted_goal.get("current_soc_percent")
        candidate_deadline = resolve_next_ready_by(ev_cfg_item, now_dt, tz)
        if soc_for_plan is None:
            if candidate_deadline is not None:
                logger.info(
                    "EV %s: unplugged with a goal but no known SoC - not planned",
                    charger_id,
                )
        elif candidate_deadline is not None:
            candidate_required = _calculate_required_kwh(
                ev_cfg_item,
                {**ha_state, "soc_percent": float(soc_for_plan)},
                sqlite_path,
                tz,
                now_dt,
            )
            if candidate_required is not None and candidate_required > 0:
                deadline = candidate_deadline
                required_kwh = candidate_required
                assumed_plugged = True
                logger.info(
                    "EV %s: unplugged, planning as assumed plugged "
                    "(SoC=%.1f%%, Required=%.2f kWh, Deadline=%s)",
                    charger_id,
                    float(soc_for_plan),
                    required_kwh,
                    deadline.strftime("%Y-%m-%d %H:%M"),
                )

    return {
        "id": charger_id,
        "soc_percent": soc_for_plan,
        "soc_status": soc_status,
        "soc_suspended": soc_suspended,
        "plugged_in": plugged_in,
        "assumed_plugged": assumed_plugged,
        "unreachable": bool(ha_state.get("unreachable", False)),
        "power_kw": ha_state.get("power_kw"),
        "deadline": deadline,
        "required_kwh": required_kwh,
        "keep_on_after_target": keep_on_after_target,
        "missed_goal_grace": in_grace,
        # Next regular ready-by: bounds the price window of a grace target's penalty.
        "next_deadline": resolve_next_ready_by(ev_cfg_item, now_dt, tz) if in_grace else None,
        "deferral_tiers": [],
        "deferral_price_source": None,
        "effective_margin_percent": None,
        "planned_by_day": [],
    }


def _calculate_required_kwh(
    charger_cfg: dict[str, Any],
    ha_state: dict[str, Any],
    db_path: str | None,
    tz: pytz.BaseTzInfo,
    now: datetime | None = None,
) -> float | None:
    """Compute remaining kWh required to reach target SoC.

    With a resolved SoC (``live`` or ``carried``, ev-soc-staleness),
    ``required_kwh = max(0, (target - soc)/100 * capacity)`` — the SoC already
    reflects charging progress, so delivered-today is NOT subtracted on top.

    When a SoC sensor is configured but no resolved SoC exists (``stale``),
    returns None: goal charging is suspended rather than planned against a
    fabricated SoC.

    Only when no SoC sensor is configured at all is the SoC-less estimate
    ``target/100 * capacity`` used, minus this charger's own delivered-today
    energy (ev-per-charger-energy). Unknown delivered energy is not subtracted.
    """
    target_soc = float(charger_cfg.get("target_soc_percent", 80))
    capacity = float(charger_cfg.get("battery_capacity_kwh") or 0.0)
    current_soc = ha_state.get("soc_percent")

    if current_soc is not None:
        return max(0.0, (target_soc - float(current_soc)) / 100.0 * capacity)

    if charger_cfg.get("soc_sensor"):
        return None

    required = max(0.0, target_soc / 100.0 * capacity)
    if not db_path:
        return required
    from datetime import datetime as _datetime

    charger_id = str(charger_cfg.get("id", ""))
    delivered = _ev_delivered_today_kwh(
        db_path, charger_id, tz, now or _datetime.now(tz), _charge_efficiency(charger_cfg)
    )
    if delivered is None:
        return required
    return max(0.0, required - delivered)


def _ev_charger_status(
    plugged_in: bool,
    deadline: datetime | None,
    required_kwh: float | None,
    max_kw: float,
    now: datetime,
) -> str:
    """Classify a charger per ``status ∈ {on_track, behind, complete, idle}``.

    ``on_track``  — target deliverable before the deadline at the configured power.
    ``behind``    — physically cannot reach the target in the remaining time.
    ``complete``  — required energy already met (no charge needed).
    ``idle``      — not plugged in, or no active goal/deadline.
    """

    if not plugged_in or deadline is None or required_kwh is None:
        return "idle"
    if required_kwh <= 0.0:
        return "complete"
    seconds_left = (deadline - now).total_seconds()
    if seconds_left <= 0.0:
        return "behind"
    deliverable = max_kw * (seconds_left / 3600.0)
    return "on_track" if deliverable + 1e-6 >= required_kwh else "behind"


def _apply_keep_on_after_target(
    result: Any,
    ev_states: list[dict[str, Any]],
    ev_chargers_cfg: list[dict[str, Any]],
    now: datetime,
    voltage: float = DEFAULT_NOMINAL_VOLTAGE_V,
) -> None:
    """Post-solve keep-on-standby flag for ``keep_on_after_target``.

    When a charger has ``keep_on_after_target=True`` and its resolved SoC
    (``live`` or ``carried``) is at or above the goal's target SoC — any target,
    not only 100% — the solver schedules no EV slots (``required_kwh=0``).
    This sets ``slot.ev_keep_on[charger_id] = True`` on each upcoming slot
    (``now < end_time <= deadline``) so the executor keeps the charger
    connected as a standby supply for EV ambient/cabin/preconditioning loads;
    the car's own charge limit gates actual battery draw. The flag carries no
    planned energy: ``ev_charger_results``/``ev_charge_kw`` are left untouched
    (0 from the solver), so schedule totals stay energy-consistent. After the
    ready-by deadline the charger idles (no flag). A stale SoC never flags.
    """
    cfg_by_id = {str(c.get("id", "")): c for c in ev_chargers_cfg}
    keep_on_map: dict[str, Any] = {}
    for state in ev_states:
        if not state.get("keep_on_after_target"):
            continue
        charger_id = str(state.get("id", ""))
        cfg = cfg_by_id.get(charger_id, {})
        target = cfg.get("target_soc_percent")
        soc = state.get("soc_percent")
        if target is None or soc is None or state.get("soc_status") == "stale":
            continue
        if float(soc) < float(target):
            continue
        deadline = state.get("deadline")
        if deadline is None or deadline <= now:
            continue
        if charger_power_limits(cfg, voltage)[1] <= 0:
            continue
        keep_on_map[charger_id] = deadline

    if not keep_on_map:
        return

    for slot in result.slots:
        if slot.end_time <= now:
            continue
        for charger_id, deadline in keep_on_map.items():
            if slot.end_time <= deadline:
                slot.ev_keep_on[charger_id] = True
    logger.info(
        "keep_on_after_target: standby flag active for %d charger(s) until ready-by",
        len(keep_on_map),
    )


EV_SHORTFALL_EPS_KWH = 0.01


def compute_ev_goal_diagnostics(
    result: Any,
    input_slots: list[Any],
    ev_states: list[dict[str, Any]],
    ev_chargers_cfg: list[dict[str, Any]],
    max_import_kw: float | None,
    now: datetime,
    first_slot_remaining_h: float | None = None,
    voltage: float = DEFAULT_NOMINAL_VOLTAGE_V,
    deferred_kwh_by_charger: dict[str, list[float]] | None = None,
) -> dict[str, dict[str, Any]]:
    """Per-charger goal diagnostics: required / scheduled / shortfall / reason.

    Computed for every plugged-in charger with an active goal (required_kwh > 0
    and a deadline). When shortfall exceeds EV_SHORTFALL_EPS_KWH, the reason is
    classified over the eligible slots (end > now, end <= deadline; ``now`` is
    the real time, not the floored slot start):

    - ``deadline_too_close``: no eligible slot exists, or the eligible time
      (the in-progress slot counts only its remaining time) at the charger's
      maximum power, after charging efficiency, cannot cover the requirement.
    - ``grid_limit``: in every eligible slot the grid import headroom (max
      import minus house load, water heating and other EV energy) is below the
      charger's minimum energy per slot. Battery discharge is blocked while the
      EV charges, so the grid has to cover all of it.
    - ``cost_tradeoff``: anything else.

    The reason is display-only; combined causes fall back to ``cost_tradeoff``.

    Energy the solver deferred to post-horizon slots (priced cheaper than the
    in-horizon options) is reported as ``deferred_kwh`` and is never a
    shortfall: a goal fully deferred by price is on plan, not at risk.
    """
    cfg_by_id = {str(c.get("id", "")): c for c in ev_chargers_cfg}
    load_by_start = {s.start_time: float(s.load_kwh) for s in input_slots}
    diagnostics: dict[str, dict[str, Any]] = {}
    solver_shortfall_by_charger: dict[str, float] = getattr(result, "ev_shortfall_kwh", None) or {}

    for state in ev_states:
        required_kwh = state.get("required_kwh")
        deadline = state.get("deadline")
        if not _ev_plannable(state) or required_kwh is None or deadline is None:
            continue
        if required_kwh <= 0:
            continue

        charger_id = str(state.get("id", ""))
        scheduled_kwh = 0.0
        for i, s in enumerate(result.slots):
            slot_h = (s.end_time - s.start_time).total_seconds() / 3600.0
            # Slot-0 kW is reported over the remaining time only (partial slot).
            if i == 0 and first_slot_remaining_h is not None:
                slot_h = min(slot_h, first_slot_remaining_h)
            scheduled_kwh += s.ev_charger_results.get(charger_id, 0.0) * slot_h
        deferred_kwh = sum((deferred_kwh_by_charger or {}).get(charger_id, []))
        solver_shortfall = solver_shortfall_by_charger.get(charger_id)
        shortfall_kwh = max(
            0.0,
            float(solver_shortfall)
            if solver_shortfall is not None
            else float(required_kwh) - scheduled_kwh - deferred_kwh,
        )

        reason: str | None = None
        if shortfall_kwh > EV_SHORTFALL_EPS_KWH:
            cfg = cfg_by_id.get(charger_id, {})
            min_power_kw = charger_power_limits(cfg, voltage)[0]
            max_power_kw = charger_power_limits(cfg, voltage)[1]
            efficiency = float(cfg.get("charge_efficiency", 0.95))
            # Real now: the in-progress slot is eligible with only its remaining
            # time; the deadline must lie after now.
            eligible: list[tuple[Any, float]] = []
            for i, s in enumerate(result.slots):
                if s.end_time <= now or s.end_time > deadline:
                    continue
                slot_h = (s.end_time - s.start_time).total_seconds() / 3600.0
                if i == 0 and first_slot_remaining_h is not None:
                    slot_h = min(slot_h, first_slot_remaining_h)
                eligible.append((s, slot_h))
            if not eligible or sum(h for _, h in eligible) * max_power_kw * efficiency < float(
                required_kwh
            ):
                reason = "deadline_too_close"
            elif max_import_kw is not None and all(
                _grid_headroom_kwh(s, charger_id, max_import_kw, load_by_start) < min_power_kw * h
                for s, h in eligible
            ):
                reason = "grid_limit"
            else:
                reason = "cost_tradeoff"

        diagnostics[charger_id] = {
            "required_kwh": round(float(required_kwh), 3),
            "scheduled_kwh": round(scheduled_kwh, 3),
            "deferred_kwh": round(deferred_kwh, 3),
            "shortfall_kwh": round(shortfall_kwh, 3) if reason else 0.0,
            "reason": reason,
            "deadline": deadline.isoformat(),
            "max_import_kw": max_import_kw,
            # Shortfall of a grace target is grace shortfall, not a missed regular goal.
            "missed_goal_grace": bool(state.get("missed_goal_grace", False)),
        }

    return diagnostics


def _grid_headroom_kwh(
    slot: Any, charger_id: str, max_import_kw: float, load_by_start: dict[Any, float]
) -> float:
    """Grid import energy left in a slot after house load, water heating and other EVs."""
    hours = (slot.end_time - slot.start_time).total_seconds() / 3600.0
    other_ev_kw = sum(kw for cid, kw in slot.ev_charger_results.items() if cid != charger_id)
    used_kwh = load_by_start.get(slot.start_time, 0.0) + (slot.water_heat_kw + other_ev_kw) * hours
    return max_import_kw * hours - used_kwh


def _warn_on_zero_scheduled_active_goals(
    result: Any,
    ev_states: list[dict[str, Any]],
    ev_chargers_cfg: list[dict[str, Any]],
    diagnostics: dict[str, dict[str, Any]] | None = None,
    voltage: float = DEFAULT_NOMINAL_VOLTAGE_V,
    first_slot_remaining_h: float | None = None,
) -> None:
    """Loudly report an active EV goal that produced zero planned energy.

    A charger with ``required_kwh > 0`` and a resolved deadline should never
    silently convert entirely to shortfall — log a WARNING naming the
    charger, the required kWh, the diagnostics reason and the minimum
    schedulable chunk. Planned surplus counts as planned energy. A goal the
    solver deliberately deferred to cheaper post-horizon slots is on plan and
    only logged at INFO.
    """
    cfg_by_id = {str(c.get("id", "")): c for c in ev_chargers_cfg}
    deferred_by_charger: dict[str, list[float]] = getattr(result, "ev_deferred_kwh", {}) or {}

    for state in ev_states:
        required_kwh = state.get("required_kwh")
        deadline = state.get("deadline")
        if required_kwh is None or deadline is None or required_kwh <= 0:
            continue

        charger_id = str(state.get("id", ""))
        total_planned_kwh = sum(
            (s.ev_charger_results.get(charger_id, 0.0) + s.ev_surplus_kw.get(charger_id, 0.0))
            * ((s.end_time - s.start_time).total_seconds() / 3600.0)
            for s in result.slots
        )
        if total_planned_kwh > 1e-6:
            continue

        deferred_kwh = sum(deferred_by_charger.get(charger_id, []))
        if deferred_kwh > 1e-6:
            logger.info(
                "EV %s: no in-horizon charging planned; %.2f of %.2f kWh deferred to "
                "cheaper post-horizon slots before %s (price source=%s)",
                charger_id,
                deferred_kwh,
                required_kwh,
                deadline,
                state.get("deferral_price_source"),
            )
            continue

        cfg = cfg_by_id.get(charger_id, {})
        # A partial slot 0 is the only schedulable slot when little time remains,
        # so its minimum chunk scales with the time left in it.
        chunk_h = 0.25
        if first_slot_remaining_h is not None and first_slot_remaining_h < chunk_h:
            chunk_h = max(first_slot_remaining_h, 0.0)
        min_chunk_kwh = charger_power_limits(cfg, voltage)[0] * chunk_h
        reason = ((diagnostics or {}).get(charger_id) or {}).get("reason") or "unknown"
        logger.warning(
            "EV %s: active goal (required=%.2f kWh, deadline=%s) produced ZERO "
            "scheduled charging — reason=%s, min_chunk_kwh=%.3f",
            charger_id,
            required_kwh,
            deadline,
            reason,
            min_chunk_kwh,
        )


# (charger_id, goal fingerprint) pairs already warned about a ready-by set
# without a target SoC; the warning is logged once per goal state per process.
_warned_incomplete_goals: set[tuple[str, tuple[Any, ...]]] = set()


def merge_ev_goals_from_state(
    ev_chargers_cfg_raw: list[dict[str, Any]],
    ev_state_data: dict[str, dict[str, Any]],
) -> list[dict[str, Any]]:
    """Merge each charger's config (hardware facts) with its goal from the state file.

    Goals live ONLY in the state file (dashboard/API/HA are the sole source of
    truth) — a charger with no state-file goal has no goal (all goal fields
    are ``None``), never a config fallback.
    """
    merged: list[dict[str, Any]] = []
    for ev_cfg_item in ev_chargers_cfg_raw:
        charger_id = ev_cfg_item.get("id", "")
        charger_state = ev_state_data.get(charger_id, {})
        goal_cfg = dict(ev_cfg_item)
        if charger_state and charger_state.get("target_soc_percent") is not None:
            goal_cfg["target_soc_percent"] = charger_state.get("target_soc_percent")
            goal_cfg["ready_by"] = charger_state.get("ready_by")
            goal_cfg["repeat"] = charger_state.get("repeat")
            goal_cfg["ready_by_date"] = charger_state.get("ready_by_date")
            goal_cfg["n_days"] = charger_state.get("n_days")
            goal_cfg["anchor_date"] = charger_state.get("anchor_date")
            goal_cfg["last_updated"] = charger_state.get("last_updated")
            goal_cfg["keep_on_after_target"] = bool(
                charger_state.get("keep_on_after_target", False)
            )
            logger.debug(
                "EV %s: using goal from state file (target_soc_percent=%s, ready_by=%s, repeat=%s)",
                charger_id,
                goal_cfg["target_soc_percent"],
                goal_cfg["ready_by"],
                goal_cfg["repeat"],
            )
        else:
            goal_cfg["target_soc_percent"] = None
            goal_cfg["ready_by"] = None
            goal_cfg["repeat"] = None
            goal_cfg["ready_by_date"] = None
            goal_cfg["n_days"] = None
            goal_cfg["anchor_date"] = None
            goal_cfg["last_updated"] = None
            goal_cfg["keep_on_after_target"] = False
            fingerprint = (
                charger_state.get("ready_by"),
                charger_state.get("ready_by_date"),
                charger_state.get("repeat"),
                charger_state.get("last_updated"),
            )
            if charger_state and charger_state.get("ready_by"):
                # A ready-by with no target SoC is a half-set goal: the whole
                # goal is dropped here, which reads downstream as "no active
                # deadline" and looks identical to no goal at all. Say so, so
                # it is diagnosable from the log instead of silent — once per
                # goal state, not on every planner run.
                warn_key = (str(charger_id), fingerprint)
                if warn_key in _warned_incomplete_goals:
                    logger.debug("EV %s: incomplete goal (already warned)", charger_id)
                else:
                    _warned_incomplete_goals.add(warn_key)
                    logger.warning(
                        "EV %s: ready-by %s is set but no target SoC is - the goal is "
                        "incomplete and no charging will be planned. Set a target SoC "
                        "for this charger in Darkstar or via its ha_target_soc_entity.",
                        charger_id,
                        charger_state.get("ready_by"),
                    )
            else:
                logger.debug("EV %s: no goal set in the dashboard - charger inert", charger_id)
        merged.append(goal_cfg)
    return merged


def _persist_ev_multi_day_state(
    ev_states: list[dict[str, Any]],
    ev_chargers_cfg: list[dict[str, Any]],
    sqlite_path: str,
    tz: pytz.BaseTzInfo,
    now: datetime,
    voltage: float = DEFAULT_NOMINAL_VOLTAGE_V,
    *,
    goals_read_at: datetime,
) -> None:
    """Merge per-charger progress into ``data/ev_multi_day_state.json``.

    Goal fields (``target_soc_percent``, ``ready_by``, ``repeat``,
    ``ready_by_date``, ``n_days``, ``anchor_date``, ``keep_on_after_target``,
    ``source``, ``last_updated``) belong to the dashboard/API/HA and are
    preserved verbatim — the planner never invents or derives a goal from
    config and never touches ``last_updated``. The one exception is the
    legacy ``every_n_days`` backfill: a goal without ``anchor_date`` gets its
    current ``last_updated``-derived anchor persisted so the cycle is locked. Progress
    fields (``deadline``, ``required_kwh``, ``delivered_kwh``,
    ``remaining_kwh``, ``planned_by_day``, ``deferral_price_source``,
    ``effective_margin_percent``, ``status``, ``last_planned_at``) are
    refreshed for chargers processed this run. Legacy ``daily_quota_kwh`` /
    ``quota_schedule`` keys are dropped (the entry is rebuilt).
    Chargers with no goal, or not processed this run (disabled/skipped), keep
    their existing entry untouched — this is a merge, not a replace.

    ``last_planned_at`` is ``goals_read_at``: the wall-clock instant the run
    read the goals (not the floored slot time ``now``). The API treats a goal
    as pending while its wall-clock ``last_updated`` is later than this.
    """
    from backend.core.ev_plug import EV_PLUG_SESSION_STATE_KEY
    from backend.core.ev_state import update_ev_state

    cfg_by_id = {str(c.get("id", "")): c for c in ev_chargers_cfg}

    def _mutate(existing_state: dict[str, dict[str, Any]]) -> None:
        for state in ev_states:
            charger_id = str(state.get("id", ""))
            existing_charger = existing_state.get(charger_id, {})

            if existing_charger.get("target_soc_percent") is None:
                # No goal set for this charger (dashboard is the sole source of
                # truth) — nothing to persist.
                continue

            cfg = cfg_by_id.get(charger_id, {})
            deadline = state.get("deadline")
            required_kwh = state.get("required_kwh")
            max_kw = charger_power_limits(cfg, voltage)[1]
            capacity = float(cfg.get("battery_capacity_kwh") or 0.0)
            # A missing SoC keeps the last persisted reading (assumed-plugged
            # planning reads it back); it is never written as 0%.
            soc_raw = state.get("soc_percent")
            current_soc: float | None = (
                float(soc_raw)
                if soc_raw is not None
                else existing_charger.get("current_soc_percent")
            )

            delivered_kwh: float | None = None
            if sqlite_path:
                delivered_kwh = _ev_delivered_today_kwh(
                    sqlite_path, charger_id, tz, now, _charge_efficiency(cfg)
                )
            remaining_kwh = None if required_kwh is None else max(0.0, required_kwh)

            margin = state.get("effective_margin_percent")
            goal_view = dict(existing_charger)
            backfill_anchor_date(goal_view, tz)

            new_entry: dict[str, Any] = {
                # Goal fields: preserved verbatim, never derived from config.
                "target_soc_percent": existing_charger.get("target_soc_percent"),
                "ready_by": existing_charger.get("ready_by"),
                "repeat": existing_charger.get("repeat"),
                "ready_by_date": existing_charger.get("ready_by_date"),
                "n_days": existing_charger.get("n_days"),
                "anchor_date": goal_view.get("anchor_date"),
                "keep_on_after_target": bool(existing_charger.get("keep_on_after_target", False)),
                "source": existing_charger.get("source"),
                "last_updated": existing_charger.get("last_updated"),
                # Progress fields: refreshed every run this charger is processed.
                "deadline": deadline.isoformat() if deadline else None,
                "required_kwh": round(float(required_kwh), 3) if required_kwh is not None else None,
                "delivered_kwh": round(delivered_kwh, 3) if delivered_kwh is not None else None,
                "remaining_kwh": round(float(remaining_kwh), 3)
                if remaining_kwh is not None
                else None,
                "current_soc_percent": round(float(current_soc), 2)
                if current_soc is not None
                else None,
                "soc_suspended": bool(state.get("soc_suspended", False)),
                "battery_capacity_kwh": capacity,
                "planned_by_day": state.get("planned_by_day") or [],
                "deferral_price_source": state.get("deferral_price_source"),
                "effective_margin_percent": round(float(margin), 2) if margin is not None else None,
                "status": _ev_charger_status(
                    bool(state.get("plugged_in", False)),
                    deadline,
                    required_kwh,
                    max_kw,
                    now,
                ),
                "missed_goal_grace": bool(state.get("missed_goal_grace", False)),
                "assumed_plugged": bool(state.get("assumed_plugged", False)),
                "last_planned_at": goals_read_at.isoformat(),
            }
            # The executor's active manual charge (ev-manual-charge) shares
            # this entry; it is not the planner's to drop.
            if "manual_charge" in existing_charger:
                new_entry["manual_charge"] = existing_charger["manual_charge"]
            # Likewise the plug session (ev-missed-goal-recovery plug continuity).
            if EV_PLUG_SESSION_STATE_KEY in existing_charger:
                new_entry[EV_PLUG_SESSION_STATE_KEY] = existing_charger[EV_PLUG_SESSION_STATE_KEY]
            existing_state[charger_id] = new_entry

    try:
        update_ev_state(_mutate)
        logger.debug("Persisted EV multi-day state for %d charger(s)", len(ev_states))
    except Exception as exc:
        logger.warning("Failed to persist EV multi-day state: %s", exc)


logger = logging.getLogger("darkstar.planner")

# A price-reserve strategy event is logged only when the applied reserve moves by this much.
PRICE_RESERVE_EVENT_DELTA_KWH = 1.0


def _fetch_unseen_forecast_sync(
    db_path: str, start: datetime, end: datetime, tz: pytz.BaseTzInfo
) -> tuple[dict[datetime, tuple[float, int]], str | None]:
    """Latest-issue ``(spot_p50, days_ahead)`` per slot start in ``[start, end)`` plus the issue.

    Raises on DB errors so the caller can degrade to the deficit-based floor.
    """
    import sqlite3

    spots = fetch_forecast_spot_with_horizon_sync(db_path, start, end, tz)
    if not spots:
        return spots, None
    conn = sqlite3.connect(db_path, timeout=30)
    try:
        row = conn.execute(
            """
            SELECT MAX(issue_timestamp)
            FROM price_forecasts
            WHERE slot_start >= ? AND slot_start < ? AND spot_p50 IS NOT NULL
            """,
            (start.isoformat(), end.isoformat()),
        ).fetchone()
    finally:
        conn.close()
    return spots, (str(row[0]) if row and row[0] else None)


def _load_accuracy_by_horizon_sync(db_path: str, horizons: set[int]) -> dict[int, ForecastAccuracy]:
    """Shared forecast accuracy per horizon (always includes D+1, the fallback horizon)."""
    return {h: load_forecast_accuracy(db_path, h) for h in sorted(horizons | {1})}


def _resolve_accuracy(
    horizon: int, accuracy: Mapping[int, ForecastAccuracy]
) -> tuple[int, ForecastAccuracy] | None:
    """Own-horizon accuracy if usable, else D+1 (a lower bound), else ``None``."""
    for candidate in (horizon, 1):
        acc = accuracy.get(candidate)
        if acc is not None and acc.ok and acc.bias is not None:
            return candidate, acc
    return None


def forecast_slot_horizons(price_data: list[dict[str, Any]], tz_name: str) -> dict[datetime, int]:
    """Slot start to forecast horizon for the forecast-sourced slots of ``price_data``.

    Slots with ``price_source == "forecast"`` use their carried ``forecast_days_ahead``
    (horizon 1 when absent or invalid). Published (Nordpool) slots are not included.
    """
    horizons: dict[datetime, int] = {}
    for entry in price_data:
        if entry.get("price_source") != "forecast":
            continue
        start = normalize_timestamp(entry.get("start_time"), tz_name)
        if not isinstance(start, pd.Timestamp):
            continue
        try:
            horizon = int(entry.get("forecast_days_ahead") or 1)
        except (TypeError, ValueError):
            horizon = 1
        horizons[start.to_pydatetime()] = max(1, horizon)
    return horizons


async def build_price_reserve_inputs(
    active_config: dict[str, Any],
    df: pd.DataFrame,
    now_slot: pd.Timestamp,
    price_horizon_end: pd.Timestamp | None,
    timezone_name: str,
    current_soc_kwh: float,
    forecast_slot_starts: Mapping[datetime, int] | None = None,
) -> PriceReserveInputs | None:
    """Gather the price reserve inputs; ``None`` when price forecasting is disabled.

    Known-window slots are the planner's own import prices from the current slot to
    the end of the published-price horizon. Unseen-window prices are the latest
    ``spot_p50`` forecasts for the 24 h after that horizon, converted with the
    user's pricing (VAT, tax, flat or time-of-use transfer fee). The forecast read
    runs off the event loop; a failure is reported through ``error`` (the run
    continues with the deficit-based floor).

    Every forecast-sourced price is de-biased with the measured bias of its own
    horizon (shared accuracy function, D+1 then no correction as fallbacks): the
    unseen-window spots and the known-window slots in ``forecast_slot_starts`` (slot
    start to horizon, the D+1 fallback slots before tomorrow's prices are published).
    Published slots are never touched, and only these reserve inputs change: the
    planner df and the solver keep the uncorrected prices. The typical forecast error
    (largest de-biased MAE of the horizons used) is returned in the import-price
    domain for the noise gate. Accuracy failures never raise: no correction applies.
    """
    if not active_config.get("price_forecast", {}).get("enabled", False):
        return None

    battery_cfg = active_config.get("system", {}).get("battery", active_config.get("battery", {}))
    max_charge_kw, max_discharge_kw = resolve_battery_power_limits(active_config)
    slot_hours = SLOT_MINUTES / 60.0
    common: dict[str, Any] = {
        "current_soc_kwh": current_soc_kwh,
        "max_charge_kw": max_charge_kw,
        "max_discharge_kw": max_discharge_kw,
        "charge_efficiency": float(battery_cfg.get("charge_efficiency", 0.95)),
        "discharge_efficiency": float(battery_cfg.get("discharge_efficiency", 0.95)),
        "wear_cost_sek_kwh": float(
            active_config.get("battery_economics", {}).get("battery_cycle_cost_kwh", 0.0)
        ),
        "slot_hours": slot_hours,
    }

    known_df = df[df.index >= now_slot]
    known_index = cast("pd.DatetimeIndex", known_df.index)
    known_slots = [
        ReserveSlot(start=ts.to_pydatetime(), hours=slot_hours, price=float(price))
        for ts, price in zip(known_index, known_df["import_price_sek_kwh"], strict=True)
    ]
    if not known_slots or price_horizon_end is None:
        return PriceReserveInputs(known_slots=[], unseen_prices={}, **common)

    from datetime import timedelta

    tz = pytz.timezone(timezone_name)
    slot = timedelta(minutes=SLOT_MINUTES)
    window_start = price_horizon_end.to_pydatetime() + slot
    window_end = window_start + timedelta(hours=24)
    db_path = active_config.get("learning", {}).get("sqlite_path", "data/planner_learning.db")
    try:
        spots, issue_timestamp = await asyncio.to_thread(
            _fetch_unseen_forecast_sync, db_path, window_start, window_end, tz
        )
    except Exception as exc:
        logger.warning("Price reserve: forecast read failed (%s); using deficit floor only", exc)
        return PriceReserveInputs(
            known_slots=known_slots, unseen_prices={}, error="forecast_read_error", **common
        )

    known_horizons: dict[pd.Timestamp, int] = {
        pd.Timestamp(ts): h for ts, h in (forecast_slot_starts or {}).items()
    }
    known_forecast_idx = [
        i for i, slot_ in enumerate(known_slots) if pd.Timestamp(slot_.start) in known_horizons
    ]
    needed = {h for _, h in spots.values()} | {
        known_horizons[pd.Timestamp(known_slots[i].start)] for i in known_forecast_idx
    }
    accuracy: dict[int, ForecastAccuracy] = {}
    if needed:
        try:
            accuracy = await asyncio.to_thread(_load_accuracy_by_horizon_sync, db_path, needed)
        except Exception as exc:
            logger.warning("Price reserve: forecast accuracy unavailable (%s); not correcting", exc)

    # Import price is linear in spot (VAT scaling); fees cancel in the difference.
    k = spot_to_import_price(1.0, active_config) - spot_to_import_price(0.0, active_config)

    used: dict[int, tuple[int, ForecastAccuracy] | None] = {}
    horizon_slots: dict[int, int] = {}

    def resolved(horizon: int) -> tuple[int, ForecastAccuracy] | None:
        if horizon not in used:
            used[horizon] = _resolve_accuracy(horizon, accuracy)
        return used[horizon]

    unseen_prices: dict[datetime, float] = {}
    for slot_dt, (spot, horizon) in spots.items():
        horizon_slots[horizon] = horizon_slots.get(horizon, 0) + 1
        res = resolved(horizon)
        bias = float(res[1].bias or 0.0) if res else 0.0
        unseen_prices[slot_dt] = spot_to_import_price(spot - bias, active_config, slot_dt)

    corrected_known = 0
    for i in known_forecast_idx:
        known_slot = known_slots[i]
        res = resolved(known_horizons[pd.Timestamp(known_slot.start)])
        if res is None:
            continue
        known_slots[i] = replace(known_slot, price=known_slot.price - float(res[1].bias or 0.0) * k)
        corrected_known += 1

    used_accuracy = [res[1] for res in used.values() if res is not None]
    typical_error = (
        max(float(acc.debiased_mae or 0.0) for acc in used_accuracy) * k if used_accuracy else 0.0
    )
    main_horizon = max(horizon_slots, key=lambda h: horizon_slots[h]) if horizon_slots else None
    main_res = resolved(main_horizon) if main_horizon is not None else None
    corrected_unseen = any(resolved(h) is not None for h in horizon_slots)

    by_horizon: dict[int, dict[str, Any]] = {}
    for horizon in sorted(used):
        res = used[horizon]
        own = accuracy.get(horizon)
        by_horizon[horizon] = {
            "bias": round(float(res[1].bias or 0.0), 4) if res else 0.0,
            "debiased_mae": round(float(res[1].debiased_mae or 0.0), 4) if res else 0.0,
            "sample_days": res[1].sample_days if res else (own.sample_days if own else 0),
            "used_fallback": res is None or res[0] != horizon,
        }

    return PriceReserveInputs(
        known_slots=known_slots,
        unseen_prices=unseen_prices,
        forecast_issue_timestamp=issue_timestamp,
        forecast_bias_sek_kwh=float(main_res[1].bias or 0.0) if main_res else 0.0,
        forecast_error_sek_kwh=typical_error,
        accuracy_fallback=not (corrected_unseen or corrected_known),
        accuracy_by_horizon=by_horizon,
        corrected_known_slots=corrected_known,
        **common,
    )


def _log_price_reserve_event(debug: dict[str, Any]) -> None:
    """Append a deduplicated price-reserve strategy event.

    Logged only when the applied reserve moved by at least ``PRICE_RESERVE_EVENT_DELTA_KWH``
    versus the last price-reserve event, or when it switched between active and
    inactive. Never raises: failures are logged as warnings.
    """
    try:
        from backend.strategy.history import append_strategy_event, get_strategy_history

        applied = float(debug.get("price_reserve_applied_kwh") or 0.0)
        active = applied > 0.0
        prev_details: dict[str, Any] = {}
        for event in get_strategy_history(limit=100):
            details: dict[str, Any] = event.get("details") or {}
            if details.get("kind") == "price_reserve":
                prev_details = details
                break
        prev_active = bool(prev_details.get("active", False))
        prev_applied = float(prev_details.get("price_reserve_applied_kwh", 0.0))
        if active == prev_active and abs(applied - prev_applied) < PRICE_RESERVE_EVENT_DELTA_KWH:
            return

        if active:
            known_cost = debug.get("known_cost_sek_kwh")
            own_cost = debug.get("own_day_cost_sek_kwh")
            message = (
                f"Price reserve: SoC target raised by {applied:.1f} kWh to charge in the "
                f"cheapest known hours ({known_cost:.2f}) before a pricier unseen day "
                f"(own cheapest {own_cost:.2f})"
            )
            if not debug.get("price_reserve_accuracy_fallback", True):
                message += (
                    f"; forecast bias {float(debug.get('price_reserve_forecast_bias_sek_kwh') or 0.0):+.2f} "
                    f"removed, effective threshold "
                    f"{float(debug.get('price_reserve_effective_threshold_sek') or 0.0):.2f}"
                )
        else:
            message = f"Price reserve inactive ({debug.get('price_reserve_reason')})"
        append_strategy_event(
            event_type="STRATEGY_CHANGE",
            message=message,
            details={
                "kind": "price_reserve",
                "active": active,
                "price_reserve_applied_kwh": applied,
                "price_reserve_kwh": debug.get("price_reserve_kwh"),
                "price_reserve_reason": debug.get("price_reserve_reason"),
                "known_cost_sek_kwh": debug.get("known_cost_sek_kwh"),
                "own_day_cost_sek_kwh": debug.get("own_day_cost_sek_kwh"),
                "unseen_window_start": debug.get("unseen_window_start"),
                "unseen_window_end": debug.get("unseen_window_end"),
                "price_reserve_threshold_sek": debug.get("price_reserve_threshold_sek"),
                "price_reserve_effective_threshold_sek": debug.get(
                    "price_reserve_effective_threshold_sek"
                ),
                "price_reserve_forecast_bias_sek_kwh": debug.get(
                    "price_reserve_forecast_bias_sek_kwh"
                ),
                "price_reserve_forecast_error_sek_kwh": debug.get(
                    "price_reserve_forecast_error_sek_kwh"
                ),
                "price_reserve_accuracy_fallback": debug.get("price_reserve_accuracy_fallback"),
                "price_reserve_forecast_accuracy": debug.get("price_reserve_forecast_accuracy"),
                "price_reserve_corrected_known_slots": debug.get(
                    "price_reserve_corrected_known_slots"
                ),
            },
        )
    except Exception as exc:
        logger.warning("Failed to log price reserve event: %s", exc)


def _calculate_excess_pv_flags(
    kepler_slots: list[Any],
    water_heaters: list[Any],
    ev_chargers: list[Any],
    df: pd.DataFrame,
) -> list[bool]:
    """Pre-calculate per-slot excess PV flags from raw forecasts.

    excess[t] = max(0, pv_forecast[t] - load_forecast[t] - min_water_heat_forecast[t] - min_ev_forecast[t]) > 0

    Returns list of booleans, one per slot.
    """

    T = len(kepler_slots)
    if T == 0:
        return []

    slot_hours_list: list[float] = []
    for s in kepler_slots:
        duration = (s.end_time - s.start_time).total_seconds() / 3600.0
        slot_hours_list.append(duration)

    avg_slot_hours = sum(slot_hours_list) / len(slot_hours_list) if slot_hours_list else 0.25

    # Minimum water heating per slot (sum across all heaters, min_kwh_per_day spread evenly)
    min_water_heat_per_slot = 0.0
    for wh in water_heaters:
        kwh_per_slot = wh.power_kw * avg_slot_hours
        if kwh_per_slot > 0:
            min_water_heat_per_slot += wh.min_kwh_per_day / (24.0 / avg_slot_hours)

    # Minimum EV charging per slot (EVs do not have a baseline daily maintenance load like water heaters)
    min_ev_per_slot = 0.0

    flags: list[bool] = []
    for t in range(T):
        pv_kwh = kepler_slots[t].pv_kwh
        load_kwh = kepler_slots[t].load_kwh
        excess = pv_kwh - load_kwh - min_water_heat_per_slot - min_ev_per_slot
        flags.append(excess > 0)

    return flags


async def _build_ev_deferral_plans(
    ev_states: list[dict[str, Any]],
    ev_chargers_cfg: list[dict[str, Any]],
    input_slots: list[Any],
    config: dict[str, Any],
    sqlite_path: str,
    tz: pytz.BaseTzInfo,
    now: datetime,
    voltage: float,
) -> dict[str, DeferralPlan]:
    """Compute deferral tiers for every plugged (or assumed-plugged) charger with an active goal.

    Mutates each state dict with ``deferral_tiers`` (for the adapter),
    ``deferral_price_source`` and ``effective_margin_percent`` (persisted).
    Goals whose deadline is inside the Kepler horizon get no tiers.
    Price data (published spot, forecast, trailing average) is fetched only
    when at least one goal extends past the horizon.
    """
    plans: dict[str, DeferralPlan] = {}
    if not input_slots:
        return plans

    horizon_end = pd.Timestamp(input_slots[-1].end_time).to_pydatetime()
    horizon_max_import = max(float(s.import_price_sek_kwh) for s in input_slots)
    settings = read_deferral_settings(config)
    cfg_by_id = {str(c.get("id", "")): c for c in ev_chargers_cfg}

    goals: list[tuple[dict[str, Any], datetime, float]] = []
    for state in ev_states:
        deadline = cast("datetime | None", state.get("deadline"))
        required_kwh = cast("float | None", state.get("required_kwh"))
        if not _ev_plannable(state) or deadline is None or required_kwh is None:
            continue
        if required_kwh <= 0:
            continue
        max_kw = charger_power_limits(cfg_by_id.get(str(state.get("id", "")), {}), voltage)[1]
        if max_kw <= 0:
            continue
        goals.append((state, deadline, max_kw))

    if not goals:
        return plans

    latest_deadline = max(d for _, d, _ in goals)
    known_spot: dict[datetime, float] = {}
    forecast_spot: dict[datetime, float] = {}
    trailing_import: float | None = None
    if latest_deadline > horizon_end:
        from backend.core.prices import get_known_spot_by_slot

        known_spot = {k.astimezone(tz): v for k, v in (await get_known_spot_by_slot()).items()}
        try:
            forecast_spot = await asyncio.to_thread(
                fetch_forecast_spot_sync, sqlite_path, horizon_end, latest_deadline, tz
            )
        except Exception as exc:
            logger.warning(
                "EV deferral: price forecast unavailable (%s); using conservative fallback",
                exc,
            )
            forecast_spot = {}
        trailing_import = await asyncio.to_thread(
            fetch_trailing_import_avg_sync, sqlite_path, tz, now
        )

    for state, deadline, max_kw in goals:
        charger_id = str(state.get("id", ""))
        plan = build_deferral_plan(
            horizon_end=horizon_end,
            deadline=deadline,
            now=now,
            max_kw=max_kw,
            config=config,
            settings=settings,
            known_spot=known_spot,
            forecast_spot=forecast_spot,
            trailing_import=trailing_import,
            horizon_max_import=horizon_max_import,
        )
        plans[charger_id] = plan
        state["deferral_tiers"] = [(t.price, t.cap_kwh) for t in plan.tiers]
        state["deferral_price_source"] = plan.source
        state["effective_margin_percent"] = plan.effective_margin * 100.0
        if plan.tiers:
            if plan.source != "forecast":
                logger.warning(
                    "EV %s: no price forecast for part of the post-horizon window; "
                    "deferral priced by %s",
                    charger_id,
                    plan.source,
                )
            logger.info(
                "EV %s: deadline %s beyond horizon %s - %d deferral tier(s), "
                "capacity=%.2f kWh, price %.3f-%.3f, source=%s, margin=%.2f%%",
                charger_id,
                deadline.strftime("%Y-%m-%d %H:%M"),
                horizon_end.strftime("%Y-%m-%d %H:%M"),
                len(plan.tiers),
                sum(t.cap_kwh for t in plan.tiers),
                plan.tiers[0].price,
                plan.tiers[-1].price,
                plan.source,
                plan.effective_margin * 100.0,
            )
        else:
            logger.info(
                "EV %s: deadline %s inside known-price horizon - optimising directly",
                charger_id,
                deadline.strftime("%Y-%m-%d %H:%M"),
            )
    return plans


def _attach_ev_planned_by_day(
    result: Any,
    ev_states: list[dict[str, Any]],
    plans: dict[str, DeferralPlan],
    tz: pytz.BaseTzInfo,
    now: datetime,
    first_slot_remaining_h: float | None,
) -> None:
    """Attach the planned per-day estimate to each goal's state dict (design D7)."""
    deferred: dict[str, list[float]] = getattr(result, "ev_deferred_kwh", {}) or {}
    for state in ev_states:
        charger_id = str(state.get("id", ""))
        deadline = cast("datetime | None", state.get("deadline"))
        required_kwh = cast("float | None", state.get("required_kwh"))
        if deadline is None or required_kwh is None or required_kwh <= 0:
            state["planned_by_day"] = []
            continue
        try:
            state["planned_by_day"] = planned_by_day(
                result_slots=list(result.slots),
                charger_id=charger_id,
                plan=plans.get(charger_id),
                deferred_kwh=deferred.get(charger_id),
                deadline=deadline,
                now=now,
                tz=tz,
                first_slot_remaining_h=first_slot_remaining_h,
            )
        except Exception as exc:
            logger.warning("EV %s: planned-by-day estimate failed: %s", charger_id, exc)
            state["planned_by_day"] = []


async def _store_plan_history(
    final_df: pd.DataFrame, config: dict[str, Any], timezone_name: str
) -> None:
    """Store the plan to slot_plans; a failure is recorded, never raised.

    Non-fatal by design: schedule.json is already written and the executor keeps
    working. The failure is recorded so check_planner() surfaces PLAN_STORE_FAILED
    until a later save succeeds.
    """
    try:
        tz = pytz.timezone(timezone_name)
        sqlite_path = config.get("learning", {}).get("sqlite_path", "data/planner_learning.db")
        store = LearningStore(sqlite_path, tz)
        # Reset index so start_time becomes a column (store_plan expects it)
        plan_df = final_df.reset_index()
        await store.store_plan(plan_df)
    except Exception as store_err:
        logger.exception("Failed to store plan to slot_plans")
        record_plan_store_failure(store_err)
        return
    clear_plan_store_failure()
    logger.debug("Stored plan to slot_plans for performance tracking")


class PlannerPipeline:
    """
    Orchestrator for the modular planner pipeline.

    Modes:
        - "full": Aurora overlays + Strategy + Kepler (production)
        - "baseline": Kepler only, no Aurora overlays (for A/B comparison)
    """

    def __init__(self, config: dict[str, Any]):
        """
        Initialize the pipeline with configuration.

        Args:
            config: Configuration dictionary (from config.yaml)
        """
        self.config = config
        self._validate_config()

    def _validate_config(self) -> None:
        """Validate critical configuration values."""
        validate_water_heating_config(self.config)
        required_sections = ["battery", "battery_economics"]
        for section in required_sections:
            if section not in self.config:
                raise ValueError(f"Missing required config section: {section}")

        # Validate system profile toggle consistency (REV LCL01)
        system_cfg = self.config.get("system", {})
        water_cfg = self.config.get("water_heating", {})
        battery_cfg = self.config.get("battery", {})

        # Battery: ERROR if enabled but no capacity (breaks MILP solver)
        if system_cfg.get("has_battery", True):
            capacity = float(battery_cfg.get("capacity_kwh", 0.0))
            if capacity <= 0:
                raise ValueError(
                    "Config error: system.has_battery is true but "
                    "battery.capacity_kwh is not set (or is 0). "
                    "Set battery.capacity_kwh or set system.has_battery to false."
                )

        # Water heater: WARNING only (doesn't break system, just disables feature)
        # REV F66b: Check new ARC15 water_heaters[] array, fallback to legacy water_heating
        if system_cfg.get("has_water_heater", True):
            water_heaters = self.config.get("water_heaters", [])
            if water_heaters:
                # New ARC15 structure - sum power from enabled heaters
                enabled_heaters = [wh for wh in water_heaters if wh.get("enabled", True)]
                power_kw = sum(float(wh.get("power_kw", 0.0)) for wh in enabled_heaters)
            else:
                # Legacy structure
                power_kw = float(water_cfg.get("power_kw", 0.0))

            if power_kw <= 0:
                logger.warning(
                    "Config warning: has_water_heater=true but water heater power is 0. "
                    "Water heating optimization is disabled."
                )

        # Solar: WARNING only (doesn't break system, just zeros PV forecasts)
        if system_cfg.get("has_solar", True):
            solar_arrays: list[dict[str, Any]] = system_cfg.get("solar_arrays", []) or []
            if not solar_arrays:
                # Zero arrays is a valid zero-PV configuration.
                logger.info("No solar arrays configured; planning with zero PV.")
            elif sum(float(sa.get("kwp", 0.0)) for sa in solar_arrays) <= 0:
                logger.warning(
                    "Config warning: has_solar=true but solar kwp is 0. PV forecasts will be zero."
                )

    def _apply_overrides(self, config: dict[str, Any], overrides: dict[str, Any]) -> dict[str, Any]:
        """Apply configuration overrides recursively."""
        new_config = copy.deepcopy(config)

        def update_recursive(d: dict[str, Any], u: dict[str, Any]) -> dict[str, Any]:
            for k, v in u.items():
                if isinstance(v, dict):
                    d[k] = update_recursive(d.get(k, {}), v)  # type: ignore[arg-type]
                else:
                    d[k] = v
            return d

        return update_recursive(new_config, overrides)

    async def generate_schedule(
        self,
        input_data: dict[str, Any],
        overrides: dict[str, Any] | None = None,
        mode: str = "full",
        save_to_file: bool = True,
        record_training_episode: bool = False,
        now_override: datetime | None = None,
        ev_plug_override_charger_id: str | None = None,
        publish_state: bool = True,
        battery_parameters: ResolvedBattery | None = None,
    ) -> pd.DataFrame:
        """
        Generate an optimal battery schedule.

        Args:
            input_data: Dictionary with price_data, forecast_data, initial_state
            overrides: Optional configuration overrides
            mode: "full" (Aurora + Kepler) or "baseline" (Kepler only)
            save_to_file: Whether to save schedule.json
            publish_state: Whether to publish EV progress and anti-legionella state
            record_training_episode: Whether to log training episode (RL)
            now_override: Override current time for simulation/replay
            battery_parameters: Effective battery efficiencies to plan with instead of
                resolving them from the learning database (offline replay and evaluation)

        Returns:
            DataFrame with the complete schedule
        """
        logger.info("Darkstar %s — PlannerPipeline.generate_schedule(mode=%s)", get_version(), mode)

        # 1. Configuration & Overrides
        active_config = self.config
        if overrides:
            active_config = self._apply_overrides(self.config, overrides)
        validate_water_heating_config(active_config)

        # Effective battery efficiencies (learned, locked or configured): one seam shared with
        # the benchmark; Kepler and the price reserve read them from the config copy.
        if battery_parameters is None:
            active_config, battery_parameters = await resolve_effective_config(
                active_config,
                str(
                    active_config.get("learning", {}).get("sqlite_path", "data/planner_learning.db")
                ),
                now_override,
            )
        else:
            active_config = apply_to_config(active_config, battery_parameters)
        logger.info(
            "Battery efficiencies: charge=%.4f discharge=%.4f (%s)",
            battery_parameters.charge_efficiency,
            battery_parameters.discharge_efficiency,
            "learned" if battery_parameters.learned else "config",
        )
        plan_archive.capture("battery_parameters", battery_parameters.archive_record())

        # Empty prices must fail as PRICES_UNAVAILABLE (transient backoff, price hint)
        # before prepare_df, which would otherwise crash with IndexError.
        if not input_data.get("price_data"):
            raise PlannerError(
                PlannerErrorCode.PRICES_UNAVAILABLE,
                details={"price_slot_count": 0, "min_required_hours": PRICE_HORIZON_MIN_HOURS},
            )

        # System Profile Toggles (Rev O1)
        system_cfg = active_config.get("system", {})
        has_solar = system_cfg.get("has_solar", True)
        has_battery = system_cfg.get("has_battery", True)
        has_water_heater = system_cfg.get("has_water_heater", True)
        water_cfg = active_config.get("water_heating", {})

        logger.info(
            "System profile: solar=%s, battery=%s, water=%s",
            has_solar,
            has_battery,
            has_water_heater,
        )

        # 2. Load Inputs
        # Rev WH2: Load previous schedule to check for active water heating (Mid-block locking)
        previous_schedule = _load_previous_schedule()

        # Prepare DataFrame (merge prices + forecasts)
        timezone_name = active_config.get("timezone", "Europe/Stockholm")
        df = prepare_df(input_data, timezone_name)

        # Rev O1: Zero out PV if no solar panels
        if not has_solar:
            logger.info("No solar panels - zeroing PV forecasts")
            df["pv_forecast_kwh"] = 0.0
            if "adjusted_pv_kwh" in df.columns:
                df["adjusted_pv_kwh"] = 0.0

        # Determine 'now' slot
        tz = pytz.timezone(timezone_name)
        if now_override:
            if now_override.tzinfo is None:
                real_now = pd.Timestamp(now_override, tz="UTC").tz_convert(tz)
            else:
                real_now = pd.Timestamp(now_override).tz_convert(tz)
        else:
            real_now = pd.Timestamp.now(tz=tz)
        # The slot containing now, with or without an override.
        now_slot = real_now.tz_convert("UTC").floor("15min").tz_convert(tz)
        now_dt: datetime = now_slot.to_pydatetime()

        # Per-device mid-block detection (task 3.1)
        # force_water_by_heater: heater_id → set of timestamps to force ON
        # Single source of truth: empty when has_water_heater is false.
        water_heaters_cfg: list[dict[str, Any]] = active_water_heaters(active_config)
        enabled_heater_ids: list[str] = [str(wh["id"]) for wh in water_heaters_cfg if wh.get("id")]
        initial_state: dict[str, Any] = input_data.get("initial_state", {})
        force_water_by_heater = _detect_mid_block_slots(
            previous_schedule,
            enabled_heater_ids,
            now_slot,
            tz,
            cast("list[dict[str, Any]]", initial_state.get("water_heater_states", [])),
        )

        # Current real SoC from Home Assistant (price reserve and Kepler both start from it)
        initial_soc_kwh = float(
            initial_state.get("battery_kwh", initial_state.get("battery_soc_kwh", 0.0))
        )
        if initial_soc_kwh == 0.0 and "battery_soc_percent" in initial_state:
            cap = float(active_config.get("battery", {}).get("capacity_kwh", 0.0))
            initial_soc_kwh = (float(initial_state["battery_soc_percent"]) / 100.0) * cap

        # 3. Strategy (S-Index & Safety Margins)
        s_index_debug: dict[str, Any] = {}
        effective_load_margin = 1.0
        target_soc_kwh = 0.0
        target_soc_pct = 0.0
        s_index_cfg: dict[str, Any] = {}

        if mode == "full":
            # Calculate S-Index / Load Inflation
            # Note: Legacy uses static/base factor for load inflation (D1 safety)
            # and dynamic risk factor for target SoC (D2 strategy)

            s_index_cfg = active_config.get("s_index", {}) or {}
            base_factor = float(s_index_cfg.get("base_factor", 1.05))

            # Mode Check: Probabilistic vs Dynamic
            s_debug: dict[str, Any] = {}
            if s_index_cfg.get("mode") == "probabilistic":
                factor, s_debug = calculate_probabilistic_s_index(
                    df,
                    s_index_cfg,
                    float(s_index_cfg.get("max_factor", 1.5)),
                    timezone_name,
                    daily_probabilistic=input_data.get("daily_probabilistic"),
                )
                if factor is not None:
                    effective_load_margin = factor
                else:
                    logger.warning("Probabilistic S-Index failed (using base_factor): %s", s_debug)
                    effective_load_margin = base_factor

                s_index_debug.update(s_debug or {})
            else:
                # Legacy Dynamic Calculation
                factor, s_debug, _ = await calculate_dynamic_s_index(
                    df,
                    s_index_cfg,
                    float(s_index_cfg.get("max_factor", 1.5)),
                    timezone_name,
                    fetch_temperature_fn=lambda days, t: fetch_temperature_forecast(
                        days, t, active_config
                    ),
                )
                effective_load_margin = factor if factor is not None else base_factor

                s_index_debug.update(s_debug or {})

            # Rev K23 Phase 3: Physical Deficit Logic
            # Replaces legacy Risk Factor + Dynamic Target SoC logic
            # Temporal Safety Floor: Build full forecast DataFrame beyond price horizon
            from planner.inputs.data_prep import build_forecast_dataframe

            price_horizon_end = df.index[-1] if len(df) > 0 else None
            full_forecast_data = cast(
                "list[dict[str, Any]]",
                input_data.get("extended_forecast_data") or input_data.get("forecast_data") or [],
            )
            full_forecast_df = build_forecast_dataframe(full_forecast_data, timezone_name)

            soc_debug: dict[str, Any] = {}

            # Price reserve for the first unseen day (None when price forecasting is off).
            price_reserve_inputs = await build_price_reserve_inputs(
                active_config,
                df,
                now_slot,
                price_horizon_end,
                timezone_name,
                initial_soc_kwh,
                forecast_slot_horizons(input_data.get("price_data") or [], timezone_name),
            )

            target_soc_kwh, soc_debug = calculate_safety_floor(
                df,
                active_config.get("battery", {}),
                s_index_cfg,
                timezone_name,
                fetch_temperature_fn=lambda days, t: fetch_temperature_forecast(
                    days, t, active_config
                ),
                full_forecast_df=full_forecast_df,
                price_horizon_end=price_horizon_end,
                price_reserve_inputs=price_reserve_inputs,
            )
            if price_reserve_inputs is not None:
                _log_price_reserve_event(soc_debug)

            # Derive percentage for UI/Legacy compatibility
            battery_cap = float(active_config.get("battery", {}).get("capacity_kwh", 13.5) or 13.5)
            target_soc_pct = (target_soc_kwh / battery_cap) * 100.0 if battery_cap > 0 else 0.0
            raw_factor: float | None = None

            logger.info(
                "S-Index: Mode=temporal_deficit, TemporalDeficit=%.2f kWh, Floor=%.2f kWh (%.2f%%), Risk=%d",
                soc_debug.get("temporal_deficit_kwh", 0.0),
                target_soc_kwh,
                target_soc_pct,
                s_index_cfg.get("risk_appetite", 3),
            )

            # Extract raw factor from s_debug (handle both naming conventions)
            raw_factor = s_index_debug.get("raw_factor", s_index_debug.get("factor_unclamped"))  # type: ignore[assignment]

            s_index_debug = {
                "mode": "physical_deficit",
                "base_factor": base_factor,
                "effective_load_margin": effective_load_margin,
                "raw_factor": raw_factor,  # Kept for visibility of D1 margin
                "avg_deficit": s_index_debug.get("avg_deficit"),
                "temp_adjustment": s_index_debug.get("temp_adjustment"),
                "mean_temperature_c": s_index_debug.get("mean_temperature_c"),
                "safety_floor": soc_debug,
            }

            # Apply Safety Margins (PV confidence, Load inflation, Overlays)
            df = apply_safety_margins(df, active_config, {}, effective_load_margin)
        else:
            # Baseline mode: No safety margins, raw forecasts
            df["adjusted_pv_kwh"] = df["pv_forecast_kwh"]
            df["adjusted_load_kwh"] = df["load_forecast_kwh"]

        # Acquisition may cross a slot boundary before the solver horizon is built.
        horizon = df[df.index >= now_slot]
        progress_cutoff = (horizon.index[0] if not horizon.empty else df.index[0]).to_pydatetime()
        if (
            has_water_heater
            and initial_state.get("water_progress_cutoff") is not None
            and initial_state["water_progress_cutoff"] != progress_cutoff
        ):
            from backend.core.water_progress import read_water_heating_progress

            previous_states = {
                state["id"]: state for state in initial_state.get("water_heater_states", [])
            }
            refreshed_states = await read_water_heating_progress(
                active_config,
                progress_cutoff,
                str(
                    active_config.get("learning", {}).get("sqlite_path", "data/planner_learning.db")
                ),
                measured_until=real_now.to_pydatetime(),
            )
            for state in refreshed_states:
                state["active_heating"] = previous_states.get(state["id"], {}).get("active_heating")
            initial_state = {**initial_state, "water_heater_states": refreshed_states}

        # 4. Per-device today's energy tracking (task 3.2)
        # Look for per-device states first, fall back to distributing aggregate
        ha_water_states_raw: list[dict[str, Any]] = initial_state.get("water_heater_states", [])
        ha_water_today_total = float(initial_state.get("water_heated_today_kwh", 0.0))

        # Build per-device heated_today lookup from HA states or aggregate fallback
        water_heated_today_by_id: dict[str, float] = {}
        water_state_by_id: dict[str, dict[str, Any]] = {}
        if ha_water_states_raw:
            for wh_state in ha_water_states_raw:
                hid = str(wh_state.get("id", ""))
                if hid:
                    water_heated_today_by_id[hid] = float(wh_state.get("heated_today_kwh", 0.0))
                    water_state_by_id[hid] = wh_state
        elif ha_water_today_total > 0 and len(enabled_heater_ids) == 1:
            # Single heater: assign total to it
            water_heated_today_by_id[enabled_heater_ids[0]] = ha_water_today_total

        # 5. Run Solver (Kepler)
        # CRITICAL: Only pass FUTURE slots to Kepler, starting from NOW with CURRENT real SoC
        # This ensures replanning during the day uses actual battery state, not midnight projection

        logger.info("Pipeline initial_soc_kwh: %.3f (real SoC from HA)", initial_soc_kwh)

        # Filter to FUTURE slots only (>= now_slot)
        future_df = df[df.index >= now_slot].copy()
        if future_df.empty:
            logger.warning("No future slots available for Kepler! Using full DataFrame.")
            future_df = df.copy()
        else:
            logger.info(
                "Kepler: Planning %d future slots starting from %s", len(future_df), now_slot
            )

        # Map per-device forced timestamps to Kepler slot indices (task 3.1)
        force_on_slots_by_heater: dict[str, list[int]] = {}
        for heater_id, forced_ts in force_water_by_heater.items():
            if not forced_ts:
                continue
            indices: list[int] = []
            for idx, (ts, _) in enumerate(future_df.iterrows()):
                if ts in forced_ts:
                    indices.append(idx)
            if indices:
                force_on_slots_by_heater[heater_id] = indices
                logger.info(
                    "Mid-block lock: heater %s forcing %d slots ON",
                    heater_id,
                    len(indices),
                )

        # Build per-device water heater states for the adapter (task 3.3)
        water_heater_states: list[dict[str, Any]] = []
        for heater_id in enabled_heater_ids:
            water_heater_states.append(
                {
                    "id": heater_id,
                    "heated_today_kwh": water_heated_today_by_id.get(heater_id, 0.0),
                    "progress_source": water_state_by_id.get(heater_id, {}).get(
                        "progress_source", "unknown"
                    ),
                    "progress_coverage": water_state_by_id.get(heater_id, {}).get(
                        "progress_coverage", "unavailable"
                    ),
                    "force_on_slots": force_on_slots_by_heater.get(heater_id),
                }
            )

        # Get max DC input for PV clipping
        max_dc_input_kw = system_cfg.get("inverter", {}).get("max_dc_input_kw")
        if max_dc_input_kw is not None:
            max_dc_input_kw = float(max_dc_input_kw)

        kepler_input = planner_to_kepler_input(future_df, initial_soc_kwh, max_dc_input_kw)
        # In-progress slot: EV energy is bounded by the time left in it, not the
        # full slot (ev-target-charging: in-progress slot uses remaining time).
        if kepler_input.slots:
            first_end = pd.Timestamp(kepler_input.slots[0].end_time)
            kepler_input.first_slot_remaining_h = max(
                0.0, (first_end - real_now).total_seconds() / 3600.0
            )
            scale_first_slot_to_remaining(kepler_input)
        kepler_config = config_to_kepler_config(
            active_config,
            overrides,
            kepler_input.slots,
            water_heater_states=water_heater_states,  # task 3.3
        )

        # Pre-calculate excess PV slot flags from raw forecasts (task 3.1)
        if len(kepler_config.excess_pv_priority) > 0 and len(kepler_input.slots) > 0:
            excess_pv_flags = _calculate_excess_pv_flags(
                kepler_input.slots,
                kepler_config.water_heaters,
                kepler_config.ev_chargers,
                future_df,
            )
            kepler_config.excess_pv_slots = excess_pv_flags
            logger.info(
                "Excess PV: %d/%d slots have excess PV (sinks=%s)",
                sum(excess_pv_flags),
                len(excess_pv_flags),
                [e.type for e in kepler_config.excess_pv_priority],
            )

        # Rev O1: Disable water heating in Kepler if no water heater (task 3.4)
        if not has_water_heater:
            logger.info("No water heater - disabling water heating optimization")
            kepler_config.water_heaters = []

        # Rev O1: Constrain battery if no battery system
        if not has_battery:
            logger.info("No battery - disabling battery optimization (charge/discharge disabled)")
            kepler_config.max_charge_power_kw = 0.0
            kepler_config.max_discharge_power_kw = 0.0

        # Per-device EV state: build EVChargerInput list for Kepler
        has_ev_charger = system_cfg.get("has_ev_charger", False)
        ev_charger_states_with_goal: list[dict[str, Any]] = []
        ev_chargers_cfg: list[dict[str, Any]] = []
        ev_voltage = nominal_voltage_v(active_config)
        ev_deferral_plans: dict[str, DeferralPlan] = {}
        sqlite_path_ev = ""
        goals_read_at: datetime = pd.Timestamp.now(tz="UTC").to_pydatetime()  # re-stamped below
        if has_ev_charger:
            ev_charger_states_raw: list[dict[str, Any]] = initial_state.get("ev_charger_states", [])
            ev_chargers_cfg_raw: list[dict[str, Any]] = active_config.get("ev_chargers", [])
            timezone_name = active_config.get("timezone", "Europe/Stockholm")
            tz = pytz.timezone(timezone_name)
            sqlite_path: str = active_config.get("learning", {}).get(
                "sqlite_path", "data/planner_learning.db"
            )

            from backend.core.ev_state import read_ev_state

            # Wall-clock instant this run read the goals (never the floored
            # slot time or now_override): goal ``last_updated`` stamps are
            # wall-clock, so an edit is covered by this plan only if it is
            # at or before this instant. Edits during the run stay pending.
            goals_read_at = pd.Timestamp.now(tz=tz).to_pydatetime()
            ev_state_data = read_ev_state()
            ev_chargers_cfg = merge_ev_goals_from_state(ev_chargers_cfg_raw, ev_state_data)

            # Calculate per-device goals and attach to state dicts
            for ev_cfg_item in ev_chargers_cfg:
                if not ev_cfg_item.get("enabled", True):
                    continue
                charger_id = ev_cfg_item.get("id", "")
                default_state: dict[str, Any] = {}
                # Find matching HA state
                ha_state = next(
                    (s for s in ev_charger_states_raw if s.get("id") == charger_id),
                    default_state,
                )
                if ha_state.get("plugged_in"):
                    ha_state = await _load_soc_at_missed_deadline(ev_cfg_item, ha_state, now_dt, tz)
                ev_charger_states_with_goal.append(
                    _resolve_ev_charger_plan_state(
                        ev_cfg_item,
                        ha_state,
                        ev_state_data.get(charger_id, {}),
                        now_dt,
                        tz,
                        sqlite_path,
                    )
                )

            sqlite_path_ev = sqlite_path
            ev_deferral_plans = await _build_ev_deferral_plans(
                ev_charger_states_with_goal,
                ev_chargers_cfg,
                kepler_input.slots,
                active_config,
                sqlite_path,
                tz,
                now_dt,
                ev_voltage,
            )

            # Rebuild kepler_config with per-device EV charger inputs
            from planner.solver.adapter import build_ev_charger_inputs

            kepler_config.ev_chargers = build_ev_charger_inputs(
                ev_chargers_cfg, ev_charger_states_with_goal, ev_voltage, kepler_input.slots
            )

            # Rev K19: Vacation mode (per-slot water heating block + anti-legionella)
        vacation_cfg = water_cfg.get("vacation_mode", {})
        schedule_anti_legionella = False
        sqlite_path: str = ""

        vacation = resolve_vacation(
            active_config, bool(initial_state.get("vacation_mode", False)), now_slot.to_pydatetime()
        )
        blocked_slots, ready_slots = vacation_slot_indices(
            vacation, kepler_input.slots, now_slot.to_pydatetime(), tz
        )

        # Vacation mode only affects water heating: nothing to do without a heater.
        if blocked_slots and has_water_heater and kepler_config.water_heaters:
            logger.info(
                "Vacation mode: water heating blocked in %d of %d slots (source=%s)",
                len(blocked_slots),
                len(kepler_input.slots),
                vacation.source,
            )
            kepler_config.water_heating_max_gap_hours = 0.0

            if len(blocked_slots) < len(kepler_input.slots):
                # Window ends (or starts) inside the horizon: block per slot and
                # require the daily minimum to be heated before the return.
                for heater in kepler_config.water_heaters:
                    heater.blocked_slots = list(blocked_slots)
                    if ready_slots:
                        heater.ready_slots = list(ready_slots)
                        heater.ready_kwh = heater.min_kwh_per_day
            else:
                # Whole horizon blocked: no water heating except a due anti-legionella cycle.
                kepler_config.water_heaters = []

                # Check if anti-legionella cycle is due
                sqlite_path = active_config.get("learning", {}).get(
                    "sqlite_path", "data/planner_learning.db"
                )
                last_al = load_last_anti_legionella(sqlite_path)

                # Smart detection: If water was already heated today (≥2 kWh), treat as done
                ha_water_today_total = (
                    sum(water_heated_today_by_id.values())
                    if water_heated_today_by_id
                    else ha_water_today_total
                )
                if last_al is None and ha_water_today_total >= 2.0:
                    logger.info(
                        "Vacation mode: No prior anti-legionella record, but %.1f kWh already heated today. "
                        "Setting last_anti_legionella_at to today.",
                        ha_water_today_total,
                    )
                    if publish_state:
                        save_last_anti_legionella(sqlite_path, now_slot.to_pydatetime())
                    last_al = now_slot.to_pydatetime()

                days_since = (
                    (
                        now_slot.to_pydatetime().replace(tzinfo=None) - last_al.replace(tzinfo=None)
                    ).days
                    if last_al
                    else 999
                )
                interval_days = int(vacation_cfg.get("anti_legionella_interval_days", 7))

                if days_since >= (interval_days - 1) and now_slot.hour >= 14:
                    duration_hours = float(vacation_cfg.get("anti_legionella_duration_hours", 3.0))
                    # Rebuild per-device water heaters for anti-legionella
                    # Each heater runs for duration_hours, min_kwh = power_kw * duration_hours
                    from planner.solver.adapter import build_water_heater_inputs

                    al_heaters = build_water_heater_inputs(
                        water_heaters_cfg,
                        active_config.get("water_heating", {}),
                        water_heater_states,
                    )
                    for h in al_heaters:
                        h.min_kwh_per_day = h.power_kw * duration_hours
                    kepler_config.water_heaters = al_heaters
                    al_kwh_total = sum(h.min_kwh_per_day for h in al_heaters)
                    schedule_anti_legionella = True
                    logger.info(
                        "Anti-legionella due: %d days since last (interval=%d). Scheduling %.1f kWh across %d heaters.",
                        days_since,
                        interval_days,
                        al_kwh_total,
                        len(al_heaters),
                    )
                else:
                    logger.debug(
                        "Anti-legionella not due: %d days since last, hour=%d",
                        days_since,
                        now_slot.hour,
                    )

        logger.info(
            "Kepler input initial_soc_kwh: %.3f, water_heated_today: %.2f kWh",
            kepler_input.initial_soc_kwh,
            ha_water_today_total,
        )

        # Target SoC is applied via soft constraint in Kepler solver:
        # - min_soc violation: 1000 SEK/kWh (near-hard; a deficit of up to 5 points
        #   below min_soc may be refilled within a 6 h recovery window, see kepler.py)
        # - target violation: derived from risk_appetite (SOFT - economics can override)
        # Safety = high penalty (harder to violate), Gambler = low penalty (easier to trade off)
        if mode == "full" and target_soc_kwh > 0:
            kepler_config.target_soc_kwh = target_soc_kwh

            # Target penalty derived from risk_appetite
            RISK_PENALTY_MAP = {
                1: 200.0,  # Safety: Strong incentive to hit target
                2: 200.0,
                3: 200.0,
                4: 200.0,
                5: 200.0,
            }
            risk_appetite = int(s_index_cfg.get("risk_appetite", 3))
            kepler_config.target_soc_penalty_sek = RISK_PENALTY_MAP.get(risk_appetite, 8.0)

        run_preflight(input_data, active_config, now=real_now.to_pydatetime())

        capacity_kwh = float(kepler_config.capacity_kwh)
        plan_archive.capture("initial_soc_kwh", initial_soc_kwh)
        plan_archive.capture(
            "initial_soc_percent",
            initial_soc_kwh / capacity_kwh * 100.0 if capacity_kwh > 0 else None,
        )
        plan_archive.capture(
            "safety_floor",
            {
                **(s_index_debug.get("safety_floor") or {}),
                "target_soc_kwh": target_soc_kwh,
                "target_soc_pct": target_soc_pct,
            },
        )

        solver = KeplerSolver()
        result = await asyncio.to_thread(solver.solve, kepler_input, kepler_config)
        plan_archive.capture("solver_status", result.status_msg if result else "unknown")
        plan_archive.capture("time_limit_hit", result.time_limit_hit if result else None)

        ev_goal_diagnostics: dict[str, dict[str, Any]] = {}
        if has_ev_charger and result.slots:
            try:
                _apply_keep_on_after_target(
                    result, ev_charger_states_with_goal, ev_chargers_cfg, now_dt, ev_voltage
                )
            except Exception as exc:
                logger.warning("keep_on_after_target injection failed: %s", exc)

            try:
                ev_goal_diagnostics = compute_ev_goal_diagnostics(
                    result,
                    kepler_input.slots,
                    ev_charger_states_with_goal,
                    ev_chargers_cfg,
                    kepler_config.max_import_power_kw,
                    real_now.to_pydatetime(),
                    kepler_input.first_slot_remaining_h,
                    ev_voltage,
                    result.ev_deferred_kwh,
                )
            except Exception as exc:
                logger.warning("EV goal diagnostics failed: %s", exc)

            _warn_on_zero_scheduled_active_goals(
                result,
                ev_charger_states_with_goal,
                ev_chargers_cfg,
                ev_goal_diagnostics,
                ev_voltage,
                kepler_input.first_slot_remaining_h,
            )

        if has_ev_charger:
            _attach_ev_planned_by_day(
                result,
                ev_charger_states_with_goal,
                ev_deferral_plans,
                tz,
                now_dt,
                kepler_input.first_slot_remaining_h,
            )
            # Persist EV goal/progress state for the read-only API. Best-effort;
            # never fatal.
            try:
                if publish_state:
                    _persist_ev_multi_day_state(
                        ev_charger_states_with_goal,
                        ev_chargers_cfg,
                        sqlite_path_ev,
                        tz,
                        now_dt,
                        ev_voltage,
                        goals_read_at=goals_read_at,
                    )
            except Exception as exc:
                logger.warning("EV multi-day state persistence failed: %s", exc)

        if result.slots:
            logger.info(
                "Kepler result: %d slots, first soc_kwh=%.3f",
                len(result.slots),
                result.slots[0].soc_kwh,
            )

            # Rev K19: Save anti-legionella timestamp if scheduled
            if schedule_anti_legionella and publish_state:
                # Check if water heating was actually planned
                water_slots = [s for s in result.slots if s.water_heat_kw > 0]
                if water_slots:
                    save_last_anti_legionella(sqlite_path, now_slot.to_pydatetime())
                    logger.info("Anti-legionella cycle scheduled, timestamp saved.")

        # Convert result back to DataFrame
        capacity = kepler_config.capacity_kwh
        result_df = kepler_result_to_dataframe(result, capacity, initial_soc_kwh)

        logger.info(
            "result_df first projected_soc_kwh: %.3f",
            result_df.iloc[0]["projected_soc_kwh"] if len(result_df) > 0 else 0.0,
        )

        # Preserve water_heating_kw before merge (Kepler doesn't know about water heating)
        water_heating_series = (
            future_df["water_heating_kw"].copy()
            if "water_heating_kw" in future_df.columns
            else None
        )

        # Merge result back into future_df (not full df!)
        # Kepler only planned future slots, so result_df matches future_df indices
        final_df = future_df.join(result_df, rsuffix="_kepler")

        if len(result_df) != len(future_df):
            logger.error(
                "Result merge length mismatch: result_df=%d, future_df=%d — "
                "possible duplicate timestamps in price input",
                len(result_df),
                len(future_df),
            )

        # Copy ALL columns from result_df to final_df (overwrite existing, add new)
        # Use index-aligned assignment (not .values) to avoid ValueError on length mismatch
        for col in result_df.columns:
            final_df[col] = result_df[col]

        # Restore water_heating_kw (it was set in schedule_water_heating but overwritten above)
        if water_heating_series is not None:
            final_df["water_heating_kw"] = water_heating_series

        # 6. Manual Plan
        final_df = apply_manual_plan(final_df, active_config)

        # 7. Apply dynamic soc_target_percent based on actions
        # This sets per-slot targets: Charge blocks → projected end SoC,
        # Export blocks → projected end SoC, Discharge → min_soc, Hold → entry SoC
        final_df = apply_soc_target_percent(final_df, active_config, now_slot)

        # 7. Output & Observability
        # Safety Check: Do not save empty/garbage plan
        if mode == "full" and (final_df.empty or "battery_charge_kw" not in final_df.columns):
            logger.error(
                "Planner generated invalid schedule (empty or missing columns). Aborting save to prevent data loss."
            )
            raise PlannerError(
                code=PlannerErrorCode.INVALID_SCHEDULE,
                details={
                    "solver_status": result.status_msg if result else "unknown",
                    "initial_soc_kwh": initial_soc_kwh,
                    "max_soc_kwh": kepler_config.capacity_kwh
                    * kepler_config.max_soc_percent
                    / 100.0,
                    "capacity_kwh": kepler_config.capacity_kwh,
                },
            )

        if save_to_file:
            # Prepare window responsibilities (placeholder, Kepler doesn't return windows yet)
            # We can infer them or leave empty.
            window_responsibilities: list[dict[str, Any]] = []

            # Planner State for debug
            planner_state_debug = {
                "cheap_price_threshold": 0.0,  # Kepler doesn't expose this
                "price_smoothing_tolerance": 0.0,
                "cheap_slot_count": 0,
                "non_cheap_slot_count": 0,
            }

            forecast_meta = {"pv_forecast_days": 2, "weather_forecast_days": 2}  # Estimate

            # Add soc_target to s_index_debug for output
            if mode == "full":
                s_index_debug["soc_target_kwh"] = target_soc_kwh
                s_index_debug["soc_target_percent"] = target_soc_pct

            saved_schedule = await save_schedule_to_json(
                final_df,
                active_config,
                now_slot,
                forecast_meta,
                s_index_debug,
                window_responsibilities,
                planner_state_debug,
                extra_meta={
                    "ev_goal_diagnostics": ev_goal_diagnostics,
                    # Chargers planned while unplugged ("planned - awaiting plug-in");
                    # the executor never acts on their slots until plugged.
                    "ev_assumed_plugged": [
                        str(st.get("id", ""))
                        for st in ev_charger_states_with_goal
                        if st.get("assumed_plugged")
                    ],
                    "time_limit_hit": result.time_limit_hit,
                },
            )
            plan_archive.capture("schedule", saved_schedule)

            # Rev UI5: Always store plan to slot_plans for performance tracking
            await _store_plan_history(final_df, active_config, timezone_name)

            # Note: Cache invalidation and WebSocket emit moved to planner_service.py (Rev ARC8)

        return final_df


async def generate_schedule(
    input_data: dict[str, Any],
    config: dict[str, Any] | None = None,
    mode: str = "full",
    save_to_file: bool = True,
    ev_plug_override_charger_id: str | None = None,
    publish_state: bool = True,
) -> pd.DataFrame:
    """
    Convenience function to generate a schedule.

    Args:
        input_data: Dictionary with price_data, forecast_data, initial_state
        config: Optional config dict (loads from config.yaml if not provided)
        mode: "full" or "baseline"
        save_to_file: Whether to save schedule.json

    Returns:
        DataFrame with the complete schedule
    """
    if config is None:
        import yaml

        with Path("config.yaml").open() as f:
            config = yaml.safe_load(f)

    config_dict: dict[str, Any] = config or {}
    pipeline = PlannerPipeline(config_dict)
    return await pipeline.generate_schedule(
        input_data,
        mode=mode,
        save_to_file=save_to_file,
        publish_state=publish_state,
        ev_plug_override_charger_id=ev_plug_override_charger_id,
    )
