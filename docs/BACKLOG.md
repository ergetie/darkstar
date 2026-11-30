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

#### [Backend] HA Live Updates Die After Auth Failure

**Goal:** Live HA updates recover after a non-`auth_ok` reply (bad/expired token, HA still booting), and status reports the truth.

**Notes:** `ha_socket.py` `connect()` does `return` on non-`auth_ok` (~L262) instead of retrying, so the thread ends; `_ha_client` stays set with `running=True`, `start_ha_socket_client()` won't recreate it and `get_ha_socket_status()` still says "running". Config save only reloads the entity mapping. Live updates stay dead until a full restart, even after fixing the token. Fix: retry with backoff instead of returning, report thread liveness in status/health, add a regression test for the auth-failure path. Found in user-journey review 2026-11-29.

#### [Config] Clearing The Last Equipment Row Does Not Stick

**Goal:** Removing all water heaters, EV chargers or solar arrays in Settings saves an empty list instead of restoring template rows.

**Notes:** `merge_arrays` in `config_migration.py` (~L1256) returns early on an empty source array ("keep defaults"), so the save path (`config.py` deep_update → `template_aware_merge`) restores `main_tank` (enabled) and `ev_charger_1` (disabled). Reproduced in memory. Affects `water_heaters`, `ev_chargers`, `solar_arrays`. Fix: an explicit empty list replaces the default; a missing key keeps it. Decide whether an empty `solar_arrays` is valid. Also used by startup migration — cover both paths. `tests/config/test_water_heater_save_flow.py:64` saves `[]` but asserts nothing; add regressions for all three arrays.

#### [UI] Profile Switch Drops Unsaved Custom Entity Fields

**Goal:** Switching inverter profile in Settings and filling its profile-specific entities saves in one go.

**Notes:** `useSettingsForm.ts` builds `fields` from the saved `config.system.inverter_profile`, while `SystemTab.tsx` renders from the unsaved form selection. `buildPatch` and validation only iterate `fields`, so keys that exist only in the new profile (e.g. Sungrow `forced_charge_discharge_cmd`) render but are not saved; user must save twice. Fix: derive `fields` from the form's profile value (fallback to config) without resetting dirty edits; add a frontend regression test.

#### [Add-on] Startup Logs Config Migration Success After Failure

**Goal:** Add-on startup reports the real config migration outcome.

**Notes:** `backend/addon_bootstrap.py` `_run_migration` logs "Config migration completed" after any non-raising call, but `_migrate_config` returns early (only logging) on missing/invalid YAML or failed structure validation, and `_write_config` bool results are ignored. Config is left untouched (no data loss), but logs mislead. Fix: return a status from `_migrate_config`/`migrate_config`, log failure clearly, keep startup running (no crash loop). Add tests for malformed YAML and failed write.

#### [Executor] Pause Ignores Duration And Reports Wrong End Time

**Goal:** Pause API behavior and response match what it actually does.

**Notes:** `executor.py` router accepts `duration_minutes` but `engine.pause()` never stores it; the only timer is `pause_reminder_minutes` (default 30). Response returns `paused_until = paused_at` (start time). `pause()` docstring claims reminder fires "after the configured duration". Fix: either drop the unused parameter and return correct fields, or honor it consistently; fix docstring. Decide which before change.

#### [Backend] EV Debug Log Leaks Unrelated HA Entities

**Goal:** The log only contains HA entities Darkstar actually uses.

**Notes:** `backend/ha_socket.py:362-366` (leftover F50 diagnostic) logs every `state_changed` event whose entity id contains the substring "ev", from the full unfiltered HA event stream. "device" contains "ev", so every `device_tracker.*` (names, presence, network devices) lands in `darkstar.log` at debug level and in the diagnostics bundle, with `monitored=False`. Reported in GitHub #6 (2026-11-30). Fix: remove the line or limit it to configured EV entities (`self.monitored_entities`). Add a test that an unmonitored entity's state change is not logged.

---

## 🔧 Improvements

#### [Diagnostics] Round Coordinates In Bundled Config Versions

**Goal:** The diagnostics bundle never contains exact coordinates.

**Notes:** `config.yaml` in the bundle rounds latitude/longitude to 1 decimal (`redact_config`, `full=True`), but the DB snapshot's `config_versions.yaml_blob` only gets the secret-key rule (`mask_config_versions` → `_mask_blob`, `full=False`, `backend/core/redaction.py:265-274`), so exact coordinates remain. This was an accepted trade-off in the 2026-11-20 diagnostics-redaction design (D6); now revisited after GitHub #6. Fix: also round coordinate keys in config versions (snapshot copy only, never the live DB). Update the `diagnostics-export` spec and tests.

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
