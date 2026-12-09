# Design

## Context

`protection_point_samples` already stores per point and minute the mean and the peak current per phase, heat, relief and stale (verified in `executor/protection_history.py`; the peak is kept per minute, so the average to peak band needs no new data). The status payload (`get_load_balancer_status`) carries per point the rating, safety percentage, heat state, relief, stale phases and carries, and per device the planned and applied values. Nothing records what the balancer did to the devices over time. The Executor page uses chart.js for the history card; the radar is hand-drawn SVG.

## Goals / Non-Goals

**Goals:** one coherent Executor panel matching the approved mockups; device action history in the same minute granularity and retention as the point history; all thresholds from data.

**Non-Goals:** no change to balancer logic, no per-tick history, no export, no history ranges above 24 h in the panel (the API still allows 336 h), no change to the Dashboard card beyond phase colours.

## Decisions

**D1 Device table mirrors the point table.** `load_balancer_device_samples` with primary key (`device_key`, `sampled_at`) and an index on `sampled_at`. Columns: `device_type` (charger, shed, battery), `name`, `state`, `planned`, `applied`, `measured` (REAL, nullable), `phase_mode` (INT), `relief_1p`, `phase_1_line`, `failsafe`, `paused` (INT flags, `phase_1_line` nullable) and `reason` (TEXT, at most 200 characters). Units follow the type: A for chargers, W for the battery and for the shed load's restore power. Alternative considered: JSON payload column; rejected because retention, range queries and tests stay simple with typed columns.

**D2 Aggregation keeps interventions.** Per minute and device: `planned` = max, `applied` = min, `measured` = mean of non-null readings, flags = any, `state`, `phase_mode`, `phase_1_line` and `reason` = last non-empty value. Max planned and min applied mean a cut for one tick is visible in the minute; the mean would hide it. A paused charger has `applied` null (not zero) and `paused` set. A shed load stores `applied` 1 when on for all ticks and 0 when off at any tick, with state `on`, `off` or `shed` (`actively_shedding`). The fail-safe flag is the `stale_fallback` state of the device. Bucketing in the API uses the same rules over a bucket.

**D3 Recorder takes the serialized status.** The new `DeviceHistoryRecorder` is fed the payload of `get_load_balancer_status()` (called right after the balancer status is stored), because that payload already merges the planned targets, measured draw, phase mode and relief reasons. It writes finished minutes with `session.merge` and never raises, exactly like the point recorder; failures are logged once per cause.

**D4 API.** The existing history endpoint gets a `devices` field; same `hours` parameter and bucketing; no new endpoint, so the panel needs one request.

**D5 Panel structure.** `LoadBalancerStatusCard` keeps fetching (status socket, config for the give-way order, history every 60 s) and renders a presentational `LoadBalancerPanel` that the design system showcase also uses with fixtures. Pure helpers (`lib/loadBalancerPanel.ts`) build the reason line, badges, series, gaps, relief spans, heat cells, tooltip rows and device lanes, and are unit tested.

**D6 SVG at 1:1 text scale.** Charts measure their column with `ResizeObserver` and compute the plot width in pixels instead of scaling a fixed viewBox, so text stays readable on mobile. Charts and lanes share the same left gutter and right label area, so the time axes align. Fallback width 820 when no layout exists (tests). Glow filter ids use `useId`; glow classes exist only in dark mode (`radar-glow`).

**D7 One hover state.** The panel keeps the hovered time; every chart and lane draws the crosshair at it, and only the pointed chart shows the tooltip. Touch sets it on pointer down and move and a tap outside clears it.

**D8 Chips and popovers.** A chip is a button with `aria-describedby` to a popover element; hover, focus and click toggle it (click for touch). Esc and outside click close.

**D9 chart.js card removed.** `ProtectionHistoryCard` and `FuseHeatStatus` are removed (their data helpers are replaced by the panel helpers); the 7 d and 14 d range buttons disappear from the UI, the API keeps them.

**D10 Shed grey.** The status does not expose a load's real on/off, only the balancer's decision, so "grey off" means the balancer has the load off without actively shedding (`off`), and no data stays blank.

**D11 Wizard step reuses the settings data model.** The step edits `load_balancing.protection_points` (the same list, shape and helpers as the settings editor: `pages/settings/protectionPoints.ts`) and `load_balancing.enabled`; nothing parallel is stored. The grid section is the point with position `grid`; when none exists, the point with id `main` (what the boot migration creates, position `unspecified` with its own `rating_a`) is adopted as is and keeps its rating; a new point is created as `main` with position `grid`. Its rating is shown read-only from `system.grid.main_fuse_a` (set in My system). Further points are the others (position house or unspecified, own rating). The device toggles write `not_carried` (keys `charger:<id>`, `shed:<id>`, `battery`) for the chargers, water heaters and battery configured in earlier steps; give-way order, margin and ramp-up stay in Settings.

**D12 Readiness per sensor.** Like the EV phase sensors, each point phase sensor gets its own check (id `lb_point_<point id>_<l1..l3>`, group `load_balancing`, message prefixed with the point name): fail when unset, missing, unavailable or with a unit that is not A, W or kW; warn when stale (`last_reported`, else last update, older than `load_balancing.sensor_stale_after_s`) and when unitless (the registry's unit action); a user-chosen unit passes. The age comes from one HA state read per distinct entity (discovery carries no timestamps). Disabled load balancing yields one skipped check.

**D13 Unit choice for point sensors.** The registry entry `point_phase_power` (report_unitless true: a unitless point sensor is neither amps nor power and the balancer skips it) expands `load_balancing.protection_points[*].phase_sensors.l1..l3` (the expander resolves dotted paths inside list entries) and applies while load balancing is enabled. A reported unit wins; the choice is used only when Home Assistant reports none, in the balancer's reading and in the save validation of unrecognised units.

**D14 Point names in reasons.** One helper names a phase as `L2` with a single point and `Grid L2` with several, for the points of the current scope that are flagged (urgent, overloaded or pending relief). The old trailing ` [Grid]` note stays for texts that do not name the point themselves. Stale texts already carried the point. A single point keeps today's wording exactly.

**D15 Wizard fills the give-way order, append only.** The balancer acts only on devices in `load_balancing.give_way_order` (and `load_balancing.loads` for on/off entries), so enabling it in the wizard without filling both leaves nothing that gives way. A pure helper (next to `protectionPoints.ts`) takes the wizard config and returns the order and loads to save: the user's existing entries stay as they are in their position (never removed, never reordered, stale ones included untouched), and each device that is configured in earlier steps, carried by at least one point (`carriesDevice` on any point) and not yet listed is appended. A device unticked on every point is not added. No default order exists for a fresh config (`give_way_order` defaults to `[]`, `auto_include_devices` to false), so the user decided one: battery grid charging first, then water heaters (shed), then binary EV chargers (shed), then current-type EV chargers last, each group in configuration order. Rationale: pausing battery grid charging only shifts a cheap-hour charge, while an EV usually has a deadline, so it gives way last. Entry shapes are those the Settings editor writes: `{kind: charger, id}` for a `type: current` charger, `{kind: shed, id}` plus a `loads[]` entry for a binary charger (`device_type: ev_charger`, `phases` from the charger, default `[1, 2, 3]`) or a water heater (`device_type: water_heater`, `phases: []`, the wiring lives on the heater), `{kind: battery, id: battery}` when the system has a battery. An existing `loads[]` entry for the device is kept. The step runs the helper whenever load balancing is on and writes the result into the wizard config (so the review's changed values list it) and shows the resulting order in one line; reordering stays in Settings. The save validation already accepts these shapes (entries reference known devices), so no backend change is needed.

## Risks / Trade-offs

- A busy 24 h chart with four points draws ~2000 SVG rects → heat cells of the same tone are merged into runs.
- More rows per minute (devices) → still bounded by retention, one row per device per minute, pruned in batches.
- Recorder reads the payload dict → covered by a test that feeds the real serializer output shape.

## Migration Plan

Alembic revision `f7a9c1d3e5b2` after `e5c7a9b1d3f4`, idempotent create, drop on downgrade. Rollback: downgrade drops the table; no other data is touched.
