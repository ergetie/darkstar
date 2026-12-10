# Dashboard EV Display

## Purpose

Dashboard cards and Power Flow nodes rendered conditionally from the system configuration, and the House Load average used in the Power Flow forecast view.

## Requirements

### Requirement: Frontend fetches config once at Dashboard initialization
The Dashboard frontend SHALL fetch the system configuration once on initialization to determine which metrics to display.

#### Scenario: Frontend reads has_* flags
- **WHEN** the Dashboard initializes
- **THEN** the frontend fetches the system configuration
- **AND** reads `has_solar`, `has_battery`, `has_water_heater`, and `has_ev_charger`
- **AND** renders only the applicable metric fields

### Requirement: Water UI is hidden when has_water_heater is false
When `system.has_water_heater` is `false`, the Dashboard SHALL hide every water heating control, banner, node and planned/future chart series. Past water history (recorded actuals and past slots) SHALL stay visible in charts and history views. The flag defaults to `true` when absent. The Settings Heating tab SHALL stay reachable with a disabled notice.

#### Scenario: Flag off hides water controls
- **GIVEN** `system.has_water_heater` is `false` and `water_heaters[]` is non-empty
- **WHEN** the Dashboard renders
- **THEN** no PowerFlow water node, water boost button, heater selector, vacation toggle, water boost banner, or planned/future water chart series is rendered, while water series for completed slots remain visible

#### Scenario: Heating tab stays reachable
- **GIVEN** the flag is `false`
- **WHEN** the user opens Settings > Heating
- **THEN** the tab renders its content with a "disabled" notice

### Requirement: Dashboard cards render by available devices
The Dashboard SHALL show device-specific content only when the matching system flag is set: Power Flow nodes follow `has_solar`, `has_battery`, `has_water_heater` and `has_ev_charger`, the EV card follows `has_ev_charger`, and the Load Balancer card follows the balancer's availability (see `dashboard-layout`). The House Load node SHALL always be shown.

#### Scenario: Full configuration
- **WHEN** all `has_*` flags are true and the balancer is available
- **THEN** Power Flow shows all nodes and the Load Balancer and EV cards are shown

#### Scenario: Minimal configuration
- **WHEN** all optional `has_*` flags are false
- **THEN** Power Flow shows no solar, battery, water heater or EV node and no EV or Load Balancer card is shown

#### Scenario: Stale tab preference
- **WHEN** `localStorage` still holds a value of a removed tab
- **THEN** it has no effect and no error occurs

### Requirement: House Load average is the base-load daily average
The House Load figure compared in the Power Flow VS FCST view SHALL be today's House Load against `base_load_avg_daily_kwh` from `GET /api/energy/today`, with both actual and average representing base household load excluding EV charging and enabled water-heater consumption.

#### Scenario: House Load average definition
- **WHEN** the VS FCST view shows the House Load average
- **THEN** it is `base_load_avg_daily_kwh`: the base-load total of the last 96 completed 15-minute slots, scaled to 96 slots, and `null` when fewer than 87 slots are recorded
- **AND** it is not derived from the gross whole-home power sensor
- **AND** it is a full-day figure shown next to today's so-far actual

#### Scenario: House Load actual and average use the same basis
- **WHEN** the VS FCST view shows today's House Load and its average
- **THEN** both values use stored base-load observations that exclude enabled EV and water-heater consumption
- **AND** the average uses the 96 completed 15-minute slots before the current slot

#### Scenario: Insufficient base-load history
- **WHEN** fewer than 87 of the last 96 completed slots have recorded base load
- **THEN** the API returns `base_load_avg_daily_kwh: null`
- **AND** the view shows its unavailable value, not 0 and not a gross-sensor average
