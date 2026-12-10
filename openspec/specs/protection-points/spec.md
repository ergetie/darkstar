# Spec: Protection Points

## Purpose

Defines protection points: independent per-phase measurement locations, each with its own rating, fuse curve, heat model and carries list, that the load balancer protects together, with effective-relief give-way, shared increase gates and boot migration of the single-fuse configuration.

## Requirements

### Requirement: Protection point list
`load_balancing.protection_points` SHALL be a list of at most 4 protection points, each with `id`, `name`, `position` (`grid`, `house` or `unspecified`, default `unspecified`), `rating_a` (1 to 125 A per phase), three phase sensors L1-L3 (current or power, auto-detected), `phase_sign`, a fuse preset, an optional safety percentage, custom curve points and an optional `not_carried` list. At most one point SHALL be `grid` and at most one `house`.

#### Scenario: Shared settings
- **WHEN** several points are configured
- **THEN** `target_margin_percent`, `sensor_stale_after_s`, `nominal_voltage_v`, grid voltage sensors and pacing settings SHALL be shared by all points
- **AND** `id` SHALL be a unique slug and the stable key, `name` SHALL be display only, and `phase_sign` SHALL default to `import_positive` per point

#### Scenario: Same physical phase on every point
- **WHEN** several points are configured
- **THEN** L1, L2 and L3 SHALL denote the same physical phases on every point
- **AND** the settings help text next to the phase sensors SHALL state this rule

#### Scenario: Two points
- **WHEN** a point "Grid" (position `grid`, grid phase sensors) and a point "House" (position `house`, 20 A, load phase sensors) are configured
- **THEN** each SHALL be measured against its own rating with its own curve and heat, independently of the other

#### Scenario: Point limits
- **WHEN** more than 4 points, a duplicate `id`, a second `grid` or `house` point, a rating outside 1 to 125 A on a point that has its own rating, or a point lacking any of the three phase sensors is configured while load balancing is enabled
- **THEN** validation SHALL fail naming `load_balancing.protection_points`, the point and the problem

#### Scenario: Per-point curve settings
- **WHEN** a point sets its own preset, safety percentage and custom points
- **THEN** the validation ranges and defaults of `fuse-overload-timing` ("Fuse configuration keys", "Safety percentage") SHALL apply to that point

#### Scenario: Per-point sign
- **WHEN** the grid point's sensors report import as negative and the house point's report import as positive
- **THEN** each point SHALL use its own `phase_sign`, and export on a point's phase SHALL count as 0 A for that point

### Requirement: Grid point rating is the main fuse
The rating of a point with position `grid` SHALL be `system.grid.main_fuse_a`; no second rating and no minimum of two settings SHALL exist for it. A `house` or `unspecified` point SHALL have its own `rating_a`. `system.grid.max_power_kw` SHALL remain the planner's total import cap and SHALL NOT be changed by points.

#### Scenario: Grid rating follows the main fuse
- **WHEN** `system.grid.main_fuse_a` is changed from 16 to 20
- **THEN** the grid point's rating SHALL be 20 A at the next configuration load and its heat model SHALL reset like any rating change

#### Scenario: Grid point without a main fuse
- **WHEN** load balancing is enabled with a `grid` point and `system.grid.main_fuse_a` is unset or invalid
- **THEN** validation SHALL fail naming `system.grid.main_fuse_a` and the point

### Requirement: Carries list decides which devices pass a point
Each point SHALL carry a set of controllable devices: each EV charger, each water heater, each shed or custom load in the give-way order, and battery grid charging. Which point a cut relieves SHALL be determined only by this set; no device type SHALL be treated as relieving every point. A device not listed in the point's `not_carried` SHALL be carried by it. When `not_carried` is absent, nothing SHALL be excluded except battery grid charging on a point whose position is `house`.

#### Scenario: Defaults
- **WHEN** a point has no `not_carried` list
- **THEN** every give-way device SHALL be carried by it, and battery grid charging SHALL be carried unless the point's position is `house`

#### Scenario: New device
- **WHEN** a device is added to the give-way order after a point's `not_carried` list was saved
- **THEN** the point SHALL carry it

#### Scenario: Checklist from the give-way device list
- **WHEN** the carries checklist of a point is shown
- **THEN** it SHALL list the same devices as the give-way order editor (selected chargers, shed loads including water heaters, and the battery when available), with carried devices ticked

#### Scenario: Position does not decide relief
- **WHEN** a point's position is `grid`, `house` or `unspecified`
- **THEN** relief SHALL be determined only by the point's carries list, and position SHALL only bind the grid rating to `system.grid.main_fuse_a`, select the planner's house point and set the default of the battery tick

#### Scenario: Device carried by no point
- **WHEN** a device is carried by no point
- **THEN** the settings UI SHALL warn that it is not protected by any point and saving SHALL NOT be blocked

### Requirement: Balancer acts on the worst point with effective relief
Every tick the balancer SHALL evaluate every point's trigger and act on the worst. An entry SHALL need relief when any point that carries it needs relief, and its reduction SHALL be sized by the largest relief amount over those points and phases. An entry SHALL give way only for overloaded points it is carried by and SHALL be skipped for the others without blocking entries below.

#### Scenario: Amounts and credit
- **WHEN** an entry gives way
- **THEN** relief amounts and urgent flags SHALL NOT be added across points
- **AND** the relief it gives SHALL be credited only to the points that carry it

#### Scenario: Worst point decides
- **WHEN** the grid point calls for 3 A of relief on L1 and the house point calls for 5 A on L1, and a charger carried by both is first in the give-way order
- **THEN** the charger SHALL be reduced by at least 5 A, not 8 A

#### Scenario: Battery is not asked to relieve a point it does not pass
- **WHEN** only the house point calls for relief, the battery is unticked on the house point and listed above a charger
- **THEN** the battery grid-charge cap SHALL NOT be cut, it SHALL NOT count as exhausted, and the charger SHALL give way for the deficit

#### Scenario: Grid point only
- **WHEN** only the grid point calls for relief and the battery, ticked on the grid point, is first in the give-way order with reducible grid charge
- **THEN** the battery cap SHALL be cut first, and a charger listed below it SHALL hold unless the deficit remains after the battery's relief is measured

#### Scenario: Charger unticked on one point
- **WHEN** a charger is unticked on the house point and only the house point calls for relief
- **THEN** that charger SHALL NOT be cut for it and entries below it SHALL give way for the deficit

#### Scenario: Cut that does not reach a point
- **WHEN** a charger is cut for the grid point but the grid point still reads over its rating on the next fresh sample after the response timeout, for instance because the battery supplies the house
- **THEN** the balancer SHALL continue down the give-way order as for any unresolved overload

#### Scenario: Urgent flag is per point
- **WHEN** the trigger flags one point urgent
- **THEN** entries carried by that point SHALL follow the urgent rules, and entries not carried by it SHALL NOT be made urgent by it

### Requirement: Increases fit every point that carries the device
Every increase (EV ramp, battery raise, plan step-up, shed restore, return to 3-phase, resume, re-fit) SHALL pass the room gate, the pending-increase ledger and the increase-allowed gate on every point that carries that device, with room being the minimum over those points.

#### Scenario: Ledger and stale readings
- **WHEN** an increase is granted
- **THEN** it SHALL be counted in the ledger on each point that carries the device
- **AND** a stale or unavailable reading on any such point SHALL block it

#### Scenario: House point is full, grid point has room
- **WHEN** the house point has no room for an EV step, both points carry the charger and the grid point has room
- **THEN** the EV SHALL NOT be increased

#### Scenario: Battery raise ignores a point that does not carry it
- **WHEN** the house point has no room, the grid point has room, the battery is unticked on the house point and a battery cap raise is planned
- **THEN** the raise SHALL be granted if the other battery conditions hold

#### Scenario: Increase blocked by heat rise on a carrying point
- **WHEN** heat rose on the house point in this tick
- **THEN** no increase of a device carried by the house point SHALL be granted in this tick, and a device it does not carry SHALL NOT be blocked by it

#### Scenario: Ledger counts on each carrying point
- **WHEN** an EV step of 1 A is granted for a charger carried by both points
- **THEN** the pending ledger SHALL subtract that 1 A from the room of both points until measured or expired

### Requirement: Stale readings per point
A stale or missing reading on a point SHALL freeze that point's heat and SHALL trigger the existing stale fail-safe of every device that point carries. Devices it does not carry SHALL be unaffected.

#### Scenario: Grid sensor stale
- **WHEN** the grid point's L1 sensor is stale while the house point is fresh and a charger carried by the grid point is charging
- **THEN** the charger SHALL follow the stale fail-safe (minimum current at once, pause after `resume_delay_s`)

#### Scenario: House sensor stale, battery unticked there
- **WHEN** the house point is stale, the battery is unticked on it and the grid point is fresh
- **THEN** the battery grid charging SHALL NOT drop to its fail-safe on account of the house point

### Requirement: Boot migration of the single-fuse configuration
A `_migrate_*` step in `backend/config_migration.py` SHALL, at startup like every other config migration, convert the existing single-fuse configuration into the first protection point and remove the legacy keys. Nothing SHALL be synthesised at load time and nothing SHALL be materialised on first save.

#### Scenario: Migrated point contents
- **WHEN** `protection_points` is absent or empty and the legacy configuration shows user intent (a phase sensor, `protected_fuse_a`, `enabled: true`, or a non-default preset, safety, custom points or sign)
- **THEN** a point with id `main`, name `Protected fuse`, the sensors from `input_sensors.grid_current_l1/l2/l3`, and `phase_sign`, `fuse_preset`, `fuse_safety_percent` and `fuse_custom_points` copied unchanged SHALL be written to `protection_points`, with position `unspecified`, `rating_a` set to the effective rating (`protected_fuse_a` if set, else `system.grid.main_fuse_a`) and every device carried

#### Scenario: Position is always unspecified
- **WHEN** the migration creates the first point, whether or not `protected_fuse_a` is set
- **THEN** the point SHALL have position `unspecified` and SHALL NOT be `grid` or `house`, because the migration cannot know what the old sensors measure

#### Scenario: Rating copied from the effective rating
- **WHEN** `protected_fuse_a` is unset and `system.grid.main_fuse_a` is 20
- **THEN** the migrated point SHALL have `rating_a` 20

#### Scenario: Explicit protected rating
- **WHEN** `protected_fuse_a` is 16 and `system.grid.main_fuse_a` is 20
- **THEN** the migrated point SHALL have `rating_a` 16, and the planner limit SHALL stay 20 A times nominal voltage

#### Scenario: Legacy keys removed
- **WHEN** the migration has run
- **THEN** `load_balancing.protected_fuse_a`, `fuse_preset`, `fuse_safety_percent`, `fuse_custom_points`, `phase_sign` and `input_sensors.grid_current_l1/l2/l3` SHALL be gone from the config, SHALL NOT be re-added by the template merge, and SHALL be listed as deprecated keys

#### Scenario: Existing install unchanged
- **WHEN** an existing config has `protected_fuse_a: 16`, phase sensors, `fuse_preset: typ_c` and no `protection_points`
- **THEN** after migration the balancer SHALL behave exactly as before, with one point of 16 A on those sensors and the same curve, safety, sign and battery behaviour, and the planner limits SHALL equal those of today

#### Scenario: Idempotent and the list wins
- **WHEN** the migration runs again, or `protection_points` is non-empty while legacy keys also exist
- **THEN** the existing list SHALL be kept unchanged, leftover legacy keys SHALL be dropped, and a second run SHALL change nothing

#### Scenario: Never configured
- **WHEN** no legacy value shows user intent
- **THEN** `protection_points` SHALL be an empty list and no point SHALL be created

#### Scenario: Unmigrated legacy keys
- **WHEN** the executor finds legacy fuse keys and no `protection_points` because the migration did not complete
- **THEN** load balancing SHALL report unconfigured with a reason naming the legacy keys, one warning SHALL be logged, and the legacy keys SHALL NOT be used (no fallback)

### Requirement: Heat persists per point
The runtime heat file SHALL store each point's heat under its `id` with its own curve signature, and restore each point only when its own signature matches, cooled for the elapsed time.

#### Scenario: Write rate and transitions
- **WHEN** heat changes
- **THEN** the file SHALL be written at most every 30 s and at once when relief starts or stops on any point

#### Scenario: Non-matching point
- **WHEN** a point's saved signature is missing or differs
- **THEN** that point SHALL start at 0 with one log line without affecting other points

#### Scenario: Old file after upgrade
- **WHEN** a single-point (version 1) heat file exists and the migrated point `main` has the same preset, rating and custom points
- **THEN** its heat SHALL be restored into that point

#### Scenario: One point changes its curve
- **WHEN** the house point's preset changes while the grid point is unchanged
- **THEN** only the house point's heat SHALL reset

#### Scenario: Removed point
- **WHEN** a point is removed from the configuration
- **THEN** its saved heat SHALL be dropped at the next write

### Requirement: Per-point status
The balancer status SHALL list every point with its id, name, position, rating, per-phase current, headroom, heat percent, heat state, effective safety percentage, heat timestamp, relief state and carried devices, and SHALL name the worst point. Existing top-level status fields SHALL mirror the first point. Decision reasons and logs SHALL name the point when more than one is configured. The diagnostics trace SHALL record per-point raw and averaged currents and sensor ages.

#### Scenario: Two points reported
- **WHEN** two points are configured
- **THEN** the status SHALL contain both with independent heat and the worst point named

#### Scenario: Backward compatible fields
- **WHEN** a consumer reads the top-level phase fields
- **THEN** they SHALL equal the first point's values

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
