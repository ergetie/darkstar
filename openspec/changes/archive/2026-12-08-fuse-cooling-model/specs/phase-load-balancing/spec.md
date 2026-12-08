## MODIFIED Requirements

### Requirement: Prioritized shedding and reverse-order restore of on/off loads
A shed entry in `give_way_order` SHALL give way by switching its load off once every entry above it drawing on the overloaded phase(s) is exhausted, per the top-down processing defined in "EV charger is throttled first using per-phase feedback".

#### Scenario: EV at floor is not enough
- **WHEN** every entry above the water heater in `give_way_order` is exhausted and the trigger still calls for relief on L2
- **AND** the water heater (declared on L2) is heating
- **THEN** the balancer SHALL shed the water heater

#### Scenario: Restore order is reverse of give-way order
- **WHEN** two entries gave way (the higher-listed first, then the lower-listed) and headroom recovers durably
- **THEN** the lower-listed entry SHALL be restored before the higher-listed entry
- **AND** each restore SHALL wait for its own conditions (confirm window for a charger; for a shed load `resume_delay_s`, its `min_off_s`, room for its power through the shared room gate, and the increase conditions of `fuse-overload-timing` "Increases follow the relief trigger")

#### Scenario: Shed actuation by load type
- **WHEN** a shed entry gives way
- **THEN** shedding a water heater SHALL use its existing minimum-target actuation
- **AND** shedding a custom entity SHALL write its configured off value
- **AND** shedding a `type: binary` EV charger SHALL turn off its switch entity
- **AND** a `type: current` EV charger SHALL NOT appear as a shed entry, because it participates exclusively as a charger (throttle/pause) entry

#### Scenario: Reverse-order restore
- **WHEN** loads are restored after an overload
- **THEN** restore SHALL happen in exact reverse `give_way_order` (the last entry to give way is restored first), across chargers and shed loads alike
- **AND** a shed load SHALL be restored only when all of the following hold: `resume_delay_s` and its `min_off_s` have elapsed, the shared room gate has room for its power on each of its phases within the target margin, the trigger calls for no relief on any phase it draws on, and no such phase's heat rose in this tick (see `fuse-overload-timing` "Increases follow the relief trigger")
- **AND** a paused charger SHALL resume per the quick re-fit rules of "Pause below minimum current with anti-flap resume"

### Requirement: Reduction triggering is pluggable
A single stateful reduction trigger SHALL govern all overload reductions and expose whether increases and restores are allowed on a set of phases (no relief called and no heat rise in the same tick). The default SHALL be the time-based fuse model of `fuse-overload-timing`.

#### Scenario: Shared trigger contract
- **WHEN** the balancer evaluates this behavior
- **THEN** The decision that a phase needs relief (overload detection) SHALL be isolated behind a single trigger consumed by all reduction paths: EV throttle, floor degrade, 1-phase relief request, pause, battery cut, shed and the urgent bypass of the hold for unmeasured relief. It SHALL be evaluated once per phase per tick from the momentary reading, its freshness and the tick time, and SHALL return the amount of relief in amperes and whether it is urgent. No other code path SHALL compare readings with the fuse rating or apply an overload delay. The trigger MAY keep per-phase state and SHALL expose whether increases and restores are allowed on a set of phases: not when relief is called on any of them, when their heat rose in the tick, or when a reading is stale or unavailable. The default trigger is the time-based fuse model of `fuse-overload-timing`. Replacing it SHALL NOT change the ledger, the room gate, step pacing, the fresh-sample guard or the give-way ladder.

#### Scenario: Trigger swapped
- **WHEN** a different trigger is supplied
- **THEN** reductions, ledger, restore gates and write limits SHALL behave unchanged apart from when a reduction starts and when increases may resume

#### Scenario: Relief amount is relative to the target margin
- **WHEN** the default trigger calls for relief on a phase
- **THEN** the amount SHALL be the momentary reading minus `main_fuse_a` x `target_margin_percent`, so every reduction brings the phase down to the target margin; it is 0 when the trigger does not call for relief

#### Scenario: Stale phase gets no relief from the trigger
- **WHEN** a phase reading is stale or missing
- **THEN** the trigger SHALL NOT call for relief on it and SHALL NOT change its state; the stale-sensor fail-safes govern the entries on that phase

## ADDED Requirements

### Requirement: EV increases follow the relief trigger
EV increases, including a return from 1-phase to 3-phase, SHALL be allowed only when the trigger allows increases on the worst charger phases (see `fuse-overload-timing` "Increases follow the relief trigger") and the increase passes adaptive step pacing and the shared room gate. `ramp_up_window_s` remains only the averaging window and SHALL NOT delay an increase by itself. Reductions SHALL NOT be delayed.

#### Scenario: New house load does not cause a sawtooth
- **WHEN** a water heater starts on L3 and the balancer reduces the charger from 10 A to 8 A
- **AND** the 60 s average of L3 still leaves room because it contains samples from before the load started
- **THEN** the pending-increase ledger, the averaged current within the target margin and the same-tick relief and heat-rise conditions SHALL keep the setpoint from being raised while the phase is over the target margin or calls for relief

#### Scenario: Ramp resumes with heat still falling
- **WHEN** the previous step has settled or `max_step_interval_s` has passed, the averaged current plus pending increases plus the step stays within the target margin, no relief is called and heat did not rise this tick
- **THEN** the balancer SHALL raise the setpoint by at most `increase_step_a` per granted step, regardless of the heat level

#### Scenario: Heat rose this tick
- **WHEN** heat rose on a charger phase in this tick
- **THEN** the balancer SHALL NOT raise the setpoint

#### Scenario: Room gate alone is not enough
- **WHEN** no relief is called and heat did not rise but the shared room gate or step pacing does not allow the step
- **THEN** the balancer SHALL NOT raise the setpoint

#### Scenario: Reductions are never held
- **WHEN** the trigger calls for relief on a phase
- **THEN** the balancer SHALL reduce the setpoint in the same tick

### Requirement: Battery raises follow the relief trigger
Battery cap raises SHALL be allowed only when the trigger allows increases on the battery's phases (see `fuse-overload-timing` "Increases follow the relief trigger") and SHALL pass the shared room gate and step pacing, stay within plan and the averaged `target_margin_percent`, by at most `increase_step_a` per phase per step.

#### Scenario: Relief after the washing machine stops
- **WHEN** the battery was throttled, the averaged L1 current has dropped well below the target margin, no relief is called and heat did not rise this tick
- **THEN** the cap SHALL rise stepwise toward the plan and never exceed it

#### Scenario: Relief or heat rise blocks the raise
- **WHEN** the battery was throttled and the trigger calls for relief on a battery phase, or heat rose on one in this tick
- **THEN** the cap SHALL NOT rise, even when the room gate and step pacing would allow it

#### Scenario: Paused battery blocks restores above it
- **WHEN** the battery is paused and a shed load listed above it is shed
- **THEN** the shed load SHALL NOT be restored before the battery resumes

## REMOVED Requirements

### Requirement: Ramp-up hold-off after a setpoint reduction
**Reason**: The 50% fuse-heat cooled gate is replaced by the relief and heat-rise conditions.
**Migration**: Use "EV increases follow the relief trigger".

### Requirement: Battery charge ramps back after relief
**Reason**: The 50% fuse-heat cooled gate is replaced by the relief and heat-rise conditions.
**Migration**: Use "Battery raises follow the relief trigger".
