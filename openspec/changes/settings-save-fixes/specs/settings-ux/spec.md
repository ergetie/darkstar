## ADDED Requirements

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
