import pytest

from backend.api.routers.config import _validate_config_for_save


def test_validate_config_executor_entities_required_when_enabled():
    config = {
        "executor": {"enabled": True, "inverter": {}},
        "system": {"has_battery": True},
        "input_sensors": {},
    }
    issues = _validate_config_for_save(config)

    # REV UI23: Missing required entities now return warnings instead of errors
    # to allow incremental configuration across tabs
    warning_messages = [i["message"] for i in issues if i["severity"] == "warning"]
    assert any("work_mode" in m for m in warning_messages)
    assert any("grid_charging_enable" in m for m in warning_messages)
    assert any("battery_soc" in m for m in warning_messages)


def test_validate_config_executor_entities_not_required_when_disabled():
    config = {
        "executor": {"enabled": False, "inverter": {}},
        "system": {"has_battery": True},
        "input_sensors": {},
    }
    issues = _validate_config_for_save(config)

    # Should NOT have errors for missing executor entities if disabled
    # (But might still have battery capacity error if has_battery is True)
    error_messages = [i["message"] for i in issues if i["severity"] == "error"]
    assert not any("executor.inverter.work_mode" in m for m in error_messages)
    assert not any("executor.inverter.grid_charging_enable" in m for m in error_messages)
    # input_sensors.battery_soc might still be considered critical for other things?
    # Current implementation in _validate_config_for_save only checks them if executor is enabled.
    assert not any("input_sensors.battery_soc" in m for m in error_messages)


def test_validate_config_battery_capacity_required():
    config = {
        "executor": {"enabled": False},
        "system": {"has_battery": True},
        "battery": {"capacity_kwh": 0},
    }
    issues = _validate_config_for_save(config)
    assert any(
        "Battery enabled but capacity not configured" in i["message"]
        for i in issues
        if i["severity"] == "error"
    )


def test_validate_config_valid_config_no_issues():
    config = {
        "executor": {
            "enabled": True,
            "inverter": {
                "work_mode": "select.inverter_work_mode",
                "grid_charging_enable": "switch.inverter_grid_charging",
                "soc_target": "number.soc_target",
            },
        },
        "system": {"has_battery": True, "location": {"latitude": 59.3, "longitude": 18.1}},
        "battery": {"capacity_kwh": 10.0},
        "input_sensors": {"battery_soc": "sensor.battery_soc"},
    }
    issues = _validate_config_for_save(config)
    errors = [i for i in issues if i["severity"] == "error"]
    assert len(errors) == 0


@pytest.mark.parametrize("defer", [0, 23])
def test_water_heating_accepts_deferral_endpoints_and_long_gap(defer):
    issues = _validate_config_for_save(
        {
            "system": {"has_battery": False, "has_water_heater": False},
            "water_heating": {"defer_up_to_hours": defer},
            "water_heaters": [
                {
                    "id": "tank",
                    "max_hours_between_heating": 28,
                    "idle_power_threshold_kw": 0.1,
                }
            ],
        }
    )
    water_errors = [
        issue
        for issue in issues
        if issue["severity"] == "error"
        and (
            "defer_up_to_hours" in issue["message"] or "idle_power_threshold_kw" in issue["message"]
        )
    ]
    assert water_errors == []


@pytest.mark.parametrize("defer", [30, float("inf"), float("nan"), -0.1])
def test_water_heating_rejects_invalid_deferral_with_actionable_field(defer):
    issues = _validate_config_for_save(
        {"system": {"has_battery": False}, "water_heating": {"defer_up_to_hours": defer}}
    )
    errors = [issue["message"] for issue in issues if issue["severity"] == "error"]
    assert any(
        "water_heating.defer_up_to_hours" in message and "0 and 23" in message for message in errors
    )


@pytest.mark.parametrize("cutoff", [-0.1, float("inf"), float("nan")])
def test_water_heating_rejects_invalid_idle_cutoff(cutoff):
    issues = _validate_config_for_save(
        {
            "system": {"has_battery": False, "has_water_heater": True},
            "water_heaters": [{"id": "tank", "idle_power_threshold_kw": cutoff}],
        }
    )
    errors = [issue["message"] for issue in issues if issue["severity"] == "error"]
    assert any(
        "idle_power_threshold_kw" in message and "finite and non-negative" in message
        for message in errors
    )


def test_validate_config_battery_entities_not_required_if_no_battery():
    config = {
        "executor": {"enabled": True, "inverter": {}},
        "system": {"has_battery": False},
        "input_sensors": {},
        # Provide valid non-battery config to avoid other errors
        "battery": {"capacity_kwh": 0},
    }
    issues = _validate_config_for_save(config)

    # Should NOT have errors for missing battery entities
    error_messages = [i["message"] for i in issues if i["severity"] == "error"]
    assert not any("executor.inverter.work_mode" in m for m in error_messages)
    assert not any("executor.inverter.grid_charging_enable" in m for m in error_messages)
    assert not any("input_sensors.battery_soc" in m for m in error_messages)


def test_validate_config_fronius_success():
    """Verify Fronius config validates without grid_charging_entity."""
    config = {
        "executor": {
            "enabled": True,
            "inverter": {
                "work_mode": "select.mode",
                "max_charge_power": "number.max_charge",
                "max_discharge_power": "number.max_discharge",
                "minimum_reserve": "number.reserve",
                "grid_charge_power": "number.charge_power",
                "soc_target": "input_number.target",
            },
        },
        "system": {
            "has_battery": True,
            "inverter_profile": "fronius",
            "location": {"latitude": 59.3, "longitude": 18.1},
        },
        "input_sensors": {"battery_soc": "sensor.soc"},
        "battery": {"capacity_kwh": 10},
        "water_heating": {},
    }
    issues = _validate_config_for_save(config)
    errors = [i for i in issues if i["severity"] == "error"]
    assert len(errors) == 0, f"Found errors: {errors}"


class TestWaterHeaterValidation:
    """Test water_heaters[] array validation (ARC15)."""

    def test_valid_water_heater_new_format(self):
        config = {
            "config_version": 2,
            "system": {"has_water_heater": True, "has_battery": False, "has_ev_charger": False},
            "water_heaters": [
                {
                    "id": "main_tank",
                    "name": "Main Water Heater",
                    "enabled": True,
                    "power_kw": 3.0,
                    "min_kwh_per_day": 6.0,
                    "sensor": "sensor.vvb_power",
                    "type": "binary",
                }
            ],
        }
        issues = _validate_config_for_save(config)
        water_heater_errors = [
            i for i in issues if i["severity"] == "error" and "water heater" in i["message"].lower()
        ]
        assert len(water_heater_errors) == 0

    def test_water_heater_missing_id(self):
        config = {
            "config_version": 2,
            "system": {"has_water_heater": True, "has_battery": False, "has_ev_charger": False},
            "water_heaters": [{"name": "Main Water Heater", "power_kw": 3.0}],
        }
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("missing required field 'id'" in e["message"] for e in errors)

    def test_water_heater_duplicate_id(self):
        config = {
            "config_version": 2,
            "system": {"has_water_heater": True, "has_battery": False, "has_ev_charger": False},
            "water_heaters": [
                {"id": "main_tank", "name": "Water Heater 1", "power_kw": 3.0},
                {"id": "main_tank", "name": "Water Heater 2", "power_kw": 3.0},
            ],
        }
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("Duplicate water heater ID" in e["message"] for e in errors)

    def _control_config(self, heater):
        return {
            "config_version": 2,
            "system": {"has_water_heater": True, "has_battery": False, "has_ev_charger": False},
            "water_heaters": [
                {
                    "id": "main_tank",
                    "name": "Main Water Heater",
                    "power_kw": 3.0,
                    **heater,
                }
            ],
        }

    def test_switch_entity_without_control_type_is_inferred_and_written_back(self):
        config = self._control_config({"target_entity": "switch.vvb"})
        issues = _validate_config_for_save(config)
        assert not any(
            issue["severity"] == "error" and "target_entity" in issue["message"] for issue in issues
        )
        assert config["water_heaters"][0]["control_type"] == "switch"

    def test_number_entity_without_control_type_is_inferred_temperature(self):
        config = self._control_config({"target_entity": "number.vvb", "control_type": ""})
        issues = _validate_config_for_save(config)
        assert not any(
            issue["severity"] == "error" and "target_entity" in issue["message"] for issue in issues
        )
        assert config["water_heaters"][0]["control_type"] == "temperature"

    def test_explicit_mismatch_is_error_with_heater_field(self):
        issues = _validate_config_for_save(
            self._control_config({"target_entity": "switch.vvb", "control_type": "temperature"})
        )
        errors = [i for i in issues if i["severity"] == "error"]
        assert any(
            "control_type to 'switch'" in e["message"]
            and e.get("field") == "water_heaters.0.control_type"
            for e in errors
        )

    def test_unsupported_domains_are_errors_listing_supported(self):
        for entity in ("climate.x", "water_heater.x"):
            issues = _validate_config_for_save(self._control_config({"target_entity": entity}))
            assert any(
                i["severity"] == "error" and "number., input_number." in i["guidance"]
                for i in issues
            ), entity

    def test_number_entity_with_switch_control_is_error(self):
        issues = _validate_config_for_save(
            self._control_config({"target_entity": "number.vvb", "control_type": "switch"})
        )
        assert any(
            issue["severity"] == "error" and "main_tank" in issue["message"] for issue in issues
        )

    def test_matching_control_entity_pairs_pass(self):
        for heater in (
            {"target_entity": "input_number.vvb"},
            {"target_entity": "input_boolean.vvb", "control_type": "switch"},
        ):
            issues = _validate_config_for_save(self._control_config(heater))
            assert not any(
                issue["severity"] == "error" and "target_entity" in issue["message"]
                for issue in issues
            )

    def test_missing_sensor_does_not_create_control_error(self):
        issues = _validate_config_for_save(self._control_config({"target_entity": "number.vvb"}))
        assert not any(
            issue["severity"] == "error" and "sensor" in issue["message"] for issue in issues
        )

    def test_load_model_binary_does_not_imply_switch_control(self):
        issues = _validate_config_for_save(
            self._control_config({"type": "binary", "target_entity": "input_number.vvb"})
        )
        assert not any(
            issue["severity"] == "error" and "target_entity" in issue["message"] for issue in issues
        )


class TestWaterHeaterTypeValidation:
    """fix-loadtype-enum-and-surface-warnings: water heater type validation,
    mirroring the EV charger current-type check."""

    def _base_config(self, wh_overrides):
        wh = {
            "id": "main_tank",
            "name": "Main Water Heater",
            "power_kw": 3.0,
        }
        wh.update(wh_overrides)
        return {
            "config_version": 2,
            "system": {"has_water_heater": True, "has_battery": False, "has_ev_charger": False},
            "water_heaters": [wh],
        }

    def test_valid_modulating_type_no_warning(self):
        config = self._base_config({"type": "modulating"})
        issues = _validate_config_for_save(config)
        assert not any("uses unsupported type" in i["message"] for i in issues)

    def test_unknown_type_warns(self):
        config = self._base_config({"type": "power"})
        issues = _validate_config_for_save(config)
        warnings = [i for i in issues if i["severity"] == "warning"]
        assert any(
            "uses unsupported type" in w["message"] and "main_tank" in w["message"]
            for w in warnings
        )

    def test_unknown_type_does_not_block_save(self):
        config = self._base_config({"type": "power"})
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert not any("uses unsupported type" in e["message"] for e in errors)


class TestEVChargerValidation:
    """Test ev_chargers[] array validation (ARC15)."""

    def test_valid_ev_charger_new_format(self):
        config = {
            "config_version": 2,
            "system": {"has_ev_charger": True, "has_battery": False, "has_water_heater": False},
            "ev_chargers": [
                {
                    "id": "tesla",
                    "name": "Tesla Model 3",
                    "enabled": True,
                    "rated_power_kw": 11.0,
                    "battery_capacity_kwh": 82.0,
                    "sensor": "sensor.tesla_power",
                    "type": "variable",
                }
            ],
        }
        issues = _validate_config_for_save(config)
        ev_errors = [
            i for i in issues if i["severity"] == "error" and "ev charger" in i["message"].lower()
        ]
        assert len(ev_errors) == 0

    def test_legacy_departure_time_does_not_block_save(self):
        """per-device-ev-scheduling: malformed legacy goal fields must never block a settings save."""
        config = {
            "config_version": 2,
            "system": {"has_ev_charger": True, "has_battery": False, "has_water_heater": False},
            "ev_chargers": [
                {
                    "id": "tesla",
                    "name": "Tesla",
                    "rated_power_kw": 11.0,
                    "battery_capacity_kwh": 82.0,
                    "departure_time": 1200,
                    "penalty_levels": [{"max_soc": 80, "penalty": 1.0}],
                }
            ],
            "ev_departure_time": "invalid",
        }
        issues = _validate_config_for_save(config)
        errors_and_warnings = [
            i
            for i in issues
            if "departure" in i["message"].lower() or "penalty" in i["message"].lower()
        ]
        assert len(errors_and_warnings) == 0


class TestEVChargerCurrentTypeValidation:
    """universal-load-balancing 1.6: type: current field validation replaces the
    old blanket 'not yet implemented' warning."""

    def _base_config(self, ev_overrides):
        ev = {
            "id": "goe",
            "name": "go-e Gemini",
            "rated_power_kw": 11.0,
            "battery_capacity_kwh": 82.0,
        }
        ev.update(ev_overrides)
        return {
            "config_version": 2,
            "system": {"has_ev_charger": True, "has_battery": False, "has_water_heater": False},
            "ev_chargers": [ev],
        }

    def test_valid_current_type_no_warning(self):
        config = self._base_config(
            {
                "type": "current",
                "current_entity": "number.goe_current",
                "switch_entity": "select.goe_frc",
                "charge_enabled_value": "charge",
                "charge_disabled_value": "dont_charge",
                "min_current_a": 6,
                "max_current_a": 16,
            }
        )
        issues = _validate_config_for_save(config)
        assert not any("uses unsupported type" in i["message"] for i in issues)
        assert not any("switch_entity" in i["message"] for i in issues)
        assert not any("current_entity" in i["message"] for i in issues)
        assert not any("max_current_a" in i["message"] for i in issues)

    def test_current_type_without_current_entity_is_error(self):
        config = self._base_config({"type": "current", "max_current_a": 16})
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("current_entity" in e["message"] for e in errors)

    def test_current_type_without_max_current_a_is_error(self):
        config = self._base_config({"type": "current", "current_entity": "number.goe_current"})
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("max_current_a" in e["message"] for e in errors)

    def test_current_type_invalid_min_current_a_is_error(self):
        config = self._base_config(
            {
                "type": "current",
                "current_entity": "number.goe_current",
                "max_current_a": 16,
                "min_current_a": 0,
            }
        )
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("min_current_a" in e["message"] for e in errors)

    def test_current_type_without_switch_entity_is_error(self):
        config = self._base_config(
            {
                "type": "current",
                "current_entity": "number.goe_current",
                "switch_entity": "",
                "max_current_a": 16,
            }
        )
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("'goe'" in e["message"] and "switch_entity" in e["message"] for e in errors)

    def test_disabled_current_type_without_switch_entity_not_error(self):
        config = self._base_config(
            {
                "type": "current",
                "enabled": False,
                "current_entity": "number.goe_current",
                "max_current_a": 16,
            }
        )
        issues = _validate_config_for_save(config)
        assert not any("switch_entity" in i["message"] for i in issues)

    def test_unknown_type_still_warns(self):
        config = self._base_config({"type": "power"})
        issues = _validate_config_for_save(config)
        warnings = [i for i in issues if i["severity"] == "warning"]
        assert any("uses unsupported type" in w["message"] for w in warnings)


class TestLoadBalancingValidation:
    """universal-load-balancing 1.5: startup validation with actionable errors."""

    def _base_config(self, load_balancing, **extra):
        config = {
            "config_version": 2,
            "system": {"has_battery": False, "has_water_heater": False, "has_ev_charger": False},
            "load_balancing": load_balancing,
        }
        config.update(extra)
        return config

    def test_disabled_produces_no_load_balancing_issues(self):
        config = self._base_config({"enabled": False})
        issues = _validate_config_for_save(config)
        assert not any("load_balancing" in i["message"] for i in issues)

    @staticmethod
    def _grid_point(**over):
        point = {
            "id": "main",
            "name": "Main",
            "position": "grid",
            "phase_sensors": {"l1": "sensor.l1", "l2": "sensor.l2", "l3": "sensor.l3"},
        }
        point.update(over)
        return point

    def test_missing_main_fuse_a_is_error(self):
        config = self._base_config(
            {
                "enabled": True,
                "protection_points": [self._grid_point()],
                "loads": [{"device_type": "custom_entity", "device_id": "pump", "phases": [1]}],
            }
        )
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("system.grid.main_fuse_a" in e["message"] for e in errors)

    def test_main_fuse_a_too_large_is_error(self):
        config = self._base_config(
            {"enabled": True, "protection_points": [self._grid_point()], "loads": []}
        )
        config["system"]["grid"] = {"main_fuse_a": 200}
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("system.grid.main_fuse_a" in e["message"] for e in errors)

    def test_missing_phase_sensor_is_error(self):
        config = self._base_config(
            {
                "enabled": True,
                "protection_points": [
                    self._grid_point(phase_sensors={"l1": "sensor.l1", "l3": "sensor.l3"})
                ],
                "loads": [{"device_type": "custom_entity", "device_id": "pump", "phases": [1]}],
            }
        )
        config["system"]["grid"] = {"main_fuse_a": 20}
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("phase_sensors.l2" in e["message"] for e in errors)

    def test_no_protection_points_is_error(self):
        config = self._base_config({"enabled": True, "loads": []})
        config["system"]["grid"] = {"main_fuse_a": 20}
        errors = [i for i in _validate_config_for_save(config) if i["severity"] == "error"]
        assert any("protection point" in e["message"] for e in errors)

    def test_empty_loads_is_error(self):
        config = self._base_config({"enabled": True, "loads": []})
        config["system"]["grid"] = {"main_fuse_a": 20}
        config["input_sensors"] = {
            "grid_current_l1": "sensor.l1",
            "grid_current_l2": "sensor.l2",
            "grid_current_l3": "sensor.l3",
        }
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("load_balancing.loads" in e["message"] for e in errors)

    def test_load_references_unknown_ev_charger_is_error(self):
        config = self._base_config(
            {
                "enabled": True,
                "loads": [{"device_type": "ev_charger", "device_id": "ghost", "phases": [1]}],
            }
        )
        config["system"]["grid"] = {"main_fuse_a": 20}
        config["input_sensors"] = {
            "grid_current_l1": "sensor.l1",
            "grid_current_l2": "sensor.l2",
            "grid_current_l3": "sensor.l3",
        }
        config["ev_chargers"] = [{"id": "real_ev"}]
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any(
            "references unknown EV charger id" in e["message"] and "ghost" in e["message"]
            for e in errors
        )

    def test_load_with_empty_phases_is_error(self):
        config = self._base_config(
            {
                "enabled": True,
                "loads": [{"device_type": "custom_entity", "device_id": "pump", "phases": []}],
            }
        )
        config["system"]["grid"] = {"main_fuse_a": 20}
        config["input_sensors"] = {
            "grid_current_l1": "sensor.l1",
            "grid_current_l2": "sensor.l2",
            "grid_current_l3": "sensor.l3",
        }
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("empty phases list" in e["message"] for e in errors)

    def _lb_config(self, loads, heaters):
        config = self._base_config({"enabled": True, "loads": loads})
        config["system"]["grid"] = {"main_fuse_a": 20}
        config["input_sensors"] = {
            "grid_current_l1": "sensor.l1",
            "grid_current_l2": "sensor.l2",
            "grid_current_l3": "sensor.l3",
        }
        config["config_version"] = 2
        config["system"]["has_water_heater"] = True
        config["water_heaters"] = heaters
        return config

    @staticmethod
    def _heater(**extra):
        return {"id": "main_tank", "name": "Tank", "power_kw": 3.0, **extra}

    @pytest.mark.parametrize("bad", [[4], [], [0], [1, 1], "3", [True]])
    def test_water_heater_invalid_phases_is_error(self, bad):
        config = self._lb_config(
            [{"device_type": "water_heater", "device_id": "main_tank"}],
            [self._heater(phases=bad)],
        )
        issues = _validate_config_for_save(config)
        assert any(
            i["severity"] == "error" and i.get("field") == "water_heaters.0.phases" for i in issues
        )

    @pytest.mark.parametrize("good", [None, [3], [1, 2], [1, 2, 3]])
    def test_water_heater_valid_phases_pass(self, good):
        heater = self._heater() if good is None else self._heater(phases=good)
        config = self._lb_config(
            [{"device_type": "water_heater", "device_id": "main_tank"}], [heater]
        )
        issues = _validate_config_for_save(config)
        assert not any("phases" in i["message"] for i in issues if i["severity"] == "error")

    def test_water_heater_load_does_not_require_phases(self):
        config = self._lb_config(
            [{"device_type": "water_heater", "device_id": "main_tank"}], [self._heater()]
        )
        issues = _validate_config_for_save(config)
        assert not any("empty phases list" in i["message"] for i in issues)

    def test_water_heater_load_phases_without_device_warns(self):
        config = self._lb_config(
            [{"device_type": "water_heater", "device_id": "ghost", "phases": [2]}],
            [self._heater()],
        )
        issues = _validate_config_for_save(config)
        assert any(
            i["severity"] == "warning" and "no matching water heater" in i["message"]
            for i in issues
        )

    def test_fully_valid_config_has_no_load_balancing_errors(self):
        config = self._base_config(
            {
                "enabled": True,
                "loads": [{"device_type": "water_heater", "device_id": "main_tank", "phases": [2]}],
            }
        )
        config["system"]["grid"] = {"main_fuse_a": 20}
        config["load_balancing"]["protection_points"] = [self._grid_point()]
        config["water_heaters"] = [{"id": "main_tank"}]
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert not any(
            "load_balancing" in e["message"]
            or "grid_current" in e["message"]
            or "main_fuse_a" in e["message"]
            for e in errors
        )


class TestLoadBalancingPowerSensorValidation:
    """load-balancing-power-sensors: unit recognition, type: current rejection
    from loads[], dynamically-throttled charger satisfying the "at least one
    balanced load" rule, and give_way_order reference validation."""

    def _base_config(self, load_balancing, **extra):
        config = {
            "config_version": 2,
            "system": {
                "has_battery": False,
                "has_water_heater": False,
                "has_ev_charger": False,
                "grid": {"main_fuse_a": 20},
            },
            "load_balancing": {
                "protection_points": [
                    {
                        "id": "main",
                        "name": "Main",
                        "position": "grid",
                        "phase_sensors": {"l1": "sensor.l1", "l2": "sensor.l2", "l3": "sensor.l3"},
                    }
                ],
                **load_balancing,
            },
        }
        config.update(extra)
        return config

    def test_unrecognized_unit_is_error(self):
        config = self._base_config({"enabled": True, "loads": []})
        config["ev_chargers"] = [{"id": "goe", "type": "current"}]
        phase_units = {"sensor.l1": {"unit_of_measurement": "lux", "device_class": ""}}
        issues = _validate_config_for_save(config, phase_units)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("phase_sensors.l1" in e["message"] and "lux" in e["message"] for e in errors)

    def test_recognized_power_unit_is_not_an_error(self):
        config = self._base_config({"enabled": True, "loads": []})
        config["ev_chargers"] = [{"id": "goe", "type": "current"}]
        phase_units = {
            "sensor.l1": {"unit_of_measurement": "W", "device_class": "power"},
            "sensor.l2": {"unit_of_measurement": "A", "device_class": "current"},
            "sensor.l3": {"unit_of_measurement": "kW", "device_class": "power"},
        }
        issues = _validate_config_for_save(config, phase_units)
        errors = [i for i in issues if i["severity"] == "error"]
        assert not any("unrecognized unit" in e["message"] for e in errors)

    def test_unitless_sensor_is_error_until_a_unit_is_chosen(self):
        config = self._base_config({"enabled": True, "loads": []})
        config["ev_chargers"] = [{"id": "goe", "type": "current"}]
        phase_units = {"sensor.l1": {"unit_of_measurement": "", "device_class": ""}}

        def unrecognized(cfg):
            return any(
                "unrecognized unit" in i["message"]
                for i in _validate_config_for_save(cfg, phase_units)
                if i["severity"] == "error"
            )

        assert unrecognized(config)
        config["sensor_unit_overrides"] = {"sensor.l1": "W"}
        assert not unrecognized(config)

    def test_no_phase_sensor_units_available_skips_unit_check(self):
        # Simulates HA being unreachable at validation time (best-effort check).
        config = self._base_config({"enabled": True, "loads": []})
        config["ev_chargers"] = [{"id": "goe", "type": "current"}]
        issues = _validate_config_for_save(config, {})
        errors = [i for i in issues if i["severity"] == "error"]
        assert not any("unrecognized unit" in e["message"] for e in errors)

    def test_type_current_charger_in_loads_is_error(self):
        config = self._base_config(
            {
                "enabled": True,
                "loads": [{"device_type": "ev_charger", "device_id": "goe", "phases": [1]}],
            }
        )
        config["ev_chargers"] = [{"id": "goe", "type": "current"}]
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("type: current" in e["message"] and "goe" in e["message"] for e in errors)

    def test_type_binary_charger_in_loads_is_still_allowed(self):
        config = self._base_config(
            {
                "enabled": True,
                "loads": [{"device_type": "ev_charger", "device_id": "goe", "phases": [1]}],
            }
        )
        config["ev_chargers"] = [{"id": "goe", "type": "binary"}]
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert not any("type: current" in e["message"] for e in errors)

    def test_dynamically_throttled_charger_alone_satisfies_at_least_one_load(self):
        config = self._base_config({"enabled": True, "loads": []})
        config["ev_chargers"] = [{"id": "goe", "type": "current"}]
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert not any("load_balancing.loads is empty" in e["message"] for e in errors)

    def test_empty_loads_and_no_current_charger_is_still_error(self):
        config = self._base_config({"enabled": True, "loads": []})
        config["ev_chargers"] = [{"id": "goe", "type": "binary"}]
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("load_balancing.loads is empty" in e["message"] for e in errors)

    def test_type_current_in_loads_error_points_to_give_way_list(self):
        """load-balancing-completion 2.1: the error guidance names the give-way list."""
        config = self._base_config(
            {
                "enabled": True,
                "loads": [{"device_type": "ev_charger", "device_id": "goe", "phases": [1]}],
            }
        )
        config["ev_chargers"] = [{"id": "goe", "type": "current"}]
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("goe" in e["message"] and "give-way" in e["guidance"] for e in errors)

    def test_give_way_order_dangling_charger_reference_is_warning(self):
        config = self._base_config(
            {
                "enabled": True,
                "loads": [],
                "give_way_order": [
                    {"kind": "charger", "id": "goe"},
                    {"kind": "charger", "id": "ghost"},
                ],
            }
        )
        config["ev_chargers"] = [{"id": "goe", "type": "current"}]
        issues = _validate_config_for_save(config)
        warnings = [i for i in issues if i["severity"] == "warning"]
        assert any("ghost" in w["message"] and "give_way_order" in w["message"] for w in warnings)
        assert not any("goe" in w["message"] and "give_way_order" in w["message"] for w in warnings)

    def test_give_way_order_dangling_shed_reference_is_warning(self):
        config = self._base_config(
            {
                "enabled": True,
                "loads": [{"device_type": "custom_entity", "device_id": "pump", "phases": [1]}],
                "give_way_order": [
                    {"kind": "shed", "id": "pump"},
                    {"kind": "shed", "id": "gone"},
                ],
            }
        )
        issues = _validate_config_for_save(config)
        warnings = [i for i in issues if i["severity"] == "warning"]
        assert any("gone" in w["message"] and "give_way_order" in w["message"] for w in warnings)


class TestLoadBalancingCompletionWarnings:
    """load-balancing-completion 2.2/2.3: slow-tick and no-SoC-sensor warnings."""

    def _base_config(self, **extra):
        config = {
            "config_version": 2,
            "system": {
                "has_battery": False,
                "has_water_heater": False,
                "has_ev_charger": False,
                "grid": {"main_fuse_a": 20},
            },
            "input_sensors": {
                "grid_current_l1": "sensor.l1",
                "grid_current_l2": "sensor.l2",
                "grid_current_l3": "sensor.l3",
            },
            "load_balancing": {"enabled": True, "loads": []},
            "ev_chargers": [
                {
                    "id": "goe",
                    "type": "current",
                    "current_entity": "number.goe_current",
                    "max_current_a": 16,
                    "soc_sensor": "sensor.ev_soc",
                }
            ],
        }
        config.update(extra)
        return config

    def test_slow_tick_with_balancing_enabled_is_warning_not_error(self):
        config = self._base_config(executor={"interval_seconds": 300})
        issues = _validate_config_for_save(config)
        warnings = [i for i in issues if i["severity"] == "warning"]
        matching = [
            w
            for w in warnings
            if "executor.interval_seconds" in w["message"] and "load_balancing" in w["message"]
        ]
        assert matching
        assert "15" in matching[0]["guidance"]
        assert not any(
            "executor.interval_seconds" in e["message"] for e in issues if e["severity"] == "error"
        )

    def test_fast_tick_produces_no_slow_tick_warning(self):
        config = self._base_config(executor={"interval_seconds": 5})
        issues = _validate_config_for_save(config)
        assert not any("executor.interval_seconds" in i["message"] for i in issues)

    def test_slow_tick_without_balancing_produces_no_warning(self):
        config = self._base_config(executor={"interval_seconds": 300})
        config["load_balancing"]["enabled"] = False
        issues = _validate_config_for_save(config)
        assert not any("executor.interval_seconds" in i["message"] for i in issues)

    def test_current_charger_without_soc_sensor_warns(self):
        config = self._base_config()
        del config["ev_chargers"][0]["soc_sensor"]
        issues = _validate_config_for_save(config)
        warnings = [i for i in issues if i["severity"] == "warning"]
        matching = [w for w in warnings if "soc_sensor" in w["message"]]
        assert matching
        assert "goe" in matching[0]["message"]
        assert "progress" in matching[0]["guidance"]

    def test_current_charger_with_soc_sensor_does_not_warn(self):
        config = self._base_config()
        issues = _validate_config_for_save(config)
        assert not any("soc_sensor" in i["message"] for i in issues)

    def test_binary_charger_without_soc_sensor_does_not_warn(self):
        config = self._base_config()
        config["ev_chargers"] = [{"id": "goe", "type": "binary"}]
        config["load_balancing"]["loads"] = [
            {"device_type": "ev_charger", "device_id": "goe", "phases": [1]}
        ]
        issues = _validate_config_for_save(config)
        assert not any("soc_sensor" in i["message"] for i in issues)


class TestBackwardCompatibility:
    """Test backward compatibility (ARC15)."""

    def test_legacy_water_heater_format(self):
        config = {
            "config_version": 1,
            "system": {"has_water_heater": True, "has_battery": False, "has_ev_charger": False},
            "water_heating": {"power_kw": 3.0, "min_kwh_per_day": 6.0},
            "deferrable_loads": [
                {
                    "id": "water_heater",
                    "name": "Water Heater",
                    "type": "binary",
                    "nominal_power_kw": 3.0,
                }
            ],
        }
        issues = _validate_config_for_save(config)
        water_heater_errors = [
            i for i in issues if i["severity"] == "error" and "water heater" in i["message"].lower()
        ]
        assert len(water_heater_errors) == 0


class TestPreWriteValidation:
    """Test pre-write structural validation (F57)."""

    def test_validate_config_for_write_success(self):
        from backend.config_migration import validate_config_for_write

        config = {
            "config_version": 2,
            "system": {},
            "battery": {},
            "executor": {},
            "input_sensors": {},
        }
        assert validate_config_for_write(config) is True

    def test_validate_config_for_write_missing_section(self):
        from backend.config_migration import validate_config_for_write

        config = {"config_version": 2, "system": {}, "executor": {}, "input_sensors": {}}
        assert validate_config_for_write(config) is False

    def test_validate_config_for_write_deprecated_key(self):
        from backend.config_migration import validate_config_for_write

        config = {
            "config_version": 2,
            "system": {},
            "battery": {},
            "executor": {},
            "input_sensors": {},
            "deferrable_loads": [],
        }
        assert validate_config_for_write(config) is False


def test_validate_config_inverter_warnings_when_missing():
    """Should warn when inverter limits are missing and battery/solar are enabled."""
    config = {
        "executor": {"enabled": False},
        "system": {
            "has_battery": True,
            "has_solar": True,
            "inverter": {},  # Missing max_ac_power_kw and max_dc_input_kw
        },
        "battery": {"capacity_kwh": 10.0},
    }
    issues = _validate_config_for_save(config)

    # Should have warnings for missing inverter config
    warning_messages = [i["message"] for i in issues if i["severity"] == "warning"]
    assert any("Inverter AC power limit not configured" in m for m in warning_messages)
    assert any("Inverter DC input limit not configured" in m for m in warning_messages)


def test_validate_config_inverter_no_warning_when_configured():
    """Should not warn when inverter limits are configured."""
    config = {
        "executor": {"enabled": False},
        "system": {
            "has_battery": True,
            "has_solar": True,
            "inverter": {
                "max_ac_power_kw": 10.0,
                "max_dc_input_kw": 12.0,
            },
        },
        "battery": {"capacity_kwh": 10.0},
    }
    issues = _validate_config_for_save(config)

    # Should NOT have warnings for inverter config
    warning_messages = [i["message"] for i in issues if i["severity"] == "warning"]
    assert not any("Inverter AC power limit not configured" in m for m in warning_messages)
    assert not any("Inverter DC input limit not configured" in m for m in warning_messages)


def test_validate_config_inverter_both_warnings_with_solar():
    """Should warn about both AC and DC when solar is enabled (regardless of battery)."""
    config = {
        "executor": {"enabled": False},
        "system": {
            "has_battery": False,
            "has_solar": True,
            "inverter": {},  # Missing limits
        },
        "battery": {"capacity_kwh": 0},
    }
    issues = _validate_config_for_save(config)

    warning_messages = [i["message"] for i in issues if i["severity"] == "warning"]
    # AC power warning SHOULD appear (has solar - AC limit needed for PV export)
    assert any("Inverter AC power limit not configured" in m for m in warning_messages)
    # DC input warning SHOULD appear (has solar)
    assert any("Inverter DC input limit not configured" in m for m in warning_messages)


def test_validate_config_inverter_ac_only_warning_with_battery():
    """Should only warn about AC power when battery is enabled but solar is not."""
    config = {
        "executor": {"enabled": False},
        "system": {
            "has_battery": True,
            "has_solar": False,
            "inverter": {},  # Missing limits
        },
        "battery": {"capacity_kwh": 10.0},
    }
    issues = _validate_config_for_save(config)

    warning_messages = [i["message"] for i in issues if i["severity"] == "warning"]
    # AC power warning SHOULD appear (has battery)
    assert any("Inverter AC power limit not configured" in m for m in warning_messages)
    # DC input warning should NOT appear (no solar)
    assert not any("Inverter DC input limit not configured" in m for m in warning_messages)


class TestExcessPvPriorityValidation:
    """excess-pv-priority-dispatch 1.5: executor.excess_pv.priority[] validation."""

    def _base_config(self, priority, ev_chargers=None, **excess_pv_overrides):
        config = {
            "config_version": 2,
            "system": {"has_battery": False, "has_solar": False, "has_water_heater": False},
            "ev_chargers": ev_chargers or [],
            "executor": {
                "enabled": False,
                "excess_pv": {"priority": priority, **excess_pv_overrides},
            },
        }
        return config

    def test_valid_priority_list_no_issues(self):
        config = self._base_config(
            [
                {"type": "ev", "charger_id": "goe"},
                {"type": "water_heater_boost"},
                {"type": "custom_entity", "entity": "switch.pool_pump"},
            ],
            ev_chargers=[{"id": "goe", "name": "go-e", "type": "current"}],
        )
        issues = _validate_config_for_save(config)
        assert not any("executor.excess_pv.priority" in i["message"] for i in issues)

    def test_unknown_type_is_error(self):
        config = self._base_config([{"type": "solar_curtailment"}])
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("unknown type" in e["message"] for e in errors)

    def test_ev_entry_missing_charger_id_is_error(self):
        config = self._base_config([{"type": "ev"}])
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("references unknown or non-current charger_id" in e["message"] for e in errors)

    def test_ev_entry_referencing_binary_charger_is_error(self):
        config = self._base_config(
            [{"type": "ev", "charger_id": "leaf"}],
            ev_chargers=[{"id": "leaf", "name": "Leaf", "type": "binary"}],
        )
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("references unknown or non-current charger_id" in e["message"] for e in errors)

    def test_ev_entry_referencing_current_charger_is_valid(self):
        config = self._base_config(
            [{"type": "ev", "charger_id": "goe"}],
            ev_chargers=[{"id": "goe", "name": "go-e", "type": "current"}],
        )
        issues = _validate_config_for_save(config)
        assert not any("charger_id" in i["message"] for i in issues)

    def test_custom_entity_missing_entity_is_error(self):
        config = self._base_config([{"type": "custom_entity"}])
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("missing 'entity'" in e["message"] for e in errors)

    def test_reward_override_breaking_monotonicity_is_warning(self):
        config = self._base_config(
            [
                {"type": "water_heater_boost"},
                {"type": "custom_entity", "entity": "switch.pool_pump", "reward_sek_per_kwh": 10.0},
            ],
            boost_reward_sek_per_kwh=0.5,
        )
        issues = _validate_config_for_save(config)
        warnings = [i for i in issues if i["severity"] == "warning"]
        assert any("higher-priority entry" in w["message"] for w in warnings)

    def test_default_rank_scaling_preserves_monotonicity_no_warning(self):
        config = self._base_config(
            [
                {"type": "ev", "charger_id": "goe"},
                {"type": "water_heater_boost"},
                {"type": "custom_entity", "entity": "switch.pool_pump"},
            ],
            ev_chargers=[{"id": "goe", "name": "go-e", "type": "current"}],
            boost_reward_sek_per_kwh=0.5,
        )
        issues = _validate_config_for_save(config)
        assert not any("higher-priority entry" in i["message"] for i in issues)

    def test_empty_priority_list_no_issues(self):
        config = self._base_config([])
        issues = _validate_config_for_save(config)
        assert not any("executor.excess_pv.priority" in i["message"] for i in issues)


class TestEVChargerPhaseSwitchingValidation:
    """excess-pv-priority-dispatch 1.5: phase_switching_enabled requires phase_mode_entity."""

    def _base_config(self, ev_overrides):
        ev = {"id": "goe", "name": "go-e Gemini", "type": "current"}
        ev.update(ev_overrides)
        return {
            "config_version": 2,
            "system": {"has_ev_charger": True, "has_battery": False, "has_water_heater": False},
            "ev_chargers": [ev],
        }

    def test_enabled_without_entity_is_error(self):
        config = self._base_config({"phase_switching_enabled": True})
        issues = _validate_config_for_save(config)
        errors = [i for i in issues if i["severity"] == "error"]
        assert any("phase_mode_entity" in e["message"] for e in errors)

    def test_enabled_with_entity_no_error(self):
        config = self._base_config(
            {"phase_switching_enabled": True, "phase_mode_entity": "select.goe_phase_mode"}
        )
        issues = _validate_config_for_save(config)
        assert not any("phase_mode_entity" in i["message"] for i in issues)

    def test_disabled_without_entity_no_error(self):
        config = self._base_config({"phase_switching_enabled": False})
        issues = _validate_config_for_save(config)
        assert not any("phase_mode_entity" in i["message"] for i in issues)

    def test_select_control_and_input_select_control_are_supported(self):
        for entity in ("select.goe_mode", "input_select.goe_mode"):
            issues = _validate_config_for_save(
                self._base_config(
                    {
                        "type": "binary",
                        "switch_entity": entity,
                        "charge_enabled_value": "On",
                        "charge_disabled_value": "Off",
                    }
                )
            )
            assert not any("switch_entity may be invalid" in i["message"] for i in issues)

    def test_select_mappings_must_be_nonempty_and_distinct(self):
        for overrides, expected in (
            ({"switch_entity": "select.goe_mode", "charge_enabled_value": ""}, "non-empty"),
            (
                {
                    "switch_entity": "select.goe_mode",
                    "charge_enabled_value": "On",
                    "charge_disabled_value": "On",
                },
                "must differ",
            ),
        ):
            issues = _validate_config_for_save(self._base_config(overrides))
            assert any(expected in i["message"] for i in issues if i["severity"] == "error")

    def test_phase_mode_requires_select_and_distinct_phase_options(self):
        issues = _validate_config_for_save(
            self._base_config(
                {
                    "phase_switching_enabled": True,
                    "phase_mode_entity": "switch.goe_phase",
                    "phase_1_value": "Force_1",
                    "phase_3_value": "Force_1",
                }
            )
        )
        errors = [issue["message"] for issue in issues if issue["severity"] == "error"]
        assert any("must be a select or input_select" in message for message in errors)
        assert any("must differ" in message for message in errors)

    def test_custom_plug_states_cannot_be_empty(self):
        issues = _validate_config_for_save(self._base_config({"plugged_in_states": " ,  "}))
        assert any(
            "plugged_in_states must contain" in issue["message"]
            for issue in issues
            if issue["severity"] == "error"
        )


class TestEVChargerPowerModelValidation:
    """ev-planning-model: current chargers need amps + phases; binary need rated_power_kw."""

    def _config(self, ev):
        base = {"id": "ev", "name": "EV", "battery_capacity_kwh": 60.0}
        base.update(ev)
        return {
            "config_version": 2,
            "system": {"has_ev_charger": True, "has_battery": False, "has_water_heater": False},
            "ev_chargers": [base],
        }

    def _power_errors(self, config):
        return [
            i
            for i in _validate_config_for_save(config)
            if i["severity"] == "error"
            and any(
                k in i["message"]
                for k in ("max_current_a", "phases", "rated_power_kw", "max_power_kw")
            )
        ]

    def test_current_charger_without_kw_field_is_valid(self):
        config = self._config(
            {"type": "current", "min_current_a": 6, "max_current_a": 10, "phases": [1, 2, 3]}
        )
        assert self._power_errors(config) == []

    def test_current_charger_missing_amps_rejected(self):
        errors = self._power_errors(self._config({"type": "current", "phases": [1, 2, 3]}))
        assert any("max_current_a" in e["message"] for e in errors)

    def test_current_charger_missing_phases_rejected(self):
        errors = self._power_errors(self._config({"type": "current", "max_current_a": 16}))
        assert any("phases" in e["message"] for e in errors)

    def test_binary_charger_requires_positive_rated_power(self):
        errors = self._power_errors(self._config({"type": "binary", "rated_power_kw": 0}))
        assert any("rated_power_kw" in e["message"] for e in errors)
        assert self._power_errors(self._config({"type": "binary", "rated_power_kw": 3.7})) == []


class TestEVPlanningValidation:
    """ev-planning-model: ev_planning.* deferral risk margin ranges."""

    def _errors(self, ev_planning, kepler=None):
        config = {
            "config_version": 2,
            "system": {
                "has_ev_charger": False,
                "has_battery": False,
                "has_water_heater": False,
                "has_solar": False,
            },
            "ev_planning": ev_planning,
        }
        if kepler is not None:
            config["kepler"] = kepler
        return [i for i in _validate_config_for_save(config) if i["severity"] == "error"]

    def test_defaults_are_valid(self):
        assert (
            self._errors(
                {
                    "deferral_risk_margin_percent": 12,
                    "deferral_risk_margin_max_percent": 50,
                    "deferral_risk_ramp_hours": 48,
                }
            )
            == []
        )

    def test_base_out_of_range_rejected_naming_key(self):
        errors = self._errors({"deferral_risk_margin_percent": 150})
        assert any("ev_planning.deferral_risk_margin_percent" in e["message"] for e in errors)

    def test_max_below_base_rejected(self):
        errors = self._errors(
            {"deferral_risk_margin_percent": 30, "deferral_risk_margin_max_percent": 20}
        )
        assert any("ev_planning.deferral_risk_margin_max_percent" in e["message"] for e in errors)

    def test_max_above_200_rejected(self):
        errors = self._errors({"deferral_risk_margin_max_percent": 250})
        assert any("deferral_risk_margin_max_percent" in e["message"] for e in errors)

    def test_ramp_hours_range(self):
        assert any(
            "deferral_risk_ramp_hours" in e["message"]
            for e in self._errors({"deferral_risk_ramp_hours": 0})
        )
        assert any(
            "deferral_risk_ramp_hours" in e["message"]
            for e in self._errors({"deferral_risk_ramp_hours": 200})
        )

    def test_shortfall_penalty_must_be_positive(self):
        errors = self._errors({}, kepler={"ev_shortfall_penalty_sek_per_kwh": -1})
        assert any("ev_shortfall_penalty_sek_per_kwh" in e["message"] for e in errors)
        assert self._errors({}, kepler={"ev_shortfall_penalty_sek_per_kwh": 50.0}) == []

    def test_ev_shortfall_penalty_guidance_uses_configured_currency(self):
        config = {
            "config_version": 2,
            "system": {"has_battery": False, "has_solar": False, "has_water_heater": False},
            "nordpool": {"currency": "EUR"},
            "kepler": {"ev_shortfall_penalty_sek_per_kwh": -1},
        }
        issues = _validate_config_for_save(config)
        guidance = next(i["guidance"] for i in issues if "ev_shortfall_penalty" in i["message"])
        assert "EUR/kWh" in guidance
        assert "SEK" not in guidance


def _errors(config):
    return [i["message"] for i in _validate_config_for_save(config) if i["severity"] == "error"]


def test_nominal_grid_voltage_range():
    base = {"system": {"has_battery": False}}
    assert not any("nominal_voltage_v" in m for m in _errors(base))
    ok = {"system": {"has_battery": False, "grid": {"nominal_voltage_v": 230}}}
    assert not any("nominal_voltage_v" in m for m in _errors(ok))
    for bad in (50, 400, "230", True):
        cfg = {"system": {"has_battery": False, "grid": {"nominal_voltage_v": bad}}}
        assert any("system.grid.nominal_voltage_v" in m for m in _errors(cfg)), bad


def test_current_charger_missing_phases_message_uses_name():
    cfg = {
        "config_version": 2,
        "system": {"has_battery": False, "has_ev_charger": True},
        "ev_chargers": [
            {
                "id": "c1",
                "name": "Garage",
                "type": "current",
                "max_current_a": 12,
                "battery_capacity_kwh": 60,
            }
        ],
    }
    assert "Configure phases for Garage to enable planning" in _errors(cfg)


def _pricing_config(**pricing):
    return {"system": {"has_battery": False}, "pricing": {"grid_transfer_fee_sek": 0.25, **pricing}}


def _transfer_issues(config):
    return [
        i
        for i in _validate_config_for_save(config)
        if "transfer fee" in i["message"].lower() or "transfer_fee" in i["message"]
    ]


def test_transfer_fee_valid_rules_no_issues():
    config = _pricing_config(
        transfer_fee_mode="time_of_use",
        transfer_fee_rules=[
            {
                "months": [11, 12, 1],
                "weekdays": [0, 4],
                "hours": {"start": 22, "end": 6},
                "fee_sek": 0.5,
            },
            {"fee_sek": 0},
        ],
    )
    assert _transfer_issues(config) == []


def test_transfer_fee_equal_hours_rejected_naming_rule():
    config = _pricing_config(
        transfer_fee_rules=[{"fee_sek": 0.3}, {"hours": {"start": 8, "end": 8}, "fee_sek": 0.3}]
    )
    issues = _transfer_issues(config)
    assert len(issues) == 1
    assert issues[0]["severity"] == "error"
    assert "rule 2" in issues[0]["message"]


@pytest.mark.parametrize(
    "rule",
    [
        {"months": [13], "fee_sek": 0.1},
        {"weekdays": [7], "fee_sek": 0.1},
        {"hours": {"start": 6, "end": 25}, "fee_sek": 0.1},
        {"months": [1]},
        {"fee_sek": -0.1},
        {"fee_sek": "abc"},
    ],
)
def test_transfer_fee_invalid_rule_errors(rule):
    issues = _transfer_issues(_pricing_config(transfer_fee_rules=[rule]))
    assert [i["severity"] for i in issues] == ["error"]
    assert "rule 1" in issues[0]["message"]


def test_transfer_fee_invalid_mode_error():
    issues = _transfer_issues(_pricing_config(transfer_fee_mode="peak"))
    assert [i["severity"] for i in issues] == ["error"]


def test_transfer_fee_tou_without_rules_warns():
    issues = _transfer_issues(
        _pricing_config(transfer_fee_mode="time_of_use", transfer_fee_rules=[])
    )
    assert [i["severity"] for i in issues] == ["warning"]
    assert "no rules" in issues[0]["message"]


@pytest.mark.parametrize(
    "key",
    ["subscription_fee_sek_per_month", "supplier_fee_sek_per_year", "supplier_markup_sek_kwh"],
)
def test_validate_fixed_fee_keys_reject_negative_and_non_numbers(key):
    for bad in (-1, "510", True):
        issues = _validate_config_for_save({"pricing": {key: bad}})
        assert any(i["severity"] == "error" and key in i["message"] for i in issues)


def test_validate_fixed_fee_keys_accept_zero_and_positive():
    config = {
        "pricing": {
            "subscription_fee_sek_per_month": 510,
            "supplier_fee_sek_per_year": 0,
            "supplier_markup_sek_kwh": 0.1132,
        }
    }
    issues = _validate_config_for_save(config)
    assert not any("pricing." in i["message"] and i["severity"] == "error" for i in issues)


def test_default_config_pricing_keys():
    from pathlib import Path

    import yaml

    default = Path(__file__).resolve().parents[2] / "config.default.yaml"
    pricing = yaml.safe_load(default.read_text(encoding="utf-8"))["pricing"]
    assert pricing["energy_tax_sek"] == 0.36
    assert pricing["subscription_fee_sek_per_month"] == 0
    assert pricing["supplier_fee_sek_per_year"] == 0
    assert pricing["supplier_markup_sek_kwh"] == 0


def _s_index_issues(config):
    return [i for i in _validate_config_for_save(config) if i.get("field") == "s_index.base_factor"]


@pytest.mark.parametrize(
    ("s_index", "expected"),
    [
        ({"base_factor": 0.9}, True),
        ({"base_factor": 1.6, "max_factor": 1.5}, True),
        ({"base_factor": 1.6}, True),  # max_factor defaults to 1.5
        ({"base_factor": 1.1, "max_factor": 1.5}, False),
        ({"base_factor": 1.0}, False),
        ({"base_factor": 1.5, "max_factor": 1.5}, False),
        ({"base_factor": 1.6, "max_factor": "abc"}, False),  # non-number max skips upper bound
        ({"base_factor": "abc"}, False),
        ({"base_factor": True}, False),
        ({"max_factor": 1.5}, False),
    ],
)
def test_s_index_base_factor_warning(s_index, expected):
    issues = _s_index_issues({"s_index": s_index})
    assert bool(issues) is expected
    assert all(i["severity"] == "warning" for i in issues)


def test_s_index_base_factor_absent_section_no_issue():
    assert _s_index_issues({}) == []
    assert _s_index_issues({"s_index": None}) == []


def test_s_index_base_factor_warning_does_not_block_save():
    issues = _validate_config_for_save({"s_index": {"base_factor": 0.5}})
    s_index_issues = [i for i in issues if i.get("field") == "s_index.base_factor"]
    assert [i["severity"] for i in s_index_issues] == ["warning"]
