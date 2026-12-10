# ev-dashboard-card Specification

## Purpose
Define the dashboard EV card: per-charger goal pill and LED target bar, progress and status display, and at-risk and prerequisite hints, so users can set and monitor EV charging goals.

## Requirements

### Requirement: EV card shows progress and status
The EV card SHALL display, per charger, a readout "SoC -> target" with a percent-of-goal figure, the LED target bar whose lit cells show the state of charge (the delivered share of the goal for a charger without a SoC sensor), a Delivered Today value, a Remaining Need value, a status chip (shown in capitals) and a planned per-day estimate, as specified in the scenarios below.

#### Scenario: On-track goal
- **WHEN** the charger is progressing toward its target within the deadline
- **THEN** the status chip SHALL read "On track" and the lit cells and percent of goal SHALL reflect SoC relative to target

#### Scenario: Delivered exceeds remaining need
- **WHEN** Delivered Today is 22 kWh but SoC is 50% with an 80% target
- **THEN** the progress SHALL be below 100% and consistent with the remaining need

#### Scenario: Goal complete
- **WHEN** SoC is at or above target
- **THEN** the status chip SHALL read "Complete" and progress SHALL be 100%, without showing a "Target 0.0 kWh (0% of goal)" label

#### Scenario: Behind
- **WHEN** the ready-by has passed (or is unreachable) with energy still required
- **THEN** the status chip SHALL read "Behind" and SHALL show the remaining kWh

#### Scenario: Mixed known and estimated days
- **WHEN** `planned_by_day` has today `known` 0 kWh, tomorrow `known` 8 kWh, and D+2 `estimated` 14 kWh
- **THEN** three chips SHALL render; the first two solid and the third de-emphasised with "est."

#### Scenario: No goal or no plan
- **WHEN** `planned_by_day` is empty or absent
- **THEN** the per-day section SHALL be hidden

#### Scenario: Progress bar computation
- **WHEN** the EV card shows a charger's progress
- **THEN** the percent of goal SHALL be computed as current SoC divided by the target SoC (clamped 0-100%) for chargers with a SoC sensor, and as delivered kWh divided by required kWh (clamped 0-100%) for chargers without one
- **AND** the figure SHALL never show 100% from missing data

#### Scenario: Delivered Today and status badge
- **WHEN** the EV card shows a charger's status
- **THEN** it SHALL show "Delivered Today" as an informational kWh value that does not drive the progress for chargers with SoC
- **AND** it SHALL show a status chip (`on_track` / `behind` / `complete` / `idle` / `paused_by_load_balancer`)

#### Scenario: Planned per-day chips
- **WHEN** the EV card shows the planned per-day estimate from `planned_by_day`
- **THEN** it SHALL render one chip per day from today through the deadline day, showing the planned kWh
- **AND** chips with `basis: "known"` SHALL render solid
- **AND** chips with `basis: "estimated"` SHALL render visually de-emphasised with an "est." label and a tooltip explaining that the value is based on forecast prices
- **AND** today's chip SHALL be highlighted
- **AND** the section title SHALL read "Planned per day", not "Upcoming Daily Quotas"

### Requirement: EV card surfaces the Excess-PV priority-list prerequisite (surplus absorption off)
Surplus-PV absorption requires the charger to be listed as an `ev` entry in `excess_pv.priority[]` (configured under Settings → Advanced → "Excess PV Dispatch"). For a current-type charger not found in that list, the EV card SHALL show a non-blocking hint "Surplus PV off — add this charger to Excess PV priority" with a jump-link to that Advanced editor in the goal dropdown, and a "Surplus PV off" chip in the card footer for a charger with a goal.

#### Scenario: Current-type charger missing from priority list
- **WHEN** a configured current-type charger is not referenced by any entry in `excess_pv.priority[]`
- **THEN** the EV card SHALL show the "Surplus PV off" hint with a jump-link to the Advanced "Excess PV Dispatch" editor

#### Scenario: Jump-link works under HA Ingress
- **WHEN** the app is served under an HA Ingress path prefix and the user clicks the jump-link
- **THEN** navigation SHALL stay within the app (client-side route including the basename), not a full-page load to an absolute `/settings` URL

#### Scenario: Binary charger shown an informational limit
- **WHEN** a configured charger has `type: binary`
- **THEN** the EV card SHALL display an informational note that binary chargers cannot absorb surplus (a current-type charger is required) and SHALL NOT show the "add to Excess PV priority" jump-link

#### Scenario: Current-type charger already in priority list
- **WHEN** a configured current-type charger is referenced by an `ev` entry in `excess_pv.priority[]`
- **THEN** the EV card SHALL show no "off" hint (absorption is on, and the footer chip reads "Surplus PV")

#### Scenario: Jump-link uses client-side routing
- **WHEN** the EV card shows the jump-link to the Advanced editor
- **THEN** the jump-link SHALL use client-side routing (React Router `Link`, honoring the router basename) so it works under HA Ingress
- **AND** raw anchors that trigger full-page navigation are a defect

#### Scenario: Binary charger surplus note
- **WHEN** the EV card shows a binary charger (which can never absorb surplus)
- **THEN** it SHALL instead show an informational note that binary chargers cannot absorb surplus and that a current-type charger is required for free-PV charging

### Requirement: Paused-by-load-balancer status wording
When the fuse balancer is limiting the EV, the EV card's status badge SHALL name the load balancer instead of showing "behind on target", so the user understands the goal isn't failing — the fuse, a physical constraint, is the authority. The badge SHALL read "Throttling by Load Balancer" (warn tone) while the charger's current is reduced, "Paused by Load Balancer" (water tone) while charging is paused, and "Load Balancer Fail-Safe" (bad tone) while the stale-sensor fail-safe holds charging.

#### Scenario: Balancer actively throttling the EV
- **WHEN** the load balancer reports state `throttling` for this charger
- **THEN** the badge SHALL show "Throttling by Load Balancer" in the warn tone
- **AND** the underlying goal progress SHALL continue to be tracked but not surfaced as "behind"

#### Scenario: Balancer pauses the EV
- **WHEN** the load balancer reports state `paused` for this charger
- **THEN** the badge SHALL show "Paused by Load Balancer" in the water tone

#### Scenario: Stale-sensor fail-safe active
- **WHEN** the load balancer reports state `stale_fallback` for this charger
- **THEN** the badge SHALL show "Load Balancer Fail-Safe" in the bad tone (not "On track")

#### Scenario: Headroom recovers
- **WHEN** the balancer resumes the EV (headroom healthy)
- **THEN** the badge SHALL revert to the underlying `on_track` / `behind` / `complete` / `idle` status

#### Scenario: Badge keyed on actual balancer states
- **WHEN** the badge reflects the load balancer's state
- **THEN** it SHALL key on the balancer's actual per-EV states (`throttling`, `paused`, and `stale_fallback`), not on non-existent state names
- **AND** `stale_fallback` (charging halted by the stale-sensor fail-safe) SHALL be surfaced as a paused-style badge, never as "on track"

#### Scenario: Badge reverts when headroom returns
- **WHEN** headroom returns
- **THEN** the badge SHALL revert to the underlying goal status (`on_track` / `behind` / `complete` / `idle`)

### Requirement: Card state truthfully mirrors server state
The EV charging card SHALL derive its view/edit mode and displayed values from the current server-provided charger props on every render — never from a one-shot initialization.

#### Scenario: Goal cleared elsewhere
- **WHEN** the goal is cleared from another browser or via HA and the card refreshes
- **THEN** the card SHALL show the "no goal" state (not a default 80%/07:00 goal with a progress bar)

#### Scenario: No revert flash after save
- **WHEN** the user saves target 90% and the refetch takes 2 seconds
- **THEN** the card SHALL display 90% throughout (no flash back to the previous value)

#### Scenario: Error state recovers
- **WHEN** one chargers fetch fails and a later fetch succeeds
- **THEN** the error message SHALL be replaced by the fetched content

#### Scenario: Re-planning after a save
- **WHEN** the user saves a new goal and the server reports `plan_pending: true`
- **THEN** the card SHALL show "Re-planning…" with the new goal values
- **AND** SHALL NOT show the previous plan's status badge, remaining need or `planned_by_day` chips

#### Scenario: New plan arrives
- **WHEN** `schedule_updated` is received and the refetch reports `plan_pending: false`
- **THEN** the card SHALL show the new plan's values and status

#### Scenario: Re-plan fails
- **WHEN** a `planner_error` is received while the card shows "Re-planning…"
- **THEN** the card SHALL show that the re-plan failed instead of the pending indicator

#### Scenario: Card state derived from server props
- **WHEN** the EV charging card renders
- **THEN** when the server reports no goal, the card SHALL show the no-goal editing state (never a phantom goal built from local defaults)
- **AND** after a save, the card SHALL show the submitted values and SHALL NOT transiently revert to pre-save values while the refetch is in flight
- **AND** fields cleared server-side SHALL reset locally rather than leaking into the next edit session

#### Scenario: Fetch errors and concurrent fetches
- **WHEN** the card fetches charger data
- **THEN** a failed charger fetch SHALL surface an error that is cleared on the next successful fetch
- **AND** concurrent fetches SHALL be guarded so a stale response never overwrites a newer one

#### Scenario: Re-planning indicator while plan is pending
- **WHEN** the server reports `plan_pending: true` for a charger
- **THEN** the card SHALL show a "Re-planning…" indicator
- **AND** it SHALL NOT display plan-derived values from the previous plan (delivered/remaining, status badge, `planned_by_day` chips)
- **AND** the goal values themselves SHALL remain visible

#### Scenario: Planner failure while plan was pending
- **WHEN** a planner failure is reported while a plan was pending
- **THEN** the card SHALL show that the re-plan failed
- **AND** it MAY show the previous plan's values marked as stale

### Requirement: All date logic uses the user's local calendar
Date defaults, "today" comparisons, and weekday labels in the EV card SHALL be computed in the browser's local timezone (and quota-schedule keys interpreted as planner-local dates). UTC-based helpers (`toISOString().slice(0,10)`, `new Date("YYYY-MM-DD")` for display) SHALL NOT be used for calendar logic.

#### Scenario: Default date near midnight
- **WHEN** a user in Europe/Stockholm opens the specific-date picker at 00:30 local time
- **THEN** the default "tomorrow" SHALL be the next local calendar day (not today)

#### Scenario: Today's quota chip highlighted
- **WHEN** the quota schedule contains an entry for the current local date
- **THEN** that entry SHALL be highlighted as today, including between local midnight and UTC midnight

### Requirement: Card indicates planned charging awaiting plug-in
When the server reports `assumed_plugged: true` for an unplugged charger with an active goal, the card SHALL show that charging is planned and awaiting plug-in, including the first planned charging time, and that the planned charging does not affect the house battery while the car is away.

#### Scenario: Unplugged car with a goal
- **WHEN** the charger is unplugged and the plan schedules goal charging from 22:00
- **THEN** the card SHALL show "Planned from 22:00 — plug in the car" (or equivalent wording)
- **AND** SHALL state that the house battery is not affected while the car is away

### Requirement: EV card colours use theme tokens
Status chips, the HA-driven chip, the keep-enabled indicator and the surplus-PV hints on the EV card SHALL use design-system colour tokens (good, warn, water) rather than fixed palette colours, so they are readable in both light and dark themes. Accent-coloured text SHALL use the `accent-ink` token and text on gold (accent) buttons SHALL be dark in both themes.

#### Scenario: Hints readable in light mode
- **WHEN** the theme is light and the surplus-PV hint is shown
- **THEN** its text and border use the theme's warning or good colour and are readable on the light background

#### Scenario: Dark text on gold buttons
- **WHEN** the "Configure Goal" button is shown
- **THEN** its label uses the on-accent (dark) text colour

### Requirement: EV card shows goal controls per charger (no modes)
For each configured charger the EV card SHALL render a goal pill ("By 07:00 · Once", or "Set goal" without a goal) that opens a "Charge goal" dropdown, and an LED target bar. Edits in the dropdown stay in a draft until Save goal; Escape or a click outside closes it and returns focus to the pill. **No "EV-before-battery priority" checkbox** exists: surplus ordering is owned by the shipped `excess_pv.priority[]` list (home battery implicitly first via `soc_threshold_percent`).

#### Scenario: Set a daily goal
- **WHEN** the user sets target 80%, ready-by 07:00, repeat "Daily" and saves
- **THEN** the frontend SHALL call `POST /api/ev/chargers/{id}/schedule` with those values

#### Scenario: One-off goal
- **WHEN** the user selects repeat "Once"
- **THEN** a date input SHALL appear and SHALL be sent as `ready_by_date` with `repeat: none`
- **AND** a date and time that have already passed SHALL be refused before saving, or replaced by the next 07:00-style deadline when the target is changed from the bar

#### Scenario: Keep-on-after-target toggle
- **WHEN** the user toggles keep-charger-on-after-target and saves
- **THEN** the frontend SHALL send `keep_on_after_target` with the write

#### Scenario: Target set from the bar
- **WHEN** the user drags the target bar to 70 % and releases
- **THEN** the goal is saved with target 70 % and the other fields unchanged, and nothing is saved while the drag is in progress

#### Scenario: Bar grows with the card
- **WHEN** the card is wide enough for more than 20 LEDs
- **THEN** the bar has more cells and the target stays a multiple of 5 %

#### Scenario: Multiple chargers
- **WHEN** more than one charger is configured
- **THEN** the EV card SHALL render an independent goal pill, bar and status per charger

#### Scenario: No mode dropdown and controls write the schedule
- **WHEN** the EV card renders a charger's controls
- **THEN** there SHALL be no "daily vs multi-day" mode dropdown
- **AND** saving or clearing a goal SHALL call the schedule write API

#### Scenario: Dropdown contents
- **WHEN** the dropdown is open
- **THEN** it offers a target stepper (steps of 5 %, 10 to 100 %, default 80), a ready-by time, a repeat selector (Once, Daily, Weekdays, Weekends, Every N days), a date only for Once, a number of days only for Every N days, a keep-on-after-target toggle, the surplus-PV status, Save goal and, with a goal, Clear goal

#### Scenario: Keyboard on the bar
- **WHEN** the bar has focus and the user presses an arrow key, Home or End
- **THEN** the target steps by 5 % or jumps to the limit and is saved shortly after the last key press

#### Scenario: Bar without a goal
- **WHEN** the user sets a target on a charger without a goal
- **THEN** a goal is created with ready-by 07:00 and repeat once

#### Scenario: Pointer mapping
- **WHEN** the pointer is at a fraction f of the bar
- **THEN** the target is ceil(f x 20) x 5 percent whatever the bar length

### Requirement: EV card indicates HA-driven values
When a goal field is currently driven by Home Assistant (`source: "ha"`), the EV card SHALL indicate that with an "HA-Driven" chip in its header.

#### Scenario: HA-driven indicator
- **WHEN** a charger's goal `source` is `"ha"`
- **THEN** the card SHALL show the HA-Driven chip

### Requirement: EV charging has its own dashboard card
When an EV charger is configured (`has_ev_charger`) the Dashboard SHALL show an "EV Charging" card, placed per `dashboard-layout`, without tabs or a persisted tab preference. The card SHALL have its own charger list and one section per charger that is not externally controlled, divided by hairlines and titled by the charger's name when there is more than one.

#### Scenario: Charger configured
- **WHEN** `has_ev_charger` is true and a charger is visible
- **THEN** the EV card shows that charger's section

#### Scenario: No charger
- **WHEN** `has_ev_charger` is false
- **THEN** no EV card is shown

#### Scenario: Externally controlled charger
- **WHEN** a charger is externally controlled
- **THEN** it has no section in the card

#### Scenario: Loading and empty states
- **WHEN** the chargers are loading, failed to load or none is enabled
- **THEN** the card shows the matching message under its header

#### Scenario: Message texts
- **WHEN** the chargers are loading
- **THEN** the card reads "Loading chargers…"
- **WHEN** loading failed and no charger is known
- **THEN** it shows the error text
- **WHEN** no charger is visible
- **THEN** it reads "No EV chargers enabled or configured."

### Requirement: Chargers share the EV card and fill its height
With one charger the section SHALL fill the card's height, with its footer (keep-on, surplus-PV chip, once-date) pinned to the bottom. With several chargers the sections SHALL be stacked in the card. Goal editing happens in the goal dropdown, so no action buttons are pinned in the card.

#### Scenario: One charger
- **WHEN** one charger is shown in a card taller than its content
- **THEN** the footer stays at the bottom of the card

#### Scenario: Several chargers
- **WHEN** several chargers are shown
- **THEN** their sections are stacked and divided by hairlines
