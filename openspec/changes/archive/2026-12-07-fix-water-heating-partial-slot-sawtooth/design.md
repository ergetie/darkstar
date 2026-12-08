# Design

## Context

See proposal.md. Verified in code (commit 1270b78b):

- Executor writes the high setpoint whenever a slot has planned water kW, so any planned slot-0 energy becomes a real pulse.
- Slot 0 is planned over the time left: `slot_hours[0] = min(slot_hours[0], max(MIN_FIRST_SLOT_H, first_slot_remaining_h))` (`planner/solver/kepler.py:288-291`). Energy balance, cost and reported kW use it (result: 3.0 kW over 0.05 h = 0.15 kWh).
- The daily-minimum buckets are built from the calendar start/end of each slot (`kepler.py:1055-1073`: `cursor = slots[t].start_time`, `hours = segment_end - cursor`), and constraint 1 sums `water_heat[d][t] * power_kw * hours` (`kepler.py:1090-1096`). Slot 0 is therefore credited a full 0.25 h (0.75 kWh at 3 kW), not its remaining time.
- Reliability penalty is per kWh missing (`water_min_kwh_violation` summed x `water_reliability_penalty_sek`, `kepler.py:1157-1165`), 15 SEK/kWh at comfort 3. The block cap is soft (`water_block_penalty_sek` per overshoot slot, 2 SEK at comfort 3).

## Root cause (measured)

Read-only repro (scripts in `~/.cache/darkstar-repro/`): 3 kW, 8 kWh/day, 4 h spacing, comfort-3 penalties, cap 2.13 h (8 slots), defer 4 h, heated_today 1.28, 3 min left in slot 0, 48 h horizon, 15-min slots, evening 5.0 SEK, night 22:30-01:15 at 2.5 SEK.

- Current code plans slot 0 alone (17:15, a 3-minute stub at 5.0 SEK) plus an 8-slot night block 22:30-00:15. The LP row for the first bucket has coefficient 0.75 on `water_heat[0]`; the night block gives 6.0 kWh, slot 0 is credited 0.75 kWh, total 6.75 >= 6.72 needed (8 - 1.28).
- Cost of that phantom credit: the alternative of a 9th night slot costs overshoot 2 SEK + 0.75 kWh x 3.5 = about 4.6 SEK, and the stub costs start penalty 3 SEK + 0.15 kWh x 5 = 3.75 SEK for the same credited 0.75 kWh. The stub wins because it buys 0.75 kWh of constraint credit for 0.15 kWh of real energy. Delivered energy is only 0.15 kWh, so after the pulse `heated_today` barely rises, the shortfall persists, and the next replan repeats it.
- The block cap is only a contributor, not the driver: with the cap raised to 8 h or 3 h the stub disappears only because the night block alone then covers the minimum; with the credit fixed (below) it disappears at the real 2.13 h cap too. The cap is soft, so it never made the minimum structurally unreachable.
- Slot 0 heating is also unwanted at 0 heated_today (4 stub slots 17:15-18:00 in the repro), same mechanism.

## Goals / Non-Goals

**Goals:** the daily-minimum credit of slot 0 equals the energy the solver actually plans in it; a stub in the partial slot can no longer be bought by phantom credit.

**Non-Goals:** no min-run rule, no cap floor, no config/executor change, no plan-stability memory between replans.

## Decisions

1. **Bucket segmentation starts slot 0 at `end - slot_hours[0]`** when `first_slot_remaining_h` is set: in the loop at `kepler.py:1057-1073`, for t = 0 set `cursor = max(cursor, end - timedelta(hours=slot_hours[0]))`. The elapsed part of the slot is already covered by `heated_today_kwh`, so no double count; a bucket boundary inside slot 0 is still handled by `water_quota_window`. Alternative: scale `hours` of slot 0 after the fact — rejected, it breaks boundary apportionment.
2. **Prototyped in a scratch copy** (not in repo): with decision 1 alone, hist 1.28 / 3 min left plans no heating before the night block and none at peak price (heating 22:30-00:30); hist 0 plans 22:30-01:00 only; slot 0 at a cheap 2.0 SEK is not used either (stub costs a start penalty for 0.15 kWh).
3. **Minimum heating run dropped from this change.** Prototyped (linear rows `water_heat[t+j] >= water_heat[t] - prev`): with decision 1 it changes nothing in any tested scenario, including comfort 5 with a near-free slot 0, so it has no demonstrated driver. A 3-minute stub can still be chosen only at extreme penalty settings; track as a separate optional guard.
4. **Block-cap floor dropped.** The cap is soft and not the cause; a static spacing rule would also not trigger for the prod config (4 h spacing still fits 4 blocks). A legitimate evening top-up can still be chosen when the cap overshoot costs more than a peak-price block (e.g. hist 0, need 8 kWh vs 6 kWh cap); that is the configured comfort trade-off, whole blocks, not a sawtooth. Separate item.

## Risks / Trade-offs

- Partial slot 0 now contributes less credit, so a plan made late in a slot may show a larger `water_min_kwh_violation` earlier in a bucket and plan more energy in later slots → intended; keeps shortfall visible in the plan.
- Bucket boundary inside slot 0 → covered by existing segmentation; add a test.
