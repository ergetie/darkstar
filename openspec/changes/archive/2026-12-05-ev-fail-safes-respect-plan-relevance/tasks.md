## 1. Balancer stale handling for EV chargers

- [x] 1.1 In `executor/load_balancer.py` `_resolve_ev_decision`, before the stale branch acts: idle with no setpoint and no plan returns `idle` (no stale state, no `_ev_stale_since`/`_ev_paused_at`, no intervention); no setpoint with a plan returns not-charging with the reason "waiting for fresh phase readings" and no pause clock or ledger grant; charging with `planner_target_a is None` returns stop (plan ended); charging with a plan keeps the existing `stale_fallback` / `paused` path
- [x] 1.2 Return `(EVBalancerOutput(id, None, "idle", reason), False, False, False)` for the idle and wait rules (`is_stale=False`), so no per-charger intervention notification (engine `_notify_balancer_interventions` keys on `out.state`), no overall `stale_fallback` state/tab switch, and the engine does not treat the output as commanded (no `charging_active`, no charge-failure counter)
- [x] 1.3 Tests in the balancer test module: idle + stale phase returns idle, no write, no failure alert; start wanted + stale does not start and starts via the normal path once fresh; plan ended + stale stops; charging with plan + stale unchanged (6 A, pause after `resume_delay_s`); manual-charge and surplus targets count as a plan; battery and shed-load stale behaviour unchanged
- [x] 1.4 Engine-level regression test reproducing the incident: idle charger, unplugged car, all phase readings unavailable for 90 s, then assert no go-e write, no `_check_ev_charge_failure` notification and no replan request

## 2. Stale-SoC alert relevance

- [x] 2.1 In `executor/engine.py` `_check_ev_soc_stale`, compute relevance per episode charger (goal from `read_ev_state()` with deadline from `resolve_next_ready_by`, last SoC from `last_known_soc`, `keep_on_after_target`, manual charge from `_ev_manual_charge_active`; no last known SoC or goal-read error = relevant), add to `_soc_stale_notified` only when the alert is sent, and keep the `on_ev_soc_stale` toggle and recovery replan unchanged (episode data stays in `backend/core/ev_live_state.py`)
- [x] 2.2 Tests: stale SoC with no goal sends no alert; goal with last SoC at or above target and no keep-on sends none; goal below target sends one; keep-on sends one; manual charge sends one; relevance beginning mid-episode sends one alert once; goal without a resolved deadline sends none; goal with no last known SoC sends one; planning suspension and `soc_unavailable` unchanged

## 3. Wire EV charge start/stop notifications

- [x] 3.1 Add `on_ev_charge_start` (True) and `on_ev_charge_stop` (False) to `NotificationConfig` in `executor/config.py`, load them in the config loader, and map `ev_charge_start` / `ev_charge_stop` in `_maybe_notify` in `executor/actions.py`; confirm `config.default.yaml` comments are accurate and leave `config.yaml` alone
- [x] 3.2 Add the two toggles to the settings Notifications section in `frontend/src/pages/settings/types.ts` (and the notification type in `frontend/src/pages/Executor.tsx`, and settings search/guides where `on_ev_soc_stale` is listed), following `docs/design-system/AI_GUIDELINES.md`
- [x] 3.3 Tests: defaults (start notifies, stop does not), each toggle on/off, no notification on idempotent skip, shadow skip, failed write or unavailable entity; config loading with and without the keys; frontend typecheck and settings tests

## 4. Skip writes to unavailable entities

- [x] 4.1 In `executor/actions.py`, add the unavailable/unknown check to the EV switch, EV current, EV phase-mode, profile entity and water temperature/switch write paths: no service call, return a non-success non-skipped "entity unavailable" result with raw state in `previous_value`
- [x] 4.2 Verify in `executor/engine.py` that `_ev_record_write_outcome` backs off on it, `_log_ev_action` dedupes it, and `_set_charger_switch` still marks the charger unreachable from `previous_value`; mark inverter/water unavailable-skips with a distinct error category and make the action-failure streak counter (`ACTION_FAILURE_NOTIFY_STREAK`, engine.py ~2299) neither increment nor reset on them, while the tick's `execution_log` row still records the failure reason
- [x] 4.3 Tests: unavailable entity makes no service call, backoff grows, a single execution_log row within the dedupe window, unreachable detection preserved, inverter and water writes skipped, an inverter unavailable for 5+ ticks sends no failure-streak notification, writes resume and reset backoff when the entity is valid again
- [x] 4.4 Extend the unavailable check to `_set_max_export_power` (number entity after shadow/threshold checks; export limit switch write skipped when unavailable) and `set_balanced_entity` (after idempotent and shadow checks); verified the engine's shed bookkeeping only traces written values on `success`, so a skip leaves shed state untouched and the streak counter excludes the result
- [x] 4.5 Tests: no service call, `entity_unavailable` result, writes resume, shadow check precedes, unavailable export switch skipped alone, shed entity state untouched

## 5. Verification

- [x] 5.1 Run the relevant pytest files with `UV_NO_SYNC=1 uv run python -m pytest <files> -v` (balancer, engine EV, actions, config and notification tests touched above)
- [x] 5.2 Run `./scripts/lint.sh` and fix findings
- [x] 5.3 Run `openspec validate ev-fail-safes-respect-plan-relevance --strict`
