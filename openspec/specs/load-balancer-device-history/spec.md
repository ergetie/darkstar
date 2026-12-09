# load-balancer-device-history Specification

## Purpose

Records per minute what the load balancer did to each controlled device (EV charger, shed load, house battery) so interventions can be explained afterwards and drawn next to the protection point history.

## Requirements

### Requirement: Per-minute device samples
While load balancing is enabled the executor SHALL record one sample per balancer device per minute in the table `load_balancer_device_samples`, created by an alembic migration, keyed by minute start (UTC) and device key (`charger:<id>`, `shed:<id>` or `battery`). A minute in which a device was not part of the balancer status SHALL have no row for it.

#### Scenario: Charger sample
- **WHEN** a charger minute is written
- **THEN** it SHALL hold the device type, name, the last state, the highest planned target (A), the lowest applied setpoint (A, empty when paused), the mean measured draw (A), the last phase mode, whether 1-phase relief was active and on which phase line, whether it was paused or in the stale-sensor fail-safe, and the last non-empty reason

#### Scenario: Shed load sample
- **WHEN** a shed load minute is written
- **THEN** the applied value SHALL be 1 when the load was on during the whole minute and 0 when it was off at any tick, the state SHALL be `on`, `off` or `shed` (shed by the balancer), the measured value SHALL be its restore power in W when known, and the planned value SHALL be empty

#### Scenario: Battery sample
- **WHEN** a battery minute is written
- **THEN** the planned value SHALL be the highest planned grid charge (W), the applied value the lowest cap (W), the state the last balancer state, and paused SHALL be set when it was paused at any tick

#### Scenario: Aggregation within a minute
- **WHEN** a charger is planned at 16 A, set to 16 A for 50 s and to 10 A for 10 s
- **THEN** the row SHALL hold planned 16 A and applied 10 A, so a cut is never averaged away

#### Scenario: Disabled
- **WHEN** load balancing is disabled
- **THEN** no device samples SHALL be written and a half-finished minute SHALL be dropped

#### Scenario: Slow tick
- **WHEN** the executor tick interval exceeds 60 s
- **THEN** each tick SHALL produce one sample per device for its minute

#### Scenario: Write failure
- **WHEN** a sample cannot be written
- **THEN** the failure SHALL be logged once per cause and the executor tick SHALL be unaffected

#### Scenario: Migration
- **WHEN** the database is migrated
- **THEN** the table SHALL be created if missing (idempotent) and dropped on downgrade, with primary key (`device_key`, `sampled_at`) and an index on `sampled_at`

### Requirement: Device history retention
Device samples SHALL be pruned by the existing database maintenance with `executor.protection_history_retention_days` (default 14, minimum 1), like protection point samples.

#### Scenario: Pruning
- **WHEN** the daily maintenance runs
- **THEN** device samples older than the retention window SHALL be deleted in batches

### Requirement: Device history in the history API
`GET /api/executor/load-balancer/history` SHALL return a `devices` list next to `points`, one entry per device with samples in the range holding its key, type, name, bucket width and time-bucketed samples, with the same bucketing as the points. Within a bucket planned SHALL be the maximum, applied the minimum, measured the mean, the flags any, and state, phase mode, phase line and reason those of the last sample.

#### Scenario: Devices returned
- **WHEN** history is requested and devices have samples in the range
- **THEN** each device SHALL be listed once, named from its latest sample, with buckets only where samples exist

#### Scenario: No device data
- **WHEN** no device samples exist
- **THEN** `devices` SHALL be an empty list and the response SHALL be valid

#### Scenario: Range
- **WHEN** `hours` is outside 1 to 336
- **THEN** the request SHALL be rejected like for points
