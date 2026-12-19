# Spec Delta

## MODIFIED Requirements

### Requirement: Vacation mode override can be activated and stopped from the command bar
The Vacation popover SHALL offer start and end date-time inputs (start defaults to now, end required), presets of 1, 3, 7, 14, 30 days and a custom day stepper (1-365) that fill the end in local time. Starting calls the vacation API, so a future start schedules a window. The popover SHALL show "Scheduled: A to B" or "Active until B" (no end when from Home Assistant) and a cancel action. After any change it SHALL fire `config-updated`.

#### Scenario: Custom vacation length
- **WHEN** the user types 10 in the custom stepper
- **THEN** the end is set 10 local days after the start and the start button reads "Start Vacation (10 days)"

#### Scenario: Preset fills local dates
- **WHEN** the user taps the 7d preset at 23:30 local time
- **THEN** the start is now and the end is exactly seven local days later, with no UTC day shift

#### Scenario: Scheduling a future window
- **WHEN** the user picks a start tomorrow and an end in five days and starts
- **THEN** the button shows "Scheduled" and the popover shows "Scheduled: <start> to <end>"

#### Scenario: Active from Home Assistant
- **GIVEN** the vacation entity is on
- **WHEN** the popover opens
- **THEN** it says vacation is active from Home Assistant and cancel turns the entity off via the backend

#### Scenario: End required
- **WHEN** the end input is empty or not after the start
- **THEN** the start button is disabled
