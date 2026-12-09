# Spec Delta

## MODIFIED Requirements

### Requirement: Retention
Samples SHALL be pruned by the existing database maintenance, keeping `executor.protection_history_retention_days` days (default 14, minimum 1). The same window SHALL apply to the load balancer device samples.

#### Scenario: Pruning
- **WHEN** the daily maintenance runs
- **THEN** samples older than the retention window SHALL be deleted in batches like other time-series tables, and an invalid value SHALL fall back to 14 with a log line

#### Scenario: Default
- **WHEN** the key is not set
- **THEN** samples SHALL be kept for 14 days

### Requirement: History API
`GET /api/executor/load-balancer/history` SHALL return per point the id, name, rating, safety percentage and time-bucketed samples for the last `hours` (1 to 336, default 24), optionally filtered by `point_id`, with at most about 600 buckets per point holding mean current, peak current, maximum heat, relief and stale per phase, and null where a bucket has no fresh data. The response SHALL additionally carry the `devices` list defined by the load-balancer-device-history capability.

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

#### Scenario: Devices included
- **WHEN** history is requested
- **THEN** the response SHALL contain `devices` next to `points`

## REMOVED Requirements

### Requirement: History chart on the Executor page
**Reason**: The standalone history card is replaced by the history chart inside each protection point row of the Executor load balancer panel (capability load-balancer-executor-panel).
**Migration**: None; the data and the API are unchanged. The panel offers 1 h, 6 h and 24 h; longer ranges remain available from the API.
