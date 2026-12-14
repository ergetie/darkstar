# Darkstar Energy Manager: Backlog

This document contains ideas, improvements, and tasks that are not yet scheduled for implementation.

---

## 🤖 AI Instructions (Read First)

1.  **Naming:** Use generic names (e.g., `Settings Cleanup`, `Chart Improvements`) until the item is promoted.

2.  **Sections:**
    - **📥 Inbox** — New bugs/requests added by the user, unsorted. AI sorts items into the sections below when processing them.
    - **🐛 Fixes** — Broken or incorrect behavior in existing functionality.
    - **🔧 Improvements** — Existing functionality made better, faster, more honest, or more maintainable (incl. tech debt, tooling, tests).
    - **✨ New Features** — Net-new capability, including UI additions.
    - **💡 Future Ideas / Deferred** — Brainstorming, or explicitly considered-and-deferred items with revisit triggers.

3.  **Workflow rules:**
    - When an item is processed into an OpenSpec change, DELETE it from this file immediately at change-creation time (the change tracks it from then on).
    - Investigations happen BEFORE a change is created — changes contain only atomic, clear, pre-decided implementation tasks, never "investigate X" tasks.
    - Items tagged **(needs production data)** cannot be implemented cold — they require a data-review session with the user first.
    - Change verification MUST visually check every page whose SHARED code was touched (e.g. `lib/api.ts`, chart helpers), not just the pages the change is "about" — other users run different configs than the maintainer.

4.  **Format:** Use the template below for new items.

### Backlog Item Template

```
#### [Category] Item Title

**Goal:** What we want to achieve.

**Notes:** Context, constraints, or design considerations.
```

---

## 📥 Inbox (User Added / Unsorted)

<!-- Add new bugs/requests here. AI sorts them into a section (or wipes them into an OpenSpec change) when processing. -->

---

## 🐛 Fixes

#### [Tests] Price Outlook and Forecast Tests Fail Around Midnight

**Goal:** The test suite passes at any time of day.

**Notes:** Found 2026-12-13 at 23:18 UTC when the pre-push hook failed. 5 tests fail while the UTC date and the Stockholm date differ (23:00–00:00 UTC in winter, 22:00–00:00 in summer): `tests/backend/test_price_outlook.py` (`test_d1_through_d7_range`, `test_daily_aggregation`; days_ahead came out 0–6 instead of 1–7) and `tests/ml/test_price_forecast.py` (`test_d1_fallback_filters_null_predictions`, `test_d1_fallback_dedup`, `test_d1_fallback_keeps_future_slots`; fallback returns None). The tests seed data with naive `datetime.now()` (container is UTC, e.g. `test_price_outlook.py` ~97), while the code counts days in local Swedish time. The same push passed at 00:03 UTC. Fix the tests to use the same timezone as the code, or freeze time. Not checked yet whether the production code itself has a UTC/local mismatch.

---

## 🔧 Improvements

#### [Planner] Upgrade PuLP 3.3.2 → 4.x

**Goal:** Move the Kepler solver to PuLP 4.x (4.3.1 latest, 4.0 released Sep 2026) with a solver that gives correct plans multi-threaded.

**Notes:** Blocked: do not upgrade with cbcbox CBC (replay below). Stay on 3.3.2 until a solver passes the replay.

- **Breaking API (checked on an installed 4.3.1):** `LpVariable.dicts` (29 uses in `kepler.py`) and direct `LpVariable(...)` (5) are removed → `prob.add_variable_dicts` / `prob.add_variable`. `PULP_CBC_CMD`, `LpStatus` and the `LpStatus*` constants are removed → `COIN_CMD`, `stats = prob.solve(...)`, `LpSolveStatus`. `prob.constraints` became a method. Affected tests: `test_solver_threads`, `test_solver_time_limit`, `test_water_flow_formulation`, `test_kepler_solver_errors`, `test_water_partial_slot_credit`.
- **No bundled solver:** needs `pulp[cbc]` (cbcbox 2.929, reports "Devel (unstable)") or another extra, plus new core dep `orloge`. Today's bundled CBC is 2.10.3 (2019). New deps need the user's OK.
- **Time-limit status:** 4.x reports `TimeLimit` (not `Optimal`) with `has_solution=True` and still returns the plan. `kepler.py` only builds a plan when status is `Optimal` (~1303) and raises `SOLVER_TIMEOUT` otherwise, so the port must accept any run that has a solution. Prod: 178 of 624 archived runs (29%) hit the 90 s limit.
- **Replay 2026-12-09:** 40 prod `plan_archive` runs (all dates, all hours, 15 archived time-limit hits, EV plugged and not), PuLP 3.3.2 vs 4.3.1 + cbcbox, 4 threads each, run one after the other. 28 runs: same cost (3 alternative optima), similar solve times (median 33 s vs 31 s). **12 runs: cbcbox returned a broken plan** (zero grid import, cost e.g. −3464 vs 457) while reporting Optimal/TimeLimit. CBC log: "Postprocessed model is infeasible - possible tolerance issue". On one saved model: CBC 2.10.3 with 4 threads gives the correct result, cbcbox with 1 thread gives it too but takes 86 s, and cbcbox with 4 threads gives a broken plan. The cause is cbcbox, not the port. Data: `~/.cache/pulp-replay/` (`results/comparison.txt`, `kepler_port.diff`). Not checked: determinism, the other 11 on 1 thread, prod core count.
- **HiGHS replay 2026-12-09** (PuLP 4.3.1 + highspy 1.16.1, `pulp.HiGHS(threads=4, gapRel=0, gapAbs=1e-10)` to match CBC's exact default, same 40 runs): 40/40 correct plans, including the 12 cbcbox broke (correct in 2 passes). Cost: 33 equal, 6 worse by 0.004–0.041% (all time-limit hits), 1 marginally better. But slower in the tail: 7 time-limit hits vs 4, p90 93 s vs 72 s (median 44 s vs 45 s). HiGHS log confirms 4 threads, but CPU time ≈ wall time, so threads gave little speedup. Time-limited HiGHS results vary slightly run to run. Data: `~/.cache/pulp-replay/results/comparison_highs.txt`.
- **HA add-on:** builds for amd64 and aarch64 on `python:3.12-slim` (Debian, glibc). highspy 1.16.1, pulp 4.3.1 and orloge (pure Python) all have cp312 wheels for both (manylinux and musllinux). highspy adds ~7.6 MB. No compiler needed.
- **HiGHS default gap replay 2026-12-09** (`mip_rel_gap` 1e-4, thread count confirmed in the HiGHS log; time-limit hits target ≤ 4, p90 target ≤ 72.4 s):

  | | CBC 2.10.3 today | 1 thread | 2 threads | 4 threads |
  |---|---|---|---|---|
  | broken/lost plans | 0 | 0 | 0 | 0 |
  | time-limit hits | 4 | 7 | 5 | 2 |
  | median | 44.7 s | 42.4 s | 43.1 s | 37.2 s |
  | p90 | 72.4 s | 92.3 s | 91.8 s | 87.9 s |
  | worst cost vs CBC | | +0.030% | +0.041% | +0.008% |
  | CPU/wall | | 0.97 | 1.07 | 1.27 |

  4 threads is best, but no thread count passes p90. Extra threads are barely used (CPU/wall 1.27; HiGHS sees 3 usable cores in CT113). Slow runs: 4 are about 90 s for CBC too (hard problems), and 4 are slow only on HiGHS (80–90 s vs 44–65 s on CBC). Not checked: run-to-run variance (one pass each), per-slot plan equality, prod CPU timing. The water flow-graph model (`eafd3c81`) was already part of every replay.
- **Next:** HiGHS option tuning (e.g. `mip_heuristic_effort`) on the 10 slow runs at 4 threads; replay all 40 only if it fixes them. Multiple threads are a requirement. Pass gate: no broken or lost plan, cost equal or better, time-limit hits and median solve time no worse. Depends on the solver result check below.

#### [Planner] Reject Broken Solver Results

**Goal:** The planner never uses a plan the solver reports as a success but that is wrong.

**Notes:** Found in the PuLP 4.x replay (2026-12-09): cbcbox CBC returned broken plans in 12 of 40 runs with status Optimal/TimeLimit, and Kepler accepted them. Today Kepler trusts the solver status alone. Add a check after solve: the reported objective must not be below the solver's best bound (minus a small tolerance). Optionally also recompute the cost from the returned plan and check slot energy balances. On failure, treat it as a solver error (keep the previous plan, raise a health alert) instead of publishing. Not checked yet: how to read the best bound from PuLP 3.3.2 / CBC 2.10.3 (4.x exposes `stats.best_bound`). Do this before or together with the PuLP 4.x upgrade.

#### [Planner/Executor] House Load on Battery While the EV Charges

**Goal:** In expensive slots where the EV must charge, let the battery cover the house base load (never the EV), cutting cost and freeing grid room for the EV.

**Notes:** Raised 2026-12-08. Today any live-plugged charger that charges blocks battery discharge completely, for the house too (`kepler.py` ~713-719, "source isolation" in `per-device-ev-scheduling`), because the inverter cannot tell EV from house and any discharge would partly feed the EV. Needs: the planner to allow discharge up to the house load (excluding EV) in EV slots, keeping EV energy ≤ grid import + PV; the executor to cap discharge at measured house load minus measured EV power, re-checked every tick, falling back to the full block when EV power is unknown or stale. Separate from `fuse-protection-points`.

#### [Planner/Executor] Setting to Allow Battery Power for EV and Water Heater

**Goal:** Let users choose, per EV charger and per water heater, whether the battery may power that device. Default stays blocked.

**Notes:** Raised 2026-12-13. Today both blocks are always on with no setting: the EV block turns on whenever a charger is plugged in (`kepler.py` ~389, `ev_block_discharge`), and the water heater block came with `water-heater-battery-isolation` (commit 15dcd346, archived 2026-12-13). The toggle must switch off the planner rules (grid + PV only, discharge block) and executor source isolation for that device. As a new user-facing setting it must also cover the onboarding wizard, health checks, unit detection and notification texts. Consider together with "House Load on Battery While the EV Charges": partial cover may make the toggle mostly unnecessary.

#### [Planner] Cancel Superseded Goal Replans

**Goal:** When an EV goal changes while a goal-triggered planner run is in progress, stop that run and plan only with the newest goal.

**Notes:** Raised 2026-12-11 with the dashboard EV card (drag the target bar, then drag again while it re-plans). Today nothing piles up: the card saves only on release, `request_goal_replan` waits 2 s (`GOAL_CHANGE_DEBOUNCE_S`) and later changes join that run, and requests during a run merge into one follow-up run (`planner_service` run coalescing). But the running solve is never cancelled: it finishes (up to the 90 s time limit), publishes a plan for the old goal, and the follow-up replaces it seconds later. Needs: a way to abort the solver mid-run (it runs outside the event loop) and discard its result instead of publishing it, then start the follow-up at once. Only for goal-change runs, not scheduled ones.

---

## ✨ New Features

#### [UI] User-Arranged Dashboard

**Goal:** Let users choose which cards the dashboard shows and where, so optional features (load balancer, EV, water) get their own card only for users who have them.

**Notes:** Raised 2026-10-05 during the Battery & Strategy card redesign. Idea: an edit mode on a grid where cards can be added, moved, resized and grouped into one cell as tabs (like `PowerFlowTabs`), with the layout saved per user. Likely needs a grid library such as `react-grid-layout` (new dependency, ask first). Main cost is not the grid but making every card work at any size, which also makes each later card change more expensive. A cheaper first step: a show/hide toggle for optional cards on the current fixed grid.

#### [EV] Solar-Only Charge Goal

**Goal:** Let a charge goal say "only from surplus solar", so the planner never meets it with grid energy.

**Notes:** Raised 2026-12-11 with the dashboard EV card goal menu (its Surplus PV row only shows the global setting and links to Settings). Today surplus PV for an EV is a global executor setting (`executor.excess_pv.priority[]`, current-type chargers only) that adds to price-based goal charging; the goal itself always allows grid charging to meet the deadline. Needs: a new goal field (schedule body, `ev_multi_day_state.json`, Home Assistant sync), the planner skipping grid-based goal charging for that goal, and a decision on how status and shortfall report a goal the sun cannot meet (not "behind" in the usual sense). Binary chargers cannot follow surplus, so decide whether they can use it at all.

---

## 💡 Future Ideas / Deferred

#### [Planner] Planned 1-Phase Mode For Phase-Switching Chargers

**Goal:** Let the planner choose 1-phase charging for phase-switching EV chargers when that suits the plan, instead of always planning the 3-phase floor.

**Notes:** Low priority: at runtime 1-phase only happens during PV surplus charging or load-balancer relief. Today Kepler has no 1-phase mode (planned power never goes below the 3-phase floor, `backend/core/ev_power.py`), so `ev-single-phase-grid-limit` treats these chargers as 3-phase. Option A: a binary `ev_1p` plus split energy `ev_energy_1p`/`ev_energy_3p` to keep the model linear, and apply the per-line phase row to `ev_energy_1p` on `phase_1_line`. Changes plans and the EV loss model. Size M. Deferred 2026-11-25: no need seen right now. 1-phase charging costs more per kWh (fixed overhead runs longer), so the planner would rarely choose it, and runtime already handles PV surplus and load-balancer relief.

#### [Planner] Per-Phase Load Awareness

**Goal:** Let the planner take expected per-phase house load and the main fuse into account, so it does not schedule EV charging (and other controlled loads) that the load balancer will have to throttle.

**Notes:** `ev-single-phase-grid-limit` added a per-phase limit (main fuse × load-balancing margin) for fixed 1-/2-phase EV chargers, assuming non-EV load spreads evenly over 3 phases. On 2026-09-27 the planner had planned 6.9 kW EV (10 A × 3) while the water heater and microwave sat on L3 (~10 A), forcing throttle to 6 A and then 1-phase relief on L1. Done 2026-11: per-device `water_heaters[].phases`, counted by the planner's per-phase limit and shared with the load balancer (`water-heater-phase-aware-planning`). Still missing: a per-phase house-load forecast (only worth building if real cases show up) and per-phase handling of other single-phase non-EV loads. Deferred 2026-11-25: no need seen right now after the water heater phase fix. Revisit if load-balancer throttling cases show up.

#### [Planner] Power Tariff (Effekttariff) Awareness

**Goal:** Let the planner include a peak-power fee in its costs, so plans that avoid high grid peaks win on the real cost.

**Notes:** Requested on Discord 2026-09-23 by a user in Göteborg, who gets almost no grid cost running the battery on inverter auto. The maintainer stopped work on power tariffs earlier and said he would look again if several users have one. Starting point: `docs/designs/effekttariff-kiss.md` and `docs/designs/effekttariff-advanced.md` (designs only, nothing implemented). A "prefer self-consumption" mode and a way to disable idle were requested in the same conversation; that is a related but separate request. Needs a decision session first. Deferred 2026-11-25: only one known user has a power tariff, and the government stopped the nationwide rollout. Revisit if several users get one.

#### [Planner] Water Heater Tank Temperature Sensor

**Goal:** Let a user connect a tank temperature sensor so the planner heats to a target temperature and learns the hot-water usage pattern instead of heating to maximum every time.

**Notes:** Suggested on Discord 2026-10-01 (only one known user has a tank sensor). Design sketch 2026-11-23: model the tank as a thermal battery (stored energy = volume x 4.19 x (T - T_cold), linear standby loss k x (T - T_room), min/max temperature, separate legionella rule, sensor temperature as start state), keeping today's quota model as fallback without a sensor. Needs a per-slot hot-water draw forecast learned from temperature drops. Deferred: small gain on typical tanks (150 L stores ~6 kWh over 45-80 C) and no sensor data to validate. Revisit when several users have tank sensors or sensor history is available for a backtest.

#### [Planner] Elstöd Refund-Aware Planning

**Goal:** When a Swedish electricity support pays a per-kWh refund on all grid imports, let the planner count it so buy-cheap/sell-high trades that only pay with the refund are taken.

**Notes:** Raised on Discord 2026-12-07 (Jonas A). The Oct–Dec 2026 support pays 0.9 × (monthly average spot − 1.50 kr) per kWh imported (gross import, max 5,000 kWh/month), known only after the month ends. Flat across hours, so it never changes charge timing, only the buy-vs-sell trade-off. Design if built: opt-in, the planner computes a safe minimum refund each run from month-to-date spot + tomorrow + the p10 price forecast for the next days, then 0 kr for the rest of the month, and subtracts it (after VAT) from import prices in that month only. November 2026 replay (own simplified MILP, not Kepler; prod SE4 data; scripts in `scratch/elstod/`, git-ignored): with the 34 kWh battery the gain was about 19 kr/month with p10 and 93 kr at most with perfect knowledge; with 68 kWh about 149 kr and 308 kr at most. Unsafe guesses: "lowest day average so far" overestimated the refund on days 1–11. Deferred 2026-12-08: support ends with December 2026. The 2027 budget deal sets aside 2 bn kr for the first half of 2027 as a backup, reportedly following the Jan–Feb 2026 model (fixed öre/kWh set afterwards, e.g. 29 öre in SE4), which is too small to matter. Revisit when the 2027 rules are final, and build only if they use a monthly price threshold like the 2026 one.
