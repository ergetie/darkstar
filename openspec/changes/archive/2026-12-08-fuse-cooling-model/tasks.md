# Tasks

## 1. Cooling model (`executor/fuse_model.py`)

- [x] 1.1 Add the tau fit (`tau_k = t / ln(k^2 / (k^2 - k0^2))` for points with `k > k0`, maximum) and `TAU_FLOOR_S` computed from `TYP_C_POINTS`; compute `tau` in `configure()` with `points`.
- [x] 1.2 Replace the rate-based cooling and the frozen band with exact exponential cooling for `m < k0`; remove the stored last heating rate.
- [x] 1.3 Treat gaps over `max(120 s, 2 x interval)` and stale/unavailable periods as cooling at `m = 1.0` over the whole elapsed time, without integrating the current reading; clamp negative elapsed time to 0.
- [x] 1.4 Keep the safety floor while relief is needed and the urgent rule; replace `cooled()` with `increase_allowed(phases)` (false on relief called this tick, `heating` state on any phase, or stale/unavailable); make `heat_state` report `cooling` whenever heat falls and `holding` only under the floor.

## 1b. Increase gate (`executor/load_balancer.py`, `tests/executor/fake_relief.py`)

- [x] 1b.1 Update the `ReliefTrigger` protocol and the fake trigger: `cooled()` becomes `increase_allowed()`.
- [x] 1b.2 Use it at the EV ramp-up (drop the `_ev_reduced_at` scoping and the "must cool below 50%" text), battery raise and shed-restore sites, and add it to the return to 3-phase; keep room gate, ledger, pacing, `resume_delay_s`, `min_off_s` unchanged.
- [x] 1b.3 Update hold reasons/status text that say "fuse heat must cool below 50%" (EV, battery, shed) and the `FuseHeatStatus.tsx` line "increases and restores require heat below 50%".

## 2. Persistence

- [x] 2.1 Add `snapshot()` and `restore(snapshot, now)` to the model and a small state-file collaborator writing `data/fuse_heat_state.json` (version, signature, per-phase heat and timestamp) with `write_json_atomic`.
- [x] 2.2 Wire it into `executor/load_balancer.py`: restore lazily on the first enabled tick (needs the tick clock; built-in model with a `FuseHeatStore` only, tests default to no store), write at most every 30 s and at once on relief start/stop; log failures once; never raise into the tick.
- [x] 2.3 Signature mismatch, missing, corrupt or wrong-version file: start at 0 with one log line; runtime signature change resets heat and the file follows. Confirm `data/` stays gitignored and no database change is made.

## 3. Config and UI copy

- [x] 3.1 Update cooling-related comments in `config.default.yaml` (including the `ramp_up_window_s` line) and settings help text: replace "increases also wait for heat below 50%" with the relief and heat-rise condition; add no keys.
- [x] 3.2 Update the 50% wording in `frontend/src/components/FuseHeatStatus.tsx`, `useFuseStatus.ts`, `frontend/src/pages/settings/types.ts` and `search/guides.ts` and review holding/cooling wording; adjust the copy and its tests if needed.

## 4. Tests

- [x] 4.1 Tau derivation: Typ C about 1653 s, Diazed gG about 3820 s, Custom default points floor, Custom slower curve above the floor.
- [x] 4.2 Exponential cooling at 0 A (80% to 50% in about 777 s) and near the rating; no frozen band at 1.05x; no heat below the curve start.
- [x] 4.3 Big overload then cut no longer reaches 50% in about 30 s; small overload cools at the same rate.
- [x] 4.4 Gap and stale cooling at the assumed rating, floor after a gap, current reading not integrated on the gap tick.
- [x] 4.5 Persistence: round trip with elapsed cooling, write rate limit, write on relief transition, signature mismatch reset, missing and corrupt file, write failure.
- [x] 4.6 Update existing tests that assert symmetric cooling, the frozen band or gap holding (`test_build_hold_cool_and_repeat`, `test_urgent_floor_requires_real_cooling`, `test_stale_freeze_and_gap_guard`, `test_configured_interval_sets_gap_guard_and_urgent`, `test_heat_state_*` in `tests/executor/test_fuse_model.py`, and cooling timings in `tests/executor/test_load_balancer_fuse_heat.py`).
- [x] 4.7 Increase gate: ramp allowed at 75% heat and 0.95x within the room gate; blocked in a tick where heat rose; blocked while relief is called; blocked on a stale phase; shed restore and 3-phase return follow the same gate; room gate still required; a renewed overload above `k0` still triggers relief.
- [x] 4.8 Update existing tests asserting the 50% gate: `test_water_heater_needs_all_phases_cooled_room_and_off_time`, `test_battery_heat_cut_ignores_lagging_measurement_and_raise_waits_for_cooling`, `test_ev_ramp_waits_for_cooling_then_obeys_room_and_step_limit`, `test_heat_waits_then_floor_pauses_and_trace_shows_heat` and `cooled()` assertions in `test_fuse_model.py` (`tests/executor/test_load_balancer_fuse_heat.py`, `tests/executor/test_fuse_model.py`), plus frontend tests quoting the 50% text.
- [x] 4.9 Run `UV_NO_SYNC=1 uv run python -m pytest tests/executor -q`, the frontend tests touched, and `./scripts/lint.sh`.
