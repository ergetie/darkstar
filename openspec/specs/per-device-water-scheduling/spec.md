## Purpose

The Kepler solver SHALL support per-device water heater scheduling, creating independent MILP decision variables and constraints for each enabled water heater. This enables multi-heater households to schedule heating independently while sharing the grid import budget.

## Requirements

### Requirement: Per-device MILP decision variables for water heaters
The Kepler solver SHALL create separate decision variables for each enabled water heater: a binary `water_heat[d][t]` (heating on/off) indexed by device `d` and time slot `t`, plus the heater's flow-graph arc variables where its rules need them (block starts are the flow on off-to-on arcs). Only enabled heaters with `power_kw > 0` SHALL get variables.

#### Scenario: Two enabled heaters get independent variables
- **WHEN** two enabled water heaters are configured with power_kw > 0
- **THEN** the solver SHALL create independent binary heating variables for each heater
- **AND** each heater MAY heat in different time slots

#### Scenario: Disabled heater gets no variables
- **WHEN** a water heater has `enabled: false`
- **THEN** the solver SHALL NOT create decision variables for that heater
- **AND** no energy demand from that heater SHALL appear in the energy balance

#### Scenario: Single heater behaves identically to current system
- **WHEN** only one enabled water heater is configured
- **THEN** the solver output SHALL be equivalent to the current single-heater model

### Requirement: Per-device daily minimum energy constraint
The solver SHALL enforce a per-device daily minimum energy constraint for each heater: `sum(water_heat[d][t] * power_kw * h for t in day_slots) >= min_kwh_per_day - heated_today_kwh - violation[d]`. The violation variable is penalized by the global `water_reliability_penalty_sek`. `heated_today_kwh` SHALL be credited only to the first already-started quota bucket.

#### Scenario: Two heaters with different daily requirements
- **WHEN** heater A has `min_kwh_per_day: 6.0` and heater B has `min_kwh_per_day: 4.0`
- **THEN** the solver SHALL enforce 6.0 kWh minimum for heater A and 4.0 kWh minimum for heater B independently

#### Scenario: Heater with today's progress deducted
- **WHEN** heater A has `min_kwh_per_day: 6.0` and has already heated 3.0 kWh today
- **THEN** the solver SHALL require at least 3.0 kWh more for heater A

#### Scenario: Smart deferral applies per-device
- **WHEN** `defer_up_to_hours: 6` is configured globally
- **THEN** each heater's daily minimum constraint SHALL extend into the early morning hours of the next day independently

#### Scenario: Shifted quota boundary
- **WHEN** deferral is 6 hours and planning occurs at 02:00 local time
- **THEN** the active quota bucket SHALL run from 06:00 the previous day to 06:00 that day
- **AND** measured progress and planned slots SHALL use that same bucket

#### Scenario: Fractional boundary and DST
- **WHEN** a supported fractional deferral boundary or daylight-saving transition occurs inside the measured window
- **THEN** energy SHALL be apportioned by the actual boundary and elapsed time without omission or double credit
- **AND** all later buckets SHALL keep their independent daily minimum

#### Scenario: Shared local-time quota buckets
- **WHEN** the solver groups slots into daily quota buckets and measured progress is attributed
- **THEN** a shared local-time bucket definition SHALL govern solver grouping and measured progress: with deferral h, bucket D covers `[D at h:00, D+1 at h:00)`
- **AND** each energy interval SHALL belong to exactly one bucket
- **AND** timezone/DST transitions SHALL use actual elapsed durations

#### Scenario: Daily minimums are soft minimums
- **WHEN** a heater has reached its daily minimum energy
- **THEN** the minimum SHALL NOT act as an upper limit on heating

### Requirement: Per-device block duration constraint
The solver SHALL penalize per-device heating blocks longer than `max_block_hours` at `water_block_penalty_sek` per slot beyond the cap. When spacing is at least the cap in slots, an over-cap state in the heater's flow graph SHALL price the overshoot; otherwise the solver SHALL use sliding-window rows `sum(water_heat[d][t:t+window]) <= max_block_slots + overshoot[d]` for that heater.

#### Scenario: Two heaters with different block patterns
- **WHEN** heater A is scheduled for a 2-hour block and heater B needs a 1.5-hour block
- **THEN** the solver SHALL allow each heater's blocks up to the max block duration independently

#### Scenario: Block longer than the cap
- **WHEN** a heater's block exceeds the cap by n slots and spacing >= cap
- **THEN** the objective SHALL include `n * water_block_penalty_sek` for that block

### Requirement: Per-device spacing constraint
The solver SHALL enforce a per-device minimum spacing between block starts: an off-to-on transition is allowed only after at least `spacing_slots = max(1, int(min_spacing_hours / avg_slot_hours))` off slots, or when the heater has not heated since the plan start. Spacing 0 disables the rule.

#### Scenario: Two heaters with different spacing requirements
- **WHEN** heater A has `water_min_spacing_hours: 4` and heater B has `water_min_spacing_hours: 6`
- **THEN** heater A's block starts SHALL be at least 4 hours apart
- **AND** heater B's block starts SHALL be at least 6 hours apart

#### Scenario: Heaters can start blocks at the same time
- **WHEN** heater A and heater B both have cheap slots available at 03:00
- **THEN** the solver MAY schedule both heaters to start heating at 03:00
- **AND** this does NOT violate either heater's spacing constraint (spacing is per-device, not cross-device)

### Requirement: Per-device mid-block locking
The solver SHALL support per-device mid-block locking: `water_heat[d][t] == 1` for specific slot indices per heater. The pipeline SHALL detect which heaters are currently in an active heating block and lock only those heaters' slots.

#### Scenario: One heater mid-block, another idle
- **WHEN** heater A is currently in a heating block (detected via power sensor)
- **AND** heater B is idle
- **THEN** the solver SHALL force heater A's current and remaining block slots ON
- **AND** heater B SHALL have no forced-ON slots

### Requirement: Per-device block start penalty
The solver objective SHALL include a per-device block start penalty of `water_block_start_penalty_sek` for every block start of every heater, carried by the off-to-on arcs of the heater's flow graph.

#### Scenario: Penalty discourages frequent starts per heater
- **WHEN** `block_start_penalty_sek: 3.0` and two heaters are configured
- **THEN** each block start for either heater incurs a 3.0 SEK penalty in the objective
- **AND** the solver prefers consolidated heating blocks for each heater

### Requirement: Shared grid import budget for water heaters
All water heaters SHALL share the grid import budget. The energy balance constraint SHALL sum all heaters' energy: `load + sum(water_heat[d][t] * power_kw[d] * h for d) + ev_energy + charge == pv + discharge + grid_import`. The existing `max_import_power_kw` constraint naturally limits combined consumption.

#### Scenario: Two heaters cannot exceed grid fuse
- **WHEN** heater A consumes 3 kW and heater B consumes 3 kW (total 6 kW)
- **AND** `max_import_power_kw` is 16 kW and house load is 12 kW
- **THEN** the solver SHALL NOT schedule both heaters simultaneously (12 + 6 = 18 > 16)
- **AND** the solver SHALL stagger heating to respect the 16 kW import limit

### Requirement: Per-device schedule output for water heaters
The schedule output SHALL include a per-device `water_heaters` dict in each slot, mapping heater ID to `{heating_kw: float}`. The aggregate `water_heating_kw` field SHALL remain as the sum of all heaters for backward compatibility.

#### Scenario: Schedule includes per-device breakdown
- **WHEN** the solver plans heater A at 3 kW and heater B at 3 kW in a slot
- **THEN** the schedule slot SHALL contain `water_heaters: {"main_tank": {"heating_kw": 3.0}, "upstairs_tank": {"heating_kw": 3.0}}`
- **AND** `water_heating_kw` SHALL be `6.0`

#### Scenario: Schedule with no water heating
- **WHEN** no heaters are scheduled in a slot
- **THEN** `water_heaters` SHALL be an empty dict or contain entries with `heating_kw: 0.0`
- **AND** `water_heating_kw` SHALL be `0.0`

### Requirement: Per-device executor control loop for water heaters
The executor SHALL iterate over all enabled heaters with a `target_entity` configured. For each heater, the executor SHALL independently decide whether to set the target temperature to `temp_normal` (heating) or `temp_off` (idle) based on that heater's entry in the schedule's `water_heaters` dict.

#### Scenario: Two heaters controlled independently
- **WHEN** the schedule has heater A at 3 kW and heater B at 0 kW in the current slot
- **THEN** the executor SHALL set heater A's target entity to `temp_normal`
- **AND** the executor SHALL set heater B's target entity to `temp_off`

#### Scenario: Heater not in schedule uses idle temperature
- **WHEN** a heater has a target_entity but no entry in the current slot's `water_heaters` dict
- **THEN** the executor SHALL set that heater to `temp_off`

#### Scenario: Heater without target_entity is skipped
- **WHEN** an enabled heater has `target_entity: ""` or the field is absent
- **THEN** the executor SHALL skip temperature control for that heater (planning-only mode)

### Requirement: Per-device WaterHeaterInput dataclass
The adapter SHALL create a `WaterHeaterInput` dataclass for each enabled water heater and pass a list to the Kepler solver. The dataclass SHALL contain per-device fields: `id`, `power_kw`, `min_kwh_per_day`, `max_hours_between_heating`, `min_spacing_hours`, `force_on_slots`, `heated_today_kwh`.

#### Scenario: Adapter builds per-device config from array
- **WHEN** two enabled water heaters are configured in `water_heaters[]`
- **THEN** the adapter SHALL create two `WaterHeaterInput` objects with each heater's individual settings
- **AND** the adapter SHALL NOT aggregate power or daily minimums across heaters

#### Scenario: Disabled heaters excluded
- **WHEN** a water heater has `enabled: false`
- **THEN** the adapter SHALL NOT include that heater in the `WaterHeaterInput` list

### Requirement: Per-device gap-comfort penalty with deadband
The Kepler solver SHALL bound the time between water-heating blocks per device using a soft, linear discomfort penalty with a deadband at the configured maximum gap. For every off slot, the cost SHALL be `water_gap_penalty_sek * max(0, hours since last heat including that slot - max_hours_between_heating)`, i.e. cumulative over a long off run. The cost SHALL be carried by the off-state arcs of the heater's flow graph, using each slot's actual duration.

#### Scenario: Gaps within the ceiling are free
- **GIVEN** a heater with `max_hours_between_heating = 8` and a schedule where the longest gap between heating is 6 hours
- **WHEN** the solver optimizes
- **THEN** no gap penalty is incurred and the gap penalty contributes 0 to the objective

#### Scenario: Gaps beyond the ceiling are penalized and broken up
- **GIVEN** a heater with `max_hours_between_heating = 8`, `water_gap_penalty_sek > 0`, prices cheap overnight and expensive by day
- **WHEN** the solver would otherwise bunch all heating overnight and leave a >8 h daytime gap
- **THEN** the solver SHALL insert a top-up heating block so no gap exceeds ~8 hours, unless the price saving outweighs the accrued gap penalty

#### Scenario: Gap penalty disabled in bulk mode and vacation
- **GIVEN** `enable_top_ups: false` (bulk mode) or vacation mode active, which disable gap comfort globally
- **WHEN** the solver optimizes
- **THEN** no gap cost SHALL be added

#### Scenario: Counter starts at zero at the horizon start
- **GIVEN** any planning horizon
- **WHEN** the solver builds the gap model
- **THEN** the gap counter SHALL start from 0 (plus the first slot's duration, less any heating in that slot)

#### Scenario: Different heater gaps are honored
- **WHEN** heater A has maximum gap 28 hours and heater B has maximum gap 8 hours
- **THEN** each SHALL use its own deadband rather than a shared default of 8 hours
- **AND** their gap penalties SHALL activate independently

#### Scenario: Gap penalty recurrence and objective term
- **WHEN** the water-heating gap penalty is active for heater `d`
- **THEN** the hours since last heat SHALL accumulate by each slot's duration and reset on every heated slot
- **AND** the objective SHALL include, per off slot, `water_gap_penalty_sek * max(0, accumulated hours - heater.max_hours_between_heating)`
- **AND** no sliding-window gap constraints SHALL be used

#### Scenario: Gap penalty activation conditions
- **WHEN** a heater's `max_hours_between_heating` is not above 0, top-ups are disabled, vacation mode is active, or `water_gap_penalty_sek` is not above 0
- **THEN** no gap cost SHALL be added
- **AND** the penalty SHALL be active for a heater only when its `max_hours_between_heating > 0`, top-ups are enabled, vacation mode is inactive, AND `water_gap_penalty_sek > 0`

### Requirement: comfort_level scales the gap penalty weight, not the ceiling
The water-heating gap penalty weight `water_gap_penalty_sek` SHALL be derived solely from `comfort_level` via `COMFORT_MAP`, and SHALL increase monotonically from level 1 to level 5. `comfort_level` SHALL NOT modify `max_hours_between_heating` / `water_heating_max_gap_hours`; the gap ceiling SHALL remain exactly the operator-configured value regardless of comfort level.

#### Scenario: Higher comfort level defends the ceiling harder
- **GIVEN** two identical inputs differing only by `comfort_level` (3 vs 5) and `max_hours_between_heating = 8`
- **WHEN** the solver optimizes each
- **THEN** the level-5 plan SHALL incur no smaller a gap penalty per hour of overshoot than the level-3 plan (a larger `water_gap_penalty_sek`), so it tolerates over-ceiling gaps less readily

#### Scenario: Comfort level does not change the ceiling
- **GIVEN** `max_hours_between_heating = 8` at any `comfort_level`
- **WHEN** the solver derives the deadband
- **THEN** the deadband SHALL equal 8 hours for every comfort level

### Requirement: Water comfort control surface is truthful
The configuration and settings UI SHALL expose only water-comfort controls that the solver actually reads: `comfort_level`, per-heater `max_hours_between_heating`, `min_kwh_per_day`, `water_min_spacing_hours`, and `power_kw`.

#### Scenario: Dead penalty keys absent from defaults and UI
- **WHEN** inspecting `config.default.yaml` and the settings UI field definitions
- **THEN** none of the four removed `water_heating.*` penalty keys SHALL be present

#### Scenario: Existing config with dead keys still loads
- **GIVEN** a user `config.yaml` that still contains the removed keys
- **WHEN** the app loads the config
- **THEN** the app SHALL load successfully and ignore the extra keys (no error, no behavior change)

#### Scenario: Unread global water penalty keys are not exposed
- **WHEN** `config.default.yaml` or the settings UI is inspected
- **THEN** the global `water_heating.reliability_penalty_sek`, `water_heating.block_start_penalty_sek`, `water_heating.spacing_penalty_sek`, and `water_heating.block_penalty_sek` keys SHALL NOT appear, because the solver derives those weights from `comfort_level` and never reads the keys

### Requirement: Water settings validate effective scheduling inputs
Configuration load and settings save SHALL reject non-finite deferral and values outside 0–23 hours inclusive with a field-specific actionable error. Settings SHALL expose the same bounds and explain the local-time quota boundary. The system SHALL NOT silently clamp or reinterpret invalid existing values. Per-heater maximum-gap settings SHALL support values above 24 hours, including 28, consistently with solver inputs.

#### Scenario: Existing out-of-range deferral
- **WHEN** a configuration sets `water_heating.defer_up_to_hours` to 30
- **THEN** validation SHALL name that field, state the supported 0–23 range and require explicit correction
- **AND** the value SHALL NOT be interpreted as a one-day shift or silently clamped

#### Scenario: Settings update remains atomic
- **WHEN** an operator attempts to save an invalid deferral or idle cutoff
- **THEN** the save SHALL fail with a field-specific error and leave the last valid configuration intact

#### Scenario: Supported bounds and long gaps
- **WHEN** deferral is 0 or 23, a heater's maximum gap is 28 hours and its idle cutoff is 0.10 kW
- **THEN** backend validation and settings UI SHALL accept those values and pass their effective values through to the responsible processing paths
- **AND** changing comfort level SHALL NOT alter the 28-hour deadband

#### Scenario: Existing cutoff omitted
- **WHEN** a valid older configuration omits the idle cutoff
- **THEN** the cutoff SHALL default to 0 and preserve previous sample inclusion
- **AND** the settings help SHALL explain when an operator can configure a cutoff such as 0.10 kW for a roughly 0.06 kW idle draw

#### Scenario: Idle power threshold setting
- **WHEN** a per-heater `idle_power_threshold_kw` is configured
- **THEN** it SHALL be configurable with explicit units and non-negative finite validation, default 0
- **AND** the settings SHALL include guidance explaining active-energy filtering

### Requirement: Water scheduling rules are modelled as an exact flow formulation
The solver SHALL model start, spacing, gap and block-overshoot rules per heater as a state-expanded arc-flow graph with unit flow per slot, where `water_heat[d][t]` is binary and equals the flow into on-states. The penalty paid by any heat pattern under this formulation SHALL equal the penalty defined by the gap, start, overshoot and symmetry rules. Other water rules SHALL continue to act on `water_heat[d][t]`.

#### Scenario: Fixed heat pattern pays the same penalty
- **GIVEN** a fixed heat pattern for a heater
- **WHEN** the penalty is evaluated in the flow formulation and in the previous start/spacing/discomfort/overshoot formulation
- **THEN** both SHALL be equal for spacing >= block cap, spacing < cap, spacing 0, gap rule on and off, bulk mode, a shortened first slot, `heated_today > 0`, force_on slots and boost

#### Scenario: Bulk mode reduces to start penalty only
- **GIVEN** `enable_top_ups: false` (spacing 0, gap rule off, no block penalty)
- **WHEN** the solver builds the water model
- **THEN** the graph SHALL only account for block starts and the plan SHALL equal the previous model's plan

#### Scenario: Initial state unchanged
- **WHEN** the horizon starts
- **THEN** the gap counter SHALL start at 0, spacing SHALL be truncated at slot 0, and `heated_today` SHALL NOT feed gap or spacing

#### Scenario: Time-limit detection and result extraction unchanged
- **WHEN** the solver finishes with the flow formulation
- **THEN** per-heater results and `time_limit_hit` SHALL be extracted as before

### Requirement: In-progress slot credits only its remaining time toward the daily minimum
The solver SHALL count the in-progress slot 0 toward the per-device daily minimum for the time it is planned over (its remaining time), so planned heating credits no more energy than it delivers.

#### Scenario: Partial slot 0 credits only its remaining time
- **GIVEN** the in-progress slot 0 has 3 minutes left, a 3 kW heater, an unmet daily minimum, and a cheap night window that can cover the minimum
- **WHEN** the solver plans the water heater
- **THEN** heating in slot 0 SHALL count 0.15 kWh toward the minimum, not a full-slot 0.75 kWh
- **AND** no heating SHALL be planned in any slot priced above the cheap night window

#### Scenario: Boundary plan unchanged
- **GIVEN** no remaining time is set for slot 0 (plan starts on a slot boundary)
- **WHEN** the solver plans the water heater
- **THEN** slot 0 SHALL count its full slot length toward the daily minimum

### Requirement: Water heating blocks battery discharge in the plan
The solver SHALL set battery discharge to zero in every slot where any water heater has `water_heat` or `water_boost` equal to 1. The constraint SHALL reuse the existing per-heater binaries and SHALL NOT add binary variables. It SHALL apply whether or not an EV charger is configured.

#### Scenario: Heating slot has no discharge
- **WHEN** a heater is planned to heat in slot t and discharging would otherwise be cheaper
- **THEN** planned battery discharge in slot t SHALL be zero

#### Scenario: Boost slot has no discharge
- **WHEN** a heater boosts on excess PV in slot t
- **THEN** planned battery discharge in slot t SHALL be zero

#### Scenario: No heating allows normal discharge
- **WHEN** no heater heats in slot t
- **THEN** discharge in slot t SHALL be bounded only by its normal limits

### Requirement: Water and EV energy share the grid-and-PV source limit
In every slot, the sum of water heating energy (normal and boost) and planned EV charging energy SHALL NOT exceed grid import plus PV in that slot. Existing per-charger EV limits SHALL remain.

#### Scenario: Water and EV heat in the same slot
- **WHEN** a heater and an EV charger both run in slot t
- **THEN** water energy plus EV energy in slot t SHALL NOT exceed grid import plus PV in slot t

#### Scenario: Water heats while an assumed-plugged EV charges
- **WHEN** a heater heats and an assumed-plugged charger is planned in slot t
- **THEN** the combined limit SHALL hold and discharge SHALL be zero in slot t

### Requirement: Executor blocks battery discharge for planned water heating
When the current slot plans any heater above 0.1 kW (normal or boost), the executor SHALL block battery discharge in the same way as EV source isolation: idle mode, the plan's `soc_target`, PV charging still possible, and a planned grid charge still honored. The block SHALL apply even when the slot already has zero planned discharge.

#### Scenario: Planned heating in a PV-charge slot
- **WHEN** the slot plans heating and PV battery charge, with zero planned discharge
- **THEN** the executor SHALL use idle mode, not self-consumption

#### Scenario: Planned heating with the battery at its floor
- **WHEN** the slot plans heating and live SoC is at or below `soc_target`
- **THEN** the executor SHALL stay idle and SHALL NOT write a lower `soc_target`

### Requirement: Executor blocks battery discharge for detected water heating
The executor SHALL block battery discharge when the summed power of the enabled heaters, read from their configured power sensors, is above 0.1 kW, even when no heating is planned. Readings below a heater's idle power threshold count as zero. When a heater sensor reading is unavailable, that heater SHALL count as not heating, and planned heating SHALL still block.

#### Scenario: Unplanned heating detected
- **WHEN** no heating is planned and a heater draws 2 kW
- **THEN** battery discharge SHALL be blocked until the draw falls to 0.1 kW or less

#### Scenario: Power sensor unavailable
- **WHEN** a heater's power sensor is unavailable and no heating is planned
- **THEN** that heater SHALL NOT trigger the block
- **AND** discharge SHALL NOT be blocked solely because of the missing reading

### Requirement: Water and EV isolation compose
When both EV and water isolation conditions hold, the executor SHALL block discharge once, SHALL name both causes in the tick reason, and SHALL NOT let either cause clear the other. Only discharge SHALL change; all other plan fields SHALL reach the controller.

#### Scenario: EV charging and water heating together
- **WHEN** an EV charges and a heater heats in the same tick
- **THEN** discharge SHALL be blocked and the tick reason SHALL name EV and water

#### Scenario: EV stops while water continues
- **WHEN** EV charging ends and the heater still heats
- **THEN** discharge SHALL remain blocked with a water-only reason

### Requirement: Vacation blocks water heating per slot and preheats before the return
While vacation is active, water heating SHALL be blocked in the slots the vacation resolver blocks: every slot for a Home Assistant toggle, otherwise slots from the window start until 12 hours before its end. A quota day containing a blocked slot SHALL have no daily minimum. When the end is inside the horizon, each heater SHALL be softly required to heat at least its daily minimum in the 12 hours before the end.

#### Scenario: Preheat before the return
- **GIVEN** a window ending at 18:00 tomorrow inside the horizon
- **WHEN** the solver optimizes
- **THEN** no heating is planned before 06:00 tomorrow and the daily minimum is heated between 06:00 and 18:00

#### Scenario: Departure day has no forced heating
- **GIVEN** a window starting this evening
- **WHEN** the solver optimizes
- **THEN** the daily minimum is not forced into the hours before departure

#### Scenario: Return within 12 hours
- **GIVEN** a window ending in 5 hours
- **WHEN** the solver optimizes
- **THEN** the heating eligible for the ready-by requirement starts at now

#### Scenario: End beyond the horizon
- **GIVEN** a window ending after the last planned slot
- **WHEN** the solver optimizes
- **THEN** all slots are blocked and no ready-by requirement is added

#### Scenario: HA toggle blocks the whole horizon
- **GIVEN** the vacation entity is on
- **WHEN** the planner runs
- **THEN** no water heating is planned in any slot, except an anti-legionella cycle when due

#### Scenario: Anti-legionella only when the whole horizon is blocked
- **GIVEN** a window ends inside the horizon and the anti-legionella interval has elapsed
- **WHEN** the planner runs
- **THEN** no anti-legionella cycle is scheduled in that run

#### Scenario: Running heater at window start
- **GIVEN** a heater is mid-block when the window starts
- **WHEN** the planner runs
- **THEN** the first slot is blocked and the plan stays feasible
