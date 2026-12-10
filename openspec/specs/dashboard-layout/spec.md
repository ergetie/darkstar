# Dashboard Layout

## Purpose

Defines the layout structure of the main dashboard page, including the three-row layout, the three-column bento and its shared card language, the removal of the lab page, and the mobile behavior of the schedule chart.

## Requirements

### Requirement: Dashboard uses a three-row layout
The dashboard at `/` SHALL consist of three vertical sections in order: (1) schedule chart row using `ChartCard`, (2) unified command bar row using `CommandBar`, (3) bento grid row. The layout SHALL be responsive and collapse to a single column on small screens.

#### Scenario: Desktop layout renders all three rows
- **WHEN** a user loads the dashboard on a large screen (lg breakpoint)
- **THEN** the page displays ChartCard at the top, CommandBar below it, and the bento grid below that

#### Scenario: Mobile layout collapses to single column
- **WHEN** a user loads the dashboard on a small screen
- **THEN** all sections stack vertically in a single column in the same top-to-bottom order

---

### Requirement: DashboardLab page is removed
The `/dashboard-lab` route, its sidebar navigation link, and its source file (`DashboardLab.tsx`) SHALL be removed from the application.

#### Scenario: Lab route is inaccessible
- **WHEN** a user navigates to `/dashboard-lab`
- **THEN** the application does not render the lab page (404 or redirect)

#### Scenario: Sidebar has no Lab link
- **WHEN** the user views the sidebar navigation
- **THEN** there is no Lab (flask) icon or `/dashboard-lab` link

---

### Requirement: Mobile chart slot selection panel
`ChartCard` SHALL show a slot info panel above the chart plot at all viewport sizes, in place of any floating tooltip. On mobile viewports (below Tailwind `md` / < 768 px), tapping a slot SHALL select it and pin the panel, and tapping the selected slot again SHALL clear the selection. The panel's contents are specified in the `chart-planned-actual-display` capability.

#### Scenario: Panel slot source
- **WHEN** the panel is shown
- **THEN** it shows the slot under the pointer on desktop, the tapped slot on mobile viewports, and the current slot when no slot is pinned

#### Scenario: Selection visuals and card height
- **WHEN** a slot is selected on mobile
- **THEN** a guide line is drawn at that slot and the panel is marked as pinned
- **AND** tapping the selected slot again clears the selection
- **AND** the panel does not change the card height when a slot is selected

#### Scenario: Mobile tap selects slot and pins the panel
- **WHEN** a user on a mobile viewport (< 768 px) taps a slot on the schedule chart
- **THEN** a guide line appears at that slot and the info panel shows that slot's time and values as pinned

#### Scenario: Mobile tap outside card clears selection
- **WHEN** a user on a mobile viewport taps outside the `ChartCard` while a slot is selected
- **THEN** the guide line disappears and the panel returns to showing the current slot

#### Scenario: No floating tooltip at any size
- **WHEN** a user interacts with the schedule chart on any viewport
- **THEN** no Chart.js floating tooltip is shown

#### Scenario: Desktop hover drives the panel
- **WHEN** a user on a desktop viewport (≥ 768 px) hovers over the plot
- **THEN** a guide line follows the pointer to the hovered slot and the panel shows that slot; when the pointer leaves the plot, the panel returns to the current slot

#### Scenario: Selection clears when the selected slot no longer exists
- **WHEN** chart data refreshes while a slot is selected on mobile and the selected index is beyond the new data
- **THEN** the selection is cleared and the panel shows the current slot

### Requirement: Mobile slot selection survives live updates
On mobile viewports, a slot selected on the `ChartCard` SHALL stay selected, with its band and values panel visible, until the user dismisses it by tapping outside the card or tapping the selected slot again. Live metric updates and other re-renders that do not change the schedule data SHALL NOT clear the selection or rebuild the chart data.

#### Scenario: Schedule data changes keep or clear selection
- **WHEN** the schedule data changes
- **THEN** the selection is kept and the panel shows the updated values if the selected index is still within the new data
- **AND** the selection is cleared if the index is no longer valid

#### Scenario: Selection stays across live metric updates
- **GIVEN** a user on a mobile viewport has tapped a slot on the schedule chart
- **WHEN** several `live_metrics` events arrive over the following 30 seconds
- **THEN** the selection band and values panel remain visible for the same slot

#### Scenario: Selection kept on data refresh
- **GIVEN** a slot is selected and the new schedule data still contains that index
- **WHEN** the schedule data refreshes
- **THEN** the same slot stays selected and the panel shows the refreshed values

#### Scenario: Selection cleared when index is no longer valid
- **GIVEN** a slot is selected
- **WHEN** the schedule data refreshes with fewer slots than the selected index
- **THEN** the selection is cleared and the panel collapses

### Requirement: Chart hour labels fit the available width
The `ChartCard` x axis SHALL show hour text labels only as often as they fit the chart's current width without overlapping, while a mark for every hour SHALL remain drawn. The decision SHALL depend on the available chart width and visible range, not on whether the viewport is classified as mobile.

#### Scenario: Label thinning steps
- **WHEN** a label for every visible hour does not fit
- **THEN** the axis shows text only for every third hour (00, 03, 06, ...)
- **AND** only for every sixth or twelfth hour if every third still does not fit

#### Scenario: All labels fit
- **WHEN** every hour label fits the available width
- **THEN** the axis keeps a label for every hour

#### Scenario: Narrow width labels every third hour
- **GIVEN** the chart shows today and tomorrow (48 hours) in a card about 350 px wide
- **WHEN** the x axis is drawn
- **THEN** hour text appears only at 00, 03, 06, 09, 12, 15, 18 and 21
- **AND** a dot mark is still drawn for every hour

#### Scenario: Wide width keeps current labelling
- **GIVEN** the chart shows 48 hours in a card about 1200 px wide
- **WHEN** the x axis is drawn
- **THEN** every hour has a text label, as before

#### Scenario: Narrow desktop window
- **GIVEN** a desktop browser window narrowed so the chart is too small for a label per hour
- **WHEN** the x axis is drawn
- **THEN** labels are thinned the same way as on a mobile viewport of the same width

#### Scenario: Labels never overlap
- **GIVEN** any chart width and zoom level that leaves at least 16 px per twelve hours
- **WHEN** the x axis is drawn
- **THEN** adjacent hour labels are at least 16 px apart

### Requirement: Dashboard bento has three equally tall columns placed by available devices
On large screens the bento SHALL have three columns of equal height, the outer two equally wide and the middle one wider (0.85 : 1.3 : 0.85): Grid & Financial on the left; Power Flow, then Load Balancer when the load balancer is available (enabled and not `disabled`), in the middle; Battery & Strategy, then EV when an EV charger is configured and the load balancer is available, on the right. The bento SHALL NOT contain a Resources or a Smart Advisor card.

#### Scenario: All devices present
- **WHEN** the load balancer is available and an EV charger is configured
- **THEN** the columns hold Grid & Financial; Power Flow over Load Balancer; Battery & Strategy over EV

#### Scenario: No load balancer
- **WHEN** the load balancer is disabled or unconfigured
- **THEN** no Load Balancer card is shown and the EV card sits under Power Flow

#### Scenario: No EV charger
- **WHEN** no EV charger is configured
- **THEN** no EV card is shown and the Battery & Strategy card fills the right column

#### Scenario: Columns are equally tall
- **WHEN** the three columns have different content heights
- **THEN** all three are as tall as the tallest, and the growing cards absorb the difference

#### Scenario: Cards collapse to one column on small screens
- **WHEN** the viewport is below the lg breakpoint
- **THEN** the cards stack in the order Power Flow, Grid & Financial, Battery & Strategy, Load Balancer, EV

#### Scenario: No Resources or Smart Advisor card
- **WHEN** a user views the dashboard
- **THEN** no Resources card and no Smart Advisor card is shown and no advice request is made by the page

#### Scenario: Growing cards
- **WHEN** a column has spare height
- **THEN** Grid & Financial, Load Balancer, Battery & Strategy and the EV card (when it sits under Power Flow) grow to fill it
- **AND** Power Flow keeps the height its width gives it

### Requirement: Dashboard cards share one card language
Every dashboard card (Schedule chart, Grid & Financial, Power Flow, Load Balancer, Battery & Strategy, EV) SHALL use the same header: a small icon tile, a tracked uppercase title and state chips or controls on the right, at a common minimum height. Content groups SHALL be hairline frames with corner brackets (`CornerFrame`) and footers SHALL be pinned to the bottom of the card with a hairline top border.

#### Scenario: Matching headers
- **WHEN** two cards are side by side
- **THEN** their headers have the same height, icon tile and title style

#### Scenario: Accent text in light mode
- **WHEN** accent-coloured text is shown on the light surface
- **THEN** it uses the dark amber `accent-ink` and is readable
