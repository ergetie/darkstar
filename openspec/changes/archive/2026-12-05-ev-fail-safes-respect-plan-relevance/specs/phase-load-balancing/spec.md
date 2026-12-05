## MODIFIED Requirements

### Requirement: Stale sensor fail-safe
If any per-phase grid current value a charger draws on is missing or older than `sensor_stale_after_s` (default 30 s), the balancer SHALL treat that charger by its state, as detailed in the scenarios below. Stale readings SHALL NOT cause a write to a charger that is not charging and has no plan, and balancing decisions SHALL never be made from stale data as if it were fresh. A charger's plan (`planner_target_a`) covers planned, keep-on, manual-charge and surplus targets.

#### Scenario: Phase sensor stops updating mid-charge
- **WHEN** the L1 sensor's last report is older than 30 s while the EV charges at 16 A
- **THEN** the balancer SHALL set the EV to 6 A
- **AND** if data is still stale 120 s later, charging SHALL be stopped

#### Scenario: Steady value still reported is not stale
- **WHEN** the L3 power reading has not changed for 45 s but its `last_reported` is 5 s old
- **THEN** L3 SHALL NOT be treated as stale and no fail-safe or notification SHALL occur

#### Scenario: Configured voltage entity goes stale
- **WHEN** L2 is in power-sensor mode with a configured voltage entity, the power reading is fresh, but the voltage entity's last report is older than `sensor_stale_after_s`
- **THEN** L2 SHALL be treated as stale by this fail-safe (same as a stale current/power reading)
- **AND** the balancer SHALL NOT substitute `load_balancing.nominal_voltage_v` in place of the stale voltage entity

#### Scenario: No voltage entity configured is not staleness
- **WHEN** L3 is in power-sensor mode with no voltage entity configured, and the power reading is fresh
- **THEN** L3 SHALL NOT be considered stale on account of having no voltage entity
- **AND** `load_balancing.nominal_voltage_v` SHALL be used for the conversion

#### Scenario: Stale reading message shows sensor age
- **WHEN** phase L2's last reading is 90 s old and exceeds the stale threshold
- **THEN** the message names L2 and shows an age of about 90 s

#### Scenario: Missing reading message
- **WHEN** a phase has no reading
- **THEN** the message names the phase as "no reading", not with an age

#### Scenario: Pause duration reported separately
- **WHEN** staleness has lasted past `resume_delay_s` and charging is paused
- **THEN** the message states the pause duration separately from the sensor age

#### Scenario: Stale-sensor status message
- **WHEN** the balancer reports the stale-sensor condition
- **THEN** the status message SHALL name each affected phase as "L1".."L3"
- **AND** it SHALL distinguish a missing reading ("no reading", no age) from a stale one (reporting the actual age of the reading, measured as described below)
- **AND** it SHALL report the time the balancer has been in the stale/paused state separately, labelled as a pause duration, never conflated with sensor age

#### Scenario: Reading age measured from report time
- **WHEN** a reading's age is measured
- **THEN** it SHALL be measured from its reading-freshness timestamp as defined by the `ha-reading-freshness` capability (`last_reported`, falling back to `last_updated`, then `last_changed`), i.e., from when HA last received a report, not from when the value last changed
- **AND** a sensor that keeps reporting an unchanged value SHALL NOT be considered stale

#### Scenario: Power sensor with voltage entity staleness
- **WHEN** a phase is in power-sensor mode with a configured voltage entity
- **THEN** "the per-phase grid current value" for staleness purposes SHALL be considered stale if either the power reading or the voltage reading is missing or older than `sensor_stale_after_s`, i.e., the fail-safe SHALL use the older of the two readings' timestamps
- **AND** a phase with no voltage entity configured is not affected by this rule (it always uses the nominal fallback voltage, which has no staleness of its own)

#### Scenario: Idle unplanned charger under stale readings stays idle
- **GIVEN** a charger with no setpoint and no plan (`current_setpoint_a` and `planner_target_a` both none), for example with the car unplugged
- **WHEN** a binding phase becomes stale
- **THEN** the balancer output for that charger SHALL be `idle` with no target
- **AND** no write SHALL be made to the charger, no `stale_fallback` state or pause clock SHALL be created, and no stale-sensor notification or intervention SHALL be raised for it

#### Scenario: Start wanted while readings are stale waits
- **GIVEN** a charger that is not charging and whose plan wants charging
- **WHEN** a binding phase is stale
- **THEN** the charger SHALL stay not-charging with the reason "waiting for fresh phase readings", and no start SHALL be written
- **AND** once the readings are fresh the charger SHALL start through the normal start path
- **AND** the engine SHALL NOT count it as commanded, so no EV charge-failure alert follows

#### Scenario: Plan ended while readings are stale stops charging
- **GIVEN** a charger charging at 10 A whose plan has ended (`planner_target_a` none)
- **WHEN** a binding phase is stale
- **THEN** the charger SHALL be stopped with the reason that the plan ended, not set to `min_current_a`

#### Scenario: Charging with a plan under stale readings is unchanged
- **GIVEN** a charger charging at 16 A with an active plan target
- **WHEN** a binding phase is stale
- **THEN** it SHALL be set to `min_current_a` at once and paused after `resume_delay_s` of continuous staleness

#### Scenario: Manual-charge and surplus targets count as a plan
- **GIVEN** a charger charging because of a manual charge or a surplus target
- **WHEN** a binding phase is stale
- **THEN** the charger SHALL be treated as charging with a plan (drop to `min_current_a`, pause after `resume_delay_s`)

#### Scenario: Battery and shed loads are unaffected
- **WHEN** phase readings are stale
- **THEN** battery grid-charging and shed-load handling SHALL behave exactly as before this change
