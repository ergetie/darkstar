## Why

Production incident 2026-12-03 12:28 CET: the inverter Home Assistant integration dropped out for about 90 s, so every `inverter_*` entity (including the grid phase readings) went unavailable. The load balancer (`executor/load_balancer.py`, `_resolve_ev_decision`) runs its stale-sensor branch before it looks at `current_setpoint_a` or `planner_target_a`. An idle go-e charger with no plan and an unplugged car was therefore moved `idle -> stale_fallback 6 A`, and the engine really wrote it (execution_log: go-e current 6 A and `frc` = charge at 12:28:30, stopped 12:30:00). Because the car was unplugged, actual power was 0 kW, and after 5 ticks `_check_ev_charge_failure` sent "EV charge failure ... 0.00kW actual for 5 consecutive ticks" and requested a replan. With a plugged car this would have been unplanned grid charging.

The same outage and related alerting exposed three more places where fail-safes act on things that do not matter:

- The stale-SoC alert fires for chargers with no goal (prod had no goal set and still got evening alerts while the car slept plugged in). This resolves the `docs/BACKLOG.md` item "[EV] Only Alert About Missing EV SoC When Charging Is Relevant" (BACKLOG.md is not edited here).
- `notifications.on_ev_charge_start` / `on_ev_charge_stop` exist in `config.default.yaml` but do nothing.
- Writes to an entity whose state is `unavailable`/`unknown` still call the HA service and report success, so there is no write backoff: a go-e stop every 5 s during a go-e outage, an inverter `work_mode` write every 15 s during the inverter outage, up to about 230 execution_log rows per day on prod.

## What Changes

- **Balancer stale handling for EV chargers** (per charger, when a binding phase is stale):
  - no setpoint and no plan: stay `idle`, no write, no stale state, no pause clock, no stale notification or intervention;
  - no setpoint but the plan wants to start: do not start blind; stay not-charging with the reason "waiting for fresh phase readings"; start through the normal start path once readings are fresh; never counted as commanded;
  - charging and the plan ended (`planner_target_a is None`): stop (plan ended), not 6 A;
  - charging with a plan: unchanged (drop to `min_current_a` at once, pause after `resume_delay_s`).
  `planner_target_a` covers plan, keep-on, manual charge and surplus targets, so the rules apply to all of them. Battery and shed-load stale paths were checked and stay unchanged.
- **Stale-SoC alert relevance**: alert only when the reading matters (active goal with resolved deadline and last known SoC below target or `keep_on_after_target`, or an active manual charge). Planning suspension is unchanged. Still once per episode, but the alert fires when relevance begins later in an episode.
- **Wire up `on_ev_charge_start` / `on_ev_charge_stop`**: config fields with the existing defaults (true/false), mapping in `_maybe_notify`, and settings UI toggles next to the other notification toggles. Only real writes notify.
- **Writes to unavailable entities are skipped**: when the target entity's state is `unavailable`/`unknown`, the dispatcher makes no service call and returns a non-success "entity unavailable" result, so the existing EV write backoff applies and the execution log records it once per outage window. Applies to EV, inverter and water writes. Writes resume as soon as the entity is available.
- No plug-state check is added to the charge-failure detector: the plug gate and manual-charge end on unplug already prevent commanding an unplugged charger, and the balancer fix removes the incident path.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `phase-load-balancing`: "Stale sensor fail-safe" is scoped to EV chargers that are charging or wanted, with the idle, start-wanted and plan-ended rules.
- `ev-soc-staleness`: the stale-SoC alert is gated by relevance.
- `ev-charge-failure-detection`: a charger held back by stale readings is never counted as commanded.
- `executor`: EV charge start/stop notifications.
- `executor-write-safety`: writes to unavailable/unknown entities are skipped with a non-success result.
- `settings-ux`: EV charge start/stop notification toggles in the Notifications section.

## Impact

- Code: `executor/load_balancer.py` (`_resolve_ev_decision`), `executor/engine.py` (`_check_ev_soc_stale`, `_set_charger_switch` consumers, EV/inverter/water result handling), `backend/core/ev_live_state.py` (episode relevance data), `executor/actions.py` (`_maybe_notify`, unavailable-entity skip in the write paths, `ActionResult`), `executor/config.py` (`NotificationConfig`, loader).
- Config/UI: `config.default.yaml` (comments only, keys already exist), `frontend/src/pages/settings/types.ts`, `frontend/src/pages/Executor.tsx` notification type, settings search/guides if they list the notification keys.
- Tests: `tests/executor/` balancer, engine, actions and notification tests; settings frontend tests where present.
- Docs: `docs/` is not touched by this change (AGENTS.md "ask first"); `docs/BACKLOG.md` item is resolved but left to the maintainer.
