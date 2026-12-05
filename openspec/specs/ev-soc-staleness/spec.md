# ev-soc-staleness Specification

## Purpose
Bound how long a last valid EV SoC reading is trusted, suspend goal charging with a warning when it goes stale, and replan once on recovery.

## Requirements

### Requirement: Resolved SoC carries a recent valid reading for a bounded window
For each charger with a configured SoC sensor, the planner and EV API SHALL use a resolved SoC with a status:
- `live`: the live reading is valid. Use it.
- `carried`: the live reading is none, and the last-known valid reading is no older than `ev_chargers[].soc_stale_after_minutes` (default 15). Use the last-known value.
- `stale`: otherwise. The resolved SoC is none.

#### Scenario: Brief sensor dropout
- **GIVEN** the last valid SoC reading was 55% six minutes ago and the window is 15 minutes
- **WHEN** the live SoC read returns none
- **THEN** the resolved SoC SHALL be 55% with status `carried`

#### Scenario: Sustained dropout
- **GIVEN** the last valid SoC reading was 40 minutes ago and the window is 15 minutes
- **WHEN** the live SoC read returns none
- **THEN** the resolved SoC SHALL be none with status `stale`

#### Scenario: Custom window
- **GIVEN** `soc_stale_after_minutes: 30` and a last valid reading 20 minutes ago
- **WHEN** the live SoC read returns none
- **THEN** the status SHALL be `carried`

#### Scenario: EV API exposes the resolution
- **WHEN** a client calls `GET /api/ev/chargers` for a charger with a SoC sensor
- **THEN** the response SHALL include `soc_status` (`live`, `carried` or `stale`) and `soc_age_minutes` (the age of the last valid reading, or null when there was none)
- **AND** `soc_percent` SHALL remain the live reading (null when unreadable)

### Requirement: Stale SoC suspends goal charging and warns
When a plugged charger's resolved SoC status is `stale`, the system SHALL apply all of the stale-SoC rules specified in the scenarios below.

#### Scenario: Goal suspended
- **WHEN** a plugged charger with an active goal has SoC status `stale`
- **THEN** the solver SHALL receive no goal requirement for that charger
- **AND** the EV API SHALL return `status="soc_unavailable"`

#### Scenario: One notification per episode
- **GIVEN** the stale SoC is relevant (see "Stale-SoC alert only when the reading matters")
- **WHEN** the status stays `stale` across several planner runs
- **THEN** exactly one stale-SoC notification SHALL be sent until a valid reading is seen again

#### Scenario: Notification toggle off
- **GIVEN** `executor.notifications.on_ev_soc_stale` is `false`
- **WHEN** a charger's SoC status becomes `stale`
- **THEN** no stale-SoC notification SHALL be sent
- **AND** goal charging SHALL still be suspended and the EV API SHALL still report `soc_unavailable`

#### Scenario: Unplugged charger with a stale SoC
- **WHEN** an unplugged charger with an active goal has SoC status `stale` and a persisted SoC of 70%
- **THEN** its goal SHALL be planned as assumed plugged from 70%
- **AND** no stale-SoC notification SHALL be sent and the EV API SHALL NOT report `soc_unavailable`

#### Scenario: Recovery
- **WHEN** a valid SoC reading arrives after a stale episode
- **THEN** the status SHALL become `live` and goal planning SHALL resume on the next planner run

#### Scenario: Stale SoC suppresses goal requirement but not surplus
- **WHEN** a plugged charger's resolved SoC status is `stale`
- **THEN** the planner SHALL NOT compute a required energy, and SHALL NOT pass a goal requirement to the solver for that charger
- **AND** surplus charging SHALL remain unaffected
- **AND** the planner SHALL NOT fall back to "target capacity minus delivered today" for a charger whose SoC sensor is configured

#### Scenario: Stale SoC API status and notification
- **WHEN** a plugged charger's resolved SoC status is `stale`
- **THEN** the EV API SHALL report status `soc_unavailable`, with the age of the last valid reading
- **AND** a single notification SHALL be sent per stale episode, only when the stale SoC is relevant and only when the dedicated toggle `executor.notifications.on_ev_soc_stale` (default `true`) is enabled
- **AND** this toggle SHALL be independent of all other notification toggles and SHALL appear with them in the settings notifications section

#### Scenario: Unplugged charger with stale SoC
- **WHEN** an unplugged charger has a stale SoC
- **THEN** it SHALL NOT be suspended, reported as `soc_unavailable` or notified
- **AND** its goal SHALL keep being planned as assumed plugged from the resolved SoC, else the last persisted SoC regardless of age (`ev-target-charging`)
- **AND** a missing SoC SHALL NOT be persisted as 0%; the last persisted SoC SHALL be kept instead

#### Scenario: Stale SoC without relevance is not notified
- **WHEN** a plugged charger's SoC is stale but the reading does not matter (see "Stale-SoC alert only when the reading matters")
- **THEN** goal charging suspension and the `soc_unavailable` API status SHALL be unchanged
- **AND** no stale-SoC notification SHALL be sent

### Requirement: SoC recovery triggers one immediate replan
When a plugged charger's stale episode is ended by a valid SoC reading, the system SHALL request exactly one immediate replan for that episode through the shared `scheduler_service.request_replan` helper, with reason `ev_soc_recovered` and the charger's ID.

#### Scenario: Recovery replans once
- **GIVEN** a plugged charger in a stale episode
- **WHEN** a valid SoC reading arrives and several executor ticks follow
- **THEN** exactly one replan SHALL be requested with reason `ev_soc_recovered` and that charger's ID

#### Scenario: No replan while stale
- **WHEN** the SoC stays stale across several executor ticks
- **THEN** no recovery replan SHALL be requested

#### Scenario: No replan without a prior stale episode
- **WHEN** valid SoC readings arrive with no preceding stale episode
- **THEN** no recovery replan SHALL be requested

#### Scenario: No replan without a recovered stale episode
- **WHEN** the SoC stays stale, is fresh without a prior stale episode, or the episode ends because the charger is unplugged
- **THEN** no replan SHALL be requested

#### Scenario: Recovery observed by a planner run
- **WHEN** a recovery is first observed by a planner run
- **THEN** it SHALL NOT trigger an additional replan

### Requirement: SoC read failures are logged truthfully
A failed or unavailable SoC read SHALL be logged as unavailable, with the carry or suspend outcome. The log SHALL NOT claim a default of 0%.

#### Scenario: Log wording
- **WHEN** a SoC read returns no data
- **THEN** the log line SHALL state the reading is unavailable and whether the last-known value is carried or goal charging is suspended
- **AND** SHALL NOT contain "defaulting to 0%"

### Requirement: Stale-SoC alert only when the reading matters
The stale-SoC notification SHALL be sent only when the SoC reading matters for the charger, as defined by the scenarios below, and at most once per stale episode (also when relevance begins mid-episode). Planning behaviour SHALL NOT depend on relevance.

#### Scenario: No goal, no alert
- **GIVEN** a plugged charger with no goal whose car is asleep and the SoC has been stale for 30 minutes
- **WHEN** the executor checks stale-SoC episodes
- **THEN** no notification SHALL be sent

#### Scenario: Goal already satisfied by the last known SoC
- **GIVEN** an active goal with target 80%, last known SoC 85% and `keep_on_after_target` not set
- **WHEN** the SoC is stale
- **THEN** no notification SHALL be sent

#### Scenario: Goal not yet reached
- **GIVEN** an active goal with a resolved deadline, target 80% and last known SoC 55%
- **WHEN** the SoC becomes stale
- **THEN** one notification SHALL be sent for the episode

#### Scenario: Keep-on after target keeps the alert relevant
- **GIVEN** an active goal with `keep_on_after_target` set and last known SoC at or above the target
- **WHEN** the SoC is stale
- **THEN** one notification SHALL be sent for the episode

#### Scenario: Manual charge makes the reading relevant
- **GIVEN** an active manual charge on the charger
- **WHEN** the SoC is stale
- **THEN** one notification SHALL be sent for the episode

#### Scenario: Relevance begins mid-episode
- **GIVEN** a stale episode with no goal and no alert sent
- **WHEN** the user sets a goal with a target above the last known SoC, or starts a manual charge
- **THEN** one notification SHALL be sent at that point and no further one for the same episode

#### Scenario: Goal without a resolved deadline
- **GIVEN** a `target_soc` with no resolved deadline and no manual charge
- **WHEN** the SoC is stale
- **THEN** no notification SHALL be sent

#### Scenario: Goal with no last known SoC fails open
- **GIVEN** an active goal with a resolved deadline and no last known SoC (e.g. after a restart), or the goal state cannot be read
- **WHEN** the SoC is stale
- **THEN** one notification SHALL be sent for the episode
