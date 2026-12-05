## ADDED Requirements

### Requirement: EV charge start and stop notification toggles
The Settings Notifications section SHALL provide toggles for `executor.notifications.on_ev_charge_start` and `executor.notifications.on_ev_charge_stop` next to the other notification toggles, following the design system guidelines and the existing toggle pattern, with defaults matching the executor defaults (start on, stop off). They SHALL be reachable through settings search like the other notification toggles.

#### Scenario: Toggles are shown and saved
- **WHEN** the user opens the Notifications section
- **THEN** both toggles SHALL be shown with their current values, and changing one and saving SHALL write the matching `executor.notifications` key

#### Scenario: Unset keys show defaults
- **GIVEN** a config without the two keys
- **WHEN** the section is displayed
- **THEN** the start toggle SHALL show on and the stop toggle SHALL show off
