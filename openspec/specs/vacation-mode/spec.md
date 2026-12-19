# vacation-mode Specification

## Purpose

Vacation mode pauses normal water heating for a scheduled window or while a Home Assistant entity is on, resolves its state in one place, expires by itself, and works the same from the UI and from Home Assistant.

## Requirements

### Requirement: Effective vacation state is resolved in one place
The system SHALL decide whether vacation is active from one resolver used by the planner, API, dashboard, health checks and executor notifications. Vacation is active when the Home Assistant vacation entity is on, or the config window contains now, or `enabled` is true with no end. The resolver SHALL report the source (`ha` or `ui`), the window and whether a window is scheduled.

#### Scenario: Window contains now
- **GIVEN** `enabled: true`, `start` in the past and `end` in the future
- **WHEN** the state is resolved
- **THEN** vacation is active with source `ui` and the window is reported

#### Scenario: Future window is scheduled, not active
- **GIVEN** `enabled: true` and `start` in the future
- **WHEN** the state is resolved
- **THEN** vacation is not active and is reported as scheduled

#### Scenario: Window start and end edges
- **GIVEN** a window `[start, end)`
- **WHEN** now equals `start`
- **THEN** the window is active, and when now equals `end` it is not

#### Scenario: Legacy enabled without end
- **GIVEN** `enabled: true` with empty `start` and `end`
- **WHEN** the state is resolved
- **THEN** vacation is active until it is turned off

#### Scenario: HA entity on
- **GIVEN** the vacation entity is on and no window is configured
- **WHEN** the state is resolved
- **THEN** vacation is active with source `ha` and no end

### Requirement: Window times are local to the configured timezone
`water_heating.vacation_mode.start` and `end` SHALL be local datetimes (`YYYY-MM-DDTHH:MM`) in the configured timezone, empty meaning unset. Config validation SHALL reject an unparseable value, and an `end` not after `start`. Window handling SHALL be correct across DST changes.

#### Scenario: End one minute before local midnight
- **GIVEN** `end` is `2026-12-24T23:59` in `Europe/Stockholm`
- **WHEN** now is `2026-12-24T22:58:30Z`
- **THEN** the window is still active and ends one minute later local time

#### Scenario: Invalid window rejected on save
- **WHEN** the config is saved with `end` earlier than `start`
- **THEN** the save fails with an error naming `water_heating.vacation_mode.end`

### Requirement: Home Assistant entity controls the plan
The planner SHALL receive the state of the entity in `input_sensors.vacation_mode`. While it is on, water heating SHALL be blocked for the whole planning horizon. When the entity changes between on and off, the system SHALL request an immediate replan.

#### Scenario: HA toggle changes the plan
- **GIVEN** a configured vacation entity that is off
- **WHEN** the user switches it on in Home Assistant and a replan runs
- **THEN** no water heating is planned and the dashboard shows vacation active from Home Assistant

#### Scenario: HA toggle triggers a replan
- **WHEN** the vacation entity changes from off to on
- **THEN** a replan is requested without waiting for the next scheduled run

### Requirement: Expired windows are cleared
At the start of each plan run an expired window SHALL be cleared (`enabled` false, `start` and `end` empty) and a `vacation_updated` event emitted. An expired window SHALL never count as active, even if clearing fails.

#### Scenario: Window ends
- **GIVEN** `end` is in the past and `enabled` is true
- **WHEN** the next plan run starts
- **THEN** the config shows vacation disabled and water heating is planned normally

### Requirement: Vacation status API
`GET /api/water/vacation` SHALL return `active`, `scheduled`, `source`, `start`, `end`, the entity id, its state and whether Darkstar can switch it off. `POST` SHALL schedule a window (`end` required, after `start` and now, at most 365 days) and `DELETE` SHALL cancel it. Both SHALL request a replan.

#### Scenario: Cancel an HA-sourced vacation
- **GIVEN** the vacation entity is an `input_boolean` that is on
- **WHEN** the client calls `DELETE /api/water/vacation`
- **THEN** the backend turns the entity off and the window is cleared

#### Scenario: Entity cannot be switched off
- **GIVEN** the vacation entity is a `binary_sensor` that is on
- **WHEN** the client calls `DELETE /api/water/vacation`
- **THEN** the response is 409 naming the entity and nothing is changed in Home Assistant

#### Scenario: Past end rejected
- **WHEN** `POST` is called with an `end` in the past
- **THEN** the response is 400 and the config is unchanged

### Requirement: Vacation start and end notifications
When the effective vacation state changes between ticks, the executor SHALL send "Vacation mode started (until <end>)" or "Vacation mode ended" if `executor.notifications.on_vacation_change` is true (default true). The first tick after startup SHALL NOT notify.

#### Scenario: Window starts
- **WHEN** a scheduled window becomes active
- **THEN** one start notification is sent

### Requirement: Health checks cover vacation setup
The health check SHALL warn when the configured vacation entity is not an `input_boolean` or `switch` (Darkstar cannot switch it off), and when the config window is unparseable or its end is not after its start.

#### Scenario: Read-only vacation entity
- **GIVEN** `input_sensors.vacation_mode` is a `binary_sensor`
- **WHEN** health runs
- **THEN** a warning says Darkstar cannot turn it off
