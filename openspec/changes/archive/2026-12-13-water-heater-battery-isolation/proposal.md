## Why

The EV can never run on battery power: the planner limits EV energy to grid import plus PV and blocks battery discharge while a plugged charger charges, and the executor idles the inverter while an EV is scheduled or drawing power. Water heaters have neither. The planner may discharge the battery during a heating slot, and the executor lets the inverter self-consume into a running heater (found 2026-12-08, `docs/BACKLOG.md` "Block Battery Discharge While the Water Heater Heats"). The user's rule is that the battery never feeds a heater, as with the EV.

## What Changes

- Planner: in every slot where any water heater heats (normal or boost), battery discharge is zero. This reuses the existing per-heater `water_heat` and `water_boost` binaries, so no new binaries are added. Water plus EV energy in a slot is also limited to grid import plus PV, so the two rules stay consistent when both run in one slot.
- Executor: battery discharge is blocked (idle with the plan's `soc_target`) while any heater is planned to heat in the current slot or is detected drawing power through its configured power sensor. Detection and planned heating are independent triggers, as for the EV.
- EV isolation is unchanged; both isolations may be active at once and the tick reason names each.
- No new setting, no schema change, no new dependency.
- Out of scope: partial cover (discharge capped at house load minus device power) for EV and water; that stays with the backlog item "House Load on Battery While the EV Charges". The design keeps one isolation seam so it can extend both.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `per-device-water-scheduling`: adds planner discharge blocking and combined grid-only energy for water heating, and executor source isolation for planned and detected heating.

## Impact

- `planner/solver/kepler.py`: new constraints next to the EV block (~709-721).
- `executor/engine.py`: water trigger beside the EV isolation (~1960-2070); `executor/override.py`: new `SlotPlan` flag; `executor/controller.py`: isolation branch and reason text.
- `backend/loads/service.py`: a total water power accessor on the load disaggregator.
- Tests under `tests/planner/` and `tests/executor/`.
- Plans change: heating moves out of slots where the battery would have discharged, so some plans cost slightly more. This is the intended trade.
