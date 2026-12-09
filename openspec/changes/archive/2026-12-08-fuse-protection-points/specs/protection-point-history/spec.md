# Spec: Protection Point History

## Purpose

Records per-minute current and fuse heat per protection point, keeps it for 14 days, and shows it on the Executor page so curves, ratings and safety percentages can be tuned from real data.

## ADDED Requirements

### Requirement: Per-minute history per point
While load balancing is enabled the executor SHALL record one sample per protection point per minute in the table `protection_point_samples`, created by an alembic migration. A minute without a fresh reading SHALL store null values and SHALL NOT be zero-filled.

#### Scenario: Sample contents
- **WHEN** a sample is written
- **THEN** it SHALL hold the minute start (UTC) and the point id, per phase the mean and the peak of the fresh current readings and the heat percent at the end of the minute, the rating and effective safety percentage at sample time, whether relief was called and its largest amount, and whether any reading was stale

#### Scenario: One row per point and minute
- **WHEN** two points are configured and the executor ticks every 5 s for a minute
- **THEN** two rows SHALL be written for that minute, each with the mean and the peak of that point's readings

#### Scenario: Peaks are kept
- **WHEN** L1 reads 10 A for 55 s and 30 A for 5 s within a minute
- **THEN** the row SHALL hold the mean and a peak of 30 A

#### Scenario: Stale minute
- **WHEN** a point's readings are stale for a whole minute
- **THEN** its current values SHALL be null, its heat SHALL be the frozen value and `stale` SHALL be set

#### Scenario: Slow tick
- **WHEN** the executor tick interval exceeds 60 s
- **THEN** each tick SHALL produce one sample for its minute

#### Scenario: Disabled
- **WHEN** load balancing is disabled
- **THEN** no samples SHALL be written

#### Scenario: Write failure
- **WHEN** a sample cannot be written
- **THEN** the failure SHALL be logged once per cause and the executor tick SHALL be unaffected

#### Scenario: Migration
- **WHEN** the database is migrated
- **THEN** the table SHALL be created if missing (idempotent) and dropped on downgrade, with primary key (`point_id`, `sampled_at`) and an index on `sampled_at`

### Requirement: Retention
Samples SHALL be pruned by the existing database maintenance, keeping `executor.protection_history_retention_days` days (default 14, minimum 1).

#### Scenario: Pruning
- **WHEN** the daily maintenance runs
- **THEN** samples older than the retention window SHALL be deleted in batches like other time-series tables, and an invalid value SHALL fall back to 14 with a log line

#### Scenario: Default
- **WHEN** the key is not set
- **THEN** samples SHALL be kept for 14 days

### Requirement: History API
`GET /api/executor/load-balancer/history` SHALL return per point the id, name, rating, safety percentage and time-bucketed samples for the last `hours` (1 to 336, default 24), optionally filtered by `point_id`, with at most about 600 buckets per point holding mean current, peak current, maximum heat, relief and stale per phase, and null where a bucket has no fresh data.

#### Scenario: Range
- **WHEN** `hours=336` is requested
- **THEN** the response SHALL cover 14 days in at most about 600 buckets per point

#### Scenario: Invalid range
- **WHEN** `hours` is below 1 or above 336
- **THEN** the request SHALL be rejected with a validation error

#### Scenario: No data
- **WHEN** no samples exist
- **THEN** the response SHALL be valid with empty sample lists

#### Scenario: Removed point
- **WHEN** a point with stored samples no longer exists in the configuration
- **THEN** it SHALL still be returned, named by its id, unless filtered out

### Requirement: History chart on the Executor page
The Executor page SHALL show a history card per point (a selector when more than one point exists) with selectable ranges up to 14 days, a phase-current chart (per-phase lines, rating and target-margin reference lines) and a heat chart (per-phase lines, safety threshold line), following `docs/design-system/AI_GUIDELINES.md`.

#### Scenario: Range selection
- **WHEN** the user selects 7 d
- **THEN** the charts SHALL show the last 7 days from the API

#### Scenario: Relief and gaps
- **WHEN** relief was active or readings were missing in a period
- **THEN** relief SHALL be marked with a hatched band that does not rely on colour alone, and missing data SHALL be drawn as a gap, never as zero

#### Scenario: Chart conventions
- **WHEN** the charts render
- **THEN** colours SHALL come from design tokens, times SHALL be 24 h in the configured timezone, glows SHALL appear only in dark mode, the charts SHALL redraw on theme change, and animation SHALL be off under `prefers-reduced-motion`

#### Scenario: Empty history
- **WHEN** the selected range has no samples
- **THEN** the card SHALL say that no history has been recorded yet

#### Scenario: Load balancing disabled
- **WHEN** load balancing is disabled
- **THEN** the card SHALL show a short note instead of charts, or the stored history when it exists
