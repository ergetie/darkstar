# PowerFlow Load-Balancer Tab

## Purpose

Show live load-balancer status on the Dashboard PowerFlow card through a Load Balancer tab when load balancing is enabled, and draw attention to active interventions without changing the Executor page.

## Requirements

### Requirement: PowerFlow card gains a Load Balancer tab when load balancing is enabled
The Dashboard's PowerFlow card SHALL render a tab strip with **Flow** and **Load Balancer** tabs, styled like the Energy Resources card's tabs, when the load balancer reports itself enabled (`enabled` true and state not `disabled`). When load balancing is disabled or unconfigured, the card SHALL render exactly as it does today: the flow view only, with no tab strip.

#### Scenario: Load balancing enabled
- **WHEN** the load-balancer status reports enabled
- **THEN** the PowerFlow card shows Flow and Load Balancer tabs, with Flow content unchanged from today

#### Scenario: Load balancing disabled
- **WHEN** the load-balancer status reports disabled or is unconfigured
- **THEN** the card shows only the flow view with no tab strip, visually identical to the current card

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

### Requirement: Card auto-switches to the Load Balancer tab once per intervention episode
When the balancer state transitions from a non-intervening state (idle, paused, disabled) into an intervening state (throttling, shedding, stale-sensor fallback), the card SHALL switch the active tab to Load Balancer once, at that transition. Transitions between intervening states SHALL NOT re-trigger the switch. If the user manually switches away during an ongoing episode, the card SHALL NOT force the tab again until a new episode begins.

#### Scenario: Intervention starts
- **WHEN** the state changes from idle to shedding while the Flow tab is active
- **THEN** the card switches to the Load Balancer tab

#### Scenario: User switches back mid-episode
- **WHEN** the user returns to the Flow tab while shedding is still active, and the state later changes to throttling
- **THEN** the card stays on the Flow tab

#### Scenario: New episode after recovery
- **WHEN** the balancer returns to idle and later starts throttling again
- **THEN** the card auto-switches once more

#### Scenario: Auto-switch does not overwrite tab preference
- **WHEN** the card auto-switches to the Load Balancer tab at an intervention transition
- **THEN** the auto-switch SHALL NOT overwrite the user's persisted tab preference

### Requirement: Warning indicator while an intervention is active and unseen
While the balancer is in an intervening state and the Load Balancer tab is not the active tab, the Load Balancer tab label SHALL display a warning dot. The dot SHALL disappear when the intervention ends or the tab is viewed.

#### Scenario: Dot shown on Flow tab during intervention
- **WHEN** throttling is active and the user is on the Flow tab
- **THEN** the Load Balancer tab label shows a warning dot

#### Scenario: Dot absent when idle
- **WHEN** the balancer is idle
- **THEN** no warning dot is shown

### Requirement: Tab selection persists like the Resources card
The selected tab SHALL persist across page loads via localStorage (using the same pattern as the Resources card, key `darkstar-powerflow-tab`). A persisted Load Balancer selection SHALL fall back to the Flow view whenever the Load Balancer tab is unavailable.

#### Scenario: Persisted tab restored
- **WHEN** the user selected the Load Balancer tab and reloads the Dashboard with load balancing enabled
- **THEN** the Load Balancer tab is active

#### Scenario: Persisted tab unavailable
- **WHEN** localStorage holds the Load Balancer tab but load balancing is now disabled
- **THEN** the flow view renders with no tab strip and no errors

### Requirement: Executor page and Dashboard card agree on shedding
The Executor page's shedding entries SHALL use the same explicit active-intervention status as the compact Dashboard card, excluding routine scheduled-off and startup-held loads.

#### Scenario: Executor page after the change
- **WHEN** the user opens the Executor page
- **THEN** the load-balancer card reports shedding only for active shedding interventions

#### Scenario: Compact and detail views agree
- **WHEN** a status update contains both a routine off load and an actively shed load
- **THEN** both cards SHALL list only the actively shed load as shed
- **AND** the routine off load SHALL remain excluded even if its off command is true

### Requirement: Both tabs have the same height
The Flow and Load Balancer views SHALL reserve the height of the taller one, so switching tabs never resizes the card and neither view scrolls vertically. Both views SHALL use the same horizontal inset.

#### Scenario: Switching tabs
- **WHEN** the user switches between Flow and Load Balancer
- **THEN** the card keeps its height and no scrollbar appears
