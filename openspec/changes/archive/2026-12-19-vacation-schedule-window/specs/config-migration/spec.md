# Spec Delta

## ADDED Requirements

### Requirement: Vacation end_date migrates to a local end datetime
Migration SHALL replace `water_heating.vacation_mode.end_date` with `start: ""` and `end`, where a valid `YYYY-MM-DD` becomes `<date>T23:59` and an empty or invalid value becomes an empty `end`. `enabled` SHALL be preserved. The migration SHALL be idempotent and write nothing when already migrated.

#### Scenario: Legacy UI-written config
- **GIVEN** `enabled: true` and `end_date: "2026-12-30"`
- **WHEN** the config is migrated
- **THEN** `end` is `2026-12-30T23:59`, `enabled` is true and `end_date` is gone

#### Scenario: Legacy enabled without end date
- **GIVEN** `enabled: true` and `end_date: ""`
- **WHEN** the config is migrated
- **THEN** `end` is empty and vacation stays active until turned off
