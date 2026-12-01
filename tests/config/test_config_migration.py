import logging
from pathlib import Path

import pytest

# Setup logging
logging.basicConfig(level=logging.INFO)


class TestDeprecatedKeyRemoval:
    """Test that deprecated keys are actually deleted."""

    def test_remove_deprecated_keys_root_level(self):
        from backend.config_migration import remove_deprecated_keys

        config = {
            "config_version": 2,
            "deferrable_loads": [],
            "ev_charger": {},
            "solar_array": {},
        }
        result, changed = remove_deprecated_keys(config)
        assert changed
        assert "deferrable_loads" not in result
        assert "ev_charger" not in result
        assert "solar_array" not in result

    def test_remove_deprecated_keys_nested(self):
        from backend.config_migration import remove_deprecated_keys

        config = {
            "executor": {
                "inverter": {
                    "work_mode": "select.ems_mode",
                    "work_mode_entity": "select.ems_mode",  # Deprecated
                    "soc_target": "",
                    "soc_target_entity": "",  # Deprecated
                }
            }
        }
        result, changed = remove_deprecated_keys(config)
        assert changed
        assert "work_mode" in result["executor"]["inverter"]
        assert "work_mode_entity" not in result["executor"]["inverter"]
        assert "soc_target_entity" not in result["executor"]["inverter"]

    def test_remove_stray_battery_kw_limit_keys(self):
        from backend.config_migration import remove_deprecated_keys

        battery = {
            "max_charge_power_kw": 8,
            "max_discharge_power_kw": 8,
            "max_charge_a": 100,
            "max_discharge_a": 100,
            "max_charge_w": 5000,
            "max_discharge_w": 5000,
        }
        result, changed = remove_deprecated_keys({"battery": dict(battery)})
        assert changed
        assert result["battery"] == {k: v for k, v in battery.items() if not k.endswith("power_kw")}
        _, changed_again = remove_deprecated_keys(result)
        assert not changed_again

    def test_remove_fictional_water_penalty_keys(self):
        """fix-water-comfort-truthfulness: the four global water_heating penalty
        keys were never read by the solver and must be stripped on migration,
        while the real controls are preserved."""
        from backend.config_migration import remove_deprecated_keys

        config = {
            "water_heating": {
                "comfort_level": 3,
                "defer_up_to_hours": 6,
                "enable_top_ups": True,
                "vacation_mode": {"enabled": False},
                "reliability_penalty_sek": 1000.0,  # fictional
                "block_penalty_sek": 0.5,  # fictional
                "spacing_penalty_sek": 0.20,  # fictional
                "block_start_penalty_sek": 3.0,  # fictional
            }
        }
        result, changed = remove_deprecated_keys(config)
        wh = result["water_heating"]
        assert changed
        for dead in (
            "reliability_penalty_sek",
            "block_penalty_sek",
            "spacing_penalty_sek",
            "block_start_penalty_sek",
        ):
            assert dead not in wh
        # Real controls preserved
        assert wh["comfort_level"] == 3
        assert wh["defer_up_to_hours"] == 6
        assert wh["enable_top_ups"] is True
        assert wh["vacation_mode"] == {"enabled": False}


class TestInverterKeyMigration:
    """Test migration of system.inverter.max_power_kw to max_ac_power_kw."""

    def test_migrate_inverter_max_power_kw_to_max_ac_power_kw(self):
        """Old key should be migrated to new key when new key doesn't exist."""
        from backend.config_migration import _migrate_inverter_keys

        config = {
            "system": {
                "inverter": {
                    "max_power_kw": 8.8,  # Old key
                }
            }
        }

        result, changed = _migrate_inverter_keys(config)

        assert changed is True
        assert result["system"]["inverter"]["max_ac_power_kw"] == 8.8

    def test_migrate_inverter_does_not_overwrite_existing(self):
        """Should NOT overwrite existing max_ac_power_kw when both keys exist."""
        from backend.config_migration import _migrate_inverter_keys

        config = {
            "system": {
                "inverter": {
                    "max_power_kw": 8.8,  # Old key
                    "max_ac_power_kw": 10.0,  # New key already exists
                }
            }
        }

        result, changed = _migrate_inverter_keys(config)

        assert changed is False
        assert result["system"]["inverter"]["max_ac_power_kw"] == 10.0

    def test_migrate_inverter_no_change_when_no_old_key(self):
        """Should not change anything when old key doesn't exist."""
        from backend.config_migration import _migrate_inverter_keys

        config = {"system": {"inverter": {}}}

        result, changed = _migrate_inverter_keys(config)

        assert changed is False
        assert "max_ac_power_kw" not in result["system"]["inverter"]

    def test_migrate_inverter_creates_inverter_section_if_missing(self):
        """Should handle missing inverter section gracefully."""
        from backend.config_migration import _migrate_inverter_keys

        config = {"system": {}}

        _result, changed = _migrate_inverter_keys(config)

        assert changed is False


class TestBackendSave:
    """Test backend save logic with template merge."""

    @pytest.mark.asyncio
    async def test_backend_save_removes_deprecated_keys(self, tmp_path, monkeypatch):
        from ruamel.yaml import YAML

        from backend.api.routers.config import save_config

        yaml_loader = YAML()

        config_file = tmp_path / "config.yaml"
        default_file = tmp_path / "config.default.yaml"

        user_config = {
            "config_version": 2,
            "deferrable_loads": [{"id": "old_load"}],
            "timezone": "Europe/London",
            "system": {
                "system_id": "test",
                "inverter_profile": "test",
                "has_solar": False,
                "has_battery": False,
            },
            "battery": {},
            "executor": {},
            "input_sensors": {},
        }

        default_config = {
            "config_version": 2,
            "timezone": "Europe/London",
            "system": {
                "system_id": "test",
                "inverter_profile": "test",
                "has_solar": False,
                "has_battery": False,
            },
            "battery": {},
            "executor": {},
            "input_sensors": {},
        }

        with config_file.open("w") as f:
            yaml_loader.dump(user_config, f)
        with default_file.open("w") as f:
            yaml_loader.dump(default_config, f)

        import backend.api.routers.config as config_router

        monkeypatch.setattr(
            config_router,
            "Path",
            lambda p: tmp_path / p if p in ["config.yaml", "config.default.yaml"] else Path(p),
        )
        monkeypatch.setattr(config_router, "peek_executor_instance", lambda: None)
        monkeypatch.setattr(config_router, "_validate_config_for_save", lambda x, *_: [])

        await save_config({"timezone": "Europe/Stockholm"})

        with config_file.open() as f:
            saved_data = yaml_loader.load(f)
        assert saved_data["timezone"] == "Europe/Stockholm"
        assert "deferrable_loads" not in saved_data

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "payload",
        [
            {"water_heating": {"defer_up_to_hours": 30}},
            {
                "water_heaters": [
                    {
                        "id": "main_tank",
                        "name": "Main Tank",
                        "enabled": True,
                        "power_kw": 3.0,
                        "min_kwh_per_day": 6.0,
                        "max_hours_between_heating": 28,
                        "water_min_spacing_hours": 4,
                        "idle_power_threshold_kw": float("nan"),
                        "sensor": "sensor.tank_power",
                        "target_entity": "number.tank_target",
                        "control_type": "temperature",
                        "type": "binary",
                    }
                ]
            },
        ],
    )
    @pytest.mark.parametrize("valid", [False, True])
    async def test_water_settings_are_persisted_or_rejected_atomically(
        self, tmp_path, monkeypatch, payload, valid
    ):
        from unittest.mock import AsyncMock

        from fastapi import HTTPException

        from backend.api.routers import config as config_router

        config_file = tmp_path / "config.yaml"
        default_file = tmp_path / "config.default.yaml"
        template = Path(__file__).parents[2] / "config.default.yaml"
        original = template.read_text(encoding="utf-8")
        config_file.write_text(original, encoding="utf-8")
        default_file.write_text(original, encoding="utf-8")

        real_path = Path
        monkeypatch.setattr(
            config_router,
            "Path",
            lambda value: (
                config_file
                if value == "config.yaml"
                else default_file
                if value == "config.default.yaml"
                else real_path(value)
            ),
        )
        monkeypatch.setattr(
            config_router, "_phase_sensor_units_for_config", AsyncMock(return_value={})
        )
        before = config_file.read_bytes()

        if valid:
            from ruamel.yaml import YAML

            saved = YAML().load(original)
            heater = dict(saved["water_heaters"][0])
            heater.update(max_hours_between_heating=28, idle_power_threshold_kw=0.1)
            await config_router.save_config(
                {"water_heating": {"defer_up_to_hours": 23}, "water_heaters": [heater]}
            )
            saved = YAML().load(config_file.read_text())
            assert saved["water_heating"]["defer_up_to_hours"] == 23
            assert saved["water_heaters"][0]["max_hours_between_heating"] == 28
            assert saved["water_heaters"][0]["idle_power_threshold_kw"] == 0.1
            return

        with pytest.raises(HTTPException) as exc_info:
            await config_router.save_config(payload)

        assert exc_info.value.status_code == 400
        assert config_file.read_bytes() == before


class TestBackupSystem:
    """Test timestamped backup system."""

    def test_create_timestamped_backup(self, tmp_path):
        from backend.config_migration import create_timestamped_backup

        config_file = tmp_path / "config.yaml"
        config_file.write_text("test content")

        backup_path = create_timestamped_backup(config_file)
        assert backup_path is not None
        assert backup_path.exists()
        assert "config.yaml_" in backup_path.name


class TestTemplateAwareMerge:
    """Test template_aware_merge functionality."""

    def test_merge_preserves_comments(self):
        from ruamel.yaml import YAML

        from backend.config_migration import template_aware_merge

        yaml_loader = YAML()
        template_str = """
# Global Comment
system:
  # Section Comment
  id: "default_id"
"""
        user_cfg = {"system": {"id": "user_id"}}
        template_cfg = yaml_loader.load(template_str)
        template_aware_merge(template_cfg, user_cfg)
        assert template_cfg["system"]["id"] == "user_id"


class TestTemplateMergeSizeStable:
    """Repeated template merges must be byte-stable and take comments only from the template."""

    EMPTY_PRIORITY = "    priority: []"
    POPULATED_PRIORITY = "    priority:\n      - type: water_heater_boost"
    EXAMPLE_MARKER = "# Example showing all three entry types"

    @staticmethod
    def _yaml():
        from ruamel.yaml import YAML

        yaml = YAML()
        yaml.preserve_quotes = True
        yaml.indent(mapping=2, sequence=4, offset=2)
        yaml.width = 4096
        return yaml

    @classmethod
    def _merge_cycle(cls, template_text: str, user_text: str) -> str:
        import io

        from backend.config_migration import template_aware_merge

        yaml = cls._yaml()
        template_cfg = yaml.load(template_text)
        user_cfg = yaml.load(user_text)
        template_aware_merge(template_cfg, user_cfg)
        buf = io.StringIO()
        yaml.dump(template_cfg, buf)
        return buf.getvalue()

    @classmethod
    def _template_text(cls) -> str:
        return (Path(__file__).resolve().parents[2] / "config.default.yaml").read_text(
            encoding="utf-8"
        )

    @classmethod
    def _populated_user_text(cls, template_text: str) -> str:
        assert cls.EMPTY_PRIORITY in template_text
        return template_text.replace(cls.EMPTY_PRIORITY, cls.POPULATED_PRIORITY, 1)

    def test_repeated_merges_are_byte_stable(self):
        template_text = self._template_text()
        user_text = self._populated_user_text(template_text)

        first = self._merge_cycle(template_text, user_text)
        current = first
        for _ in range(4):
            current = self._merge_cycle(template_text, current)
            assert current == first

        assert first.count(self.EXAMPLE_MARKER) == 1

    def test_bloated_config_self_heals(self):
        template_text = self._template_text()
        user_text = self._populated_user_text(template_text)
        baseline = self._merge_cycle(template_text, user_text)

        # Rebuild the duplicated comment block that earlier versions wrote.
        lines = template_text.splitlines()
        start = lines.index(self.EMPTY_PRIORITY) + 1
        end = start
        while lines[end].startswith("    #"):
            end += 1
        block = "\n".join(lines[start:end]) + "\n"
        assert self.EXAMPLE_MARKER in block
        bloated = user_text.replace(
            self.POPULATED_PRIORITY + "\n",
            self.POPULATED_PRIORITY + "\n" + block * 3,
            1,
        )
        assert bloated.count(self.EXAMPLE_MARKER) == 4

        healed = self._merge_cycle(template_text, bloated)

        assert healed.count(self.EXAMPLE_MARKER) == 1
        assert healed == baseline
        yaml = self._yaml()
        assert yaml.load(healed)["executor"]["excess_pv"]["priority"] == [
            {"type": "water_heater_boost"}
        ]

    def test_quoted_strings_and_lists_preserved(self):
        template_text = "# Top\nsystem:\n  # Name comment\n  name: 'default'\n  tags: []\n"
        user_text = 'system:\n  name: "Quoted Name"\n  tags:\n    - "a b"\n    - c\n'

        first = self._merge_cycle(template_text, user_text)
        second = self._merge_cycle(template_text, first)

        assert second == first
        assert '"Quoted Name"' in first
        assert '"a b"' in first
        loaded = self._yaml().load(first)
        assert loaded["system"]["name"] == "Quoted Name"
        assert loaded["system"]["tags"] == ["a b", "c"]
        assert first.count("# Name comment") == 1


class TestFullMigrationFlow:
    """Test the complete migration pipeline."""

    @pytest.mark.asyncio
    async def test_migrate_config_idempotent_for_clean_config(self, tmp_path, monkeypatch):
        """Verify that a clean config_version=2 config with no deprecated keys is not rewritten."""
        from ruamel.yaml import YAML

        import backend.config_migration as cm

        yaml_loader = YAML()
        config_file = tmp_path / "config.yaml"
        default_file = tmp_path / "config.default.yaml"

        clean_config = {
            "config_version": 2,
            "system": {
                "system_id": "test",
                "inverter_profile": "test",
                "has_solar": False,
                "has_battery": True,
            },
            "battery": {"min_soc_percent": 20},
            "executor": {},
            "input_sensors": {},
        }

        with config_file.open("w") as f:
            yaml_loader.dump(clean_config, f)
        with default_file.open("w") as f:
            yaml_loader.dump(clean_config, f)

        monkeypatch.setattr(
            cm,
            "Path",
            lambda p: tmp_path / p if p in ["config.yaml", "config.default.yaml"] else Path(p),
        )

        write_calls: list = []

        def mock_write(*args, **kwargs):
            write_calls.append(args)

        monkeypatch.setattr(cm, "_write_config", mock_write)

        await cm.migrate_config(strict_validation=False)

        assert len(write_calls) == 0, (
            f"_write_config was called {len(write_calls)} time(s) but should not have been "
            f"for a clean config with no deprecated keys"
        )


class TestWaterHeaterMigration:
    """Test water heater field migration from legacy locations to water_heaters[] array."""

    def test_migrate_all_water_heater_fields(self):
        """Legacy config with all three keys → values migrate into water_heaters[0], old keys removed."""
        from backend.config_migration import _migrate_water_heater_fields

        config = {
            "config_version": 2,
            "input_sensors": {
                "water_power": "sensor.boiler_power",
                "water_heater_consumption": "sensor.boiler_energy",
                "grid_power": "sensor.grid",
            },
            "executor": {
                "water_heater": {
                    "target_entity": "climate.boiler",
                    "temp_off": 40,
                    "temp_normal": 60,
                }
            },
            "water_heaters": [
                {
                    "id": "main_tank",
                    "sensor": "",
                    "energy_sensor": "",
                    "target_entity": "",
                    "power_kw": 3.0,
                }
            ],
        }

        result, changed = _migrate_water_heater_fields(config)

        assert changed is True
        # Values should be migrated
        assert result["water_heaters"][0]["sensor"] == "sensor.boiler_power"
        assert result["water_heaters"][0]["target_entity"] == "climate.boiler"
        # Old keys should be removed
        assert "water_power" not in result["input_sensors"]
        assert "water_heater_consumption" not in result["input_sensors"]
        assert "target_entity" not in result["executor"]["water_heater"]
        # Other keys should remain
        assert result["input_sensors"]["grid_power"] == "sensor.grid"
        assert result["executor"]["water_heater"]["temp_off"] == 40

    def test_migrate_preserves_existing_sensor(self):
        """Config with sensor already set → input_sensors.water_power is NOT copied, old key still removed."""
        from backend.config_migration import _migrate_water_heater_fields

        config = {
            "config_version": 2,
            "input_sensors": {
                "water_power": "sensor.boiler_power",
                "water_heater_consumption": "",
            },
            "executor": {
                "water_heater": {
                    "target_entity": "",
                }
            },
            "water_heaters": [
                {
                    "id": "main_tank",
                    "sensor": "sensor.existing_power",  # Already set
                    "energy_sensor": "",
                    "target_entity": "",
                }
            ],
        }

        result, changed = _migrate_water_heater_fields(config)

        assert changed is True  # Still changed because old keys are removed
        # Existing value should be preserved
        assert result["water_heaters"][0]["sensor"] == "sensor.existing_power"
        # Old key should still be removed
        assert "water_power" not in result["input_sensors"]

    def test_migrate_no_water_heaters(self):
        """Config with no water_heaters array should not crash."""
        from backend.config_migration import _migrate_water_heater_fields

        config = {
            "config_version": 2,
            "input_sensors": {
                "water_power": "sensor.boiler_power",
            },
        }

        result, changed = _migrate_water_heater_fields(config)

        # Should not crash, no changes made
        assert changed is False
        assert "input_sensors" in result

    def test_migrate_empty_water_heaters(self):
        """Config with empty water_heaters array should not crash."""
        from backend.config_migration import _migrate_water_heater_fields

        config = {
            "config_version": 2,
            "input_sensors": {
                "water_power": "sensor.boiler_power",
            },
            "water_heaters": [],
        }

        result, changed = _migrate_water_heater_fields(config)

        # Should not crash, no changes made to array
        assert changed is False
        assert result["water_heaters"] == []


class TestRemoveEnergySensorFields:
    """Tests for _remove_energy_sensor_fields migration step."""

    def test_removes_energy_sensor_from_ev_chargers(self):
        """energy_sensor is removed from all ev_chargers[] items."""
        from backend.config_migration import _remove_energy_sensor_fields

        config = {
            "ev_chargers": [
                {"id": "ev1", "sensor": "sensor.ev_power", "energy_sensor": "sensor.ev_energy"},
                {"id": "ev2", "sensor": "sensor.ev2_power", "energy_sensor": "sensor.ev2_energy"},
            ],
        }

        result, changed = _remove_energy_sensor_fields(config)

        assert changed is True
        assert "energy_sensor" not in result["ev_chargers"][0]
        assert "energy_sensor" not in result["ev_chargers"][1]
        assert result["ev_chargers"][0]["sensor"] == "sensor.ev_power"

    def test_removes_energy_sensor_from_water_heaters(self):
        """energy_sensor is removed from all water_heaters[] items."""
        from backend.config_migration import _remove_energy_sensor_fields

        config = {
            "water_heaters": [
                {"id": "wh1", "sensor": "sensor.wh_power", "energy_sensor": "sensor.wh_energy"},
            ],
        }

        result, changed = _remove_energy_sensor_fields(config)

        assert changed is True
        assert "energy_sensor" not in result["water_heaters"][0]
        assert result["water_heaters"][0]["sensor"] == "sensor.wh_power"

    def test_other_fields_untouched(self):
        """Other fields on the item are preserved."""
        from backend.config_migration import _remove_energy_sensor_fields

        config = {
            "ev_chargers": [
                {
                    "id": "ev1",
                    "name": "My EV",
                    "enabled": True,
                    "sensor": "sensor.ev",
                    "energy_sensor": "sensor.ev_energy",
                    "soc_sensor": "sensor.ev_soc",
                },
            ],
        }

        result, changed = _remove_energy_sensor_fields(config)

        assert changed is True
        item = result["ev_chargers"][0]
        assert item["id"] == "ev1"
        assert item["name"] == "My EV"
        assert item["enabled"] is True
        assert item["sensor"] == "sensor.ev"
        assert item["soc_sensor"] == "sensor.ev_soc"
        assert "energy_sensor" not in item

    def test_idempotent_no_error_if_field_absent(self):
        """No error if energy_sensor already absent; changed=False."""
        from backend.config_migration import _remove_energy_sensor_fields

        config = {
            "ev_chargers": [{"id": "ev1", "sensor": "sensor.ev"}],
            "water_heaters": [{"id": "wh1", "sensor": "sensor.wh"}],
        }

        result, changed = _remove_energy_sensor_fields(config)

        assert changed is False
        assert result["ev_chargers"][0] == {"id": "ev1", "sensor": "sensor.ev"}

    def test_no_arrays_no_error(self):
        """Config without ev_chargers or water_heaters doesn't crash."""
        from backend.config_migration import _remove_energy_sensor_fields

        config = {"system": {"has_battery": True}}

        _, changed = _remove_energy_sensor_fields(config)

        assert changed is False


class TestMigrateEvChargerFields:
    """Tests for _migrate_ev_charger_fields: moves global EV settings into ev_chargers[0]."""

    def _base_config(self, extra_charger_fields=None):
        charger = {"id": "main", "enabled": True, "name": "My EV"}
        if extra_charger_fields:
            charger.update(extra_charger_fields)
        return {
            "ev_chargers": [charger],
        }

    def test_switch_entity_migrated_from_executor_ev_charger(self):
        from backend.config_migration import _migrate_ev_charger_fields

        config = self._base_config()
        config["executor"] = {"ev_charger": {"switch_entity": "switch.tesla"}}

        result, changed = _migrate_ev_charger_fields(config)

        assert changed is True
        assert result["ev_chargers"][0]["switch_entity"] == "switch.tesla"

    def test_replan_on_plugin_migrated(self):
        from backend.config_migration import _migrate_ev_charger_fields

        config = self._base_config()
        config["executor"] = {"ev_charger": {"replan_on_plugin": True}}

        result, changed = _migrate_ev_charger_fields(config)

        assert changed is True
        assert result["ev_chargers"][0]["replan_on_plugin"] is True

    def test_replan_on_unplug_migrated(self):
        from backend.config_migration import _migrate_ev_charger_fields

        config = self._base_config()
        config["executor"] = {"ev_charger": {"replan_on_unplug": True}}

        result, changed = _migrate_ev_charger_fields(config)

        assert changed is True
        assert result["ev_chargers"][0]["replan_on_unplug"] is True

    def test_idempotent_switch_entity_not_overwritten(self):
        from backend.config_migration import _migrate_ev_charger_fields

        config = self._base_config(extra_charger_fields={"switch_entity": "switch.existing"})
        config["executor"] = {"ev_charger": {"switch_entity": "switch.old"}}

        result, _ = _migrate_ev_charger_fields(config)

        assert result["ev_chargers"][0]["switch_entity"] == "switch.existing"

    def test_no_op_when_already_migrated(self):
        from backend.config_migration import _migrate_ev_charger_fields

        config = self._base_config(
            extra_charger_fields={
                "departure_time": "07:00",
                "switch_entity": "switch.ev",
                "replan_on_plugin": True,
                "replan_on_unplug": False,
            }
        )
        # No old-style fields present either
        _, changed = _migrate_ev_charger_fields(config)

        assert changed is False

    def test_no_enabled_charger_returns_unchanged(self):
        from backend.config_migration import _migrate_ev_charger_fields

        config = {
            "ev_chargers": [{"id": "main", "enabled": False, "name": "My EV"}],
            "ev_departure_time": "07:00",
            "executor": {"ev_charger": {"switch_entity": "switch.ev"}},
        }

        result, changed = _migrate_ev_charger_fields(config)

        assert changed is False
        # The disabled charger should not have departure_time added
        assert "departure_time" not in result["ev_chargers"][0]

    def test_empty_ev_chargers_returns_unchanged(self):
        from backend.config_migration import _migrate_ev_charger_fields

        config = {
            "ev_chargers": [],
            "ev_departure_time": "07:00",
        }

        _, changed = _migrate_ev_charger_fields(config)

        assert changed is False


class TestRemoveEvGoalFields:
    """ev-legacy-goal-field-cleanup: _remove_ev_goal_fields strips deprecated EV
    goal fields from ev_chargers[] entries."""

    def test_departure_time_and_penalty_levels_stripped(self):
        from backend.config_migration import _remove_ev_goal_fields

        config = {
            "ev_chargers": [
                {
                    "id": "main",
                    "enabled": True,
                    "departure_time": 1200,
                    "penalty_levels": [{"max_soc": 80, "penalty": 1.0}],
                }
            ]
        }

        result, changed = _remove_ev_goal_fields(config)

        assert changed is True
        assert "departure_time" not in result["ev_chargers"][0]
        assert "penalty_levels" not in result["ev_chargers"][0]

    def test_clean_charger_reports_no_change(self):
        from backend.config_migration import _remove_ev_goal_fields

        config = {"ev_chargers": [{"id": "main", "enabled": True, "name": "My EV"}]}

        result, changed = _remove_ev_goal_fields(config)

        assert changed is False
        assert result["ev_chargers"][0] == {"id": "main", "enabled": True, "name": "My EV"}

    def test_root_ev_departure_time_removed_and_not_copied(self):
        from backend.config_migration import (
            _migrate_ev_charger_fields,
            _remove_ev_goal_fields,
            remove_deprecated_keys,
        )

        config = {
            "ev_chargers": [{"id": "main", "enabled": True, "name": "My EV"}],
            "ev_departure_time": "07:30",
        }

        config, _ = _migrate_ev_charger_fields(config)
        config, _ = _remove_ev_goal_fields(config)
        config, removed = remove_deprecated_keys(config)

        assert removed is True
        assert "ev_departure_time" not in config
        assert "departure_time" not in config["ev_chargers"][0]


class TestMigrateLegacyEvChargerCurrentStub:
    """universal-load-balancing 1.4: executor.ev_charger (control_entity/control_mode/
    max_current_a/enabled_entity) is mapped onto ev_chargers[0] and the whole
    block is removed."""

    def test_stub_present_migrates_and_is_removed(self):
        from backend.config_migration import _migrate_ev_charger_fields, remove_deprecated_keys

        config = {
            "ev_chargers": [{"id": "main", "enabled": True, "name": "My EV"}],
            "executor": {
                "ev_charger": {
                    "control_entity": "number.goe_current",
                    "control_mode": "current",
                    "max_current_a": 32,
                    "enabled_entity": "binary_sensor.goe_enabled",
                }
            },
        }

        config, migrated = _migrate_ev_charger_fields(config)
        assert migrated is True
        assert config["ev_chargers"][0]["current_entity"] == "number.goe_current"
        assert config["ev_chargers"][0]["max_current_a"] == 32
        assert config["ev_chargers"][0]["type"] == "current"

        config, removed = remove_deprecated_keys(config)
        assert removed is True
        assert "ev_charger" not in config["executor"]

    def test_stub_absent_no_changes(self):
        from backend.config_migration import _migrate_ev_charger_fields, remove_deprecated_keys

        config = {
            "ev_chargers": [{"id": "main", "enabled": True, "name": "My EV"}],
            "executor": {"enabled": True},
        }

        config, migrated = _migrate_ev_charger_fields(config)
        assert migrated is False

        config, removed = remove_deprecated_keys(config)
        assert removed is False
        assert "ev_charger" not in config["executor"]

    def test_does_not_overwrite_already_configured_current_entity(self):
        from backend.config_migration import _migrate_ev_charger_fields

        config = {
            "ev_chargers": [
                {
                    "id": "main",
                    "enabled": True,
                    "current_entity": "number.new_current",
                    "max_current_a": 16,
                }
            ],
            "executor": {
                "ev_charger": {
                    "control_entity": "number.legacy_current",
                    "max_current_a": 32,
                }
            },
        }

        config, _ = _migrate_ev_charger_fields(config)

        assert config["ev_chargers"][0]["current_entity"] == "number.new_current"
        assert config["ev_chargers"][0]["max_current_a"] == 16


# ===========================================================================
# Tests 4.1 - 4.7: config-migration-hardening
# ===========================================================================


class TestUISaveRoutesAtomicWriter:
    """4.1 - UI save uses _write_config; never opens config.yaml in truncating 'w' mode."""

    @pytest.mark.asyncio
    async def test_save_calls_write_config_not_open_w(self, tmp_path, monkeypatch):
        from pathlib import Path as _Path

        from ruamel.yaml import YAML

        import backend.api.routers.config as config_router

        yaml_loader = YAML()

        config_file = tmp_path / "config.yaml"
        default_file = tmp_path / "config.default.yaml"

        base_config = {
            "config_version": 2,
            "timezone": "Europe/London",
            "system": {
                "system_id": "test",
                "inverter_profile": "test",
                "has_solar": False,
                "has_battery": False,
            },
            "battery": {},
            "executor": {},
            "input_sensors": {},
        }

        with config_file.open("w") as f:
            yaml_loader.dump(base_config, f)
        with default_file.open("w") as f:
            yaml_loader.dump(base_config, f)

        write_config_calls: list = []
        # Track whether config.yaml is opened in raw "w" mode *before* _write_config is reached.
        # We spy on Path.open; _write_config is mocked out so the only "w" opens that
        # could happen are from the old direct-write code path that must no longer exist.
        raw_open_w_calls: list = []
        real_open = _Path.open

        def spy_open(self, mode="r", **kwargs):
            # Flag any "w" mode open on the config file that is NOT from our mock.
            if mode == "w" and self == config_file and not write_config_calls:
                raw_open_w_calls.append(self)
            return real_open(self, mode, **kwargs)

        monkeypatch.setattr(_Path, "open", spy_open)

        def mock_write_config(path, mutator, **kwargs):
            data = mutator(yaml_loader.load(config_file.read_text()))
            write_config_calls.append((path, data))
            return True

        monkeypatch.setattr(
            config_router,
            "Path",
            lambda p: tmp_path / p if p in ["config.yaml", "config.default.yaml"] else _Path(p),
        )
        monkeypatch.setattr(config_router, "update_config", mock_write_config)
        monkeypatch.setattr(config_router, "peek_executor_instance", lambda: None)
        monkeypatch.setattr(config_router, "_validate_config_for_save", lambda x, *_: [])

        await config_router.save_config({"timezone": "Europe/Stockholm"})

        assert len(write_config_calls) == 1, "_write_config should have been called exactly once"
        assert len(raw_open_w_calls) == 0, (
            "config.yaml must not be opened in truncating 'w' mode before _write_config is called"
        )


class TestUISaveCreatesBackup:
    """4.2 - UI save triggers a timestamped backup before writing."""

    @pytest.mark.asyncio
    async def test_save_calls_create_timestamped_backup(self, tmp_path, monkeypatch):
        from pathlib import Path as _Path

        from ruamel.yaml import YAML

        import backend.api.routers.config as config_router
        import backend.config_migration as cm

        yaml_loader = YAML()

        config_file = tmp_path / "config.yaml"
        default_file = tmp_path / "config.default.yaml"

        base_config = {
            "config_version": 2,
            "timezone": "Europe/London",
            "system": {
                "system_id": "test",
                "inverter_profile": "test",
                "has_solar": False,
                "has_battery": False,
            },
            "battery": {},
            "executor": {},
            "input_sensors": {},
        }

        with config_file.open("w") as f:
            yaml_loader.dump(base_config, f)
        with default_file.open("w") as f:
            yaml_loader.dump(base_config, f)

        backup_calls: list = []

        real_create_backup = cm.create_timestamped_backup

        def mock_backup(path, **kwargs):
            backup_calls.append(path)
            return real_create_backup(path, **kwargs)

        monkeypatch.setattr(cm, "create_timestamped_backup", mock_backup)
        # config_router imports write_config from cm at module load time, so patch cm directly.
        # _write_config calls create_timestamped_backup via the cm module namespace.

        monkeypatch.setattr(
            config_router,
            "Path",
            lambda p: tmp_path / p if p in ["config.yaml", "config.default.yaml"] else _Path(p),
        )
        monkeypatch.setattr(config_router, "peek_executor_instance", lambda: None)
        monkeypatch.setattr(config_router, "_validate_config_for_save", lambda x, *_: [])

        await config_router.save_config({"timezone": "Europe/Stockholm"})

        assert len(backup_calls) >= 1, "create_timestamped_backup should be called during save"


class TestUISaveAbortedReturns500:
    """4.3 - If _write_config returns False (aborted), HTTP 500 is returned.

    The critical scenario: _write_config aborts silently (validation failure),
    the old non-empty config.yaml stays on disk unchanged, but the endpoint must
    still return an error — not success. This tests the return-value check, not a
    file-size check.
    """

    @pytest.mark.asyncio
    async def test_silent_write_abort_returns_500(self, tmp_path, monkeypatch):
        from pathlib import Path as _Path

        from fastapi import HTTPException
        from ruamel.yaml import YAML

        import backend.api.routers.config as config_router

        yaml_loader = YAML()

        config_file = tmp_path / "config.yaml"
        default_file = tmp_path / "config.default.yaml"

        base_config = {
            "config_version": 2,
            "timezone": "Europe/London",
            "system": {
                "system_id": "test",
                "inverter_profile": "test",
                "has_solar": False,
                "has_battery": False,
            },
            "battery": {},
            "executor": {},
            "input_sensors": {},
        }

        with config_file.open("w") as f:
            yaml_loader.dump(base_config, f)
        with default_file.open("w") as f:
            yaml_loader.dump(base_config, f)

        def aborted_write_config(path, mutator, **kwargs):
            # Simulate _write_config aborting (e.g. internal validation failure):
            # the file is NOT updated and the old non-empty file remains in place.
            # Return False so the caller detects the abort via the return value.
            return False

        monkeypatch.setattr(
            config_router,
            "Path",
            lambda p: tmp_path / p if p in ["config.yaml", "config.default.yaml"] else _Path(p),
        )
        monkeypatch.setattr(config_router, "update_config", aborted_write_config)
        monkeypatch.setattr(config_router, "peek_executor_instance", lambda: None)
        monkeypatch.setattr(config_router, "_validate_config_for_save", lambda x, *_: [])

        with pytest.raises(HTTPException) as exc_info:
            await config_router.save_config({"timezone": "Europe/Stockholm"})

        assert exc_info.value.status_code == 500
        # The old file must still be intact — abort must not truncate it.
        assert config_file.stat().st_size > 0


class TestBindMountExdevPath:
    """4.4 - EXDEV falls back directly to a guarded copy without retry."""

    def test_exdev_copies_without_duplicate_retry(self, tmp_path, monkeypatch):
        import errno as _errno
        import shutil as _shutil

        from ruamel.yaml import YAML

        from backend.config_migration import _write_config

        yaml_instance = YAML()
        yaml_instance.preserve_quotes = True
        yaml_instance.width = 4096

        config_file = tmp_path / "config.yaml"
        config_file.write_text("system:\n  inverter_profile: test\n", encoding="utf-8")

        config_data = {
            "config_version": 2,
            "system": {
                "system_id": "test",
                "inverter_profile": "test",
                "has_solar": False,
                "has_battery": False,
            },
            "battery": {},
            "executor": {},
            "input_sensors": {},
        }

        replace_call_count = [0]
        real_replace = config_file.__class__.replace

        def patched_replace(self, target):
            replace_call_count[0] += 1
            if replace_call_count[0] == 1:
                raise OSError(_errno.EXDEV, "cross-device link")
            return real_replace(self, target)

        copyfile_calls: list = []
        real_copyfile = _shutil.copyfile

        def spy_copyfile(src, dst, **kwargs):
            copyfile_calls.append((src, dst))
            return real_copyfile(src, dst, **kwargs)

        import backend.config_migration as cm

        monkeypatch.setattr(cm.Path, "replace", patched_replace)
        monkeypatch.setattr(cm.shutil, "copyfile", spy_copyfile)

        _write_config(config_file, config_data, yaml_instance, strict_validation=False)

        config_copyfile_calls = [
            call for call in copyfile_calls if str(call[1]) == str(config_file)
        ]
        assert replace_call_count[0] == 1
        assert len(config_copyfile_calls) == 1
        assert config_file.with_suffix(".yaml.bak").exists()


class TestMigrateConfigVersionSet:
    """4.5 - migrate_config() sets config_version: 2 when the key is absent, even without template."""

    @pytest.mark.asyncio
    async def test_config_version_set_when_missing_no_template(self, tmp_path, monkeypatch):
        from pathlib import Path as _Path

        from ruamel.yaml import YAML

        import backend.config_migration as cm

        yaml_loader = YAML()
        config_file = tmp_path / "config.yaml"

        # Minimal config with no config_version key and no deprecated keys.
        # strict_validation=False so structure check passes without full schema.
        config_without_version = {
            "system": {"system_id": "test", "inverter_profile": "test"},
            "battery": {},
            "executor": {},
            "input_sensors": {},
        }

        with config_file.open("w") as f:
            yaml_loader.dump(config_without_version, f)

        # Do NOT create config.default.yaml so the template-merge branch is skipped.
        monkeypatch.setattr(
            cm,
            "Path",
            lambda p: tmp_path / p if p in ["config.yaml", "config.default.yaml"] else _Path(p),
        )

        written_configs: list = []

        def capture_write(path, data, yaml_instance, **kwargs):
            written_configs.append(dict(data))

        monkeypatch.setattr(cm, "_write_config", capture_write)

        await cm.migrate_config(strict_validation=False)

        assert len(written_configs) == 1, "_write_config should be called once (version was set)"
        assert written_configs[0].get("config_version") == cm.CURRENT_CONFIG_VERSION, (
            f"Expected config_version={cm.CURRENT_CONFIG_VERSION}, "
            f"got {written_configs[0].get('config_version')}"
        )


class TestConfigVersionNotDowngraded:
    """4.6 - migrate_config() never downgrades a config_version that is already higher."""

    @pytest.mark.asyncio
    async def test_higher_version_preserved(self, tmp_path, monkeypatch):
        from pathlib import Path as _Path

        from ruamel.yaml import YAML

        import backend.config_migration as cm

        yaml_loader = YAML()
        config_file = tmp_path / "config.yaml"
        default_file = tmp_path / "config.default.yaml"

        future_version = 99
        config_v99 = {
            "config_version": future_version,
            "system": {
                "system_id": "test",
                "inverter_profile": "test",
                "has_solar": False,
                "has_battery": True,
            },
            "battery": {"min_soc_percent": 20},
            "executor": {},
            "input_sensors": {},
        }

        with config_file.open("w") as f:
            yaml_loader.dump(config_v99, f)
        with default_file.open("w") as f:
            yaml_loader.dump(config_v99, f)

        monkeypatch.setattr(
            cm,
            "Path",
            lambda p: tmp_path / p if p in ["config.yaml", "config.default.yaml"] else _Path(p),
        )

        written_configs: list = []

        def capture_write(path, data, yaml_instance, **kwargs):
            written_configs.append(dict(data))

        monkeypatch.setattr(cm, "_write_config", capture_write)

        await cm.migrate_config(strict_validation=False)

        # Whether or not _write_config is called (structure may or may not change),
        # config_version must never be reduced to CURRENT_CONFIG_VERSION.
        for written in written_configs:
            assert written.get("config_version") == future_version, (
                f"config_version was downgraded: expected {future_version}, "
                f"got {written.get('config_version')}"
            )

        # Also verify the in-memory value was not downgraded by reading it from the file
        # or confirming that if nothing was written, the file still has version 99.
        if not written_configs:
            with config_file.open() as f:
                saved = yaml_loader.load(f)
            assert saved["config_version"] == future_version


class TestMigrateConfigIdempotentV2:
    """4.7 - A clean v2 config produces no file write (idempotency)."""

    @pytest.mark.asyncio
    async def test_clean_v2_no_write(self, tmp_path, monkeypatch):
        """config_version=2 with no deprecated keys must not trigger _write_config."""
        from pathlib import Path as _Path

        from ruamel.yaml import YAML

        import backend.config_migration as cm

        yaml_loader = YAML()
        config_file = tmp_path / "config.yaml"
        default_file = tmp_path / "config.default.yaml"

        clean_v2 = {
            "config_version": 2,
            "system": {
                "system_id": "test",
                "inverter_profile": "test",
                "has_solar": False,
                "has_battery": True,
            },
            "battery": {"min_soc_percent": 20},
            "executor": {},
            "input_sensors": {},
        }

        with config_file.open("w") as f:
            yaml_loader.dump(clean_v2, f)
        with default_file.open("w") as f:
            yaml_loader.dump(clean_v2, f)

        monkeypatch.setattr(
            cm,
            "Path",
            lambda p: tmp_path / p if p in ["config.yaml", "config.default.yaml"] else _Path(p),
        )

        write_calls: list = []

        def mock_write(*args, **kwargs):
            write_calls.append(args)

        monkeypatch.setattr(cm, "_write_config", mock_write)

        await cm.migrate_config(strict_validation=False)

        assert len(write_calls) == 0, (
            f"_write_config was called {len(write_calls)} time(s) for a clean v2 config "
            f"with no deprecated keys — it should be idempotent"
        )


class TestPostWriteVerificationFailureReturns500:
    """post-write verify: _verify_written_config returning False propagates as HTTP 500."""

    @pytest.mark.asyncio
    async def test_verify_failure_returns_500(self, tmp_path, monkeypatch):
        """If _verify_written_config returns False, _write_config returns False,
        and save_config() must raise HTTPException(500)."""
        from pathlib import Path as _Path

        from fastapi import HTTPException
        from ruamel.yaml import YAML

        import backend.api.routers.config as config_router

        yaml_loader = YAML()
        config_file = tmp_path / "config.yaml"

        base_config = {
            "config_version": 2,
            "timezone": "Europe/London",
            "system": {
                "system_id": "test",
                "inverter_profile": "test",
                "has_solar": False,
                "has_battery": False,
            },
            "battery": {},
            "executor": {},
            "input_sensors": {},
        }
        with config_file.open("w") as f:
            yaml_loader.dump(base_config, f)

        with (tmp_path / "config.default.yaml").open("w") as handle:
            yaml_loader.dump(base_config, handle)
        before = config_file.read_bytes()

        import backend.config_migration as cm

        monkeypatch.setattr(cm, "_verify_written_config", lambda *_, **__: False)

        monkeypatch.setattr(
            config_router,
            "Path",
            lambda p: tmp_path / p if p in ["config.yaml", "config.default.yaml"] else _Path(p),
        )
        monkeypatch.setattr(config_router, "peek_executor_instance", lambda: None)
        monkeypatch.setattr(config_router, "_validate_config_for_save", lambda x, *_: [])

        with pytest.raises(HTTPException) as exc_info:
            await config_router.save_config({"timezone": "Europe/Stockholm"})

        assert exc_info.value.status_code == 500
        assert config_file.read_bytes() == before


class TestBackupRetentionPruning:
    """Backups are retention-pruned: oldest files beyond max_backups are removed."""

    def test_old_backups_pruned(self, tmp_path):
        """create_timestamped_backup prunes files beyond max_backups, keeping the newest."""

        from backend.config_migration import create_timestamped_backup

        config_file = tmp_path / "config.yaml"
        config_file.write_text("content: original\n")

        backup_dir = tmp_path / ".darkstar_backups"
        backup_dir.mkdir()

        # Pre-seed 5 old backup files with distinct mtimes so ordering is deterministic.
        import os as _os

        old_backups = []
        for i in range(5):
            b = backup_dir / f"config.yaml_2024010{i}_120000.bak"
            b.write_text(f"old backup {i}")
            # Stagger mtime so oldest has the smallest mtime.
            _os.utime(b, (1_000_000 + i, 1_000_000 + i))
            old_backups.append(b)

        import backend.config_migration as cm

        # Patch _get_persistent_backup_dir to return our tmp backup_dir.
        original_fn = cm._get_persistent_backup_dir
        cm._get_persistent_backup_dir = lambda _path: backup_dir
        try:
            create_timestamped_backup(config_file, max_backups=4)
        finally:
            cm._get_persistent_backup_dir = original_fn

        remaining = sorted(backup_dir.glob("config.yaml_*.bak"))
        assert len(remaining) == 4, f"Expected 4 backups after pruning, got {len(remaining)}"
        # The oldest backup (index 0, lowest mtime) must have been removed.
        assert not old_backups[0].exists(), "Oldest backup should have been pruned"
        # The newest pre-seeded backup and the new one must survive.
        assert old_backups[-1].exists(), "Most recent old backup should survive"


class TestMigrateExcessPvSinkToPriority:
    """excess-pv-priority-dispatch 1.4: executor.excess_pv.sink -> priority[]."""

    def test_water_heater_boost_migrated(self):
        from backend.config_migration import _migrate_excess_pv_sink_to_priority

        config = {"executor": {"excess_pv": {"sink": "water_heater_boost"}}}
        result, changed = _migrate_excess_pv_sink_to_priority(config)
        assert changed
        excess_pv = result["executor"]["excess_pv"]
        assert "sink" not in excess_pv
        assert excess_pv["priority"] == [{"type": "water_heater_boost"}]

    def test_custom_entity_migrated_with_fields(self):
        from backend.config_migration import _migrate_excess_pv_sink_to_priority

        config = {
            "executor": {
                "excess_pv": {
                    "sink": "custom_entity",
                    "custom_entity": {
                        "entity": "switch.pool_pump",
                        "on_value": "1",
                        "off_value": "0",
                        "power_kw": 2.5,
                    },
                }
            }
        }
        result, changed = _migrate_excess_pv_sink_to_priority(config)
        assert changed
        excess_pv = result["executor"]["excess_pv"]
        assert "sink" not in excess_pv
        assert "custom_entity" not in excess_pv
        assert excess_pv["priority"] == [
            {
                "type": "custom_entity",
                "entity": "switch.pool_pump",
                "on_value": "1",
                "off_value": "0",
                "power_kw": 2.5,
            }
        ]

    def test_disabled_migrated_to_empty_priority(self):
        from backend.config_migration import _migrate_excess_pv_sink_to_priority

        config = {"executor": {"excess_pv": {"sink": "disabled"}}}
        result, changed = _migrate_excess_pv_sink_to_priority(config)
        assert changed
        excess_pv = result["executor"]["excess_pv"]
        assert "sink" not in excess_pv
        assert excess_pv["priority"] == []

    def test_no_sink_key_no_change(self):
        from backend.config_migration import _migrate_excess_pv_sink_to_priority

        config = {"executor": {"excess_pv": {"priority": [{"type": "ev", "charger_id": "x"}]}}}
        result, changed = _migrate_excess_pv_sink_to_priority(config)
        assert not changed
        assert result["executor"]["excess_pv"]["priority"] == [{"type": "ev", "charger_id": "x"}]

    def test_idempotent_second_run_no_op(self):
        from backend.config_migration import _migrate_excess_pv_sink_to_priority

        config = {"executor": {"excess_pv": {"sink": "water_heater_boost"}}}
        result, changed_once = _migrate_excess_pv_sink_to_priority(config)
        assert changed_once
        result, changed_twice = _migrate_excess_pv_sink_to_priority(result)
        assert not changed_twice
        assert result["executor"]["excess_pv"]["priority"] == [{"type": "water_heater_boost"}]

    def test_no_excess_pv_section_no_error(self):
        from backend.config_migration import _migrate_excess_pv_sink_to_priority

        config = {"executor": {}}
        result, changed = _migrate_excess_pv_sink_to_priority(config)
        assert not changed
        assert result == {"executor": {}}

    def test_existing_priority_wins_over_sink(self):
        """If a user has already set both (partial migration or manual edit),
        the existing priority[] is preserved and only 'sink'/'custom_entity' are dropped."""
        from backend.config_migration import _migrate_excess_pv_sink_to_priority

        config = {
            "executor": {
                "excess_pv": {
                    "sink": "custom_entity",
                    "priority": [{"type": "ev", "charger_id": "main_ev"}],
                }
            }
        }
        result, changed = _migrate_excess_pv_sink_to_priority(config)
        assert changed
        excess_pv = result["executor"]["excess_pv"]
        assert "sink" not in excess_pv
        assert excess_pv["priority"] == [{"type": "ev", "charger_id": "main_ev"}]


class TestMigrateEvChargerPower:
    """ev-planning-model (ev-charging-power): legacy max_power_kw migration."""

    def test_prod_current_charger_drops_kw_keys_and_logs_derived(self, caplog):
        from backend.config_migration import _migrate_ev_charger_power

        config = {
            "ev_chargers": [
                {
                    "id": "goe",
                    "type": "current",
                    "max_power_kw": 11,
                    "nominal_power_kw": 11,
                    "max_current_a": 12,
                    "phases": [1, 2, 3],
                }
            ]
        }
        with caplog.at_level(logging.INFO):
            result, changed = _migrate_ev_charger_power(config)

        assert changed is True
        ev = result["ev_chargers"][0]
        assert "max_power_kw" not in ev
        assert "nominal_power_kw" not in ev
        assert "rated_power_kw" not in ev
        assert any("8.28 kW" in r.getMessage() for r in caplog.records)

    def test_binary_charger_renamed_to_rated_power(self):
        from backend.config_migration import _migrate_ev_charger_power

        config = {"ev_chargers": [{"id": "wb", "type": "binary", "max_power_kw": 3.7}]}
        result, changed = _migrate_ev_charger_power(config)

        assert changed is True
        assert result["ev_chargers"][0] == {"id": "wb", "type": "binary", "rated_power_kw": 3.7}

    def test_binary_nominal_power_used_when_max_absent(self):
        from backend.config_migration import _migrate_ev_charger_power

        config = {"ev_chargers": [{"id": "wb", "nominal_power_kw": 7.4}]}
        result, changed = _migrate_ev_charger_power(config)

        assert changed is True
        assert result["ev_chargers"][0] == {"id": "wb", "rated_power_kw": 7.4}

    def test_existing_rated_power_is_not_overwritten(self):
        from backend.config_migration import _migrate_ev_charger_power

        config = {"ev_chargers": [{"id": "wb", "rated_power_kw": 3.7, "max_power_kw": 11.0}]}
        result, changed = _migrate_ev_charger_power(config)

        assert changed is True
        assert result["ev_chargers"][0] == {"id": "wb", "rated_power_kw": 3.7}

    def test_rerun_is_idempotent(self):
        import copy

        from backend.config_migration import _migrate_ev_charger_power

        config = {
            "ev_chargers": [
                {
                    "id": "goe",
                    "type": "current",
                    "max_power_kw": 11,
                    "max_current_a": 12,
                    "phases": [1, 2, 3],
                },
                {"id": "wb", "type": "binary", "max_power_kw": 3.7},
            ]
        }
        once, _ = _migrate_ev_charger_power(config)
        snapshot = copy.deepcopy(once)
        twice, changed = _migrate_ev_charger_power(once)

        assert changed is False
        assert twice == snapshot

    @pytest.mark.asyncio
    async def test_migrate_config_rewrites_legacy_charger(self, tmp_path, monkeypatch):
        """The startup migration picks up legacy EV power keys and writes (with backup)."""
        from ruamel.yaml import YAML

        import backend.config_migration as cm

        yaml_loader = YAML()
        config_file = tmp_path / "config.yaml"
        default_file = tmp_path / "config.default.yaml"

        base = {
            "config_version": 2,
            "system": {"system_id": "test", "inverter_profile": "test", "has_solar": False},
            "battery": {"min_soc_percent": 20},
            "executor": {},
            "input_sensors": {},
        }
        user = {**base, "ev_chargers": [{"id": "wb", "type": "binary", "max_power_kw": 3.7}]}
        with config_file.open("w") as f:
            yaml_loader.dump(user, f)
        with default_file.open("w") as f:
            yaml_loader.dump(base, f)

        monkeypatch.setattr(
            cm,
            "Path",
            lambda p: tmp_path / p if p in ["config.yaml", "config.default.yaml"] else Path(p),
        )
        written: list = []
        monkeypatch.setattr(cm, "_write_config", lambda _p, cfg, *a, **k: written.append(cfg))

        await cm.migrate_config(strict_validation=False)

        assert written, "legacy EV power keys must trigger a config write"
        ev = written[-1]["ev_chargers"][0]
        assert ev["rated_power_kw"] == 3.7
        assert "max_power_kw" not in ev


class TestMigrateNominalVoltage:
    """ev-planning-model: load_balancing.nominal_voltage_v -> system.grid.nominal_voltage_v."""

    def test_legacy_value_moves_next_to_main_fuse(self):
        from ruamel.yaml.comments import CommentedMap

        from backend.config_migration import _migrate_nominal_voltage

        grid = CommentedMap([("max_power_kw", 11), ("main_fuse_a", 20), ("other", 1)])
        config = {
            "system": {"grid": grid},
            "load_balancing": {"enabled": True, "nominal_voltage_v": 225},
        }
        result, changed = _migrate_nominal_voltage(config)

        assert changed is True
        assert "nominal_voltage_v" not in result["load_balancing"]
        assert result["load_balancing"]["enabled"] is True
        assert list(result["system"]["grid"].keys()) == [
            "max_power_kw",
            "main_fuse_a",
            "nominal_voltage_v",
            "other",
        ]
        assert result["system"]["grid"]["nominal_voltage_v"] == 225

    def test_creates_system_grid_when_absent(self):
        from backend.config_migration import _migrate_nominal_voltage

        result, changed = _migrate_nominal_voltage({"load_balancing": {"nominal_voltage_v": 230}})
        assert changed is True
        assert result == {"load_balancing": {}, "system": {"grid": {"nominal_voltage_v": 230}}}

    def test_existing_new_key_wins(self):
        from backend.config_migration import _migrate_nominal_voltage

        config = {
            "system": {"grid": {"nominal_voltage_v": 240}},
            "load_balancing": {"nominal_voltage_v": 220},
        }
        result, changed = _migrate_nominal_voltage(config)
        assert changed is True
        assert result["system"]["grid"]["nominal_voltage_v"] == 240
        assert "nominal_voltage_v" not in result["load_balancing"]

    def test_idempotent(self):
        import copy

        from backend.config_migration import _migrate_nominal_voltage

        config = {"load_balancing": {"nominal_voltage_v": 220}, "system": {"grid": {}}}
        once, _ = _migrate_nominal_voltage(config)
        snapshot = copy.deepcopy(once)
        twice, changed = _migrate_nominal_voltage(once)
        assert changed is False
        assert twice == snapshot

    def test_no_legacy_key_is_noop(self):
        from backend.config_migration import _migrate_nominal_voltage

        config = {"system": {"grid": {"nominal_voltage_v": 230}}, "load_balancing": {}}
        _, changed = _migrate_nominal_voltage(config)
        assert changed is False

    @pytest.mark.asyncio
    async def test_full_migration_moves_value_and_backs_up(self, tmp_path, monkeypatch):
        from ruamel.yaml import YAML

        import backend.config_migration as cm

        yaml_loader = YAML()
        config_file = tmp_path / "config.yaml"
        default_file = tmp_path / "config.default.yaml"
        user = {
            "config_version": 2,
            "system": {
                "system_id": "t",
                "inverter_profile": "t",
                "has_battery": True,
                "grid": {"main_fuse_a": 20},
            },
            "battery": {"min_soc_percent": 20},
            "executor": {},
            "input_sensors": {},
            "load_balancing": {"enabled": False, "nominal_voltage_v": 225},
        }
        default = {
            "config_version": 2,
            "system": {
                "system_id": "t",
                "inverter_profile": "t",
                "has_battery": True,
                "grid": {"nominal_voltage_v": 230},
            },
            "battery": {"min_soc_percent": 20},
            "executor": {},
            "input_sensors": {},
            "load_balancing": {"enabled": False},
        }
        with config_file.open("w") as f:
            yaml_loader.dump(user, f)
        with default_file.open("w") as f:
            yaml_loader.dump(default, f)

        backup_dir = tmp_path / "backups"
        monkeypatch.setenv(cm.BACKUP_DIR_ENV, str(backup_dir))
        monkeypatch.setattr(
            cm,
            "Path",
            lambda p: tmp_path / p if p in ["config.yaml", "config.default.yaml"] else Path(p),
        )

        await cm.migrate_config(strict_validation=False)

        with config_file.open() as f:
            migrated = yaml_loader.load(f)
        assert migrated["system"]["grid"]["nominal_voltage_v"] == 225
        assert "nominal_voltage_v" not in migrated["load_balancing"]
        assert list(backup_dir.glob("config.yaml_*.bak")), "backup must be written before migrating"


class TestWarnEvChargersMissingPhases:
    def test_warns_with_charger_name(self, caplog):
        from backend.config_migration import _warn_ev_chargers_missing_phases

        config = {
            "ev_chargers": [
                {"id": "c1", "name": "Garage", "type": "current", "max_current_a": 12},
                {"id": "c2", "name": "Ok", "type": "current", "phases": [1, 2, 3]},
                {"id": "b1", "name": "Binary", "type": "binary", "rated_power_kw": 3.7},
            ]
        }
        with caplog.at_level(logging.WARNING):
            _warn_ev_chargers_missing_phases(config)

        messages = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
        assert len(messages) == 1
        assert "Configure phases for Garage to enable planning" in messages[0]


COUNTER_KEYS = [
    "total_pv_production",
    "total_load_consumption",
    "total_grid_import",
    "total_grid_export",
    "total_battery_charge",
    "total_battery_discharge",
]


class TestCounterKeyRemoval:
    """recorder-slot-aligned-energy: cumulative counter config is migrated away."""

    def test_removes_counters_and_other_obsolete_keys_only(self):
        from backend.config_migration import remove_deprecated_keys

        config = {
            "input_sensors": {
                **dict.fromkeys(COUNTER_KEYS, "sensor.some_counter"),
                "load_power": "sensor.load",
                "synthetic_daily_load_kwh": 18,
            },
            "recorder": {"max_meter_delta_kwh": 80.0},
            "learning": {"enable": True, "sensor_map": {"sensor.x": "pv"}},
        }
        result, changed = remove_deprecated_keys(config)
        assert changed
        assert result["input_sensors"] == {
            "load_power": "sensor.load",
            "synthetic_daily_load_kwh": 18,
        }
        assert "recorder" not in result
        assert result["learning"] == {"enable": True}

    def test_is_idempotent(self):
        from backend.config_migration import remove_deprecated_keys

        config = {"input_sensors": {"total_pv_production": "sensor.x", "pv_power": "sensor.pv"}}
        remove_deprecated_keys(config)
        _, changed = remove_deprecated_keys(config)
        assert not changed

    def test_recorder_section_with_other_keys_is_kept(self):
        from backend.config_migration import remove_deprecated_keys

        config = {"recorder": {"max_meter_delta_kwh": 80.0, "other": 1}}
        result, _ = remove_deprecated_keys(config)
        assert result["recorder"] == {"other": 1}

    def test_default_template_has_no_counter_keys(self):
        import yaml

        with Path("config.default.yaml").open(encoding="utf-8") as f:
            default = yaml.safe_load(f)
        assert not set(COUNTER_KEYS) & set(default["input_sensors"])
        assert "recorder" not in default
        assert "sensor_map" not in default["learning"]

    @pytest.mark.asyncio
    async def test_full_migration_survives_template_merge_and_moves_numeric_load(
        self, tmp_path, monkeypatch
    ):
        import shutil

        from ruamel.yaml import YAML

        import backend.config_migration as cm

        yaml_loader = YAML()
        config_file = tmp_path / "config.yaml"
        default_file = tmp_path / "config.default.yaml"
        shutil.copy("config.default.yaml", default_file)
        with default_file.open() as f:
            user = yaml_loader.load(f)
        user["input_sensors"]["load_power"] = "sensor.house_load"
        user["input_sensors"]["pv_power"] = "sensor.pv"
        for key in COUNTER_KEYS:
            user["input_sensors"][key] = f"sensor.{key}"
        user["input_sensors"]["total_load_consumption"] = "18"
        user["recorder"] = {"max_meter_delta_kwh": 80.0}
        user["learning"]["sensor_map"] = {"sensor.x": "pv"}
        with config_file.open("w") as f:
            yaml_loader.dump(user, f)

        monkeypatch.setenv(cm.BACKUP_DIR_ENV, str(tmp_path / "backups"))
        monkeypatch.setattr(
            cm,
            "Path",
            lambda p: tmp_path / p if p in ["config.yaml", "config.default.yaml"] else Path(p),
        )

        await cm.migrate_config(strict_validation=False)

        with config_file.open() as f:
            migrated = yaml_loader.load(f)
        assert not set(COUNTER_KEYS) & set(migrated["input_sensors"])
        assert "recorder" not in migrated
        assert "sensor_map" not in migrated["learning"]
        assert migrated["input_sensors"]["synthetic_daily_load_kwh"] == 18
        assert migrated["input_sensors"]["load_power"] == "sensor.house_load"
        assert migrated["input_sensors"]["pv_power"] == "sensor.pv"

        # A second run changes nothing
        before = config_file.read_text()
        await cm.migrate_config(strict_validation=False)
        assert config_file.read_text() == before


class TestWaterHeaterLoadPhasesMigration:
    """load_balancing.loads[].phases of water heaters move to water_heaters[].phases."""

    @staticmethod
    def _config(heater_extra=None, load_phases=(3,)):
        heater = {"id": "main_tank"}
        heater.update(heater_extra or {})
        return {
            "water_heaters": [heater],
            "load_balancing": {
                "loads": [
                    {
                        "device_type": "water_heater",
                        "device_id": "main_tank",
                        "phases": list(load_phases),
                    },
                    {"device_type": "custom_entity", "device_id": "pump", "phases": [2]},
                ]
            },
        }

    def test_phases_moved(self):
        from backend.config_migration import _migrate_water_heater_load_phases

        config, changed = _migrate_water_heater_load_phases(self._config())
        assert changed
        assert config["water_heaters"][0]["phases"] == [3]
        assert "phases" not in config["load_balancing"]["loads"][0]

    def test_device_already_has_phases(self, caplog):
        from backend.config_migration import _migrate_water_heater_load_phases

        with caplog.at_level(logging.WARNING, logger="darkstar.config_migration"):
            config, changed = _migrate_water_heater_load_phases(self._config({"phases": [1]}))
        assert changed
        assert config["water_heaters"][0]["phases"] == [1]
        assert "phases" not in config["load_balancing"]["loads"][0]
        assert "already has phases" in caplog.text

    def test_no_matching_heater(self, caplog):
        from backend.config_migration import _migrate_water_heater_load_phases

        cfg = self._config()
        cfg["water_heaters"][0]["id"] = "other"
        with caplog.at_level(logging.WARNING, logger="darkstar.config_migration"):
            config, changed = _migrate_water_heater_load_phases(cfg)
        assert not changed
        assert config["load_balancing"]["loads"][0]["phases"] == [3]
        assert "no matching" in caplog.text

    def test_custom_load_untouched(self):
        from backend.config_migration import _migrate_water_heater_load_phases

        config, _ = _migrate_water_heater_load_phases(self._config())
        assert config["load_balancing"]["loads"][1]["phases"] == [2]

    def test_idempotent(self):
        from backend.config_migration import _migrate_water_heater_load_phases

        config, _ = _migrate_water_heater_load_phases(self._config())
        snapshot = repr(config)
        config, changed = _migrate_water_heater_load_phases(config)
        assert not changed
        assert repr(config) == snapshot

    def test_missing_sections_are_a_noop(self):
        from backend.config_migration import _migrate_water_heater_load_phases

        assert _migrate_water_heater_load_phases({})[1] is False
        assert _migrate_water_heater_load_phases({"load_balancing": {"loads": None}})[1] is False


class TestEmptyEquipmentListsSurviveMigration:
    """settings-save-fixes: explicit [] replaces template rows, missing keeps them."""

    @staticmethod
    def _template():
        return {
            "system": {"solar_arrays": [{"name": "Default", "kwp": 5.0, "tilt": 30}]},
            "water_heaters": [{"id": "default_tank", "name": "Tank", "power_kw": 3.0}],
            "ev_chargers": [{"id": "default_ev", "name": "EV", "type": "binary"}],
        }

    @pytest.mark.parametrize("dotted", ["water_heaters", "ev_chargers", "system.solar_arrays"])
    def test_empty_list_replaces_default_and_missing_keeps_it(self, dotted):
        from backend.config_migration import template_aware_merge

        parts = dotted.split(".")

        def lookup(cfg):
            for part in parts:
                cfg = cfg[part]
            return cfg

        merged = self._template()
        user = {"system": {}}
        if len(parts) == 1:
            user[parts[0]] = []
        else:
            user["system"][parts[1]] = []
        template_aware_merge(merged, user)
        assert lookup(merged) == []

        kept = self._template()
        template_aware_merge(kept, {"system": {"has_solar": True}})
        assert len(lookup(kept)) == 1

    def test_non_empty_list_still_merges_by_unique_key(self):
        from backend.config_migration import template_aware_merge

        merged = self._template()
        template_aware_merge(
            merged,
            {"water_heaters": [{"id": "default_tank", "power_kw": 4.5}, {"id": "other"}]},
        )
        assert merged["water_heaters"] == [
            {"id": "default_tank", "name": "Tank", "power_kw": 4.5},
            {"id": "other"},
        ]

    def test_critical_check_accepts_deliberate_empty_solar_arrays(self):
        from backend.config_migration import (
            _extract_critical_values,
            _validate_critical_values_preserved,
            template_aware_merge,
        )

        user = {"system": {"solar_arrays": []}}
        merged = self._template()
        before = _extract_critical_values(user)
        template_aware_merge(merged, user)
        assert _validate_critical_values_preserved(before, _extract_critical_values(merged))

    @pytest.mark.asyncio
    async def test_migrate_config_keeps_empty_lists(self, tmp_path, monkeypatch):
        from ruamel.yaml import YAML

        import backend.config_migration as cm

        yaml_loader = YAML()
        config_file = tmp_path / "config.yaml"
        default_file = tmp_path / "config.default.yaml"
        base = {
            "config_version": 2,
            "system": {"system_id": "test", "inverter_profile": "test", "has_solar": True},
            "battery": {"min_soc_percent": 20},
            "executor": {},
            "input_sensors": {},
        }
        template = {**base, **self._template()}
        template["system"] = {**base["system"], **self._template()["system"]}
        user = {
            **base,
            "system": {**base["system"], "solar_arrays": []},
            "water_heaters": [],
            "ev_chargers": [],
        }
        with config_file.open("w") as f:
            yaml_loader.dump(user, f)
        with default_file.open("w") as f:
            yaml_loader.dump(template, f)

        monkeypatch.setattr(
            cm,
            "Path",
            lambda p: tmp_path / p if p in ["config.yaml", "config.default.yaml"] else Path(p),
        )
        written: list = []
        monkeypatch.setattr(cm, "_write_config", lambda _p, cfg, *a, **k: written.append(cfg))

        await cm.migrate_config(strict_validation=False)

        for cfg in written:
            assert list(cfg["water_heaters"]) == []
            assert list(cfg["ev_chargers"]) == []
            assert list(cfg["system"]["solar_arrays"]) == []
