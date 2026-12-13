## Context

The EV rules (checked in code):

- Planner grid-only: `planner/solver/kepler.py:709` `ev_energy[d][t] <= grid_import[t] + s.pv_kwh + 1e-6`, per plugged charger.
- Planner discharge block: `kepler.py:714-721`. `any_ev_charging[t]` is a new binary (created at 396-403), gated by `ev_block_discharge` (`kepler.py:365`, live-plugged chargers only), then `discharge[t] <= (1 - any_ev_charging[t]) * M_discharge`.
- Executor: `engine.py:1961-2058` computes `ev_should_charge_block` from planned kW, keep-on, manual charge, surplus eligibility, and measured EV power (`LoadDisaggregator.get_total_ev_power`, `backend/loads/service.py:298`; threshold `> 0.1` kW, fail-safe `inf` when the update raises). It then does `replace(slot, discharge_kw=0.0, discharge_blocked_by_ev=True)` (`engine.py:2047`). `controller.py:251-285` turns that into idle with `EV_ISOLATION_REASON` (`controller.py:38`), ahead of the hold-slot and self-consumption branches. `override.py:138-140` holds the flag.

Water heaters today:

- No discharge constraint. Energy balance at `kepler.py:762-772` lets `discharge[t]` supply `water_load_kwh` (`kepler.py:630-642`).
- Per-heater binaries `water_heat[d][t]` (`kepler.py:328`) and, when excess-PV boost is configured, `water_boost[d][t]` (`kepler.py:332`) already exist, plus the flow-graph rules (`kepler.py:1145-1185`).
- Executor: no isolation. A planned heating slot with zero planned discharge and PV charging falls into the `slot.charge_kw > 0` branch of `controller.py` and runs self-consumption, so the inverter may feed the heater from the battery. A plain zero-discharge slot without PV charge is a hold slot (idle), so planned water is only partly covered by the hold rule.
- Manual water boost already runs in idle with no discharge (`engine.py:1883-1910`, `soc_target` from the plan slot). This is the reference behaviour and stays unchanged.
- Heating detection: `LoadDisaggregator` registers each enabled heater that has a `sensor` (`backend/loads/service.py:64-103`) and reads it every tick through `update_current_power` (`service.py:221-262`), normalized to kW with the heater's `idle_power_threshold_kw` (default 0.0, noise floor 0.010 kW, `backend/core/water_heating.py:13-16,43`). A failed read sets `is_healthy=False` and `current_power_kw=0.0` per load (`service.py:240-244`); the method does not raise per load. There is no total-water accessor yet. The engine only calls `update_current_power` when `_has_ev_charger` (`engine.py:1973`).
- Not checked: how `water_kw` metrics at `engine.py:804-813` are used downstream; whether benchmark mode (`kepler.py:1206+`, hard physics, `load_shedding == 0`) should carry the new block (the EV block applies there today because it is not gated on `benchmark`; the task list verifies water behaves the same).

## Goals / Non-Goals

**Goals:**
- A heater never runs on battery power, planned or detected, as for the EV.
- Reuse existing binaries and executor seams; no new settings, no new dependency.
- Leave one seam so the later partial cover (backlog "House Load on Battery While the EV Charges") can cap discharge instead of zeroing it for EV and water together.

**Non-Goals:**
- Partial cover, shedding a heater on discharge, or changing manual boost.
- New UI, health check or notification text.

## Decisions

### D1: Planner discharge block uses the existing heater binaries, no new binary
For each heater and slot: `discharge[t] <= (1 - water_heat[d][t]) * M_discharge` and, where `water_boost[d]` exists, `discharge[t] <= (1 - water_boost[d][t]) * M_discharge`, with `M_discharge = config.max_discharge_power_kw * h` as for the EV. Heating binaries are per heater, so the per-heater form implies "any heater heats". The EV needs `any_ev_charging` only because it must collapse a per-charger set that is gated by plug state; water has no such gating. Added constraints are linear and sparse (at most 2 per heater per slot), so the solve-time impact is expected to be small; this is not measured and the apply task measures it on a saved prod model (Alt: an `any_water_heating[t]` binary, rejected as extra branching for no gain).

Applied in all slots including the current in-progress slot and `force_on_slots`. If a locked-on heater plus an import limit leaves no feasible supply, the existing `load_shedding` slack absorbs it (the same trade as the EV).

### D2: Water plus EV combined grid-only constraint
Per slot: `water_load_kwh + total_ev_energy_t <= grid_import[t] + s.pv_kwh + 1e-6`, added after both expressions exist (`kepler.py:724-727`). With D1 it is implied in slots where water heats (discharge is zero, so the balance at `kepler.py:762` forces the sum of sinks to import plus PV minus battery charge), but it makes the rule explicit and covers an assumed-plugged EV (no discharge block, `per-device-ev-scheduling`) heating in the same slot as water: that slot has zero discharge via D1. Keep the existing per-charger EV constraint.

### D3: Executor trigger and slot flag
A `water_should_block` boolean is computed next to `ev_should_charge_block` from:
- planned: any `slot.water_heater_plans` value above 0.1 kW, or `slot.water_kw > 0.1`, or any `slot.water_heating_boost` true (fields already parsed at `engine.py:2942-2990`);
- detected: new `LoadDisaggregator.get_total_water_power()` (sum of `current_power_kw` over `_water_idle_cutoffs_kw` ids, mirroring `get_total_ev_power`), `> 0.1` kW.

When it holds and `_has_battery`, the engine does `replace(slot, discharge_kw=0.0, discharge_blocked_by_water=True)`. New `SlotPlan.discharge_blocked_by_water: bool = False` sits beside `discharge_blocked_by_ev`. A separate flag, not a rename, keeps EV tests and `ev-*` logic untouched and gives each cause its own reason text. In `controller.py` the existing `ev_isolating` predicate becomes `source_isolating`, true when either flag is set (or the existing EV conditions hold); the hold-slot branch now requires neither flag. Reason text: `WATER_ISOLATION_REASON = "Water heating, blocking battery discharge"`; when both causes hold the note is `"EV and water heating, blocking battery discharge"`. This reuses the same idle branches, so `soc_target` (idle floor), PV charging, the planned grid-charge precedence and the min-SoC guard compose exactly as for the EV (`controller.py:262-300`, tests at `tests/executor/test_ev_isolation.py:189-296`).

The engine must call `update_current_power` when a battery exists and heaters are registered, not only when `_has_ev_charger` (`engine.py:1973`); the call is shared so the sensors are read once per tick.

### D4: Unknown power is not a fail-safe block for water
The EV fail-safe (`inf` on exception, `engine.py:1983-1990`) exists because a charger can draw 11 kW unseen. Per-load read failures do not raise (`service.py:253-257`), so that path is rare, and for heaters a missing sensor is a normal configuration (heaters without `sensor` are not registered, `service.py:80-82`). Decision: unknown or unhealthy heater power counts as 0, planned heating still blocks, and an exception from `update_current_power` is logged and treated as no detected heating (planned block unaffected). A permanent block on a failed sensor would idle the battery all day for a heater that is off. Not covered: a heater with no sensor that heats unplanned; this is the same blind spot as an EV without a sensor and is accepted.

### D5: Load balancer, fuse protection and balancer shed
The balancer receives `original_slot` and the controller decision (`engine.py:2087-2095`), so isolation changes only the battery mode; the balancer's heater clamp/shed and `_apply_battery_cap` are unchanged and `protection_history` is unaffected. A shed heater stops drawing, so detection clears next tick; planned heating that is shed still blocks discharge for that slot, which is conservative and harmless. EV and water isolation act on the same `discharge_kw`, so they never conflict.

### D6: Forward seam for partial cover
Both isolations go through one predicate and one `discharge_kw=0.0` replacement in the controller input. A later change replaces the zero with `max(0, house_load - ev_power - water_power)` using the new `get_total_water_power()` beside `get_total_ev_power()`, and replaces the planner's per-device zeroing with a shared cap. D1 and D3 keep device terms separate so this needs no rework.

### D7: User-facing surfaces
Checked: no health check, notification text or frontend label mentions source isolation (searched `backend/`, `frontend/src`, `executor/`); the only texts are the tick reason and logs in `engine.py`/`controller.py`. Those get water wording (D3). No setting is added, so onboarding, health checks, unit detection and notification texts need no change. `docs/USER_MANUAL.md:115` and `docs/ARCHITECTURE.md:395` mention EV isolation only; updating docs needs the user's approval (AGENTS.md "Ask First") and is left out.

## Risks / Trade-offs

- Heating shifts out of slots where discharge was profitable, so plan cost rises slightly. Intended.
- Idle mode still allows PV charging; only discharge is removed.
- Solve time: constraint count rises; measure on a saved prod model before and after (task 5.1).
- Heaters without a power sensor are only isolated when planned.
