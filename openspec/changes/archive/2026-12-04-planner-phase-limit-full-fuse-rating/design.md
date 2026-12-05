## Context

`resolve_max_phase_import_kw` (planner/solver/adapter.py) feeds `KeplerConfig.max_phase_import_kw`, which kepler.py uses for rows of the form `(grid_import - grid_export)/3 + sum((share - 1/3) x power x h x on) <= phase_limit_kw x h` for slots where a phase-limited EV charger or water heater can draw. The factor comes from `effective_target_margin_percent(load_balancing)`. The balancer treats that value only as a ramp-up/resume target and reduces load from fuse heat (see `fuse-overload-timing`). `protected_fuse_a` is not read by the planner; the planner uses `system.grid.main_fuse_a` only.

## Goals / Non-Goals

**Goals:**
- The planner's per-phase limit equals the physical fuse rating.
- No change to the balancer or its config.

**Non-Goals:**
- A per-phase house-load forecast (still assumed to spread evenly over 3 phases).
- A new planner-specific margin key.
- Changing the total `max_power_kw` cap.

## Decisions

- **Use 100% of `main_fuse_a`, no new key.** Short-term overload up to the rating is allowed by the fuse; the runtime balancer, driven by fuse heat, handles real spikes. A new key would add UI and migration surface for a value the user cannot reason about better than the fuse rating. Alternative (lowering the default margin / exposing a planner margin) was rejected as KISS-violating.
- **Keep the None handling** (unset, non-numeric, non-positive, infinite fuse gives no constraint).
- **Keep `protected_fuse_a` out of the planner**, matching existing config docs and the `load-balancing-settings` scenario "Protected rating independent of grid planning".
- **Remove the now-unused `effective_target_margin_percent` import** from the adapter. The helper stays in `backend/core/load_balancing_margin.py`; other callers are unaffected (verify with grep during apply).

## Risks / Trade-offs

- The planner may fill a phase to 100% of the fuse where it previously stopped at 85%; slot averages near the limit leave no headroom for intra-slot spikes. Mitigation: balancer and fuse-heat protection remain active at runtime, and the limit is already a hard planning bound only for phase-limited devices.
- Base load is assumed spread evenly; an uneven house can exceed the modelled phase load. Unchanged from before and tracked in the backlog.
