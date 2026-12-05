## ADDED Requirements

### Requirement: EV charge start and stop notifications follow their settings
The executor SHALL send a notification for a real EV charge start when `notifications.on_ev_charge_start` is true (default true) and for a real stop when `notifications.on_ev_charge_stop` is true (default false). Both SHALL be fields of the executor notification config. Only a write that went through SHALL notify.


#### Scenario: Start notification enabled by default
- **GIVEN** no `on_ev_charge_start` key in the user's config
- **WHEN** the dispatcher turns a charger on successfully
- **THEN** an EV charging-started notification SHALL be sent

#### Scenario: Stop notification off by default
- **GIVEN** no `on_ev_charge_stop` key in the user's config
- **WHEN** the dispatcher turns a charger off successfully
- **THEN** no notification SHALL be sent

#### Scenario: Stop notification enabled
- **GIVEN** `notifications.on_ev_charge_stop: true`
- **WHEN** the dispatcher turns a charger off successfully
- **THEN** an EV charging-stopped notification SHALL be sent

#### Scenario: Start notification disabled
- **GIVEN** `notifications.on_ev_charge_start: false`
- **WHEN** the dispatcher turns a charger on successfully
- **THEN** no notification SHALL be sent

#### Scenario: Idempotent or failed writes do not notify
- **WHEN** the charger is already in the requested state, the write fails, or the target entity is unavailable
- **THEN** no start or stop notification SHALL be sent
