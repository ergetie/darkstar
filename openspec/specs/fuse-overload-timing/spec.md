# Spec: Fuse Overload Timing

## Purpose

Defines per-phase thermal fuse protection (one heat model per protection point), preset and custom time-current curves, cooling gates, configuration and settings for load balancing.

## Requirements

### Requirement: Time-based fuse overload model
The fuse heat model SHALL be the default implementation of the pluggable reduction trigger of `phase-load-balancing` ("Reduction triggering is pluggable"). It SHALL decide from per-phase accumulated heat against a fuse time-current curve when any controlled load must give way, and SHALL be the only place overload is detected (no instant trigger, pause delay or severe-overload threshold remains). Heat SHALL be measured against `main_fuse_a`.

#### Scenario: Other balancer mechanisms are unchanged
- **WHEN** the heat model replaces the instant trigger
- **THEN** the give-way order, the pending-increase ledger, the shared room gate, step pacing and the fresh-sample guard SHALL behave as before

#### Scenario: One model for all loads
- **WHEN** a phase's accumulated heat reaches the action threshold
- **THEN** the trigger SHALL report relief for that phase and the balancer SHALL give way using the existing `give_way_order` (battery, EV, water heater by default), identically for every load kind
- **AND** the relief amount SHALL be the momentary reading minus the target margin limit (`main_fuse_a` x `target_margin_percent`), not merely the excess over `main_fuse_a`, so the phase drops below 1.0x and cools

#### Scenario: Over the rating but below the action condition
- **WHEN** a phase is over `main_fuse_a`, its heat is below the action threshold and the immediate-cut condition does not hold
- **THEN** no load SHALL be reduced, shed or paused for that phase

#### Scenario: Trigger output
- **WHEN** the action condition or the immediate-cut condition holds on a phase
- **THEN** the trigger SHALL return relief equal to the momentary reading minus the target margin limit (0 when the reading is already at or below it), flagged urgent only when the immediate-cut condition holds
- **AND** the urgent flag SHALL bypass the hold for unmeasured relief (for example a shed entry above gave way this tick) but SHALL NOT bypass the one-cut-per-fresh-sample and bounded response guards
- **AND** no other code path SHALL decide, delay or escalate a reduction by comparing readings with the fuse rating

#### Scenario: Heat is evaluated once per tick
- **WHEN** a tick runs
- **THEN** the model SHALL update each fresh phase with the real time since that phase's previous update, before the relief for that tick is computed
- **AND** when that time is longer than `max(120 s, 2 x executor.interval_seconds)` the whole elapsed time SHALL be treated as a gap (see "Gaps and unknown readings cool conservatively") and the current reading SHALL NOT be integrated for that tick

#### Scenario: Margin is the target, not the fuse
- **WHEN** heat triggers a reduction
- **THEN** `target_margin_percent` SHALL be the level the phase is brought down to, and the ramp-up and restore target

#### Scenario: Margin does not build heat
- **WHEN** a phase is above `target_margin_percent` of `main_fuse_a` but not above `main_fuse_a`
- **THEN** no heat SHALL build and no load SHALL be reduced because of the margin

#### Scenario: Power-mode sensors use converted current
- **WHEN** a phase sensor is in power mode
- **THEN** the heat model SHALL use the current converted by `power_to_current_a`, the same value the headroom check uses

### Requirement: Fuse presets and curves
The `Typ C` preset SHALL be the default; `Diazed gG` and `Custom` SHALL also be offered. Curves SHALL be in multiples of the rated current (In), so one curve per preset covers every fuse size, SHALL be interpolated log-log between points, and SHALL build no heat below the preset's first timed point. All values are read from manufacturer graphs with about +/-30% accuracy and SHALL be documented as such, with the anchor values below marked as assumptions.

#### Scenario: Typ C curve points
- **WHEN** the preset is Typ C
- **THEN** the curve SHALL use the fastest edge of the EN 60898 band (Hager technical sheet SE_TECHAPP_28-04-2015_31_DVB.pdf, read from graph, +/-30%): 1.13x about 1 h (first timed point; assumption: treated as exactly 1 h, it is "no trip for 1 h or more" in the graph); 1.2x about 1 h; 1.3x about 20 min; 1.5x about 5 min; 2x about 30 s; 3x about 4 s; 5x or more instant (assumption: 0.1 s at 5x for interpolation between 3x and 5x)

#### Scenario: Diazed gG curve points
- **WHEN** the preset is Diazed gG
- **THEN** the curve SHALL use one typical melt line (Hager SE_TECHAPP_28-04-2015_21_SMAELTSAEKRINGAR.pdf, read from graph, +/-30%): 1.25x treated as 4 h (first timed point; assumption, the graph says "never"); 1.6x about 1 h; 1.8x about 15 min; 2.5x about 100 s; 4x about 10 s
- **AND** above 4x the curve SHALL continue along the log-log slope of the 2.5x to 4x segment (assumption)

#### Scenario: Typ C is the default
- **WHEN** no preset is configured
- **THEN** the balancer SHALL use the Typ C curve

#### Scenario: Log-log interpolation
- **WHEN** a phase reads 1.75x on the Typ C curve
- **THEN** the trip time SHALL be the log-log interpolation between the 1.5x (300 s) and 2x (30 s) points

#### Scenario: Custom curve from two points
- **WHEN** the preset is Custom
- **THEN** the curve SHALL be the log-log line through the two entered points, with no heat below the point with the lower overload and extension along the same line above the point with the higher overload
- **AND** the two points SHALL be prefilled from Typ C (130 % at 1200 s and 300 % at 4 s)

### Requirement: Safety percentage
The balancer SHALL act when accumulated heat reaches safety% of the trip time. `load_balancing.fuse_safety_percent` SHALL be a number from 50 to 100. When unset, the default SHALL follow the preset: Typ C 80, Diazed gG 65, Custom 80.

#### Scenario: Default follows the preset
- **WHEN** `fuse_safety_percent` is unset and the preset is Diazed gG
- **THEN** the effective safety % SHALL be 65

#### Scenario: Explicit value wins
- **WHEN** `fuse_safety_percent` is 70 and the preset is Typ C
- **THEN** the effective safety % SHALL be 70

#### Scenario: Action at safety-scaled heat
- **WHEN** the effective safety % is 80 and a phase's heat reaches 80% of the trip time
- **THEN** the balancer SHALL give way

### Requirement: Immediate cut without a fixed multiple
The trigger SHALL flag relief urgent and call for relief in the same tick when the safety-scaled trip time at the current overload multiple (trip time times safety%) is shorter than one reading interval, where the reading interval is `executor.interval_seconds`. No fixed overload multiple SHALL be used.

#### Scenario: Large overload
- **WHEN** `executor.interval_seconds` is 15 and the safety-scaled trip time at the current reading is 10 s
- **THEN** the trigger SHALL call for urgent relief in that tick without waiting for heat to accumulate

#### Scenario: Interval guidance
- **WHEN** `config.default.yaml` documents `load_balancing`
- **THEN** it SHALL keep advising `executor.interval_seconds` of 15 s or less when load balancing is enabled, because the immediate-cut rule and heat integration use that interval

### Requirement: Stale or missing readings bypass the model
When a phase reading is missing or stale per `sensor_stale_after_s`, the model SHALL NOT call for relief on it and SHALL NOT delay or replace the existing stale-sensor fail-safes (EV charger and battery to minimum at once, pause after `resume_delay_s`). Heat SHALL NOT build from such a reading; the stale period SHALL be cooled conservatively when a fresh reading returns (see "Gaps and unknown readings cool conservatively").

#### Scenario: Stale phase
- **WHEN** a phase sensor is stale while its last reading was over `main_fuse_a`
- **THEN** no relief SHALL be called from the model and the charger and the battery SHALL follow their stale fail-safe (minimum at once, pause after `resume_delay_s`), without waiting for heat
- **AND** the heat shown for that phase SHALL stay at its last value until a fresh reading returns

#### Scenario: Heat resumes with fresh readings
- **WHEN** the phase reading becomes fresh again after 600 s of staleness on a Typ C phase with 80% heat
- **THEN** the first fresh reading SHALL apply the 600 s of cooling at the assumed rating and SHALL NOT integrate that reading itself for the stale period

### Requirement: Heat floor while relief is needed
While the trigger calls for relief on a phase, that phase's heat SHALL be held at no less than the safety percentage, so cooling after a cut always starts from the action threshold.

#### Scenario: Urgent cut does not skip cooling
- **WHEN** a large overload causes an urgent cut while L1 heat is only 20%
- **THEN** L1 heat SHALL be raised to the safety percentage at that tick
- **AND** L1 heat SHALL cool from there once relief is no longer called, and loads on L1 SHALL ramp back or restore only under "Increases follow the relief trigger"

### Requirement: Battery uses the same trigger
The house battery's grid-charge cut SHALL use the same trigger as the other loads, including while it holds for unmeasured relief. The cut size SHALL come from the relief amount and the reducible grid charge, never from a lagging measured charge. Stale phases follow the battery stale fail-safe.

#### Scenario: Battery waits for the trigger
- **WHEN** a battery phase is over `main_fuse_a` and the trigger does not call for relief
- **THEN** the battery grid-charge cap SHALL NOT be cut

#### Scenario: Battery cut ignores lagging measured charge
- **WHEN** the trigger calls for relief while the measured battery charge still lags the cap
- **THEN** the cap SHALL be cut by the relief amount limited to the reducible grid charge, and the measured charge SHALL only limit the relief credited to the pool

#### Scenario: Battery holding for unmeasured relief
- **WHEN** a shed entry above the battery gave way this tick, or a cut on the phase still awaits its response, and the trigger does not flag the battery's phases urgent
- **THEN** the battery SHALL hold its cap; if the trigger flags a phase urgent and no response is awaited on it, the battery SHALL be cut in the same tick

#### Scenario: Stale battery phase
- **WHEN** a battery phase is stale
- **THEN** the cap SHALL drop to the profile minimum charge value at once and grid charging SHALL pause after `resume_delay_s`, whatever the heat on that phase

### Requirement: Fuse configuration keys
The `load_balancing` config SHALL support `fuse_preset` (`typ_c` | `diazed_gg` | `custom`, default `typ_c`), `fuse_safety_percent` (see "Safety percentage") and `fuse_custom_points` (a list of exactly two points, each with `overload_percent` from 101 to 1000 and `time_s` from 0.5 to 86400). Validation failures SHALL name the key and its valid range.

#### Scenario: Custom points are used only for Custom
- **WHEN** `fuse_preset` is not `custom`
- **THEN** `fuse_custom_points` SHALL be ignored

#### Scenario: Defaults
- **WHEN** none of the fuse keys are configured
- **THEN** the balancer SHALL use `typ_c` with an effective safety of 80

#### Scenario: Invalid safety percent
- **WHEN** a user saves `fuse_safety_percent: 40`
- **THEN** validation SHALL fail naming `load_balancing.fuse_safety_percent` and its 50-100 range

#### Scenario: Custom points ordering
- **WHEN** the preset is `custom` and the higher-overload point does not have the shorter time
- **THEN** validation SHALL fail naming `load_balancing.fuse_custom_points`; the point with the higher `overload_percent` must have the strictly shorter `time_s`

#### Scenario: Custom point out of range
- **WHEN** a point has `overload_percent: 100` or `time_s: 100000`
- **THEN** validation SHALL fail naming the key and its valid range

### Requirement: Removed settings
`load_balancing.pause_debounce_s` and `load_balancing.severe_overload_percent` SHALL be removed from `config.default.yaml`, the config loader, the API validator, the settings UI and the tests. Existing configs are cleaned by the startup sweep specified in `config-migration` "Remove balancer pause-delay and severe-overload settings".

#### Scenario: Old keys are ignored
- **WHEN** a config still contains either key
- **THEN** the loader and the validator SHALL ignore it without error or warning until the sweep removes it

### Requirement: Fuse settings UI
The load-balancing settings UI SHALL follow `docs/design-system/AI_GUIDELINES.md` and SHALL show a preset select, the safety % and, only when Custom is selected, the two custom points (overload % and time).

#### Scenario: Custom points visibility
- **WHEN** the preset select is not Custom
- **THEN** the custom point fields SHALL NOT be shown

#### Scenario: Safety placeholder
- **WHEN** `fuse_safety_percent` is unset
- **THEN** the field SHALL show the preset default (80, 65 or 80) as its placeholder

#### Scenario: Removed fields gone
- **WHEN** the section is displayed
- **THEN** it SHALL NOT show a pause delay or an immediate-pause field

### Requirement: Live fuse characteristic graph
The Overload Handling section SHALL show a responsive, accessible live characteristic graph for every preset, with logarithmic axes and labelled fuse-trip and safety-scaled cold-start threshold curves matching the executor model. It SHALL explain approximation and response limits.

#### Scenario: Curve axes and model agreement
- **WHEN** any preset is selected
- **THEN** logarithmic axes SHALL show current as a multiple of rated fuse current, and time in seconds
- **AND** the labelled curves SHALL use the executor's anchors and log-log interpolation
- **AND** the graph SHALL NOT imply guaranteed fuse protection

#### Scenario: Unsaved curve edits
- **WHEN** the user changes preset, safety percentage or custom points before saving
- **THEN** the preview SHALL immediately reflect those inputs and the preset-dependent safety default when safety is unset
- **AND** invalid or incomplete custom points or safety values SHALL show an explanation instead of an invalid curve

#### Scenario: Approximation and thermal history
- **WHEN** the graph is displayed
- **THEN** the safety-scaled curve SHALL be labelled as a cold-start threshold at constant current
- **AND** the UI SHALL explain that retained heat from repeated overloads can cause earlier intervention and that actual response depends on sensor updates, executor timing and equipment
- **AND** preset curves SHALL disclose graph-derived approximately ±30% accuracy and the assumed first/instantaneous anchors and extension rules
- **AND** no finite timed-heating curve SHALL be drawn below the first timed point

### Requirement: Live estimated fuse heat
The load-balancing status views SHALL show per-phase estimated fuse heat alongside phase current, the configured intervention threshold, model-reported heat state and a plain explanation of heat-related holds. Heat SHALL be labelled as estimated, not measured temperature. Settings SHALL distinguish the ramp-up target from the heat intervention threshold.

#### Scenario: Independent phase trends
- **WHEN** heat rises on L1, falls on L2 and stays constant on L3 during a model evaluation
- **THEN** status SHALL report heating, cooling and holding (or cold at zero) respectively, where holding occurs only while relief keeps heat at the safety percentage, and each phase SHALL show its own heat bar, percentage and intervention marker
- **AND** an idle balancer accumulating heat SHALL say it is monitoring an overload rather than reporting within limits

#### Scenario: Sensor and executor freshness
- **WHEN** a phase reading is stale or the heat evaluation timestamp stops advancing beyond the status freshness window
- **THEN** the UI SHALL retain the last heat percentage, mark the affected estimate stale and frozen, and SHALL NOT imply ongoing heating or cooling
- **AND** missing telemetry SHALL be unavailable rather than fabricated as zero heat

#### Scenario: Heat hold explanation
- **WHEN** an EV, battery or shed increase is held because relief is called or heat rose in this tick
- **THEN** the status SHALL explain that increasing or restoring waits while the fuse is being relieved or heat is rising, without implying that other room, pacing or minimum-off conditions no longer apply

#### Scenario: Clear settings and compact presentation
- **WHEN** the user reviews load-balancing settings
- **THEN** the percentage controls SHALL be labelled “Ramp-up target (% of fuse rating)” and “Intervene at (% of estimated fuse heat)”
- **AND** the characteristic graph SHALL sit beside a concise explanation on wider screens and stack on small screens, with assumptions behind a collapsed technical-details disclosure

#### Scenario: Integrated phase rows with optional explanation
- **WHEN** either status view displays live heat telemetry
- **THEN** each phase SHALL appear once, grouping its current bar and smaller heat bar with percentage and trend
- **AND** redundant heat summaries SHALL be omitted and explanations SHALL be in a collapsed accessible disclosure
- **AND** stale readings SHALL override the within-limits headline without marking other fresh phases stale

### Requirement: Increases follow the relief trigger
EV ramp-ups, battery cap raises, shed-load restores and the return from 1-phase to 3-phase SHALL NOT be blocked by a heat level. An increase SHALL be allowed only while the trigger calls for no relief on the load's phases and no such phase's heat rose in the same tick, and only when it also passes the unchanged room gate, step pacing, `resume_delay_s` and `min_off_s`. A stale or unavailable phase SHALL NOT allow an increase.

#### Scenario: Cut, then ramp back right away
- **WHEN** `main_fuse_a` is 16 A, `target_margin_percent` is 85, Typ C safety is 80, and L1 reads 24 A (1.5x) until heat reaches 80% (about 240 s)
- **THEN** the balancer SHALL reduce loads on L1 until L1 is at or below 13.6 A (0.85x)
- **AND** while L1 heat falls (m/k0 = 0.752 gives about 0.43 of the no-load rate) a load MAY be ramped back or restored at once, within the room gate, step pacing, `resume_delay_s` and `min_off_s`, with no wait for heat to reach a level

#### Scenario: Hot phase below the rating still ramps
- **WHEN** a Typ C phase has 75% heat, reads 0.95x (heat falling), the trigger calls for no relief and the room gate and step pacing allow it
- **THEN** an EV ramp of `increase_step_a` (1 A) SHALL be granted

#### Scenario: A tick where heat rose blocks the step
- **WHEN** the same phase's heat rose in this tick (state "heating", for example a reading at or above the first timed point)
- **THEN** no EV, battery, shed or 3-phase increase on that phase SHALL be granted in this tick, even if the room gate would allow it

#### Scenario: Relief call blocks increases
- **WHEN** the trigger calls for relief on any phase a load draws on
- **THEN** that load SHALL NOT be increased or restored

#### Scenario: Water heater restore needs room, minimum off time and no relief
- **WHEN** a water heater was shed and its `min_off_s` and `resume_delay_s` have elapsed
- **THEN** it SHALL be restored only when the shared room gate has room for its power, no phase it draws on calls for relief and no such phase's heat rose in this tick
- **AND** when any of these fails it SHALL NOT be restored

#### Scenario: Re-fit of a paused charger
- **WHEN** a paused charger or battery has fitted its minimum within the target margin for the confirm window
- **THEN** it SHALL re-fit at its minimum under the same relief and heat-rise conditions, since the target margin keeps the phase below the curve start

#### Scenario: A renewed overload is still caught
- **WHEN** an increase is granted and the phase later reads above the curve start again
- **THEN** heat SHALL build again and the unchanged safety-percentage trigger SHALL call for relief

### Requirement: Cooling time constant derived from the curve
Each curve SHALL have one cooling time constant `tau`, derived deterministically from the configured points with no new setting. For every point `(k, t)` with `k > k0` (where `k0` is the curve's first anchor multiple) the first-order fit `tau_k = t / ln(k^2 / (k^2 - k0^2))` SHALL be computed; `tau` SHALL be the largest `tau_k` (the slowest, most conservative), raised to at least the floor, which is the Typ C fitted value.

#### Scenario: Typ C
- **WHEN** the preset is Typ C
- **THEN** `tau` SHALL be about 1653 s and the floor SHALL equal that value

#### Scenario: Diazed gG
- **WHEN** the preset is Diazed gG (`k0` 1.25)
- **THEN** `tau` SHALL be about 3820 s

#### Scenario: Custom default points use the floor
- **WHEN** the preset is Custom with points 130% / 1200 s and 300% / 4 s (`k0` 1.3, fitted tau about 19 s)
- **THEN** `tau` SHALL be the floor, about 1653 s

#### Scenario: Slower custom curve exceeds the floor
- **WHEN** the preset is Custom and the fit of a point gives a value above the floor
- **THEN** `tau` SHALL be that larger value

### Requirement: Gaps and unknown readings cool conservatively
When the time since a phase's last evaluation is longer than `max(120 s, 2 x executor.interval_seconds)`, or the phase reading was stale or unavailable in the meantime, the model SHALL cool the phase's heat over the whole elapsed time as if the phase ran at the rating (`m = 1.0`, factor `1 - (1/k0)^2`). It SHALL NOT assume 0 A for unknown time and SHALL NOT hold the heat.

#### Scenario: Long executor gap
- **WHEN** a Typ C phase has 80% heat and the next evaluation comes 1800 s later
- **THEN** heat SHALL be `0.8 x exp(-1800 x (1 - (1/1.13)^2) / 1653)`, about 63%, not 80% and not 0%

#### Scenario: Gap does not integrate the new reading
- **WHEN** a gap ends with a reading of 1.5x
- **THEN** the gap SHALL cool at the assumed rating and the 1.5x reading SHALL start building heat only from the following tick

#### Scenario: Floor still applies after a gap
- **WHEN** a gap ends and the trigger calls for relief on the phase
- **THEN** the heat SHALL be no less than the safety percentage

### Requirement: Heat persists across restarts
The executor SHALL save per-phase heat, each phase's timestamp and the curve signature (preset, `main_fuse_a`, custom points) to a runtime JSON file under `data/`, written atomically, never committed and without database changes. It SHALL write at most every 30 s and immediately when relief starts or stops on a phase. On the first enabled balancer tick after startup it SHALL load the file only when the signature matches and SHALL apply the gap cooling for the elapsed time.

#### Scenario: Round trip
- **WHEN** heat is saved and the executor restarts 60 s later with the same signature
- **THEN** each phase's heat SHALL equal the saved value cooled for the elapsed time at the assumed rating

#### Scenario: Write rate limit
- **WHEN** heat changes every tick with no relief transition
- **THEN** the file SHALL be written at most once per 30 s

#### Scenario: Relief transition writes at once
- **WHEN** relief starts or stops on a phase
- **THEN** the file SHALL be written in that tick even if the last write was under 30 s ago

#### Scenario: Signature mismatch
- **WHEN** the saved preset, `main_fuse_a` or custom points differ from the configuration at startup
- **THEN** all heat SHALL start at 0 and one log line SHALL state why

#### Scenario: Missing or corrupt file
- **WHEN** the file is missing, unreadable or not valid state
- **THEN** all heat SHALL start at 0, one log line SHALL be written, and the executor SHALL start normally

#### Scenario: Write failure
- **WHEN** the file cannot be written
- **THEN** the tick SHALL continue unaffected and the failure SHALL be logged without flooding

### Requirement: Per-phase heat evolution
The balancer SHALL keep one heat value per phase, as a fraction of trip time at `m = current / main_fuse_a`. Heat SHALL build at `m >= k0` (the curve's first timed point) and cool at `m < k0`, with no band where it does neither. Cooling SHALL not depend on earlier heating: heat decays exponentially at rate `(1 - (m/k0)^2) / tau`, integrated exactly per interval. The balancer SHALL act on the worst phase.

#### Scenario: Heat builds over the curve start
- **WHEN** a phase reads 1.5x on the Typ C curve (about 300 s trip) for 150 s
- **THEN** its heat SHALL be 50% of the trip time

#### Scenario: Cooling at no load
- **WHEN** a Typ C phase has 80% heat and then reads 0 A
- **THEN** its heat SHALL fall to 50% after `tau x ln(1.6)`, about 777 s (13 min)

#### Scenario: Cooling is slower near the rating
- **WHEN** a Typ C phase with 80% heat reads 1.0x (m/k0 about 0.885) instead of 0 A
- **THEN** its heat SHALL fall more slowly than at 0 A, at the rate factor 1 - (1/1.13)^2 of about 0.22 of the no-load rate
- **AND** cooling SHALL reach zero rate only at `k0`

#### Scenario: No frozen band
- **WHEN** a Typ C phase with 40% heat reads 1.05x (above the rating, below the first timed point 1.13x)
- **THEN** its heat SHALL cool at the rate factor 1 - (1.05/1.13)^2 for as long as the reading stays there, and SHALL NOT stay at 40%

#### Scenario: No heat below the curve start
- **WHEN** a phase with 0% heat reads 1.05x for any length of time
- **THEN** its heat SHALL stay 0% and no load SHALL be reduced because of it

#### Scenario: A big overload does not cool quickly
- **WHEN** a Typ C phase reads 1.75x (trip about 85 s) until heat reaches 80%, is cut to 0.85x, and then stays there
- **THEN** heat SHALL take far longer than 30 s to fall below 50% (the cooling rate does not depend on the 85 s trip time)

#### Scenario: A small overload does not cool slowly
- **WHEN** a Typ C phase reads 1.2x (trip 3600 s) until it has built heat and then reads 0 A
- **THEN** the time to fall from 80% to 50% SHALL be the same as after a big overload, about 13 min, not about 18 min

#### Scenario: Repeated short overloads add up
- **WHEN** a phase has several short overloads separated by cool-down periods shorter than the cooling needed to clear their heat
- **THEN** heat SHALL carry over between them and MAY reach the action threshold

#### Scenario: Same logic for both fuse types
- **WHEN** the preset is Typ C (3-pole, one pole tripping opens all) or Diazed gG (the phase blows alone)
- **THEN** accumulation and action logic SHALL be identical, with the preset's own `k0` and `tau`; only the consequence of a trip differs

#### Scenario: Worst phase decides
- **WHEN** L1 has 20% heat and L3 has 85% heat with a safety of 80%
- **THEN** the balancer SHALL act on L3

### Requirement: Heat reset on curve change
A change to `fuse_preset`, `fuse_custom_points` while Custom is selected, or `main_fuse_a` at runtime SHALL reset heat to 0 on every phase.

#### Scenario: Preset or fuse rating changes
- **WHEN** `fuse_preset` or `main_fuse_a` is changed at runtime
- **THEN** all phase heat SHALL be reset to 0 and the saved state SHALL follow the new signature

#### Scenario: Restart with matching curve
- **WHEN** the executor restarts while a Typ C phase had 70% heat 5 min before and the saved curve signature matches
- **THEN** heat SHALL be restored and cooled for the 5 min at the assumed rating before the first evaluation

### Requirement: One heat model per protection point
Each protection point SHALL have its own fuse heat model instance with its own curve, safety percentage, rating and per-phase heat, behaving as specified in this capability for the single protected fuse. Heat SHALL be measured against the point's `rating_a`.

#### Scenario: Everything else applies per point
- **WHEN** a point evaluates heat
- **THEN** its cooling, gap handling, heat floor, immediate-cut rule, curve-change reset, persistence and increase-allowed condition SHALL follow this capability using that point's own values
- **AND** the safety default SHALL come from the point's own preset

#### Scenario: Independent curves
- **WHEN** the grid point uses Typ C and the house point uses Diazed gG
- **THEN** each SHALL use its own anchors, tau and safety default (80 and 65)

#### Scenario: Independent heat
- **WHEN** the grid point's L1 builds heat while the house point's L1 is cold
- **THEN** only the grid point's heat SHALL rise and only the grid point SHALL call for relief

#### Scenario: Curve change resets one point
- **WHEN** a point's preset, rating or custom points change at runtime
- **THEN** only that point's heat SHALL reset

#### Scenario: Grid subscription treated as a fuse
- **WHEN** the grid point is configured at 16 A with the Typ C curve
- **THEN** a brief overload SHALL be tolerated per the curve exactly as for a 16 A fuse, and only sustained or large overload SHALL cause relief
