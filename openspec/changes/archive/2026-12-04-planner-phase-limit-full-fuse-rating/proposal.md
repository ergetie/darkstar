## Why

The Kepler planner's hard per-phase import limit is `main_fuse_a x target_margin_percent / 100 x nominal_voltage_v`. But `load_balancing.target_margin_percent` (default 85, "Ramp-up target (% of fuse rating)") is only a real-time ramp-up/resume target: the balancer never reduces load just for being above it, since reductions follow fuse heat. Using it as a hard planner limit makes the planner stricter than the runtime protection.

Verified on production 2026-12-04: 16 A fuse, 85%, 230 V gives 3.128 kW per phase. With a single-phase 3 kW water heater on L2, the constraint caps total grid import at about 3.38 kW whenever the heater runs. House plus heater needs about 4.6 kW, so the plan grid-charged the battery at 23:45-00:15 (4.5 SEK) only to discharge into the heater window 00:15-02:15 (4.4 SEK). Physically the phase carries about 13 A heater + 2.3 A base = 15.3 A, below the 16 A fuse.

## What Changes

- `resolve_max_phase_import_kw` returns the fuse rating itself: `main_fuse_a x nominal_voltage_v / 1000` (100%). The target-margin factor is dropped. Unset or invalid fuse still returns `None`.
- `load_balancing.protected_fuse_a` stays out of the planner limit (verified: the planner reads only `system.grid.main_fuse_a`).
- The real-time load balancer and `target_margin_percent` behaviour are unchanged. Sub-slot spikes remain the balancer's job.
- No new config key.
- Update comments, docstrings and helper text that say the planner uses the target margin.
- Tests: update tests asserting the 85%-derived limit, add a unit test that the limit ignores `target_margin_percent`, and add a solver regression test for the single-phase heater case.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `grid-power-limits`: requirement "Planner bounds EV phase load by the main fuse" - the per-phase bound is the full fuse rating, not scaled by `target_margin_percent`.

## Impact

- Code: `planner/solver/adapter.py` (`resolve_max_phase_import_kw`, unused import), `planner/solver/types.py` (comment), `planner/solver/kepler.py` only if comments mention the margin.
- Config/UI text: `config.default.yaml` (`system.grid.main_fuse_a` comment), `frontend/src/pages/settings/types.ts` (main fuse helper).
- Tests: `tests/planner/test_kepler_ev_phase_limit.py`, `tests/config/test_give_way_selection.py`, `tests/planner/test_kepler_water_phase_limit.py` (new regression case).
- Docs (ask first): `docs/USER_MANUAL.md` line about "main fuse x load-balancing margin".
- Behaviour: plans may now load a phase up to 100% of the fuse rating where they were capped at 85%. Existing capacity-share assumption (base load spread evenly over 3 phases) is unchanged.
