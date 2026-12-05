## Context

All four parts are executor fail-safes that fire on conditions without checking whether the thing they protect is in play. Facts verified against the code:

- `_resolve_ev_decision` handles `stale_phases` first and returns `stale_fallback` at `min_current_a` (then `paused` after `resume_delay_s`) regardless of `current_setpoint_a` / `planner_target_a`. The non-stale path already has the right shape: `current_setpoint_a is None and planner_target_a is None` returns `idle`; no setpoint with a plan goes through the pause/refit/start logic; a setpoint with `planner_target_a is None` is handled further down (plan ended).
- `planner_target_a` is derived in the engine (~line 3820) from plan, keep-on, manual charge and surplus targets.
- `_check_ev_soc_stale` notifies once per episode from `stale_soc_episodes()` (`backend/core/ev_live_state.py`), regardless of goal state.
- `ev_charge_start`/`ev_charge_stop` are already passed to `_maybe_notify` by `set_ev_charger_switch`, but `_maybe_notify` has no mapping for them (so `.get(..., False)`), and `NotificationConfig` has no such fields.
- The dispatcher reads the entity state before writing, treats `unavailable`/`unknown` as "different from target" and calls HA anyway; the HA call succeeds, verification fails, `success=True`. `_ev_record_write_outcome` therefore never backs off and `_log_ev_action` logs successes every time.
- `_set_charger_switch` derives charger-unreachable from `result.previous_value` via `is_unreachable_state`.

## Goals / Non-Goals

**Goals:** stale phase readings never cause a write for a charger that is idle and unplanned; stale SoC and charge start/stop notifications reflect relevance and user settings; an unavailable entity is not written to every tick.

**Non-Goals:** changing battery or shed-load stale handling (checked: the battery returns idle before the stale check and only lowers its cap; shed restore needs fresh readings through `_room_a`); changing planning suspension on stale SoC; a plug-state check in the charge-failure detector; editing `config.yaml`, `docs/` or `BACKLOG.md`.

## Decisions

### D1. Stale EV branch checks setpoint and plan first
Inside `if stale_phases:` evaluate in this order, per charger:
1. `current_setpoint_a is None and planner_target_a is None` -> return `EVBalancerOutput(id, None, "idle")` with `is_stale=False`; do not touch `_ev_stale_since`, `_ev_paused_at` or fit timers beyond what the existing idle path does; no stale intervention is emitted for this charger.
2. `current_setpoint_a is None` (plan wants charging) -> do not start. Return a not-charging output (`target_a=None`) with reason "waiting for fresh phase readings", not starting any pause clock and not granting the ledger. Return `(EVBalancerOutput(id, None, "idle", "Waiting for fresh phase readings"), False, False, False)`: state `idle` (reporting `paused` would start refit semantics), `is_stale=False`. Verified: intervention notifications are sent per charger from `out.state` in (`paused`, `stale_fallback`) (`_notify_balancer_interventions`, engine.py ~4402), and `any_stale_fallback` only sets the overall balancer state label (which also drives the UI tab auto-switch), so this gives no notification, no tab switch, no write, with the reason visible in the charger row. Once readings are fresh the existing start path runs unchanged.
3. `planner_target_a is None` (charging, plan ended) -> stop: `EVBalancerOutput(id, None, "idle", "Plan ended")`, no stale pause clock.
4. Charging with a plan -> existing behaviour: `stale_fallback` at `min_current_a`, `paused` after `resume_delay_s`.

Alternative rejected: keep the stale branch first and suppress only the write in the engine. That leaves a wrong balancer state, wrong intervention notifications and a pause clock for a charger that never charged.

The engine must treat the output of rule 2 as "not commanded": the charge-failure detector counts only chargers whose command implies active charging, so no counter increments and no alert. The same holds for rule 1. No plug-state check is added to the detector.

### D2. Stale-SoC alert relevance
Relevance for charger C is true when (a) C has an active goal (`target_soc` set and a resolved deadline) and (last known SoC < `target_soc` or `keep_on_after_target`), or (b) a manual charge is active on C. "Last known SoC" is the persisted/last valid reading (the resolved SoC is None while stale). `_check_ev_soc_stale` evaluates relevance each tick for chargers in `stale_soc_episodes()`; the dedupe set (`_soc_stale_notified`) is only populated when the alert is actually sent, so relevance starting later within an episode (goal set, manual charge started) fires the alert then, at most once per episode. Episode tracking, suspension of goal charging, the API `soc_unavailable` status and the recovery replan are unchanged. The `on_ev_soc_stale` toggle stays independent.

Alternative rejected: "alert when charging is planned". A stale SoC suspends goal charging, so no goal charging would ever be planned and the alert could never fire.

Data sources (all existing, no new persistence): the goal from `read_ev_state().get(charger_id)` (`backend/core/ev_state.py`, as `_pause_goal_risk` already does) with its deadline from `resolve_next_ready_by(goal, now, tz)` (`backend/core/ev_goal.py`); `keep_on_after_target` from the same charger state; the last known SoC from `last_known_soc(charger_id)` (`backend/core/ev_live_state.py`, in-process, fed by the HA client); manual charge from `_ev_manual_charge_active(charger_id)`. A goal with no last known SoC (e.g. after a restart) counts as relevant (fail open: the SoC may be below target). A failure reading the goal state also counts as relevant (fail open), logged as a warning.

### D3. Wire the dead notification keys
Add `on_ev_charge_start: bool = True` and `on_ev_charge_stop: bool = False` to `NotificationConfig`, load them in `executor/config.py` like `on_ev_soc_stale`, add `"ev_charge_start"` / `"ev_charge_stop"` to the `_maybe_notify` map, and add two toggles in the settings Notifications section (`executor.notifications.on_ev_charge_start/stop`, following `docs/design-system/AI_GUIDELINES.md` and the existing toggle pattern), plus the `Executor.tsx` notification type and search guide entry if present. The dispatcher already notifies only after a successful write, after the idempotent and shadow-mode skips, so skips never notify. `config.default.yaml` already has the keys (verify comments), `config.yaml` is never auto-edited, so existing installs get the defaults from the dataclass.

### D4. Skip writes to unavailable/unknown entities
In the dispatcher write paths (EV switch select/switch, EV current number, EV phase-mode select, profile entity writes, water temperature and water switch writes, max grid export power and its limit switch, load-balancer/excess-PV custom entity writes), when the entity's current state is in `_NO_STATE_VALUES` minus the empty/None case (`unavailable`, `unknown`), return `ActionResult(success=False, skipped=False, message="Entity <id> unavailable", previous_value=<state>, new_value=<target>, entity_id=<id>)` without calling HA. Writes resume immediately when the state is valid again because the check is made per call.

Consequences:
- EV: `_ev_record_write_outcome` sees `success=False` and backs off `min(60 s * 2^(n-1), 600 s)`; `_log_ev_action` writes a failure row and its existing dedupe (same charger, action, value and error within 5 minutes) suppresses repeats, counting them in the next record.
- `previous_value` stays the raw state so `_set_charger_switch` still detects an unreachable charger via `is_unreachable_state`.
- Inverter/water: the skip removes the per-tick HA call; the tick's `execution_log` row records the action as failed with the "entity unavailable" reason (accurate: the command was not applied). The result SHALL NOT count toward the action-failure streak notification (`command-failure-notification`, `ACTION_FAILURE_NOTIFY_STREAK = 3`, i.e. 45 s at a 15 s tick): it is a device/integration outage with nothing for Darkstar or the user to act on in Darkstar, and counting it would turn every short integration dropout (like the 90 s inverter outage of 2026-12-03) into a "Darkstar Executor Error" push — the same false-alarm class this change removes. Mark the result with a distinct error category (e.g. `error_details="entity_unavailable"`) that the streak counter skips; an unavailable-skip neither increments nor resets the streak. No new backoff machinery for inverter/water writes.
- `_set_max_export_power` checks the number entity after the shadow and write-threshold checks; the secondary `grid_max_export_power_switch` write is skipped (logged) when that switch is unavailable and does not change the number write's result. `set_balanced_entity` checks after the idempotent and shadow checks. The engine's shed/restore state (balancer `shed_outputs`, min on/off timers) is computed before dispatch and never read back from write results; the only consumer is `trace.note_written`, gated on `success`, so an unavailable-skip leaves shed state untouched and the desired value is re-sent every tick until the entity is available again.
- Entities with no readable state at all (state read returns None because HA is unreachable) keep today's behaviour (`ha_unavailable` handling).

Alternative rejected: treat the skip as `skipped=True, success=True`. It would hide the outage from backoff, failure streaks and the log, and the desired state would be marked as applied.

## Risks / Trade-offs

- Inverter/integration outages stay silent as push notifications (as today); they become visible as failed actions in the execution log instead of fake successes. Long outages are out of scope here.
- EV unavailable-skips keep using the EV write backoff and EV failure dedupe, not the action-failure streak (EV writes are logged via `_log_ev_action`, separate from `_record_tick`).
