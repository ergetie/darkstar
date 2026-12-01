## ADDED Requirements

### Requirement: Zero configured PV arrays is a valid, zero-PV configuration
An empty `system.solar_arrays` list SHALL be a valid configuration. With no array of positive kWp, the PV forecast SHALL be zero for every slot, SHALL NOT use a default or legacy placeholder array, and SHALL NOT call the Open-Meteo API. Health, readiness and config validation SHALL NOT report an error or failure for this state.

#### Scenario: Forecast with no arrays
- **WHEN** the PV forecast is requested with `has_solar` true and `solar_arrays` empty
- **THEN** the forecast SHALL contain zero PV for all slots
- **AND** no placeholder 5 kWp array SHALL be used and no forecast error SHALL be recorded

#### Scenario: Planner runs without arrays
- **WHEN** the planner runs with `solar_arrays` empty
- **THEN** planning SHALL complete without error using zero PV

#### Scenario: Checks do not fail
- **WHEN** health, readiness and config validation run with `solar_arrays` empty
- **THEN** none SHALL report an error or failed check for the missing arrays
- **AND** an informational notice that no PV is configured MAY be shown

#### Scenario: Arrays without positive kWp warn but do not fail
- **WHEN** `solar_arrays` is non-empty but no array has kWp greater than zero
- **THEN** the PV forecast SHALL be zero without calling Open-Meteo
- **AND** health, readiness and planner config checks SHALL report a warning, not an error or failure
