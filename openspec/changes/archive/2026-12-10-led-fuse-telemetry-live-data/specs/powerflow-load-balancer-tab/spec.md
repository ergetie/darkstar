## RENAMED Requirements

- FROM: `### Requirement: Executor page remains unchanged`
- TO: `### Requirement: Executor page and Dashboard card agree on shedding`

## MODIFIED Requirements

### Requirement: Load Balancer tab shows a compact live status view
The Load Balancer tab SHALL display the balancer state as a chip in the tab row, the same LED telemetry per protection point as the Executor page (see `load-balancer-executor-panel`), and one row of chips for the controlled devices. It SHALL NOT repeat a title or show a headline number. The balancer's reason SHALL be available as the state chip's tooltip and to screen readers. Shed warnings SHALL use explicit active intervention status rather than the off command.

#### Scenario: Live phase bars
- **WHEN** the Load Balancer tab is active and a phase sensor changes
- **THEN** that phase's LED bar and amps reflect the new current against the point's rating without a page refresh or waiting for the next tick

#### Scenario: Active intervention details
- **WHEN** the balancer is throttling an EV charger or shedding a load
- **THEN** its chip is highlighted with the cut, and devices running as planned are not highlighted

#### Scenario: Live updates and Executor link
- **WHEN** the Load Balancer tab is displayed
- **THEN** the view SHALL update live from the same data feed as the Executor page card (initial REST fetch plus `live_metrics` WebSocket updates)
- **AND** it SHALL contain a link to the Executor page for full detail
- **AND** the tab SHALL NOT contain any bypass or override control

#### Scenario: Routine off state does not draw intervention attention
- **WHEN** a load is commanded off by its schedule or startup gates without an actual shedding intervention and no other intervention exists
- **THEN** the card SHALL NOT highlight the load's chip or mark it as shed
- **AND** it SHALL NOT auto-switch tabs or show an intervention warning dot

#### Scenario: Actual shedding remains visible during recovery
- **WHEN** an actual protection-cut load is awaiting safe restoration with demand still on
- **THEN** its SHED chip and aggregate intervention attention SHALL remain visible until restoration or explicit off demand ends the intervention

### Requirement: Executor page and Dashboard card agree on shedding
The Executor page's shedding entries SHALL use the same explicit active-intervention status as the compact Dashboard card, excluding routine scheduled-off and startup-held loads.

#### Scenario: Executor page after the change
- **WHEN** the user opens the Executor page
- **THEN** the load-balancer card reports shedding only for active shedding interventions

#### Scenario: Compact and detail views agree
- **WHEN** a status update contains both a routine off load and an actively shed load
- **THEN** both cards SHALL list only the actively shed load as shed
- **AND** the routine off load SHALL remain excluded even if its off command is true

## ADDED Requirements

### Requirement: Both tabs have the same height
The Flow and Load Balancer views SHALL reserve the height of the taller one, so switching tabs never resizes the card and neither view scrolls vertically. Both views SHALL use the same horizontal inset.

#### Scenario: Switching tabs
- **WHEN** the user switches between Flow and Load Balancer
- **THEN** the card keeps its height and no scrollbar appears
