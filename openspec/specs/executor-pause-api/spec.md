# executor-pause-api Specification

## Purpose
Defines the executor pause endpoint so its request and response describe only what pausing actually does.

## Requirements

### Requirement: Pause has no duration
`POST /api/executor/pause` SHALL pause the executor until it is explicitly resumed. The endpoint SHALL NOT define or honor a duration.

#### Scenario: Plain pause
- **WHEN** a client posts to the pause endpoint
- **THEN** the executor SHALL become paused and the response SHALL indicate success

### Requirement: Pause response reports real fields only
The pause response SHALL report the pause start time (`paused_at`) and the outcome. It SHALL NOT include a `paused_until` field. When the executor is already paused, the response SHALL report that rather than claiming a new pause.

#### Scenario: Successful pause response
- **WHEN** the executor is paused through the endpoint
- **THEN** the response SHALL contain `success: true` and the real `paused_at` timestamp
- **AND** it SHALL NOT contain `paused_until`

#### Scenario: Already paused
- **WHEN** the endpoint is called while the executor is already paused
- **THEN** the response SHALL contain `success: false` with an error stating it is already paused and the original `paused_at`

### Requirement: Pause reminder is a notification only
The `pause_reminder_minutes` setting SHALL only trigger a reminder notification after the executor has been paused that long. It SHALL NOT resume the executor.

#### Scenario: Reminder does not resume
- **WHEN** the executor has been paused longer than `pause_reminder_minutes`
- **THEN** a reminder notification MAY be sent once
- **AND** the executor SHALL remain paused
