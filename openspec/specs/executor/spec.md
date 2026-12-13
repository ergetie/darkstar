## Purpose

The Executor is responsible for executing scheduled energy management decisions by controlling Home Assistant entities (inverters, water heaters, EV chargers). It bridges the planner's decisions with physical device control.

## Requirements

### Requirement: Executor handles Home Assistant service failures gracefully
The executor SHALL NOT crash when Home Assistant service calls fail or time out. Any errors encountered when communicating with Home Assistant MUST be logged and wrapped in `HACallError` so the executor tick can continue safely and the result log remains intact.

#### Scenario: Home Assistant API times out during a service call
- **WHEN** any `call_service` HTTP request takes longer than the configured timeout
- **THEN** the timeout is caught and wrapped as `HACallError`
- **AND THEN** the retry-with-backoff mechanism attempts up to 3 times before giving up
- **AND THEN** if all retries are exhausted, `HACallError` is raised to the caller

#### Scenario: Home Assistant API times out during water heater control
- **WHEN** the `set_water_temp` service call fails after all retries
- **THEN** the water heater action is recorded as a failed `ActionResult` in the tick result log
- **AND THEN** the rest of the executor tick continues normally (profile actions are still executed)
- **AND THEN** no previously collected action results are lost

### Requirement: call_service uses retry-with-backoff
`HAClient.call_service` SHALL use the same `_retry_with_backoff` mechanism as `get_state`, with 3 attempts and a 1-second base delay, treating `TimeoutError` and `aiohttp.ClientError` as retryable.

#### Scenario: call_service retries a transient network error
- **WHEN** `call_service` posts to the Home Assistant API and the session raises a retryable error (`TimeoutError` or `aiohttp.ClientError`)
- **THEN** `_retry_with_backoff` retries the call up to 3 times with a 1-second base delay before giving up
- **AND** if all attempts fail, `HACallError` is raised to the caller

### Requirement: Timeout handling is tested
A unit test SHALL exist verifying that a `TimeoutError` raised by the HTTP session during `call_service` results in an `HACallError` being raised by the client.

#### Scenario: Unit test verifies timeout raises HACallError
- **WHEN** `tests/executor/test_executor_actions.py::test_call_service_timeout_raises_ha_call_error` runs with a mocked session that raises `TimeoutError` from `call_service`
- **THEN** the test asserts `HACallError` is raised
- **AND** the test asserts `exception_type` on the raised error is `"TimeoutError"`

### Requirement: Status API current_slot_plan includes mode_intent

The `get_status()` method SHALL include a `mode_intent` field in the `current_slot_plan` object, computed by running the Controller's `decide()` method with the current slot plan and system state. The object SHALL also carry the slot plan's EV, discharge and water heater fields.

If the controller cannot produce a decision (e.g., system state unavailable, profile not loaded), `mode_intent` SHALL be `null`.

#### Scenario: Status API current_slot_plan carries the slot plan fields
- **WHEN** the executor status is requested and a current slot exists
- **THEN** `current_slot_plan` SHALL include `ev_charging_kw` (aggregate across all chargers), `ev_charger_plans` (per-device dict), `ev_keep_on` (per-device keep-on flag dict), `discharge_kw` and `water_heater_plans`
- **AND** `ev_keep_on` SHALL be an empty dict when no charger is in keep-on state

#### Scenario: Status API returns per-device EV plan
- **WHEN** the executor status is requested and the current slot has per-device EV plans
- **THEN** `current_slot_plan.ev_charger_plans` SHALL contain a dict mapping charger ID to planned kW
- **AND** `current_slot_plan.ev_charging_kw` SHALL be the sum across all chargers

#### Scenario: Status API returns keep-on flags
- **WHEN** the executor status is requested and the current slot has charger `ev1` in keep-on state
- **THEN** `current_slot_plan.ev_keep_on` SHALL contain `{"ev1": true}`

#### Scenario: Status API returns mode_intent for current slot
- **WHEN** the executor status is requested and a current slot exists
- **AND** the controller can evaluate the slot with current system state
- **THEN** `current_slot_plan.mode_intent` contains the controller's mode intent string (one of: `"charge"`, `"self_consumption"`, `"idle"`, `"export"`)

#### Scenario: Status API returns null mode_intent when controller unavailable
- **WHEN** the executor status is requested but system state cannot be gathered (e.g., HA offline)
- **THEN** `current_slot_plan.mode_intent` is `null`
- **AND THEN** all other `current_slot_plan` fields are still populated from the schedule

#### Scenario: Status API includes per-device water heater plans
- **WHEN** the executor status is requested and the current slot has per-device water heater plans
- **THEN** `current_slot_plan.water_heater_plans` SHALL contain the per-device dict (e.g., `{"main_tank": 3.0, "upstairs_tank": 0.0}`)

### Requirement: Keep-on flag drives charger-on decisions

The executor SHALL treat a slot's per-charger keep-on flag (`ev_keep_on[charger_id] == true`) as an instruction to keep that charger's switch/relay ON even when the slot's planned power for the charger is 0, using a single shared predicate (planned kW > 0.1 OR keep-on flag set) at every decision site.

`SlotPlan` SHALL carry the per-charger keep-on flags parsed from `ev_keep_on`.

#### Scenario: One shared predicate is used at every decision site
- **WHEN** the executor derives "this charger should be on" from the slot plan
- **THEN** the switch-close decision, the load balancer's planner-target derivation and the phase-mode target selection SHALL all use the same predicate (planned kW > 0.1 OR keep-on flag set)
- **AND** the decision rule SHALL NOT diverge between those sites

#### Scenario: Keep-on planner target uses configured minimum current
- **WHEN** a current-type charger is in keep-on state with 0 planned kW
- **THEN** the load balancer's planner target SHALL be the per-charger `min_current_a` config value, not a hardcoded constant and not a power-derived target
- **AND** the relay SHALL be held closed without misrepresenting demand

#### Scenario: SlotPlan parses keep-on flags from the schedule
- **WHEN** the executor parses a schedule slot containing an `ev_keep_on` field
- **THEN** the resulting `SlotPlan` SHALL carry the per-charger keep-on flags from that field

#### Scenario: Binary charger switch closes on keep-on with zero planned power
- **WHEN** the current slot has `ev_keep_on = {"ev1": true}` and `ev_charger_plans["ev1"] == 0`
- **THEN** the executor SHALL command charger `ev1`'s switch ON

#### Scenario: Current-type charger held at minimum current on keep-on
- **WHEN** a current-type charger with `min_current_a: 8` is in keep-on state with 0 planned kW in the current slot
- **THEN** the load balancer input SHALL carry 8 A (the configured `min_current_a`) as planner target
- **AND** the charger's relay SHALL be commanded closed

#### Scenario: Keep-on charger remains sheddable
- **WHEN** a keep-on charger is held at minimum current and a phase overload occurs
- **THEN** the load balancer MAY throttle or pause that charger following its normal rules

#### Scenario: Schedule without keep-on field is unaffected
- **WHEN** the executor parses a schedule slot with no `ev_keep_on` key
- **THEN** the parsed `SlotPlan` SHALL carry empty keep-on flags
- **AND** all charging decisions SHALL depend solely on planned power, as before

### Requirement: Battery source isolation covers keep-on slots

The executor's EV source-isolation rule (battery discharge blocked while EV charging is scheduled) SHALL also activate when any charger has the keep-on flag set in the current slot, even before any actual EV power draw is measured, so the house battery can never discharge into a keep-on vehicle during the window between switch-close and first measured draw.

#### Scenario: Discharge blocked during keep-on before any measured draw
- **WHEN** the current slot has a keep-on flag set for a charger and measured EV power is 0
- **THEN** the executor SHALL apply the same discharge-blocking source isolation as for a slot with planned EV charging

### Requirement: Keep-on is visible in tick reason text

When the keep-on flag (rather than planned power) is what keeps a charger on, the executor's tick reason/log text SHALL mention keep-on and the affected charger ID(s), so execution history remains auditable without a schema change.

#### Scenario: Reason text names keep-on
- **WHEN** a tick executes a slot where charger `ev1` is on solely due to `ev_keep_on`
- **THEN** the recorded reason text SHALL contain a keep-on indication naming `ev1`

### Requirement: Execution records include ev_charging_kw

The execution record logged by the executor SHALL include the aggregate `ev_charging_kw` value from the ORIGINAL slot plan (before any source isolation override) as well as a `ev_charger_plans` dict with per-device planned kW, so that downstream consumers can identify which chargers were scheduled.

#### Scenario: Per-device EV plans in execution record

- **WHEN** the executor processes a slot with charger A at 11 kW and charger B at 7.4 kW
- **THEN** the execution record includes `ev_charging_kw = 18.4` and `ev_charger_plans = {"ev_charger_1": 11.0, "ev_charger_2": 7.4}`

#### Scenario: Non-EV slot logs zero
- **WHEN** the executor processes a slot with no EV charging planned
- **THEN** the execution record includes `ev_charging_kw = 0.0` and `ev_charger_plans = {}`

### Requirement: Execution records log original planned values before EV override

The execution record's planned fields (`planned_charge_kw`, `planned_discharge_kw`, `planned_export_kw`, `planned_water_kw`) SHALL reflect the ORIGINAL slot plan from `schedule.json`, not the modified slot after source isolation or other runtime overrides.

#### Scenario: Source isolation does not affect logged planned discharge

- **WHEN** the schedule has `battery_discharge_kw = 1.4` for a slot
- **AND** EV source isolation overwrites `discharge_kw` to 0.0 for the controller
- **THEN** the execution record includes `planned_discharge_kw = 1.4`

#### Scenario: Non-EV slots are unaffected

- **WHEN** no source isolation is active
- **THEN** the execution record's planned fields match the slot plan exactly (no change in behavior)

### Requirement: Per-device EV charger config loading
The executor config loader SHALL read per-device EV settings from `ev_chargers[]` entries, building a list of `EVChargerDeviceConfig` objects with `id`, `name`, `switch_entity`, `max_power_kw`, `battery_capacity_kwh`, `replan_on_plugin`, and `replan_on_unplug`. Only enabled chargers SHALL be loaded.

#### Scenario: Two enabled chargers loaded
- **WHEN** `ev_chargers` contains charger A (enabled, switch: "switch.tesla") and charger B (enabled, switch: "switch.leaf")
- **THEN** `ExecutorConfig.ev_chargers` SHALL contain two `EVChargerDeviceConfig` entries with the respective switch entities

#### Scenario: Disabled charger excluded
- **WHEN** charger B has `enabled: false`
- **THEN** only charger A SHALL appear in `ExecutorConfig.ev_chargers`

#### Scenario: Charger with empty switch entity
- **WHEN** a charger has `switch_entity: ""`
- **THEN** its `EVChargerDeviceConfig.switch_entity` SHALL be `None`

### Requirement: Executor reads per-device schedule
The executor SHALL parse the `ev_chargers` dict from each schedule slot to build `ev_charger_plans` in `SlotPlan`. If the `ev_chargers` key is missing (old-format schedule), the executor SHALL fall back to using the aggregate `ev_charging_kw` mapped to the first configured charger.

#### Scenario: New format schedule parsed
- **WHEN** a schedule slot contains `ev_chargers: {"ev_charger_1": {"charging_kw": 11.0}}`
- **THEN** `SlotPlan.ev_charger_plans` SHALL be `{"ev_charger_1": 11.0}`

#### Scenario: Old format schedule fallback
- **WHEN** a schedule slot contains only `ev_charging_kw: 11.0` with no `ev_chargers` key
- **THEN** `SlotPlan.ev_charger_plans` SHALL map the full amount to the first configured charger

### Requirement: Execution records carry isolation reason when source isolation is active

When EV source isolation activates during a tick, the executor SHALL populate the `override_reason` field of the execution record with a descriptive string including scheduled and actual EV power. This applies only when no real override (e.g., quick action, force charge) is already active.

#### Scenario: Source isolation populates override_reason

- **WHEN** EV source isolation is active (`ev_should_charge_block = True`)
- **AND** no real override is active (`override.override_needed = False`)
- **THEN** the execution record's `override_reason` contains a string like `"EV source isolation: 10.0kW scheduled, 0.0kW actual"`

#### Scenario: Real override takes precedence over isolation reason

- **WHEN** both a real override and EV source isolation are active
- **THEN** the execution record's `override_reason` reflects the real override, not the isolation

### Requirement: Per-device water heater executor config
The executor SHALL load per-device water heater configs from the `water_heaters[]` array. Each enabled heater with a `target_entity` SHALL have a `WaterHeaterDeviceConfig` containing `id`, `name`, `target_entity`, and `power_kw`. Temperature setpoints SHALL remain global on `WaterHeaterGlobalConfig`.

#### Scenario: Two heaters with target entities
- **WHEN** `water_heaters[]` contains two enabled entries with `target_entity` values
- **THEN** the executor SHALL create two `WaterHeaterDeviceConfig` objects

#### Scenario: Heater without target entity excluded from control
- **WHEN** an enabled heater has empty `target_entity`
- **THEN** the executor SHALL NOT create a device config for it (no control possible)

#### Scenario: Global temp setpoints unchanged
- **WHEN** the executor loads config
- **THEN** `temp_normal`, `temp_off`, `temp_boost`, `temp_max` SHALL still be read from `executor.water_heater`

### Requirement: Per-device SlotPlan for water heaters
`SlotPlan` SHALL include `water_heater_plans: dict[str, float]` mapping heater ID to planned kW. The aggregate `water_kw` SHALL remain as the sum for backward compatibility.

#### Scenario: Slot plan with two heaters
- **WHEN** the schedule has heater A at 3 kW and heater B at 0 kW
- **THEN** `water_heater_plans` SHALL be `{"main_tank": 3.0, "upstairs_tank": 0.0}`
- **AND** `water_kw` SHALL be `3.0`

#### Scenario: Old-format schedule fallback
- **WHEN** a schedule slot has `water_heating_kw: 3.0` but no `water_heaters` dict
- **THEN** the executor SHALL fall back to the aggregate `water_kw: 3.0` and control only the first heater

### Requirement: Per-device water temperature control
The executor SHALL set temperature for each heater independently based on its per-device plan. For each heater in `water_heater_plans`: if planned kW > 0, set to `temp_normal`; if planned kW == 0, set to `temp_off`. Each heater uses its own `target_entity`.

#### Scenario: Two heaters with different plans
- **WHEN** heater A has planned kW 3.0 and heater B has planned kW 0.0
- **THEN** the executor SHALL call `set_water_temp(heater_A.target_entity, temp_normal)`
- **AND** the executor SHALL call `set_water_temp(heater_B.target_entity, temp_off)`

#### Scenario: All heaters idle
- **WHEN** all heaters have planned kW 0.0
- **THEN** the executor SHALL set all heaters to `temp_off`

### Requirement: Per-device water controller decisions
`ControllerDecision` SHALL include `water_temps: dict[str, int]` mapping heater ID to temperature target. The controller SHALL determine each heater's temperature based on its per-device plan from `SlotPlan.water_heater_plans`.

#### Scenario: Controller decides per-device temperatures
- **WHEN** the controller evaluates a slot with heater A planned at 3 kW and heater B at 0 kW
- **THEN** `water_temps` SHALL be `{"main_tank": 60, "upstairs_tank": 40}` (using global temp_normal and temp_off)

#### Scenario: Backward compatible water_temp field
- **WHEN** per-device plans exist
- **THEN** the scalar `water_temp` field SHALL reflect the maximum temperature across all heaters (for logging/status compat)

### Requirement: Water heater sensor reads are gated by has_water_heater flag
The executor, recorder, load disaggregator and live-power socket mapping SHALL NOT fetch, register or map water heater power sensors when `system.has_water_heater` is `false`, and the executor SHALL read a water heater's current temperature only when the flag is `true` and that heater's `control_type` is `temperature`.

#### Scenario: Missing flag is treated as enabled
- **WHEN** the `system.has_water_heater` key is absent
- **THEN** every reader, including the socket client, SHALL treat it as `true`

#### Scenario: Disabled flag skips the sensor loop entirely
- **WHEN** `system.has_water_heater` is `false`
- **THEN** the `water_heaters[]` sensor loop SHALL be skipped entirely

#### Scenario: Switch-controlled heater is never read for temperature
- **WHEN** a heater has `control_type: switch`
- **THEN** the executor SHALL NOT attempt a temperature read or parse for it

#### Scenario: current_water_temp comes from the first configured heater
- **WHEN** the executor determines its single `current_water_temp` value
- **THEN** the value SHALL be taken from the first configured heater (`water_heater_devices[0]`)
- **AND** when that heater is switch-controlled, no read occurs and `current_water_temp` stays `None` (no reading)

#### Scenario: Water heating disabled skips sensor reads
- **WHEN** the recorder or executor gathers power sensor readings
- **AND** `system.has_water_heater` is `false`
- **THEN** no HTTP requests are made for water heater sensors
- **AND** no 404 warnings are logged for missing water heater entities

#### Scenario: Water heating enabled reads sensors normally
- **WHEN** the recorder or executor gathers power sensor readings
- **AND** `system.has_water_heater` is `true`
- **THEN** enabled water heater sensors from `water_heaters[]` are fetched as before

#### Scenario: Switch-controlled heater
- **WHEN** a heater has `control_type: switch` and target entity state "on"
- **THEN** no temperature read or parse is attempted for it, no warning is logged, and `current_water_temp` stays `None` (no reading)

#### Scenario: Temperature-controlled heater
- **WHEN** the first heater has `control_type: temperature` and the entity state is "55.5"
- **THEN** `current_water_temp` is 55.5

#### Scenario: Mixed multi-device setup
- **WHEN** the first heater is `control_type: temperature` and a second is `control_type: switch`
- **THEN** only the first heater's temperature is read and the second heater's target entity is never parsed as a temperature

#### Scenario: Load disaggregator registers no water loads when flag off
- **GIVEN** `system.has_water_heater` is `false` and `water_heaters[]` has an enabled heater with a sensor
- **WHEN** the recorder builds its `LoadDisaggregator`
- **THEN** no water heater load is registered and water energy is recorded as 0.0

#### Scenario: Socket client with missing flag
- **GIVEN** `system.has_water_heater` is absent
- **WHEN** the live socket client builds its sensor mapping
- **THEN** enabled heater sensors are mapped (default true)

#### Scenario: Socket client with flag off
- **GIVEN** `system.has_water_heater` is `false` with configured heaters
- **THEN** no `water_kw_*` mapping exists and `water_heater_configs` is empty

#### Scenario: Failed temperature read records no value
- **WHEN** the first heater is `control_type: temperature` and its state cannot be parsed as a number
- **THEN** `current_water_temp` SHALL stay `None` and the execution record's `before_water_temp` SHALL be `None`

#### Scenario: Switch heater records no temperature
- **WHEN** the first heater is `control_type: switch`
- **THEN** the execution record's `before_water_temp` SHALL be `None`, not a default such as 50

### Requirement: EV charger sensor reads are gated by has_ev_charger flag
The recorder SHALL NOT fetch EV charger power sensors when `system.has_ev_charger` is `false`.

#### Scenario: EV charging disabled skips sensor reads
- **WHEN** the recorder gathers power sensor readings
- **AND** `system.has_ev_charger` is `false`
- **THEN** no HTTP requests are made for EV charger sensors

#### Scenario: EV charging enabled reads sensors normally
- **WHEN** the recorder gathers power sensor readings
- **AND** `system.has_ev_charger` is `true`
- **THEN** enabled EV charger sensors from `ev_chargers[]` are fetched as before

### Requirement: Executor background loop cleans up async resources on exit

The `_async_run_loop` method SHALL wrap its main loop in a `try/finally` block that cancels all tracked background tasks and closes the `HAClient` session on every exit path (normal stop, early return, exception). The `OverrideEvaluator` SHALL no longer include `LOW_SOC_EXPORT_PREVENTION` in its evaluation. The `OverrideType` enum SHALL NOT include `LOW_SOC_EXPORT_PREVENTION`. The `low_soc_threshold` parameter SHALL be removed from `OverrideEvaluator.__init__`.

#### Scenario: Normal shutdown closes session
- **WHEN** the stop event is set and the while loop exits
- **THEN** all in-flight background tasks are cancelled
- **AND THEN** `ha_client.close()` is called
- **AND THEN** no `Unclosed client session` warning is logged

#### Scenario: Early return during wait closes session
- **WHEN** the stop event is set during the wait-sleep loop and an early `return` is executed
- **THEN** the `finally` block still executes
- **AND THEN** `ha_client.close()` is called

#### Scenario: Uncaught exception does not mask original error
- **WHEN** an uncaught exception escapes the while loop
- **AND THEN** the `finally` block raises while closing the session
- **THEN** the close error is logged as a warning, not raised
- **AND THEN** the original exception propagates to the caller

#### Scenario: Override evaluator does not evaluate low SoC export prevention
- **WHEN** a slot plan has `export_kw > 0` and current SoC is below the old threshold
- **THEN** the override evaluator SHALL return `OverrideResult(override_needed=False)`
- **AND** the planned export SHALL proceed as scheduled (the planner already ensured SoC is adequate)

### Requirement: Background tasks are cancelled before session close

The `finally` block SHALL cancel all tasks in `_background_tasks` and await their completion (with `return_exceptions=True`) before calling `ha_client.close()`.

#### Scenario: In-flight water boost task cancelled on shutdown
- **WHEN** a water boost task is running when the stop event is set
- **THEN** the task is cancelled before the session is closed
- **AND THEN** no `RuntimeError: Session is closed` occurs

#### Scenario: Empty task set is a no-op
- **WHEN** no background tasks are running
- **THEN** the cancellation step is skipped
- **AND THEN** `ha_client.close()` proceeds normally

### Requirement: Default self_consumption fallback allows PV charging

When the controller selects `self_consumption` and the slot plans no export (`export_kw <= 0`), `charge_value` SHALL be the configured maximum charge (`max_charge_a` or `max_charge_w` per `control_unit`), not 0 or the planned charge, so all PV can charge the battery, including the default fallback. When the slot plans PV surplus export (`charge_kw > 0`, `export_kw > 0`, `discharge_kw = 0`) or the mode is `charge`, `charge_value` SHALL stay the planned value.

#### Scenario: Default self_consumption with no planned charge

- **WHEN** the controller evaluates a slot where `charge_kw = 0`, `export_kw = 0`, `discharge_kw = 0`
- **AND** the battery SoC is above the plan target
- **AND** no EV charging is active
- **THEN** the mode intent SHALL be `"self_consumption"`
- **AND** `charge_value` SHALL equal the user's configured `max_charge_a` (or `max_charge_w` for watt-based control)
- **AND** `write_charge_current` SHALL be `True`

#### Scenario: Planned PV charge without export uses max charge

- **WHEN** the controller evaluates a slot where `charge_kw > 0`, `grid_charge_kw = 0`, `export_kw = 0`, `discharge_kw = 0` and no EV isolation is active
- **THEN** the mode intent SHALL be `"self_consumption"`
- **AND** `charge_value` SHALL equal the user's configured `max_charge_a` (or `max_charge_w`)
- **AND** `write_charge_current` SHALL be `True`

#### Scenario: Planned PV surplus still uses planned charge value

- **WHEN** the controller evaluates a slot where `charge_kw > 0` and `export_kw > 0` and `discharge_kw = 0`
- **THEN** the mode intent SHALL be `"self_consumption"`
- **AND** `charge_value` SHALL be the computed planned charge value from `_calculate_charge_limit`
- **AND** `charge_value` SHALL NOT be overridden to the user's max

#### Scenario: Default self_consumption with watt-based control unit

- **WHEN** the controller evaluates a slot with the default self_consumption fallback
- **AND** the profile's `control_unit` is `"W"`
- **THEN** `charge_value` SHALL equal the user's configured `max_charge_w`

#### Scenario: Grid charge mode keeps the planned charge value

- **WHEN** the controller selects `charge` for a slot with positive grid-charging intent (or unknown intent with zero export)
- **THEN** `charge_value` SHALL be the planned value from `_calculate_charge_limit`, not the user's max

### Requirement: Manual override does not write inverter settings

When the configured `manual_override_entity` is active (`state.manual_override_active` is true), the executor SHALL NOT write any inverter, EV-charger, or water-heater settings for that tick. This mirrors the pause short-circuit and honors the manual-override contract ("executor will not change settings"). State recording (execution history, slot observations) MAY still run so the UI reflects actual conditions.

#### Scenario: Manual override active skips inverter writes

- **WHEN** `state.manual_override_active` is true during a tick
- **THEN** the executor SHALL NOT push any battery mode, `soc_target`, charge/discharge, or export setting to the inverter
- **AND** the executor SHALL NOT write the EV charger switch or water heater setpoint

#### Scenario: Manual override inactive behaves normally

- **WHEN** `state.manual_override_active` is false
- **THEN** the executor SHALL evaluate and apply the plan as usual

#### Scenario: Manual override still records telemetry

- **WHEN** `state.manual_override_active` is true during a tick
- **THEN** execution-history and slot-observation recording SHALL still run for that tick

### Requirement: EV charger control obeys manual override and force_stop

EV charger switching SHALL consult manual-override and quick-action state, not only `ev_charger_plans`. Under manual override the executor SHALL NOT write the EV charger switch. Under the `force_stop` quick action the executor SHALL command the EV charger off, even if the slot plan schedules charging.

#### Scenario: force_stop stops a planned EV charge

- **WHEN** a `force_stop` quick action is active
- **AND** the current slot's `ev_charger_plans` schedules charging for a charger
- **THEN** the executor SHALL command that EV charger switch off

#### Scenario: Manual override leaves the EV charger untouched

- **WHEN** `state.manual_override_active` is true
- **THEN** the executor SHALL NOT write the EV charger switch state

#### Scenario: Normal operation follows the EV plan

- **WHEN** no manual override and no `force_stop` quick action are active
- **THEN** the executor SHALL control the EV charger per the slot's `ev_charger_plans`, as before

### Requirement: Executor rejects a stale schedule and holds

Before acting on the loaded schedule, the executor SHALL compare the schedule's generation time to the current time. If the schedule is older than `executor.max_schedule_age_hours` (optional config, default 2), the executor SHALL NOT execute it: it SHALL emit a warning via the existing system-alert path and fall back to the slot-failure hold behavior (`grid_charging=False`, `soc_target` = current SoC).

#### Scenario: Stale schedule triggers hold and alert

- **WHEN** the loaded schedule's generation time is older than `max_schedule_age_hours`
- **THEN** the executor SHALL emit a warning via the system-alert path
- **AND** the executor SHALL apply the hold fallback (`grid_charging=False`, `soc_target` = current SoC)
- **AND** the executor SHALL NOT apply the stale schedule's planned actions

#### Scenario: Fresh schedule executes normally

- **WHEN** the loaded schedule's generation time is within `max_schedule_age_hours`
- **THEN** the executor SHALL execute the schedule as planned

#### Scenario: Threshold is configurable with a default

- **WHEN** `executor.max_schedule_age_hours` is not set in config
- **THEN** the executor SHALL use a default of 2 hours for the freshness check

### Requirement: EV charge current is derived from nominal battery voltage

When the charger is controlled in Amps, the executor SHALL convert a planned charge power (kW) to an Ampere setpoint using the configured `nominal_voltage_v`, not the worst-case `min_voltage_v`. `min_voltage_v` SHALL be used only for safety limits, not for the kW→A conversion.

#### Scenario: kW→A conversion uses nominal voltage

- **WHEN** the charger is in Ampere-control mode and a slot plans `P` kW
- **THEN** the commanded current equals `(P × 1000) / nominal_voltage_v`
- **AND** `min_voltage_v` is not used in the conversion

#### Scenario: Safety limits still use the configured current bounds

- **WHEN** the converted current exceeds the configured charge-current limit
- **THEN** it is clamped to that limit, unchanged from current behavior

### Requirement: WebSocket broadcast failures are logged, not swallowed

The executor SHALL log (at debug or warning level) when a real-time error/status WebSocket broadcast fails, instead of silently passing. The underlying record SHALL still be persisted before the broadcast is attempted.

#### Scenario: WS emit failure is logged

- **WHEN** the WebSocket manager raises during a real-time error/status broadcast
- **THEN** the failure is logged
- **AND** the error/status record remains persisted (e.g. in `recent_errors`)

### Requirement: The dead force_export quick action is removed

The executor SHALL NOT expose the `force_export` quick action. Its override type, controller branch, and engine handler are removed because it had no UI caller and hardcoded the grid-export limit to 0 W (exporting nothing). Other quick actions are unaffected.

#### Scenario: force_export is not a supported quick action

- **WHEN** a `force_export` quick action is requested
- **THEN** the executor does not treat it as a known quick action

#### Scenario: force_charge remains available

- **WHEN** a `force_charge` quick action is requested
- **THEN** it is handled exactly as before

### Requirement: Null inverter profile falls back to generic without error

When `system.inverter_profile` is null, empty, or missing (the shipped default in `config.default.yaml`), inverter profile loading SHALL resolve directly to the `generic` profile with at most an INFO-level log line, and SHALL NOT attempt to load a profile file named after the null value (e.g. `profiles/None.yaml`) or emit an ERROR-level log. An explicitly configured profile name that cannot be found SHALL keep the existing behavior: WARNING-level log and fallback to `generic`.

#### Scenario: Fresh install boots clean

- **WHEN** the application starts with the shipped default configuration (`inverter_profile: null`)
- **THEN** the `generic` profile is loaded, no attempt is made to open `profiles/None.yaml`, and no ERROR-level log line is produced by profile loading

#### Scenario: Misspelled profile still warns

- **WHEN** `system.inverter_profile` is set to a non-empty name with no matching profile file
- **THEN** a WARNING is logged and the `generic` profile is used (unchanged behavior)

### Requirement: Every EV action is recorded in the execution log
The executor SHALL write an execution record for every EV dispatch result (switch enable/disable, current setpoint, stop, phase-mode change), whether it succeeded or failed, using `source="ev_charger"` and setting `success` from the result.

#### Scenario: Record carries the EV command mode
- **WHEN** an EV dispatch result is recorded
- **THEN** `commanded_work_mode` SHALL be one of `ev_charge_start`, `ev_charge_stop`, `ev_charge_current` or `ev_phase_mode`
- **AND** `error_message` SHALL carry the error details when the result failed

#### Scenario: Record action_results identify the write
- **WHEN** an EV dispatch result is recorded
- **THEN** `action_results` SHALL include `charger_id`, `entity_id`, `previous_value` and the `new_value` actually sent (amps or option)

#### Scenario: Already-at-target results are not recorded
- **WHEN** an EV dispatch result was skipped because the entity was already at the target
- **THEN** no execution record SHALL be written for it

#### Scenario: Failed current write is recorded
- **WHEN** writing 6 A to a charger's current entity fails with HA HTTP 500
- **THEN** an execution record SHALL exist with `source="ev_charger"`, `success=0`, `new_value=6` and the HTTP error in `error_message`

#### Scenario: Failed switch write is recorded
- **WHEN** setting the charger's switch to `charge` fails
- **THEN** an execution record SHALL exist with `success=0`, `commanded_work_mode="ev_charge_start"` and the error details

#### Scenario: Phase mode change is recorded
- **WHEN** the executor switches a charger's phase mode
- **THEN** a dedicated `ev_phase_mode` execution record SHALL be written

### Requirement: Repeated identical EV failures are deduplicated
Within 5 minutes, a consecutive identical failure (same charger, action, value and error) SHALL NOT produce another execution record. The number of suppressed repeats SHALL be included in the next record written for that charger and action.

#### Scenario: Same failure every tick
- **WHEN** the same current write fails on 10 consecutive attempts within 5 minutes
- **THEN** exactly one failure record SHALL be written in that window
- **AND** the next record for that charger/action SHALL state the repeat count

### Requirement: Per-charger EV write failure backoff
After a failed EV write, the executor SHALL skip further writes to that charger for `min(60 s × 2^(n−1), 600 s)`, where n is the number of consecutive failures. The backoff SHALL reset on a successful write or when the charger's desired state changes. While a charger is in backoff, the tick SHALL NOT wait on HA retries for it.

#### Scenario: Failing charger does not stall ticks
- **WHEN** a charger's write failed on the previous tick and its backoff has not expired
- **THEN** the next tick SHALL make no HA call for that charger

#### Scenario: Desired state change resets backoff
- **WHEN** a charger is in backoff and the plan changes from charging to stop
- **THEN** the executor SHALL attempt the stop write immediately

### Requirement: EV failure logs include the attempted value
Logger output for a failed EV write SHALL include the charger id, the entity and the value attempted. Failure messages SHALL NOT use success wording.

#### Scenario: Current write fails
- **WHEN** writing 6 A fails
- **THEN** the log line SHALL contain the entity id, `6` A and the error

### Requirement: Execution history can be filtered by source
`GET /api/executor/history` SHALL accept an optional `source` parameter (`native` or `ev_charger`) and return only matching records. The CSV export SHALL respect the same filter. The Executor page SHALL offer a source filter (All / Inverter / EV) and SHALL show a distinct badge for each EV work mode, with the charger id, value sent and error shown in the record details.

#### Scenario: Filter to EV actions
- **WHEN** the user selects "EV" in the Executor history filter
- **THEN** only records with `source="ev_charger"` SHALL be listed, each with an EV badge

### Requirement: Battery Top Up ends at its target SoC
The `force_charge` quick action SHALL end when the house battery SoC reaches or exceeds its `target_soc`, not after a fixed duration, and SHALL be rejected when its target is invalid or already reached.

#### Scenario: User clears the Top Up
- **GIVEN** a Top Up is active
- **WHEN** the user clears it
- **THEN** the quick action SHALL end

#### Scenario: Duration list does not apply to force_charge
- **WHEN** a `force_charge` request is made
- **THEN** it SHALL NOT require or be limited by the 15/30/60-minute duration list
- **AND** `force_stop` and `force_heat` SHALL keep their existing duration behaviour

#### Scenario: Target above 100 rejected
- **WHEN** a Top Up to a `target_soc` above 100 is requested
- **THEN** the request SHALL be rejected

#### Scenario: Target reached
- **GIVEN** a Top Up to 80% is active
- **WHEN** the battery SoC reads 80%
- **THEN** the quick action SHALL be cleared and the executor SHALL follow the schedule on the next tick

#### Scenario: Charging longer than an hour
- **GIVEN** a Top Up to 100% starting at 20%
- **WHEN** 60 minutes pass and SoC is 70%
- **THEN** the Top Up SHALL still be active

#### Scenario: Safety timeout
- **GIVEN** a Top Up whose target is never reached
- **WHEN** 24 hours have passed since it started
- **THEN** the quick action SHALL be cleared

#### Scenario: Target below minimum SoC rejected
- **GIVEN** `min_soc_percent` is 12
- **WHEN** a Top Up to 10% is requested
- **THEN** the request SHALL be rejected

#### Scenario: Already at target rejected
- **GIVEN** battery SoC is 85%
- **WHEN** a Top Up to 80% is requested
- **THEN** the request SHALL be rejected with an error saying the target is already reached

### Requirement: Inverter profile switch always applies on reload
On config reload, the executor SHALL load the newly configured inverter profile whenever the resolved profile name differs from the currently loaded one, regardless of profile file modification times. It SHALL also reload when the name is unchanged but that profile file's mtime has changed. A null, empty or missing `system.inverter_profile` SHALL resolve to `generic` during reload, as it does at startup.

#### Scenario: Switch between profiles with identical file mtimes
- **WHEN** the loaded profile is `generic`, the config is saved with `inverter_profile: deye`, and `profiles/generic.yaml` and `profiles/deye.yaml` have identical mtimes
- **THEN** after the next reload the active profile SHALL be `deye`
- **AND** the executor status SHALL report `deye` with no profile error

#### Scenario: Null profile on reload
- **WHEN** the config is reloaded with `inverter_profile: null`
- **THEN** the active profile SHALL be `generic`
- **AND** no path named after the null value (e.g. `profiles/None.yaml`) SHALL be consulted

#### Scenario: Same profile file edited
- **WHEN** the profile name is unchanged and its profile file's mtime changes
- **THEN** the profile SHALL be reloaded from disk

### Requirement: Planned battery charging retains separate grid-charging intent

The executor SHALL represent total battery charging separately from planned grid-charging intent, and SHALL preserve explicit zero rather than treating it as missing.

Schedule parsing SHALL prefer non-null `charge_kw`, otherwise derive intent from non-null `grid_import_kw` or `import_kwh`, capped by total battery charging.

#### Scenario: Import energy uses the 15-minute slot convention
- **WHEN** intent is derived from `import_kwh`
- **THEN** the existing 15-minute slot convention SHALL be used and the same cap by total battery charging SHALL apply

#### Scenario: All source fields absent leave intent unknown
- **WHEN** `charge_kw`, `grid_import_kw` and `import_kwh` are all absent or null
- **THEN** grid-charging intent SHALL remain unknown

#### Scenario: Explicit zero takes precedence over import fallback
- **WHEN** a slot has `battery_charge_kw = 3`, `charge_kw = 0`, and `grid_import_kw = 2`
- **THEN** parsed total battery charging SHALL be 3 kW
- **AND** parsed grid-charging intent SHALL be zero

#### Scenario: Grid import power provides fallback intent
- **WHEN** a slot has total battery charging of 3 kW, no non-null `charge_kw`, and `grid_import_kw = 5`
- **THEN** parsed grid-charging intent SHALL be capped at 3 kW

#### Scenario: Grid import energy provides fallback intent
- **WHEN** a 15-minute slot has total battery charging of 3 kW, no non-null power source fields, and `import_kwh = 0.25`
- **THEN** parsed grid-charging intent SHALL be 1 kW

#### Scenario: Null source fields do not erase a usable fallback
- **WHEN** a slot has total battery charging of 3 kW, `charge_kw = null`, and `grid_import_kw = 0`
- **THEN** parsed grid-charging intent SHALL be zero

### Requirement: Normal battery charge mode follows planned source intent

In normal planned operation, positive total battery charging with explicit zero grid-charging intent SHALL select `self_consumption` (or `idle` under EV source isolation), whether export is positive or zero. Positive grid-charging intent SHALL select `charge` unless the higher-priority battery-export condition applies. This rule SHALL NOT replace explicit runtime override decisions.

#### Scenario: Solar charging consumes all surplus
- **WHEN** a normal slot plans 3 kW total battery charging, zero grid charging, and zero export
- **THEN** the controller SHALL select `self_consumption`
- **AND** it SHALL NOT select the profile's grid-charge mode

#### Scenario: Solar charging leaves export surplus
- **WHEN** a normal slot plans 3 kW total battery charging, zero grid charging, and 1 kW export without battery discharge
- **THEN** the controller SHALL select `self_consumption`

#### Scenario: Solar charging during EV isolation
- **WHEN** a slot plans 3 kW total battery charging with zero grid charging and EV source isolation is active
- **THEN** the controller SHALL select `idle`
- **AND** it SHALL NOT select the profile's grid-charge mode

#### Scenario: Mixed or grid-only charging remains enabled
- **WHEN** a normal slot plans 3 kW total battery charging, positive grid-charging intent, and no battery export
- **THEN** the controller SHALL select `charge`

#### Scenario: Planned battery export retains priority
- **WHEN** a slot satisfies the existing battery-export condition with positive battery discharge and positive export
- **THEN** the controller SHALL select `export` before applying charge-source selection

#### Scenario: Explicit charge override remains effective
- **WHEN** an explicit runtime override requests battery charging while the underlying schedule has zero grid-charging intent
- **THEN** the controller SHALL follow the explicit override according to existing override behavior

### Requirement: EV battery source isolation preserves charging intent

When EV source isolation rebuilds a slot to block battery discharge, it SHALL preserve the original planned grid-charging intent, including explicit zero and unknown values. Blocking discharge SHALL NOT turn solar-only charging into grid charging.

#### Scenario: EV isolation preserves solar-only charging
- **WHEN** EV isolation is active for a slot with positive total battery charging and explicit zero grid charging
- **THEN** the adjusted slot SHALL retain zero grid-charging intent
- **AND** normal mode selection SHALL be `idle` (battery discharge blocked, PV charging still permitted by the profile's idle actions), not `charge`

#### Scenario: EV isolation preserves planned grid charging
- **WHEN** EV isolation is active for a slot with positive total battery charging and positive grid-charging intent
- **THEN** the adjusted slot SHALL retain that intent
- **AND** normal mode selection SHALL remain `charge`

### Requirement: Source-less schedules retain legacy charge selection

For schedules with no supported non-null charging-source fields, the executor SHALL retain unknown source intent and existing mode-selection behavior: positive battery charging with zero export selects `charge`, while positive charging with export and no discharge selects `self_consumption`.

#### Scenario: Legacy charge slot remains compatible
- **WHEN** a schedule contains positive `battery_charge_kw`, zero export, and no charging-source fields
- **THEN** source intent SHALL remain unknown
- **AND** the controller SHALL retain `charge` selection

#### Scenario: Legacy solar-surplus slot remains compatible
- **WHEN** a source-less schedule contains positive battery charging, positive export, and no discharge
- **THEN** the controller SHALL retain `self_consumption` selection

### Requirement: Charging-source acceptance includes planner and profile boundaries

Automated regression coverage SHALL verify the charging-source distinction through planner output formatting, executor parsing, mode selection, and the resulting profile actions for Fronius and Deye. Controller-only tests SHALL NOT be treated as proof of physical inverter behavior or financial savings.

#### Scenario: Zero-import planner output reaches the executor unchanged
- **WHEN** a planner result charges the battery with zero grid import and zero export and passes through schedule formatting and parsing
- **THEN** the executor SHALL retain explicit zero grid-charging intent and select `self_consumption`

#### Scenario: Fronius solar-only plan avoids forced grid charge
- **WHEN** normal mode selection receives an explicit solar-only charging plan with the Fronius profile
- **THEN** profile action coverage SHALL verify `Auto` selection rather than `Charge from Grid`

#### Scenario: Deye solar-only plan disables grid charging
- **WHEN** normal mode selection receives an explicit solar-only charging plan with the Deye profile
- **THEN** profile action coverage SHALL verify that `grid_charging_enable` is commanded off

### Requirement: Sensor reads are isolated
A failure to read or parse one sensor SHALL NOT prevent any other sensor from being gathered. Each failure SHALL log a warning naming the entity id and reason, rate-limited per entity so a persistent fault does not log every tick.

#### Scenario: One non-numeric sensor
- **WHEN** one numeric sensor returns a non-numeric state while phase sensors are live
- **THEN** the phase currents are still populated in the system state

#### Scenario: Persistent fault
- **WHEN** the same entity fails on consecutive ticks
- **THEN** a warning with its entity id and reason is logged at most once per rate-limit interval

### Requirement: Config reload reaches the action dispatcher
When `reload_config()` loads a changed config, the new `ExecutorConfig` SHALL be applied to the `ActionDispatcher` at the start of the next tick, without restart. Each tick SHALL snapshot the config once and the dispatcher SHALL use only that snapshot for the whole tick, even if a reload from another thread completes mid-tick.

#### Scenario: soc_target entity changed in Settings
- **GIVEN** the executor runs with `executor.inverter.soc_target: input_number.master_soc_target`
- **WHEN** the config is saved with `soc_target: number.inverter_program_6_soc` and `reload_config()` runs
- **THEN** the next SoC target write goes to `number.inverter_program_6_soc`
- **AND** no write goes to `input_number.master_soc_target`

#### Scenario: Unchanged config
- **WHEN** `reload_config()` runs and config and profile mtimes are unchanged
- **THEN** the dispatcher config object is not replaced

#### Scenario: Reload during a tick
- **GIVEN** a tick is executing with `soc_target: input_number.master_soc_target`
- **WHEN** an API thread calls `reload_config()` with `soc_target: number.inverter_program_6_soc` before the tick's SoC write
- **THEN** that tick writes only `input_number.master_soc_target`
- **AND** the next tick writes `number.inverter_program_6_soc`

### Requirement: EV source isolation preserves the slot plan
EV source isolation SHALL zero only battery discharge; every other `SlotPlan` field SHALL reach the controller unchanged. Water heaters SHALL follow their plan during isolation for every trigger.

#### Scenario: Planned EV charging with per-device water plan
- **GIVEN** a switch-controlled heater planned at 3.1 kW and planned EV charging in the same slot
- **WHEN** isolation starts
- **THEN** the heater's decision temperature SHALL be `temp_normal` and the heater switch SHALL be turned or left on

#### Scenario: Manual EV charge with water plan
- **GIVEN** an active manual EV charge and a heater planned in the slot
- **WHEN** the executor ticks
- **THEN** the heater SHALL stay on its plan

#### Scenario: Actual unplanned charging with water plan
- **GIVEN** measured EV power above 0.1 kW, no planned EV charging, and a heater planned in the slot
- **WHEN** the executor ticks
- **THEN** the heater SHALL stay on its plan

#### Scenario: All other fields preserved
- Fields include `water_heater_plans`, `water_heating_boost`, `ev_charger_plans`, `ev_surplus_kw`, `custom_entity_active`, `soc_entry`, `slot_start`, `slot_end`.
- **WHEN** isolation builds its slot from any `SlotPlan`
- **THEN** every field of `SlotPlan` except `discharge_kw` and `discharge_blocked_by_ev` SHALL equal the original's

### Requirement: Executor page shows the before-state of the water heater without a fake temperature
In "State before execution" the Executor page SHALL show a numeric temperature with `°C` only when `before_water_temp` has a value. For a switch (on/off) heater with no temperature it SHALL show the heater's switch state before execution (On or Off, from the `previous_value` of the record's `water_switch` action). When neither is available it SHALL show "—" without a unit.

#### Scenario: Switch heater
- **GIVEN** a record with `before_water_temp` null and a `water_switch` action whose `previous_value` is "off"
- **THEN** the cell SHALL show "Off" and no `°C`

#### Scenario: Temperature heater with failed read
- **GIVEN** a record with `before_water_temp` null and no `water_switch` action
- **THEN** the cell SHALL show "—" with no `°C`

#### Scenario: Temperature heater with a reading
- **GIVEN** `before_water_temp` 55.5
- **THEN** the cell SHALL show the temperature with `°C`

### Requirement: Manual water boost is never cancelled or refused based on battery SoC

While a manual water boost is active, the executor SHALL apply the boost (FORCE_HEAT override) on every tick regardless of battery SoC, including at or below `battery.min_soc_percent`. The executor SHALL NOT clear the boost, log a cancellation, or send a cancellation notification because of SoC.

#### Scenario: Boost at low SoC stays active

- **WHEN** a manual water boost is active and battery SoC (5%) is below `min_soc_percent` (10%)
- **THEN** the boost remains active after the tick
- **AND** the executor produces a FORCE_HEAT override with the boost temperature
- **AND** no cancellation notification is sent

### Requirement: Manual water boost runs idle with the plan slot soc_target

The boost override SHALL run in the `idle` mode intent so battery discharge is blocked, and its `soc_target` SHALL equal the current plan slot's `soc_target`, the value EV isolation and hold slots use in idle. Only when no plan slot exists SHALL it be the live SoC, at least `battery.min_soc_percent`.

#### Scenario: Boost never discharges the battery

- **WHEN** a manual water boost override is applied at any SoC
- **THEN** the mode intent is `idle` with zero discharge value and no discharge write
- **AND** the override `soc_target` equals the current plan slot's `soc_target`

#### Scenario: Boost without a plan slot

- **WHEN** a manual water boost is active and no plan slot exists
- **THEN** the override `soc_target` equals the live SoC rounded, but not below `min_soc_percent`

#### Scenario: Boost with min-SoC guard latched

- **WHEN** the min-SoC discharge guard is latched and a manual boost is active
- **THEN** the boost is still applied and the battery stays blocked from discharging

### Requirement: EV charge start and stop notifications follow their settings
The executor SHALL send a notification for a real EV charge start when `notifications.on_ev_charge_start` is true (default true) and for a real stop when `notifications.on_ev_charge_stop` is true (default false). Both SHALL be fields of the executor notification config. Only a write that went through SHALL notify.

#### Scenario: Start notification enabled by default
- **GIVEN** no `on_ev_charge_start` key in the user's config
- **WHEN** the dispatcher turns a charger on successfully
- **THEN** an EV charging-started notification SHALL be sent

#### Scenario: Stop notification off by default
- **GIVEN** no `on_ev_charge_stop` key in the user's config
- **WHEN** the dispatcher turns a charger off successfully
- **THEN** no notification SHALL be sent

#### Scenario: Stop notification enabled
- **GIVEN** `notifications.on_ev_charge_stop: true`
- **WHEN** the dispatcher turns a charger off successfully
- **THEN** an EV charging-stopped notification SHALL be sent

#### Scenario: Start notification disabled
- **GIVEN** `notifications.on_ev_charge_start: false`
- **WHEN** the dispatcher turns a charger on successfully
- **THEN** no notification SHALL be sent

#### Scenario: Idempotent or failed writes do not notify
- **WHEN** the charger is already in the requested state, the write fails, or the target entity is unavailable
- **THEN** no start or stop notification SHALL be sent

### Requirement: Slot parsing preserves a planned SoC of 0%
The executor SHALL read `soc_target_percent` (falling back to `soc_target`) and `projected_soc_percent` (falling back to `soc_projected`) from a plan slot without treating 0 as missing. The default of 50 SHALL apply only when the value is absent, `None` or not parseable as a number.

#### Scenario: Zero SoC target is preserved
- **WHEN** a plan slot has `soc_target_percent` of 0
- **THEN** the parsed slot plan has `soc_target` 0

#### Scenario: Zero projected SoC is preserved
- **WHEN** a plan slot has `projected_soc_percent` of 0
- **THEN** the parsed slot plan has `soc_projected` 0

#### Scenario: Missing values fall back to the default
- **WHEN** a plan slot has no SoC target or projected SoC fields, or they are `None`
- **THEN** the parsed slot plan has `soc_target` 50 and `soc_projected` 50

#### Scenario: Discharge slot with a 0% target keeps discharging
- **WHEN** a discharge slot has a planned SoC target of 0 and live SoC is 49%
- **THEN** the controller selects `self_consumption`, not `idle`
