# Spec Delta

## ADDED Requirements

### Requirement: Protection points in configuration and validation
The `load_balancing` section SHALL support `protection_points` as specified in `protection-points`. When load balancing is enabled, validation SHALL require at least one point with a valid rating and three phase sensors, and every error SHALL name `load_balancing.protection_points`, the point and the fix.

#### Scenario: Defaults document the new list
- **WHEN** `config.default.yaml` documents `load_balancing`
- **THEN** it SHALL document `protection_points` (empty by default) and SHALL NOT contain `protected_fuse_a`, `fuse_preset`, `fuse_safety_percent`, `fuse_custom_points`, `phase_sign` or `input_sensors.grid_current_l*`

#### Scenario: Enabled with a migrated point
- **WHEN** load balancing is enabled in a config that was migrated from legacy keys
- **THEN** validation SHALL pass as it did before the migration

#### Scenario: Enabled without a point
- **WHEN** load balancing is enabled and `protection_points` is empty
- **THEN** validation SHALL fail naming `load_balancing.protection_points` and the fix

#### Scenario: Error names the point
- **WHEN** the house point lacks its L2 sensor
- **THEN** validation SHALL fail naming the point and its L2 sensor

### Requirement: Protection point settings UI
The Load Balancing settings tab SHALL show one card per protection point (up to 4) with name, position, rating, three phase sensors, sign, preset, safety percentage, custom curve points with the live characteristic graph, and the carries checklist, and SHALL follow `docs/design-system/AI_GUIDELINES.md`.

#### Scenario: Point fields
- **WHEN** a point card is shown
- **THEN** it SHALL offer name, position, rating, three phase sensors, sign, preset, safety percentage, for Custom the two curve points, and a checklist of devices

#### Scenario: Grid point rating
- **WHEN** the position of a card is `grid`
- **THEN** its rating SHALL be shown read-only as `system.grid.main_fuse_a` with a link to the System settings, and no separate rating field SHALL be editable

#### Scenario: Phase label rule
- **WHEN** the phase sensors of a point are shown
- **THEN** help text SHALL state that L1, L2 and L3 must be the same physical phases on every point

#### Scenario: Carries checklist
- **WHEN** the checklist of a point is shown
- **THEN** it SHALL be built from the same device list as the give-way order editor, with devices ticked by default except battery grid charging on a `house` point, and a device ticked on no point SHALL show a warning

#### Scenario: Position help
- **WHEN** the position control is shown
- **THEN** brief help SHALL be visible and a collapsed disclosure SHALL state what position changes (grid rating binding, planner house limit, battery default) and that the checklist decides relief

#### Scenario: Existing user sees one card
- **WHEN** a user with a migrated configuration opens the settings
- **THEN** one point SHALL be shown with their previous values and no required action

#### Scenario: Add the second point
- **WHEN** the user adds a point and saves
- **THEN** `protection_points` SHALL contain both points

#### Scenario: Validation feedback
- **WHEN** a point has an invalid rating, a duplicate name-derived id or a second `grid` or `house` position
- **THEN** the UI SHALL explain the problem on that card before save

### Requirement: Executor page shows status and history per point
The Executor page SHALL show per-phase current and estimated fuse heat for every point, each labelled with the point's name and rating, with the status headline reflecting the worst point. Staleness, heating and increase-hold indications SHALL aggregate across points without marking fresh points stale. With a single point the display SHALL look as before. The page SHALL also show the history chart specified in `protection-point-history`.

#### Scenario: Two points
- **WHEN** two points are configured
- **THEN** each SHALL appear once with its own L1-L3 current and heat bars

#### Scenario: One point stale
- **WHEN** only the house point's readings are stale
- **THEN** the house point SHALL be shown stale and the grid point SHALL not

#### Scenario: Single point
- **WHEN** only one point exists
- **THEN** the display SHALL match the existing single-fuse layout

### Requirement: Dashboard load balancing card shows status per point
The Dashboard load balancing card (`LoadBalancerCompactView`) SHALL show per-point status when more than one point is configured: one condensed row per point with name, rating, per-phase current bars and the worst heat percent with its state, a headline reflecting the worst point, and stale shown only on the stale point.

#### Scenario: Two points on the Dashboard
- **WHEN** two points are configured
- **THEN** the card SHALL show one row per point and the headline SHALL name the worst point

#### Scenario: Single point on the Dashboard
- **WHEN** only one point exists
- **THEN** the card SHALL look as before
