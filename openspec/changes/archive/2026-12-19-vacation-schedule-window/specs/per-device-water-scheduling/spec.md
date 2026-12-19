# Spec Delta

## ADDED Requirements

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
