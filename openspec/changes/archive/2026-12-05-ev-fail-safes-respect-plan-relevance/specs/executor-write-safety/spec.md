## ADDED Requirements

### Requirement: Writes to unavailable entities are skipped
When the target entity's state is `unavailable` or `unknown`, the dispatcher SHALL NOT call the Home Assistant service and SHALL return a non-success, non-skipped "entity unavailable" result carrying the raw state in `previous_value`. This SHALL apply to EV charger, inverter profile (including max grid export power and its limit switch), water heater and load-balancer/excess-PV custom entity writes, and writes SHALL resume as soon as the entity reports a valid state.


#### Scenario: Charger entity unavailable
- **GIVEN** the go-e charge-control entity reports `unavailable` and the plan wants charging stopped
- **WHEN** the executor tries to stop the charger
- **THEN** no HA service call SHALL be made and the result SHALL be a failure with an "entity unavailable" message

#### Scenario: EV write backoff applies
- **GIVEN** the previous EV write returned the unavailable-entity failure
- **WHEN** the next tick runs within the backoff window for the same desired state
- **THEN** no write attempt SHALL be made for that charger, and the backoff SHALL grow per the existing rule for consecutive failures

#### Scenario: One log record per outage window
- **WHEN** the same unavailable-entity failure repeats for a charger within the existing 5 minute deduplication window
- **THEN** only the first SHALL produce an `execution_log` record, and the suppressed count SHALL be stated in the next record

#### Scenario: Unreachable detection is preserved
- **WHEN** a charger switch write is skipped because the entity is unavailable
- **THEN** the result's `previous_value` SHALL still be the raw `unavailable`/`unknown` state so the charger is marked unreachable

#### Scenario: Inverter entity unavailable
- **GIVEN** the inverter work-mode entity reports `unavailable`
- **WHEN** a profile action targets it
- **THEN** no HA service call SHALL be made and the action result SHALL be a failure with an "entity unavailable" message, recorded in that tick's `execution_log` row

#### Scenario: Max export power entity unavailable
- **GIVEN** the inverter `grid_max_export_power` entity reports `unavailable` or `unknown`
- **WHEN** the executor tries to set the export power limit
- **THEN** no HA service call SHALL be made (including for `grid_max_export_power_switch`) and the result SHALL be a failure with the "entity unavailable" category; an unavailable limit switch alone SHALL skip only the switch write

#### Scenario: Balanced custom entity unavailable
- **GIVEN** a load-balancer or excess-PV custom entity reports `unavailable` or `unknown`
- **WHEN** the balancer wants it switched on or off (shed or restore)
- **THEN** no HA service call SHALL be made, the result SHALL be an "entity unavailable" failure, the balancer's shed state SHALL be unchanged, no written value SHALL be traced, and the value SHALL be sent again on the next tick once the entity is valid

#### Scenario: Unavailable skips do not raise failure-streak notifications
- **GIVEN** the inverter integration is unavailable for several consecutive ticks
- **WHEN** inverter actions are skipped as "entity unavailable" on each tick
- **THEN** those results SHALL NOT increment or reset the action-failure streak, and no "Darkstar Executor Error" notification SHALL be sent for them

#### Scenario: Writes resume when the entity returns
- **GIVEN** an entity that was unavailable and skipped
- **WHEN** it reports a valid state that differs from the target
- **THEN** the next write SHALL be attempted normally and, for EV chargers, a successful write SHALL reset the backoff
