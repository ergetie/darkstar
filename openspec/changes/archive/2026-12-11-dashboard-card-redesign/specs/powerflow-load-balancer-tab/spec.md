## ADDED Requirements

### Requirement: Load Balancer card exists only when the balancer is available
The Dashboard SHALL show the Load Balancer card, with its own header ("Load Balancer", shield icon tile, state chip), only when the load balancer reports itself enabled (`enabled` true and state not `disabled`). When load balancing is disabled or unconfigured no card and no placeholder SHALL be shown. The Power Flow card and the Load Balancer card SHALL read one shared status feed (initial REST read, `live_metrics` pushes, stale self-heal), so both show the same state.

#### Scenario: Load balancing enabled
- **WHEN** the load-balancer status reports enabled
- **THEN** the Load Balancer card is shown below the Power Flow card

#### Scenario: Load balancing disabled
- **WHEN** the status reports disabled or is unconfigured
- **THEN** no Load Balancer card is shown and the Power Flow card is unaffected

#### Scenario: Status not yet loaded
- **WHEN** the card is shown before its first status arrives
- **THEN** it shows "Loading load balancer status…"

### Requirement: Load Balancer card history lives in a details drawer
The Load Balancer card SHALL NOT show history in its body. Its DETAILS button SHALL open a slide-up drawer over the card ("DETAILS", "LAST 1 HOUR") with the last hour of every protection point and a link "Open executor" to the Executor page. History SHALL be fetched only while the drawer is open and the balancer is enabled.

#### Scenario: Drawer closed
- **WHEN** the card is shown and the drawer has not been opened
- **THEN** no history request is made

#### Scenario: Open and close
- **WHEN** the user opens the drawer and presses Escape
- **THEN** the drawer closes and focus is on the DETAILS button

#### Scenario: History of every point
- **WHEN** the drawer is open and the balancer has two protection points
- **THEN** it shows one history strip per point for the last hour

#### Scenario: Link to the Executor page
- **WHEN** the drawer is open
- **THEN** it contains a link to the Executor page

#### Scenario: Drawer behaviour
- **WHEN** the drawer is open
- **THEN** the content behind it is inert and Escape or the close button closes it
- **AND** focus returns to the DETAILS button

## MODIFIED Requirements

### Requirement: Load Balancer card shows a compact live status view
The Load Balancer card SHALL display the balancer state as a chip in its header, the same LED telemetry per protection point as the Executor page (see `load-balancer-executor-panel`), and one row of chips for the controlled devices with a DETAILS button. It SHALL NOT show a headline number. The balancer's reason SHALL be available as the state chip's tooltip and to screen readers. Shed warnings SHALL use explicit active intervention status rather than the off command.

#### Scenario: Live phase bars
- **WHEN** the Load Balancer card is shown and a phase sensor changes
- **THEN** that phase's LED bar and amps reflect the new current against the point's rating without a page refresh or waiting for the next tick

#### Scenario: Active intervention details
- **WHEN** the balancer is throttling an EV charger or shedding a load
- **THEN** its chip is highlighted with the cut, and devices running as planned are not highlighted

#### Scenario: Live updates and Executor link
- **WHEN** the Load Balancer card is displayed
- **THEN** the view SHALL update live from the same data feed as the Executor page card (initial REST fetch plus `live_metrics` WebSocket updates)
- **AND** its details drawer SHALL contain a link to the Executor page for full detail
- **AND** the card SHALL NOT contain any bypass or override control

#### Scenario: Routine off state does not draw intervention attention
- **WHEN** a load is commanded off by its schedule or startup gates without an actual shedding intervention and no other intervention exists
- **THEN** the card SHALL NOT highlight the load's chip or mark it as shed

#### Scenario: Actual shedding remains visible during recovery
- **WHEN** an actual protection-cut load is awaiting safe restoration with demand still on
- **THEN** its SHED chip and aggregate intervention attention SHALL remain visible until restoration or explicit off demand ends the intervention

## REMOVED Requirements

### Requirement: PowerFlow card gains a Load Balancer tab when load balancing is enabled
**Reason**: The Load Balancer is a separate Dashboard card; Power Flow has no tab strip.

**Migration**: See "Load Balancer card exists only when the balancer is available".

### Requirement: Card auto-switches to the Load Balancer tab once per intervention episode
**Reason**: There are no tabs to switch; the Load Balancer card is always visible while the balancer is available and its state chip shows an intervention.

**Migration**: None needed.

### Requirement: Warning indicator while an intervention is active and unseen
**Reason**: There is no tab label to carry a dot; the Load Balancer card is always visible.

**Migration**: None needed.

### Requirement: Tab selection persists like the Resources card
**Reason**: There are no tabs; the old `darkstar-powerflow-tab` preference is no longer read.

**Migration**: None needed.

### Requirement: Both tabs have the same height
**Reason**: There are no tabs; the cards are placed by the dashboard layout.

**Migration**: See `dashboard-layout`.

## RENAMED Requirements

- FROM: `### Requirement: Load Balancer tab shows a compact live status view`
- TO: `### Requirement: Load Balancer card shows a compact live status view`
