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

#### [Executor] Min SoC 0% Becomes A 50% Discharge Floor

**Goal:** A planned SoC target of 0% reaches the executor as 0%, not 50%.

**Notes:** GitHub #6 (Sungrow, min_soc_percent 0). `executor/engine.py:2867` reads `int(slot_data.get("soc_target_percent", ...) or 50)`; 0 is falsy, so discharge slots (target = min_soc 0) get 50. Once live SoC ≤ 50, `executor/controller.py:293` switches discharge slots to idle (max discharge 10 W). Confirmed in the reporter's bundle (2026-11-27: discharge down to 50.5%, then idle every minute while the plan said 3–3.9 kW discharge, `execution_log.planned_soc_target` = 50). Affects every inverter with min SoC 0%; present since 6a9f2c44 (Dec 2025). Same `or 50` pattern on `soc_projected` (lines 2868-2870). Fix: default only when the value is missing/None, keep a real 0; test a 0% target slot. Workaround given to reporter: min SoC 1%. Refs #6.

#### [Planner/Executor] Block Battery Discharge While the Water Heater Heats

**Goal:** The water heater must never run on battery power, the same as the EV.

**Notes:** Found 2026-12-08: the EV has a planner grid-only rule (`kepler.py` ~709, EV energy ≤ grid import + PV) and discharge blocking while a plugged charger charges (`kepler.py` ~713-719, executor source isolation in `per-device-ev-scheduling`). The water heater has neither: no planner constraint and no executor block were found. Add the same treatment for water heaters (planned and detected heating), mirroring the EV rules.

---

## 🔧 Improvements

#### [Planner] Upgrade PuLP 3.3.2 → 4.x

**Goal:** Move the Kepler solver to PuLP 4.x (4.3.1 latest, 4.0 released Oct 2026) and drop the deprecated 3.x API.

**Notes:** PuLP 3.3.2 emits 4.0-compat DeprecationWarnings: `LpVariable.dicts` (29 uses in `planner/solver/kepler.py`, use `prob.add_variable_dicts`) and dict-style `LpProblem.constraints` access (`tests/planner/test_water_partial_slot_credit.py`). Before upgrading, check the 4.x changelog for breaking changes and whether the bundled CBC version changes; compare plans and solve times on archived prod inputs (`data/plan_archive`) old vs new. Adds/changes a dependency, so it needs the user's OK.

#### [Planner/Executor] House Load on Battery While the EV Charges

**Goal:** In expensive slots where the EV must charge, let the battery cover the house base load (never the EV), cutting cost and freeing grid room for the EV.

**Notes:** Raised 2026-12-08. Today any live-plugged charger that charges blocks battery discharge completely, for the house too (`kepler.py` ~713-719, "source isolation" in `per-device-ev-scheduling`), because the inverter cannot tell EV from house and any discharge would partly feed the EV. Needs: the planner to allow discharge up to the house load (excluding EV) in EV slots, keeping EV energy ≤ grid import + PV; the executor to cap discharge at measured house load minus measured EV power, re-checked every tick, falling back to the full block when EV power is unknown or stale. Separate from `fuse-protection-points`.

---

## ✨ New Features

#### [UI] User-Arranged Dashboard

**Goal:** Let users choose which cards the dashboard shows and where, so optional features (load balancer, EV, water) get their own card only for users who have them.

**Notes:** Raised 2026-10-05 during the Battery & Strategy card redesign. Idea: an edit mode on a grid where cards can be added, moved, resized and grouped into one cell as tabs (like `PowerFlowTabs`), with the layout saved per user. Likely needs a grid library such as `react-grid-layout` (new dependency, ask first). Main cost is not the grid but making every card work at any size, which also makes each later card change more expensive. A cheaper first step: a show/hide toggle for optional cards on the current fixed grid.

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
