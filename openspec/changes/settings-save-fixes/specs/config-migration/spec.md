## ADDED Requirements

### Requirement: Explicit empty equipment lists survive template merge
When merging user config into the template, an explicitly present empty list for `water_heaters`, `ev_chargers` or `solar_arrays` SHALL replace the template default list. A key that is absent from the user config SHALL keep the template default. This SHALL apply to both the Settings save path and startup migration.

#### Scenario: Saving an empty list removes all rows
- **WHEN** the user saves `water_heaters: []` (or `ev_chargers: []`, or `system.solar_arrays: []`) from Settings
- **THEN** the written config SHALL contain an empty list for that key
- **AND** no template default row SHALL be restored

#### Scenario: Startup migration keeps an empty list
- **WHEN** `migrate_config()` runs on a config whose `water_heaters`, `ev_chargers` or `system.solar_arrays` is an empty list
- **THEN** the list SHALL remain empty after migration
- **AND** the migration SHALL NOT report the removal as a lost critical value

#### Scenario: Missing key keeps the default
- **WHEN** the user config does not contain the `water_heaters`, `ev_chargers` or `system.solar_arrays` key
- **THEN** the template default rows SHALL be used

#### Scenario: Non-empty lists still merge by unique key
- **WHEN** the user config has a non-empty list for one of these keys
- **THEN** user entries SHALL replace the defaults, with missing fields filled from the matching default entry
