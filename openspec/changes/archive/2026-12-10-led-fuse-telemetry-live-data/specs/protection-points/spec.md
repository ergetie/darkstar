## ADDED Requirements

### Requirement: Phase currents are pushed when a sensor changes
While load balancing is enabled, the backend SHALL monitor every protection point's phase sensors, and the grid voltage sensors used for conversion, and push all points' phase currents in `live_metrics` as `fuse_phases` with the push time whenever one of them changes. The conversion to amps SHALL be the one the balancer uses. The views SHALL show a pushed current only when it is newer than the point's tick sample. Heat, state and balancer decisions SHALL stay tick-based.

#### Scenario: Current changes between ticks
- **WHEN** a house phase sensor changes between two balancer ticks
- **THEN** the shown current for that phase updates without waiting for the next tick

#### Scenario: Tick is newer
- **WHEN** a tick status was sampled after the last push
- **THEN** the tick's currents are shown

#### Scenario: Unavailable sensor
- **WHEN** a phase sensor becomes unavailable
- **THEN** no current is pushed for that phase and the balancer's stale handling is unchanged

#### Scenario: Load balancing disabled
- **WHEN** load balancing is disabled in the configuration
- **THEN** no phase currents are pushed
