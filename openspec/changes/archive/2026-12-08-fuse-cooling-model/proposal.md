# Proposal

## Why

The per-phase fuse heat model cools using the last heating rate and only below the rating, and forgets its state on restart. Verified consequences:

1. After a big overload (1.75x, trip about 85 s) heat falls from 80% to 50% in about 30 s, so loads ramp back while the real breaker is still hot (unsafe). After a small overload (1.2x, trip 3600 s) the same fall takes about 18 min (sluggish).
2. Between 1.0x and the curve's first anchor (Typ C 1.13x, Diazed gG 1.25x) heat neither builds nor cools. A phase that settles there after a cut keeps its 80% heat, so every later reading over the rating cuts instantly (hair-trigger).
3. Heat lives in memory only. A restart starts every phase at 0, which is unsafe right after an overload.

No manufacturer (Hager) publishes MCB cooling data, so the cooling rate must be derived conservatively from the trip curve already configured.

## What Changes

- Cooling becomes independent of the last heating rate: exponential decay toward 0 with one time constant per curve, derived deterministically from the curve points (conservative maximum, with a Typ C floor).
- Cooling applies at every multiple below the curve's first anchor; heating at or above it. The frozen band disappears. The rate falls to zero at the first anchor and is fastest at no load.
- Gaps (long executor gaps and stale/unavailable readings) cool heat as if the phase ran at the rating, instead of holding it.
- Heat per phase is persisted to a runtime JSON file under `data/` (atomic write, rate-limited) and restored on the first enabled balancer tick when the curve signature matches, with gap cooling applied for the elapsed time.
- The "holding" heat state now only occurs while relief is held at the safety percentage. Cooling comments and help text are updated; no new config keys, no new settings.
- The 50% cooled gate for increases is replaced: EV ramp-up, battery raises, shed restores and the return to 3-phase are allowed while the trigger calls for no relief on the load's phases and heat did not rise in that tick, in addition to the unchanged room gate. The trigger interface's `cooled()` becomes `increase_allowed()`.
- Unchanged: heat floor while relief is needed, room gate, step pacing, urgent rule, relief amount, safety percentages, presets and curve points.

Out of scope (separate future changes): multi-point (grid plus house) fuse protection, history logging of heat, battery-discharge peak shaving.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `fuse-overload-timing`: heat evolution (cooling model, time constant, no frozen band), gap and stale handling, restart persistence, and the increase gate replacing restore-after-cooling.
- `phase-load-balancing`: pluggable trigger exposes the increase gate; EV, battery and shed-restore requirements drop the 50% heat condition.

## Impact

- `executor/fuse_model.py` (cooling, time constant, gap handling, state export/restore) and `executor/load_balancer.py` (persistence wiring; `cooled()` call sites for EV, battery and shed restore become `increase_allowed()`, and the 3-phase return gains it).
- New runtime file under `data/` (gitignored, never committed); no database schema change.
- `config.default.yaml` comments and settings help text for cooling; `frontend/src/components/FuseHeatStatus.tsx` copy only if it describes cooling or holding.
- Tests in `tests/executor/test_fuse_model.py` and `tests/executor/test_load_balancer_fuse_heat.py` that assert symmetric cooling, the frozen band or gap holding.
