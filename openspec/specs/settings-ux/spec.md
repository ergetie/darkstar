# Settings UX

## Purpose

Usability behaviors of the settings page: verifying notification configuration in place, seeing what unsaved changes would be discarded, and naming the heating-related tab to match what the system supports.

## Requirements

### Requirement: Notification configuration is testable from the settings page

The Settings UI tab's Notifications section SHALL provide a "Send Test Notification" control adjacent to the HA Notify Service field. Activating it SHALL call the existing `POST /api/executor/notifications/test` endpoint (no new backend path), SHALL show a busy state while the request is in flight, and SHALL surface the outcome (success or failure with the returned message) to the user. The Executor page's existing test button SHALL keep working and SHALL share the same API client method.

#### Scenario: Successful test from settings
- **WHEN** the user clicks "Send Test Notification" in the Settings UI tab and the endpoint returns success
- **THEN** a success indication is shown
- **AND** the notification was dispatched through the existing executor notification path

#### Scenario: Failing test surfaces the error
- **WHEN** the endpoint returns an error status or the request fails
- **THEN** the user sees a failure indication including the error message
- **AND** the button returns to its idle state

#### Scenario: Single shared client method
- **WHEN** the frontend code is inspected
- **THEN** the Settings button and the Executor page button call the same `lib/api.ts` method for this endpoint

### Requirement: Unsaved-changes dialog lists the changes being discarded

The navigation-blocker dialog SHALL display the list of changed fields (human-readable label with old and new values) computed from the same form-vs-config comparison semantics used to build save patches. The list SHALL be scroll-capped so many changes cannot break the dialog layout. With no changes provided, the dialog SHALL render as before.

#### Scenario: Dirty form shows field list
- **WHEN** the user edits two fields and triggers navigation away
- **THEN** the dialog lists both fields by label with their old and new values

#### Scenario: Diff list agrees with save semantics
- **WHEN** the form state would produce a non-empty save patch
- **THEN** the changed-fields list is non-empty for the same inputs (and vice versa)

#### Scenario: Many changes stay contained
- **WHEN** more fields changed than fit the dialog
- **THEN** the list scrolls within a capped height and the Stay/Discard buttons remain visible

### Requirement: Heating tab naming

The settings tab previously labeled "Water" SHALL be labeled "Heating". The tab's internal `id` (`'water'`), the `system.has_water_heater` visibility flag, and all configuration keys SHALL remain unchanged.

#### Scenario: Label changed, identity stable
- **WHEN** the settings page renders for a system with a water heater configured
- **THEN** the tab shows "Heating"
- **AND** deep links / persisted tab state referencing the `water` id still resolve to it

### Requirement: Installation statistics controls in System settings
Settings → System SHALL include a normal-mode searchable Installation statistics section with an enabled toggle and an editable receiver endpoint, using the existing settings form, validation, dirty-change comparison, save/error flow, and design-system controls.

#### Scenario: Section content and behavior
- **WHEN** the Installation statistics section is shown or changed
- **THEN** it SHALL explain the daily minimal payload and user control without adding a notice elsewhere
- **AND** successful changes SHALL notify the reporting service
- **AND** a disabled value SHALL persist through reloads and upgrades
- **AND** the endpoint SHALL remain editable when reporting is disabled

#### Scenario: Disable through Settings
- **WHEN** a user turns off statistics reporting and saves
- **THEN** the enabled state is persisted as false and the sender re-evaluates it
- **AND** reloading Settings displays the disabled toggle

#### Scenario: Redirect to another receiver
- **WHEN** a user saves another valid absolute HTTPS endpoint
- **THEN** the next due heartbeat uses that endpoint
- **AND** normal save/unsaved-change behavior includes both statistics fields

#### Scenario: Invalid endpoint and discoverability
- **WHEN** a user tries to save a relative, HTTP, or credential-bearing endpoint
- **THEN** save is rejected with a clear field validation message
- **AND** both reporting controls remain discoverable without enabling advanced mode

#### Scenario: Endpoint edit while disabled
- **WHEN** reporting is disabled and a user saves a new valid endpoint
- **THEN** the endpoint is persisted without enabling reporting or sending a test ping

### Requirement: Inverter profile switch saves its entity fields in one save
The settings form SHALL derive the inverter profile entity fields from the profile currently selected in the form, falling back to the saved profile. Fields that exist only in the newly selected profile SHALL be validated and included in the save patch, and switching profile SHALL NOT discard values the user has already edited.

#### Scenario: New-profile-only field saved together with the switch
- **WHEN** the user switches the profile to one with an entity key the saved profile lacks (e.g. Sungrow `forced_charge_discharge_cmd`) and fills it
- **THEN** a single save SHALL persist both the new profile and that entity value

#### Scenario: Dirty edits survive the switch
- **WHEN** the user has edited other fields and then switches profile
- **THEN** those edits SHALL still be present and part of the patch

#### Scenario: Required new-profile field is validated
- **WHEN** the newly selected profile requires an entity that is empty
- **THEN** the form SHALL apply the same required-field handling as for the saved profile

### Requirement: EV charge start and stop notification toggles
The Settings Notifications section SHALL provide toggles for `executor.notifications.on_ev_charge_start` and `executor.notifications.on_ev_charge_stop` next to the other notification toggles, following the design system guidelines and the existing toggle pattern, with defaults matching the executor defaults (start on, stop off). They SHALL be reachable through settings search like the other notification toggles.

#### Scenario: Toggles are shown and saved
- **WHEN** the user opens the Notifications section
- **THEN** both toggles SHALL be shown with their current values, and changing one and saving SHALL write the matching `executor.notifications` key

#### Scenario: Unset keys show defaults
- **GIVEN** a config without the two keys
- **WHEN** the section is displayed
- **THEN** the start toggle SHALL show on and the stop toggle SHALL show off
