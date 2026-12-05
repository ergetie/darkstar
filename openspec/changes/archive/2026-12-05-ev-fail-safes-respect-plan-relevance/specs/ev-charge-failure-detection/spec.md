## ADDED Requirements

### Requirement: A charger held back by stale phase readings is not a commanded charge
A charger that the load balancer leaves idle, or that waits to start because phase readings are stale, SHALL NOT count as commanded for charge-failure detection, and the zero-power counter SHALL NOT increment for it. The detector SHALL NOT add a plug-state check; preventing commands to an unplugged charger remains the job of the plug gate and the manual-charge end on unplug.

#### Scenario: Idle charger with stale readings
- **GIVEN** an idle charger with no plan and an unplugged car, and phase readings that go stale for 90 s
- **WHEN** the executor ticks through the outage
- **THEN** no charge command SHALL be written, no EV charge-failure notification SHALL be sent and no failure replan SHALL be requested

#### Scenario: Start deferred by stale readings
- **GIVEN** a charger whose plan wants charging but whose start is deferred because phase readings are stale
- **WHEN** actual EV power stays below 0.1 kW for 5 or more ticks
- **THEN** the zero-power counter SHALL NOT increment and no failure SHALL be reported
