"""Config migration module.

Startup validation and migration: deprecated-key sweep, template merge, atomic write with backup.
"""

import asyncio
import contextlib
import errno
import io
import logging
import math
import os
import shutil
import threading
from collections.abc import Callable
from datetime import datetime
from enum import StrEnum
from pathlib import Path
from typing import Any, cast

try:
    from ruamel.yaml import YAML
except ImportError:
    # Fallback if ruamel.yaml is not available (should be in requirements.txt)
    YAML = None  # type: ignore[misc,assignment]

from executor.config import DEPRECATED_EV_GOAL_FIELDS

logger = logging.getLogger("darkstar.config_migration")

BACKUP_DIR_ENV = "BACKUP_DIR"
HOST_BACKUP_DIR = Path("/host_backups")
CURRENT_CONFIG_VERSION = 2
PERSISTENT_CONFIG_ROOT = Path("/config/darkstar")
HA_BACKUP_DIR = Path("/share/darkstar/backups")
CONFIG_WRITE_LOCK = threading.RLock()


class MigrationResult(StrEnum):
    """Outcome of a config migration run."""

    MIGRATED = "migrated"  # changes were written successfully
    UNCHANGED = "unchanged"  # config already up to date, nothing written
    SKIPPED = "skipped"  # nothing to migrate (no file, no ruamel, no usable template)
    FAILED = "failed"  # unreadable/invalid config, aborted merge or failed write


def _get_persistent_backup_dir(config_path: Path) -> Path:
    """Return the backup directory to use for the given config path."""
    # Detect HA add-on deployment: config lives at /config/darkstar/
    config_path = config_path.resolve()
    if config_path.is_relative_to(PERSISTENT_CONFIG_ROOT):
        ha_backup_dir = HA_BACKUP_DIR
        logger.debug("Detected HA add-on deployment, using: %s", ha_backup_dir)
        return ha_backup_dir

    if HOST_BACKUP_DIR.exists() and HOST_BACKUP_DIR.is_dir():
        logger.debug("Using host-mounted backup directory: %s", HOST_BACKUP_DIR)
        return HOST_BACKUP_DIR

    backup_dir_env = os.environ.get(BACKUP_DIR_ENV)
    if backup_dir_env:
        env_path = Path(backup_dir_env)
        if env_path.is_absolute():
            logger.debug("Using BACKUP_DIR env var: %s", env_path)
            return env_path
        else:
            relative_path = config_path.parent / env_path
            logger.debug("Using relative BACKUP_DIR env var: %s", relative_path)
            return relative_path

    local_backup_dir = config_path.parent / "backups"
    if Path("/.dockerenv").exists():
        logger.warning(
            "Container detected but no /host_backups mount found. "
            "Backups will be ephemeral at %s. Consider mounting a volume.",
            local_backup_dir,
        )
    return local_backup_dir


# Type alias for migration functions
# Returns: (modified_config, changed_bool)
MigrationStep = Callable[[dict[str, Any]], tuple[dict[str, Any], bool]]


# =============================================================================
# Centralized Deprecated Keys Registry
# =============================================================================
# These keys MUST be removed during migration to prevent corruption

# Root-level deprecated keys
DEPRECATED_KEYS = {
    "deferrable_loads",  # Replaced by water_heaters[] and ev_chargers[]
    "ev_charger",  # Replaced by ev_chargers[] array (plural)
    "ev_departure_time",  # Deprecated EV goal field, no longer copied anywhere
    "solar_array",  # Replaced by solar_arrays[] array (plural)
    "version",  # Replaced by config_version
    "schedule_future_only",  # Removed
}

# Nested deprecated keys (path.to.key format)
DEPRECATED_NESTED_KEYS = {
    "executor": [
        # universal-load-balancing: legacy singular stub, fully replaced by
        # per-device ev_chargers[] (switch_entity/current_entity/max_current_a/type).
        # _migrate_ev_charger_fields() copies its values onto ev_chargers[0] first.
        "ev_charger",
    ],
    "executor.inverter": [
        # Old _entity suffix keys replaced by standardized names
        "work_mode_entity",
        "soc_target_entity",
        "grid_charging_entity",
        "max_charging_current_entity",
        "max_discharging_current_entity",
        "max_charging_power_entity",
        "max_discharging_power_entity",
        "grid_max_export_power_entity",
        "grid_charge_power_entity",
        "minimum_reserve_entity",
    ],
    "system": [
        # Replaced by solar_arrays[] array (plural)
        "solar_array",
    ],
    "system.inverter": [
        # Migrated to max_ac_power_kw
        "max_power_kw",
    ],
    "water_heating": [
        # These keys should be in water_heaters[] array items, not flat under water_heating
        "power_kw",
        "min_kwh_per_day",
        "target_temp_c",
        "heating_element_entity",
        "temperature_sensor_entity",
        "daily_consumption_entity",
        "max_price_per_kwh",
        # fix-water-comfort-truthfulness: fictional penalty keys, never read by the
        # solver — all water penalties are derived from comfort_level via COMFORT_MAP.
        "reliability_penalty_sek",
        "block_penalty_sek",
        "spacing_penalty_sek",
        "block_start_penalty_sek",
    ],
    "battery": [
        # Read by no code since planner/simulation.py was removed; the solver uses
        # charge_efficiency and discharge_efficiency.
        "roundtrip_efficiency_percent",
        # Removed from the defaults in a26b42c9 and read by no code; the battery power
        # limit is max_charge_a/max_discharge_a or max_charge_w/max_discharge_w.
        "max_charge_power_kw",
        "max_discharge_power_kw",
    ],
    "executor.override": [
        "low_soc_export_floor",  # Moved to export.export_floor_soc_percent
        "excess_pv_threshold_kw",  # Removed: excess PV now handled by planner
    ],
    "input_sensors": [
        # recorder-slot-aligned-energy: slot energy is integrated from power history, so
        # the cumulative energy counters are never read. _migrate_synthetic_load() moves a
        # legacy numeric total_load_consumption to synthetic_daily_load_kwh first.
        # fuse-protection-points: the single-fuse phase sensors became the
        # first protection point's phase_sensors (_migrate_protection_points).
        "grid_current_l1",
        "grid_current_l2",
        "grid_current_l3",
        "total_pv_production",
        "total_load_consumption",
        "total_grid_import",
        "total_grid_export",
        "total_battery_charge",
        "total_battery_discharge",
    ],
    "recorder": [
        # recorder-slot-aligned-energy: only guarded counter deltas
        "max_meter_delta_kwh",
    ],
    "learning": [
        # recorder-slot-aligned-energy: only mapped counter series to canonical names
        "sensor_map",
        # remove-dead-corrector left these flags behind; no component reads them.
        "error_correction_enabled",
        "auto_tune_enabled",
        # learned-battery-inverter-parameters: Reflex is gone, nothing reads these.
        "reflex_enabled",
        "max_daily_param_change",
        "min_sample_threshold",
        "min_improvement_threshold",
    ],
    "automation.ml_training": [
        # remove-dead-corrector: the error-correction model no longer exists.
        "error_correction_enabled",
    ],
    "load_balancing": [
        # fuse-protection-points: the single-fuse settings became the first
        # protection point (_migrate_protection_points copies them first).
        "protected_fuse_a",
        "fuse_preset",
        "fuse_safety_percent",
        "fuse_custom_points",
        "phase_sign",
        # load-balancing-completion: replaced (together with loads[].priority)
        # by the ordered give_way_order[] list. _migrate_give_way_order() reads
        # it first to build the new order.
        "charger_priority",
        # load-balancer-coordinated-ramping: the balancer-triggered replan was
        # removed (plans respect the fuse limits instead); the key has no consumer.
        "replan_after_throttled_s",
        # fuse-overload-timing: timing belongs to the fuse model.
        "pause_debounce_s",
        "severe_overload_percent",
    ],
}


def remove_deprecated_keys(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Remove all deprecated keys from config.

    Centralized cleanup to prevent corrupted configs with legacy keys.

    Args:
        config: Configuration dict to clean

    Returns:
        Tuple of (cleaned_config, changed_flag)
    """
    changed = False

    # Root-level deprecated keys
    for key in DEPRECATED_KEYS:
        if key in config:
            del config[key]
            logger.info(f"✂️  Removed deprecated key: '{key}'")
            changed = True

    # Nested deprecated keys
    for path, keys in DEPRECATED_NESTED_KEYS.items():
        parts = path.split(".")
        obj: Any = config

        # Navigate to nested object
        for part in parts:
            if isinstance(obj, dict) and part in obj:
                obj = cast("Any", obj)[part]
            else:
                break
        else:
            # Object exists, clean deprecated keys
            if isinstance(obj, dict):
                for key in keys:
                    if key in obj:
                        del obj[key]
                        logger.info(f"✂️  Removed deprecated key: '{path}.{key}'")
                        changed = True

    # The recorder section held only max_meter_delta_kwh; drop it once empty.
    if config.get("recorder") == {}:
        del config["recorder"]
        logger.info("✂️  Removed empty section: 'recorder'")
        changed = True

    return config, changed


def _migrate_synthetic_load(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Move the legacy overloaded numeric load estimate into its dedicated key."""
    sensors = config.get("input_sensors", {})
    value = sensors.get("total_load_consumption")
    if isinstance(value, bool) or value is None or value == "":
        return config, False
    try:
        number = float(value)
    except (TypeError, ValueError):
        return config, False
    if not math.isfinite(number):
        return config, False
    if sensors.get("synthetic_daily_load_kwh") is None:
        sensors["synthetic_daily_load_kwh"] = number
    sensors["total_load_consumption"] = ""
    return config, True


def _migrate_water_heater_fields(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Migrate legacy water heater config fields into water_heaters[] array.

    Copies:
      - input_sensors.water_power -> water_heaters[0].sensor (if sensor is empty)
      - input_sensors.water_heater_consumption -> water_heaters[0].energy_sensor (if empty)
      - executor.water_heater.target_entity -> water_heaters[0].target_entity (if missing/empty)

    Then removes the old keys.

    Returns:
        Tuple of (modified_config, changed_flag)
    """
    changed = False

    # Get water_heaters array, create if doesn't exist
    water_heaters = config.get("water_heaters", [])
    if not water_heaters or not isinstance(water_heaters, list):
        # No water heaters configured, nothing to migrate
        return config, changed

    # Work on first heater
    first_heater = cast("dict[str, Any]", water_heaters[0])

    # Get input_sensors and executor.water_heater sections
    input_sensors = cast("dict[str, Any]", config.get("input_sensors", {}))
    executor = cast("dict[str, Any]", config.get("executor", {}))
    water_heater_config = cast("dict[str, Any]", executor.get("water_heater", {}))

    # 1. Migrate water_power -> sensor
    old_water_power = input_sensors.get("water_power", "")
    current_sensor = first_heater.get("sensor", "")
    if old_water_power and not current_sensor:
        first_heater["sensor"] = old_water_power
        logger.info(
            f"🔄 Migrated input_sensors.water_power -> water_heaters[0].sensor: {old_water_power}"
        )
        changed = True

    # 2. Migrate executor.water_heater.target_entity -> target_entity
    old_target = water_heater_config.get("target_entity", "")
    current_target = first_heater.get("target_entity", "")
    if old_target and not current_target:
        first_heater["target_entity"] = old_target
        logger.info(
            f"🔄 Migrated executor.water_heater.target_entity -> water_heaters[0].target_entity: {old_target}"
        )
        changed = True

    # 4. Remove old keys after migration
    if "water_power" in input_sensors:
        del input_sensors["water_power"]
        logger.info("✂️  Removed deprecated key: 'input_sensors.water_power'")
        changed = True
    if "water_heater_consumption" in input_sensors:
        del input_sensors["water_heater_consumption"]
        logger.info("✂️  Removed deprecated key: 'input_sensors.water_heater_consumption'")
        changed = True

    if "target_entity" in water_heater_config:
        del water_heater_config["target_entity"]
        logger.info("✂️  Removed deprecated key: 'executor.water_heater.target_entity'")
        changed = True

    return config, changed


def _migrate_ev_charger_fields(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Migrate global EV charger settings into the first enabled ev_chargers[] entry.

    Copies:
      - executor.ev_charger.switch_entity -> ev_chargers[0].switch_entity (if absent/empty)
      - executor.ev_charger.replan_on_plugin -> ev_chargers[0].replan_on_plugin (if absent)
      - executor.ev_charger.replan_on_unplug -> ev_chargers[0].replan_on_unplug (if absent)

    Returns:
        Tuple of (modified_config, changed_flag)
    """
    changed = False

    ev_chargers = config.get("ev_chargers", [])
    if not ev_chargers or not isinstance(ev_chargers, list):
        return config, changed

    # Find first enabled charger
    first_enabled: dict[str, Any] | None = None
    for item in cast("list[Any]", ev_chargers):
        if not isinstance(item, dict):
            continue
        ev = cast("dict[str, Any]", item)
        if ev.get("enabled", True):
            first_enabled = ev
            break

    if first_enabled is None:
        return config, changed

    # Migrate executor.ev_charger settings
    executor_raw: Any = config.get("executor", {})
    if not isinstance(executor_raw, dict):
        return config, changed
    executor = cast("dict[str, Any]", executor_raw)
    ev_charger_exec_raw: Any = executor.get("ev_charger", {})
    if not isinstance(ev_charger_exec_raw, dict):
        return config, changed
    ev_charger_exec = cast("dict[str, Any]", ev_charger_exec_raw)

    # switch_entity
    old_switch: Any = ev_charger_exec.get("switch_entity", "")
    if old_switch and not first_enabled.get("switch_entity"):
        first_enabled["switch_entity"] = old_switch
        logger.info(
            f"🔄 Migrated executor.ev_charger.switch_entity -> ev_chargers[0].switch_entity: {old_switch}"
        )
        changed = True

    # replan_on_plugin (only migrate if key is absent in first_enabled)
    if "replan_on_plugin" not in first_enabled and "replan_on_plugin" in ev_charger_exec:
        first_enabled["replan_on_plugin"] = bool(ev_charger_exec["replan_on_plugin"])
        logger.info(
            f"🔄 Migrated executor.ev_charger.replan_on_plugin -> ev_chargers[0].replan_on_plugin: {first_enabled['replan_on_plugin']}"
        )
        changed = True

    # replan_on_unplug (only migrate if key is absent in first_enabled)
    if "replan_on_unplug" not in first_enabled and "replan_on_unplug" in ev_charger_exec:
        first_enabled["replan_on_unplug"] = bool(ev_charger_exec["replan_on_unplug"])
        logger.info(
            f"🔄 Migrated executor.ev_charger.replan_on_unplug -> ev_chargers[0].replan_on_unplug: {first_enabled['replan_on_unplug']}"
        )
        changed = True

    # control_entity -> current_entity (universal-load-balancing: legacy stub removal)
    old_control_entity: Any = ev_charger_exec.get("control_entity", "")
    if old_control_entity and not first_enabled.get("current_entity"):
        first_enabled["current_entity"] = old_control_entity
        logger.info(
            f"🔄 Migrated executor.ev_charger.control_entity -> ev_chargers[0].current_entity: {old_control_entity}"
        )
        changed = True

    # max_current_a (only migrate if absent in first_enabled)
    old_max_current: Any = ev_charger_exec.get("max_current_a")
    if old_max_current is not None and first_enabled.get("max_current_a") is None:
        first_enabled["max_current_a"] = old_max_current
        logger.info(
            f"🔄 Migrated executor.ev_charger.max_current_a -> ev_chargers[0].max_current_a: {old_max_current}"
        )
        changed = True

    # control_mode "current" -> type "current"
    old_control_mode: Any = ev_charger_exec.get("control_mode", "")
    if old_control_mode == "current" and first_enabled.get("type") != "current":
        first_enabled["type"] = "current"
        logger.info(
            "🔄 Migrated executor.ev_charger.control_mode 'current' -> ev_chargers[0].type: current"
        )
        changed = True

    return config, changed


def _migrate_give_way_order(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Migrate load_balancing.charger_priority + loads[].priority to give_way_order[].

    Order: type="current" chargers sorted by their old charger_priority value
    (fallback: position among current-type ev_chargers[] entries — the old
    runtime default), followed by loads[] entries sorted by their old priority
    ascending (lower gave way first in both old lists). Both old keys are then
    dropped. Idempotent: a config without the old keys is left untouched.

    Returns:
        Tuple of (modified_config, changed_flag)
    """
    changed = False

    lb_raw: Any = config.get("load_balancing", {})
    if not isinstance(lb_raw, dict):
        return config, changed
    lb = cast("dict[str, Any]", lb_raw)

    loads_raw: Any = lb.get("loads", [])
    loads: list[dict[str, Any]] = (
        [
            cast("dict[str, Any]", item)
            for item in cast("list[Any]", loads_raw)
            if isinstance(item, dict)
        ]
        if isinstance(loads_raw, list)
        else []
    )

    has_charger_priority = "charger_priority" in lb
    has_load_priority = any("priority" in load for load in loads)
    if not has_charger_priority and not has_load_priority:
        return config, changed

    if "give_way_order" not in lb:
        charger_priority_raw: Any = lb.get("charger_priority", {})
        charger_priority: dict[str, int] = {}
        if isinstance(charger_priority_raw, dict):
            for cid, pr in cast("dict[str, Any]", charger_priority_raw).items():
                try:
                    charger_priority[str(cid)] = int(pr)
                except (TypeError, ValueError):
                    logger.warning(
                        "Migration: ignoring invalid charger_priority %r for %r", pr, cid
                    )

        ev_chargers_raw: Any = config.get("ev_chargers", [])
        current_type_ids: list[str] = []
        if isinstance(ev_chargers_raw, list):
            for idx, item in enumerate(cast("list[Any]", ev_chargers_raw)):
                if not isinstance(item, dict):
                    continue
                ev = cast("dict[str, Any]", item)
                if not ev.get("enabled", True):
                    continue
                if str(ev.get("type", "binary")).lower() != "current":
                    continue
                current_type_ids.append(str(ev.get("id", f"ev_charger_{idx}")))

        # Mirror the old runtime default: explicit priority, else position
        # among current-type chargers; stable on ties.
        ordered_chargers = sorted(
            enumerate(current_type_ids),
            key=lambda item: (charger_priority.get(item[1], item[0]), item[0]),
        )

        def load_priority(item: tuple[int, dict[str, Any]]) -> tuple[int, int]:
            idx, load = item
            try:
                pr = int(load.get("priority", 0))
            except (TypeError, ValueError):
                pr = 0
            return (pr, idx)

        ordered_loads = sorted(enumerate(loads), key=load_priority)

        give_way_order: list[dict[str, str]] = [
            {"kind": "charger", "id": cid} for _, cid in ordered_chargers
        ] + [{"kind": "shed", "id": str(load.get("device_id", ""))} for _, load in ordered_loads]
        lb["give_way_order"] = give_way_order
        logger.info(
            "🔄 Migrated load_balancing.charger_priority + loads[].priority -> "
            f"give_way_order ({len(give_way_order)} entries)"
        )
        changed = True

    if "charger_priority" in lb:
        del lb["charger_priority"]
        logger.info("✂️  Removed deprecated key: 'load_balancing.charger_priority'")
        changed = True

    for load in loads:
        if "priority" in load:
            del load["priority"]
            logger.info("✂️  Removed deprecated key: 'load_balancing.loads[].priority'")
            changed = True

    return config, changed


def _migrate_inverter_topology(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Add inverter.topology = dc_coupled for configs that have max_ac_power_kw but no topology.

    Configs written before this field was added have an implicit dc_coupled topology.

    Returns:
        Tuple of (modified_config, changed_flag)
    """
    changed = False
    system_raw: Any = config.get("system", {})
    if not isinstance(system_raw, dict):
        return config, changed
    system = cast("dict[str, Any]", system_raw)

    inverter_raw: Any = system.get("inverter", {})
    if not isinstance(inverter_raw, dict):
        return config, changed
    inverter = cast("dict[str, Any]", inverter_raw)

    if inverter.get("max_ac_power_kw") is not None and "topology" not in inverter:
        inverter["topology"] = "dc_coupled"
        logger.info("🔄 Added system.inverter.topology = dc_coupled (default for existing configs)")
        changed = True

    return config, changed


def _migrate_inverter_keys(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Migrate legacy system.inverter.max_power_kw to system.inverter.max_ac_power_kw.

    Reads system.inverter.max_power_kw (old key).
    If it exists AND system.inverter.max_ac_power_kw does NOT exist:
      - Set system.inverter.max_ac_power_kw to the old value

    Does NOT touch max_dc_input_kw (no old equivalent to migrate).

    Returns:
        Tuple of (modified_config, changed_flag)
    """
    changed = False
    system_raw: Any = config.get("system", {})
    if not isinstance(system_raw, dict):
        return config, changed
    system = cast("dict[str, Any]", system_raw)

    inverter_raw: Any = system.get("inverter", {})
    if not isinstance(inverter_raw, dict):
        return config, changed
    inverter = cast("dict[str, Any]", inverter_raw)

    old_max_power = inverter.get("max_power_kw")
    new_max_ac_power = inverter.get("max_ac_power_kw")

    if old_max_power is not None and new_max_ac_power is None:
        inverter["max_ac_power_kw"] = old_max_power
        logger.info(
            f"🔄 Migrated system.inverter.max_power_kw -> system.inverter.max_ac_power_kw: {old_max_power}"
        )
        changed = True

    return config, changed


def _remove_energy_sensor_fields(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Remove deprecated energy_sensor field from ev_chargers[] and water_heaters[] items.

    This field is no longer used — energy is now measured via the HA History API.

    Returns:
        Tuple of (modified_config, changed_flag)
    """
    changed = False
    for array_key in ("ev_chargers", "water_heaters"):
        for item in config.get(array_key, []):
            if isinstance(item, dict) and "energy_sensor" in item:
                del item["energy_sensor"]
                logger.info(f"✂️  Removed deprecated key: '{array_key}[].energy_sensor'")
                changed = True
    return config, changed


def _remove_ev_goal_fields(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Remove deprecated EV goal fields from ev_chargers[] items.

    Charging goals live in data/ev_multi_day_state.json (dashboard/API), never in
    config.yaml. Old values have no runtime effect since the goal-based EV charging
    model landed; the executor's deprecation warning covers configs that skip
    migration, but migrated configs should be clean.

    Returns:
        Tuple of (modified_config, changed_flag)
    """
    changed = False
    for item in config.get("ev_chargers", []):
        if not isinstance(item, dict):
            continue
        for goal_field in DEPRECATED_EV_GOAL_FIELDS:
            if goal_field in item:
                del item[goal_field]
                logger.info(f"✂️  Removed deprecated key: 'ev_chargers[].{goal_field}'")
                changed = True
    return config, changed


def _migrate_nominal_voltage(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Move ``load_balancing.nominal_voltage_v`` to ``system.grid.nominal_voltage_v``.

    The nominal grid voltage is a property of the grid connection, shared by EV
    power derivation, executor kW<->A conversion and the load balancer, so it
    lives next to ``system.grid.main_fuse_a``.

    - Legacy key present, new key absent: the value is moved as-is.
    - Both present: the new key wins; the legacy key is dropped.
    - Only the new key (or neither): unchanged (idempotent).

    Returns:
        Tuple of (modified_config, changed_flag)
    """
    lb_raw: Any = config.get("load_balancing")
    if not isinstance(lb_raw, dict) or "nominal_voltage_v" not in lb_raw:
        return config, False
    lb = cast("dict[str, Any]", lb_raw)
    legacy = lb.pop("nominal_voltage_v")

    system_raw: Any = config.get("system")
    if not isinstance(system_raw, dict):
        config["system"] = {}
        system_raw = config["system"]
    system = cast("dict[str, Any]", system_raw)
    grid_raw: Any = system.get("grid")
    if not isinstance(grid_raw, dict):
        system["grid"] = {}
        grid_raw = system["grid"]
    grid = cast("dict[str, Any]", grid_raw)

    if "nominal_voltage_v" in grid:
        logger.info(
            f"🔄 Removed load_balancing.nominal_voltage_v ({legacy}); "
            f"system.grid.nominal_voltage_v ({grid['nominal_voltage_v']}) already set"
        )
        return config, True

    keys = list(grid.keys())
    insert_fn: Any = getattr(grid, "insert", None)
    if callable(insert_fn) and "main_fuse_a" in keys:
        insert_fn(keys.index("main_fuse_a") + 1, "nominal_voltage_v", legacy)
    else:
        grid["nominal_voltage_v"] = legacy
    logger.info(
        f"🔄 Migrated load_balancing.nominal_voltage_v -> system.grid.nominal_voltage_v: {legacy}"
    )
    return config, True


def _migrate_pv_residual_bound(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Move ``forecasting.pv_residual_bound_fraction`` from the old default 0.25 to 1.0.

    Exactly 0.25 was the former shipped default (written into every config by the
    template merge), so it carries no user intent. Any other value, including 0,
    non-numeric and bool values, is kept. A missing key is left to the template merge.
    """
    forecasting_raw: Any = config.get("forecasting")
    if not isinstance(forecasting_raw, dict):
        return config, False
    forecasting = cast("dict[str, Any]", forecasting_raw)
    value: Any = forecasting.get("pv_residual_bound_fraction")
    if isinstance(value, bool) or not isinstance(value, int | float) or float(value) != 0.25:
        return config, False
    forecasting["pv_residual_bound_fraction"] = 1.0
    logger.info("🔄 Migrated forecasting.pv_residual_bound_fraction: 0.25 (old default) -> 1.0")
    return config, True


def _migrate_energy_tax(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Rewrite ``pricing.energy_tax_sek`` from the old default 0.439 to 0.36.

    Only an exact 0.439 is rewritten; any user-customised value is kept.
    """
    pricing_raw: Any = config.get("pricing")
    if not isinstance(pricing_raw, dict):
        return config, False
    pricing = cast("dict[str, Any]", pricing_raw)
    value: Any = pricing.get("energy_tax_sek")
    if isinstance(value, bool) or not isinstance(value, int | float) or float(value) != 0.439:
        return config, False
    pricing["energy_tax_sek"] = 0.36
    logger.info("🔄 Migrated pricing.energy_tax_sek: 0.439 (old default) -> 0.36")
    return config, True


def _remove_dead_load_safety_margin(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Drop the dead ``load_safety_margin_percent`` keys (nothing reads them).

    Removes ``forecasting.load_safety_margin_percent``; other keys are kept.
    Runs before the template merge, which no longer supplies them. Idempotent.
    """
    changed = False
    forecasting_raw: Any = config.get("forecasting")
    if isinstance(forecasting_raw, dict):
        forecasting = cast("dict[str, Any]", forecasting_raw)
        if "load_safety_margin_percent" in forecasting:
            del forecasting["load_safety_margin_percent"]
            changed = True
    if changed:
        logger.info("🔄 Removed unused load_safety_margin_percent setting")
    return config, changed


_LEGACY_FUSE_LB_KEYS = (
    "protected_fuse_a",
    "fuse_preset",
    "fuse_safety_percent",
    "fuse_custom_points",
    "phase_sign",
)
_LEGACY_FUSE_SENSOR_KEYS = ("grid_current_l1", "grid_current_l2", "grid_current_l3")
_LEGACY_DEFAULT_CUSTOM_POINTS = ((130.0, 1200.0), (300.0, 4.0))


def _legacy_fuse_shows_intent(lb: dict[str, Any], sensors: dict[str, Any]) -> bool:
    """Whether the single-fuse configuration differs from the shipped, never-configured one."""
    if any(
        isinstance(sensors.get(k), str) and sensors[k].strip() for k in _LEGACY_FUSE_SENSOR_KEYS
    ):
        return True
    if lb.get("protected_fuse_a") is not None or lb.get("enabled") is True:
        return True
    if lb.get("fuse_preset", "typ_c") != "typ_c" or lb.get("fuse_safety_percent") is not None:
        return True
    if lb.get("phase_sign", "import_positive") != "import_positive":
        return True
    custom: Any = lb.get("fuse_custom_points")
    if isinstance(custom, list):
        try:
            current = tuple(
                (float(p["overload_percent"]), float(p["time_s"]))
                for p in sorted(
                    cast("list[dict[str, Any]]", custom), key=lambda p: p["overload_percent"]
                )
            )
        except (KeyError, TypeError, ValueError):
            return True
        if current != _LEGACY_DEFAULT_CUSTOM_POINTS:
            return True
    return False


def _migrate_protection_points(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Turn the single-fuse configuration into the first protection point.

    The point is always ``main`` with position ``unspecified`` (the old sensors
    may measure grid or house current, which cannot be known) and an explicit
    ``rating_a``: ``protected_fuse_a`` when valid, else ``system.grid.main_fuse_a``.
    Sensors, sign, preset, safety and custom points are copied; every device is
    carried. The legacy keys are then removed. With a non-empty
    ``protection_points`` only leftover legacy keys are dropped (the list wins);
    a never-configured install gets no point. Idempotent.
    """
    lb_raw: Any = config.get("load_balancing")
    sensors_raw: Any = config.get("input_sensors")
    lb = cast("dict[str, Any]", lb_raw) if isinstance(lb_raw, dict) else {}
    sensors = cast("dict[str, Any]", sensors_raw) if isinstance(sensors_raw, dict) else {}
    present_lb = [k for k in _LEGACY_FUSE_LB_KEYS if k in lb]
    present_sensors = [k for k in _LEGACY_FUSE_SENSOR_KEYS if k in sensors]
    if not present_lb and not present_sensors:
        return config, False

    existing: Any = lb.get("protection_points")
    if not (isinstance(existing, list) and existing) and _legacy_fuse_shows_intent(lb, sensors):
        point: dict[str, Any] = {
            "id": "main",
            "name": "Protected fuse",
            "position": "unspecified",
        }
        system_raw: Any = config.get("system")
        grid_raw: Any = (
            cast("dict[str, Any]", system_raw).get("grid") if isinstance(system_raw, dict) else None
        )
        main_fuse: Any = (
            cast("dict[str, Any]", grid_raw).get("main_fuse_a")
            if isinstance(grid_raw, dict)
            else None
        )
        protected: Any = lb.get("protected_fuse_a")
        rating = protected if protected is not None else main_fuse
        if (
            isinstance(rating, int | float)
            and not isinstance(rating, bool)
            and 1 <= rating <= 125
            and float(rating).is_integer()
        ):
            point["rating_a"] = int(rating)
        else:
            logger.warning(
                "Migration: no valid protected rating (protected_fuse_a=%r, "
                "system.grid.main_fuse_a=%r); the migrated protection point has no rating_a",
                protected,
                main_fuse,
            )
        point["phase_sensors"] = {
            "l1": str(sensors.get("grid_current_l1") or ""),
            "l2": str(sensors.get("grid_current_l2") or ""),
            "l3": str(sensors.get("grid_current_l3") or ""),
        }
        point["phase_sign"] = lb.get("phase_sign") or "import_positive"
        point["fuse_preset"] = lb.get("fuse_preset") or "typ_c"
        if lb.get("fuse_safety_percent") is not None:
            point["fuse_safety_percent"] = lb["fuse_safety_percent"]
        custom: Any = lb.get("fuse_custom_points")
        if isinstance(custom, list):
            point["fuse_custom_points"] = [
                {"overload_percent": c["overload_percent"], "time_s": c["time_s"]}
                for c in cast("list[dict[str, Any]]", custom)
                if "overload_percent" in c and "time_s" in c
            ]
        point["not_carried"] = []
        lb["protection_points"] = [point]
        logger.info(
            "🔄 Migrated single-fuse settings -> load_balancing.protection_points "
            f"(point 'main', position unspecified, rating {point.get('rating_a')})"
        )
    elif not (isinstance(existing, list) and existing):
        lb.setdefault("protection_points", [])

    for key in present_lb:
        del lb[key]
        logger.info(f"✂️  Removed deprecated key: 'load_balancing.{key}'")
    for key in present_sensors:
        del sensors[key]
        logger.info(f"✂️  Removed deprecated key: 'input_sensors.{key}'")
    return config, True


def _migrate_vacation_window(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Replace ``water_heating.vacation_mode.end_date`` with local ``start``/``end``.

    A valid ``YYYY-MM-DD`` becomes ``end: <date>T23:59``; an empty or invalid value
    becomes an empty ``end``. ``start`` is added empty. ``enabled`` is preserved,
    so a legacy enabled vacation without an end date stays active until turned off.
    Idempotent: once ``end_date`` is gone nothing changes.
    """
    water_raw: Any = config.get("water_heating")
    if not isinstance(water_raw, dict):
        return config, False
    vacation_raw: Any = cast("dict[str, Any]", water_raw).get("vacation_mode")
    if not isinstance(vacation_raw, dict):
        return config, False
    vacation = cast("dict[str, Any]", vacation_raw)
    if "end_date" not in vacation:
        return config, False

    legacy = vacation.pop("end_date")
    end = ""
    if isinstance(legacy, str) and legacy.strip():
        try:
            end = f"{datetime.strptime(legacy.strip(), '%Y-%m-%d').date().isoformat()}T23:59"
        except ValueError:
            logger.warning(f"Dropping invalid water_heating.vacation_mode.end_date {legacy!r}")
    if not vacation.get("end"):
        vacation["end"] = end
    if "start" not in vacation:
        vacation["start"] = ""
    logger.info(
        f"🔄 Migrated water_heating.vacation_mode.end_date {legacy!r} to end {vacation['end']!r}"
    )
    return config, True


def _migrate_target_margin(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Replace ``load_balancing.resume_margin_percent`` with ``target_margin_percent``.

    - Legacy key absent: unchanged (idempotent).
    - Both present: the new key wins; the legacy key is dropped.
    - Legacy key only, user-tuned value: moved as-is to ``target_margin_percent``.
    - Legacy key only, still the old shipped default (90): dropped, so the
      template merge supplies the new, more protective default (85). The
      template merge wrote 90 into every config, so it carries no user intent.
    """
    from backend.core.load_balancing_margin import LEGACY_RESUME_MARGIN_DEFAULT

    lb_raw: Any = config.get("load_balancing")
    if not isinstance(lb_raw, dict) or "resume_margin_percent" not in lb_raw:
        return config, False
    lb = cast("dict[str, Any]", lb_raw)
    keys = list(lb.keys())
    position = keys.index("resume_margin_percent")
    legacy = lb.pop("resume_margin_percent")

    if lb.get("target_margin_percent") is not None:
        logger.info(
            f"🔄 Removed load_balancing.resume_margin_percent ({legacy}); "
            f"target_margin_percent ({lb['target_margin_percent']}) already set"
        )
        return config, True

    try:
        is_default = float(legacy) == LEGACY_RESUME_MARGIN_DEFAULT
    except (TypeError, ValueError):
        is_default = True
    if is_default:
        logger.info(
            f"🔄 Removed load_balancing.resume_margin_percent ({legacy}, the old default); "
            "target_margin_percent uses the new default"
        )
        return config, True

    insert_fn: Any = getattr(lb, "insert", None)
    if callable(insert_fn):
        insert_fn(position, "target_margin_percent", legacy)
    else:
        lb["target_margin_percent"] = legacy
    logger.info(
        f"🔄 Migrated load_balancing.resume_margin_percent -> target_margin_percent: {legacy}"
    )
    return config, True


def _migrate_plug_in_reminder_to_global(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Replace per-charger ``plug_in_reminder_minutes`` with the global notification setting.

    - No charger carries the key: unchanged (idempotent).
    - Any charger with a positive value: ``executor.notifications.on_ev_plug_in_reminder``
      is enabled and ``ev_plug_in_reminder_minutes`` is set to the largest value.
    - Only zero/invalid values: the keys are dropped and the global defaults apply
      (reminder off).
    - The per-charger keys are always removed.
    """
    chargers_raw: Any = config.get("ev_chargers")
    if not isinstance(chargers_raw, list):
        return config, False

    found = False
    lead_minutes: list[int] = []
    for charger_raw in cast("list[Any]", chargers_raw):
        if not isinstance(charger_raw, dict):
            continue
        charger = cast("dict[str, Any]", charger_raw)
        if "plug_in_reminder_minutes" not in charger:
            continue
        found = True
        value = charger.pop("plug_in_reminder_minutes")
        try:
            minutes = int(value)
        except (TypeError, ValueError):
            continue
        if minutes > 0:
            lead_minutes.append(minutes)

    if not found:
        return config, False

    if not lead_minutes:
        logger.info("🔄 Removed per-charger plug_in_reminder_minutes (all disabled)")
        return config, True

    executor_raw: Any = config.get("executor")
    if not isinstance(executor_raw, dict):
        executor_raw = {}
        config["executor"] = executor_raw
    executor_cfg = cast("dict[str, Any]", executor_raw)
    notif_raw: Any = executor_cfg.get("notifications")
    if not isinstance(notif_raw, dict):
        notif_raw = {}
        executor_cfg["notifications"] = notif_raw
    notif = cast("dict[str, Any]", notif_raw)
    lead = max(lead_minutes)
    notif["on_ev_plug_in_reminder"] = True
    notif["ev_plug_in_reminder_minutes"] = lead
    logger.info(
        "🔄 Migrated per-charger plug_in_reminder_minutes -> "
        f"executor.notifications.on_ev_plug_in_reminder=true, ev_plug_in_reminder_minutes={lead}"
    )
    return config, True


def _warn_ev_chargers_missing_phases(config: dict[str, Any]) -> None:
    """Log a warning for every current-type EV charger without ``phases``.

    Such a charger cannot have its power derived and stays disabled for
    planning until the user configures its phases.
    """
    ev_chargers_raw: Any = config.get("ev_chargers", [])
    if not isinstance(ev_chargers_raw, list):
        return
    for item in cast("list[Any]", ev_chargers_raw):
        if not isinstance(item, dict):
            continue
        ev = cast("dict[str, Any]", item)
        if str(ev.get("type", "binary") or "binary").lower() != "current":
            continue
        phases: Any = ev.get("phases")
        if isinstance(phases, list) and phases:
            continue
        name = ev.get("name") or ev.get("id") or "EV charger"
        logger.warning(
            f"⚠️ ev_chargers[{ev.get('id', '?')}] is a current-controlled charger without "
            f"phases; it stays disabled. Configure phases for {name} to enable planning."
        )


def _migrate_ev_charger_power(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Migrate ev_chargers[] power keys to the derived power model (ev-charging-power).

    - ``type: current``: drop ``max_power_kw`` and ``nominal_power_kw``; power is
      derived from ``max_current_a`` x phases x nominal voltage. The derived
      maximum is logged so the change is visible.
    - ``type: binary``: rename ``max_power_kw`` (or ``nominal_power_kw`` when
      ``max_power_kw`` is absent) to ``rated_power_kw``. An existing
      ``rated_power_kw`` is never overwritten; the legacy keys are dropped.

    Idempotent: an already-migrated config is left unchanged.

    Returns:
        Tuple of (modified_config, changed_flag)
    """
    from backend.core.ev_power import charger_power_limits, nominal_voltage_v

    changed = False
    ev_chargers_raw: Any = config.get("ev_chargers", [])
    if not isinstance(ev_chargers_raw, list):
        return config, changed
    voltage = nominal_voltage_v(config)

    for item in cast("list[Any]", ev_chargers_raw):
        if not isinstance(item, dict):
            continue
        ev = cast("dict[str, Any]", item)
        has_legacy = "max_power_kw" in ev or "nominal_power_kw" in ev
        if not has_legacy:
            continue
        charger_id = ev.get("id", "?")
        control_type = str(ev.get("type", "binary") or "binary").lower()

        if control_type == "current":
            old_kw = ev.get("max_power_kw", ev.get("nominal_power_kw"))
            ev.pop("max_power_kw", None)
            ev.pop("nominal_power_kw", None)
            _, derived_max = charger_power_limits(ev, voltage)
            logger.info(
                f"🔄 Migrated ev_chargers[{charger_id}]: removed max_power_kw/nominal_power_kw "
                f"(was {old_kw} kW); power is now derived from max_current_a x phases x "
                f"{voltage:g} V = {derived_max:.2f} kW"
            )
        else:
            legacy = ev.get("max_power_kw")
            if legacy is None:
                legacy = ev.get("nominal_power_kw")
            if "rated_power_kw" not in ev and legacy is not None:
                ev["rated_power_kw"] = legacy
                logger.info(
                    f"🔄 Migrated ev_chargers[{charger_id}].max_power_kw -> rated_power_kw: {legacy}"
                )
            ev.pop("max_power_kw", None)
            ev.pop("nominal_power_kw", None)
        changed = True
    return config, changed


def _migrate_export_floor(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Migrate executor.override.low_soc_export_floor to export.export_floor_soc_percent.

    The export SoC floor moved from the executor override section to the export section,
    since it is now enforced by the planner (Kepler MILP) rather than the executor.

    Returns:
        Tuple of (modified_config, changed_flag)
    """
    changed = False

    executor_raw: Any = config.get("executor", {})
    if not isinstance(executor_raw, dict):
        return config, changed
    executor = cast("dict[str, Any]", executor_raw)

    override_raw: Any = executor.get("override", {})
    if not isinstance(override_raw, dict):
        return config, changed
    override = cast("dict[str, Any]", override_raw)

    old_value = override.get("low_soc_export_floor")
    if old_value is None:
        return config, changed

    export_section = config.get("export", {})
    if not isinstance(export_section, dict):
        export_section = {}
        config["export"] = export_section

    if "export_floor_soc_percent" not in export_section:
        export_section["export_floor_soc_percent"] = float(old_value)
        logger.info(
            f"🔄 Migrated executor.override.low_soc_export_floor -> export.export_floor_soc_percent: {old_value}"
        )
        changed = True

    if "low_soc_export_floor" in override:
        del override["low_soc_export_floor"]
        logger.info("✂️  Removed deprecated key: 'executor.override.low_soc_export_floor'")
        changed = True

    return config, changed


def _migrate_excess_pv_sink_to_priority(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Migrate executor.excess_pv.sink (single sink) to executor.excess_pv.priority[].

    `sink: water_heater_boost` -> `priority: [{type: water_heater_boost}]`
    `sink: custom_entity` -> one-element array carrying over the legacy custom_entity block
    `sink: disabled` (or anything else) -> `priority: []`

    Idempotent: once `sink` is gone (already migrated), this is a no-op even if
    `priority` was never set by the user.

    Returns:
        Tuple of (modified_config, changed_flag)
    """
    changed = False

    executor_raw: Any = config.get("executor", {})
    if not isinstance(executor_raw, dict):
        return config, changed
    executor = cast("dict[str, Any]", executor_raw)

    excess_pv_raw: Any = executor.get("excess_pv", {})
    if not isinstance(excess_pv_raw, dict):
        return config, changed
    excess_pv = cast("dict[str, Any]", excess_pv_raw)

    if "sink" not in excess_pv:
        return config, changed

    sink = str(excess_pv.get("sink", "disabled")).lower()

    if "priority" not in excess_pv:
        priority: list[dict[str, Any]] = []
        if sink == "water_heater_boost":
            priority = [{"type": "water_heater_boost"}]
        elif sink == "custom_entity":
            custom_entity_raw: Any = excess_pv.get("custom_entity", {})
            custom_entity = (
                cast("dict[str, Any]", custom_entity_raw)
                if isinstance(custom_entity_raw, dict)
                else {}
            )
            priority = [
                {
                    "type": "custom_entity",
                    "entity": custom_entity.get("entity", ""),
                    "on_value": custom_entity.get("on_value", "1"),
                    "off_value": custom_entity.get("off_value", "0"),
                    "power_kw": custom_entity.get("power_kw", 1.0),
                }
            ]
        # sink == "disabled" (or unrecognized) -> priority stays []
        excess_pv["priority"] = priority
        logger.info(
            f"🔄 Migrated executor.excess_pv.sink '{sink}' -> "
            f"executor.excess_pv.priority ({len(priority)} entries)"
        )
        changed = True

    del excess_pv["sink"]
    logger.info("✂️  Removed deprecated key: 'executor.excess_pv.sink'")
    changed = True

    if "custom_entity" in excess_pv:
        del excess_pv["custom_entity"]
        logger.info("✂️  Removed deprecated key: 'executor.excess_pv.custom_entity'")
        changed = True

    return config, changed


def _migrate_water_heater_load_phases(config: dict[str, Any]) -> tuple[dict[str, Any], bool]:
    """Move load_balancing.loads[].phases of water_heater entries to water_heaters[].phases.

    The heater's wiring is a property of the device. The phases are copied only
    when the matching heater (id == device_id) has none yet; the load's key is
    then removed. Without a matching heater the load keeps its phases (warning).
    Idempotent. Other device types are never touched.

    Returns:
        Tuple of (modified_config, changed_flag)
    """
    changed = False

    lb_raw: Any = config.get("load_balancing")
    heaters_raw: Any = config.get("water_heaters")
    if not isinstance(lb_raw, dict):
        return config, changed
    loads_raw: Any = cast("dict[str, Any]", lb_raw).get("loads")
    if not isinstance(loads_raw, list):
        return config, changed

    heaters: dict[str, dict[str, Any]] = {}
    if isinstance(heaters_raw, list):
        for h in cast("list[Any]", heaters_raw):
            if isinstance(h, dict):
                heater = cast("dict[str, Any]", h)
                heaters[str(heater.get("id", ""))] = heater

    for item in cast("list[Any]", loads_raw):
        if not isinstance(item, dict):
            continue
        load = cast("dict[str, Any]", item)
        if str(load.get("device_type", "")).lower() != "water_heater" or "phases" not in load:
            continue
        device_id = str(load.get("device_id", ""))
        heater = heaters.get(device_id)
        if heater is None:
            logger.warning(
                "load_balancing.loads[] water heater '%s' has phases but no matching "
                "water_heaters[] entry - keeping them; set phases on the water heater",
                device_id,
            )
            continue
        if "phases" not in heater:
            heater["phases"] = load["phases"]
            logger.info(
                "🔄 Moved load_balancing.loads[] phases of '%s' to water_heaters[].phases",
                device_id,
            )
        elif list(heater["phases"]) != list(load["phases"] or []):
            logger.warning(
                "Water heater '%s' already has phases %s - dropping the differing "
                "load_balancing.loads[] phases %s",
                device_id,
                list(heater["phases"]),
                list(load["phases"] or []),
            )
        del load["phases"]
        changed = True

    return config, changed


def _validate_config_structure(config: dict[str, Any], strict: bool = True) -> bool:
    """
    Validates that the config has minimum expected structure.
    Prevents merging empty/corrupted configs with defaults.

    Args:
        config: The configuration dict to validate
        strict: If True, requires full production config structure.
                If False, only validates basic structure (for tests/minimal configs).

    Returns True if config passes validation, False otherwise.
    """
    # Lenient mode: just ensure config is a non-empty dict with some keys
    if not strict:
        if len(config) == 0:
            logger.error("Config is empty")
            return False
        logger.debug("Config structure validation passed (lenient mode)")
        return True

    # Strict mode: full production validation
    system = config.get("system")
    if not isinstance(system, dict):
        logger.error("Config missing 'system' section")
        return False

    # Check for critical keys that indicate a valid user config
    # If these are missing, the config is likely empty/corrupted
    critical_keys = ["system_id", "inverter_profile", "has_solar", "has_battery"]
    missing_keys = [key for key in critical_keys if key not in system]

    if missing_keys:
        logger.error(f"Config missing critical keys in system section: {missing_keys}")
        return False

    # Additional check: verify location section exists (strong indicator of user config)
    location_raw: Any = system.get("location")  # type: ignore[reportUnknownMemberType]
    location: dict[str, Any] = (
        cast("dict[str, Any]", location_raw) if isinstance(location_raw, dict) else {}
    )
    if not location:
        logger.error("Config missing 'system.location' section")
        return False

    if "latitude" not in location or "longitude" not in location:
        logger.error("Config missing location coordinates")
        return False

    logger.debug("Config structure validation passed (strict mode)")
    return True


def validate_config_for_write(config: dict[str, Any], strict: bool = True) -> bool:
    """Enhanced validation before writing config to disk.

    Ensures no deprecated keys survive and structure is intact.

    Args:
        config: The configuration dict to validate
        strict: If True, requires full production config structure.
                If False, only validates basic structure (for tests/minimal configs).

    Returns:
        True if config is safe to write, False otherwise.
    """
    # Lenient mode: check for deprecated keys at all levels, allow minimal configs
    if not strict:
        # Check root-level deprecated keys
        for key in DEPRECATED_KEYS:
            if key in config:
                logger.error(f"Validation failed: Deprecated key '{key}' still present")
                return False

        # Check nested deprecated keys
        for path, keys in DEPRECATED_NESTED_KEYS.items():
            parts = path.split(".")
            obj: Any = config
            # Navigate to nested object
            for part in parts:
                if isinstance(obj, dict) and part in obj:
                    obj = cast("Any", obj)[part]
                else:
                    break
            else:
                # Object exists, check deprecated keys
                if isinstance(obj, dict):
                    for key in keys:
                        if key in obj:
                            logger.error(
                                f"Validation failed: Deprecated nested key '{path}.{key}' still present"
                            )
                            return False
        return True

    # Strict mode: full production validation
    # 1. Critical Sections
    required_sections = ["system", "battery", "executor", "input_sensors"]
    for section in required_sections:
        if section not in config:
            logger.error(f"Validation failed: Missing required section '{section}'")
            return False

    # 2. Deprecated Keys (MUST be gone)
    for key in DEPRECATED_KEYS:
        if key in config:
            logger.error(f"Validation failed: Deprecated key '{key}' still present")
            return False

    # 3. Version Position
    # config_version should be near the top
    keys = list(config.keys())
    if "config_version" in keys:
        idx = keys.index("config_version")
        if idx > 10:
            logger.error(f"Validation failed: 'config_version' at index {idx} (too deep)")
            return False

    return True


def _to_plain_data(value: Any) -> Any:
    """Recursively rebuild mappings as dict and sequences as list.

    Drops the comment tokens carried by ruamel round-trip containers. Scalars are
    returned unchanged so quoted-string scalar types keep their quote style.
    """
    if isinstance(value, dict):
        return {key: _to_plain_data(item) for key, item in cast("dict[Any, Any]", value).items()}
    if isinstance(value, list):
        return [_to_plain_data(item) for item in cast("list[Any]", value)]
    return value


def template_aware_merge(default_cfg: dict[str, Any], user_cfg: dict[str, Any]) -> None:
    """
    Uses default_cfg as the BASE (template).
    Overwrites values from user_cfg.
    Appends extra keys from user_cfg (recursively).
    Modifies default_cfg IN PLACE; user_cfg is not modified.

    Only values are taken from user_cfg. All comments come from the template, so
    repeated merges are size-stable and comment blocks already duplicated in a user
    file collapse to a single copy.

    Fixed array handling - merge arrays by unique ID instead of overwriting.
    """
    user_cfg = _to_plain_data(user_cfg)

    ARRAY_UNIQUE_KEYS = {
        "solar_arrays": "name",
        "water_heaters": "id",
        "ev_chargers": "id",
    }

    def merge_arrays(
        target_arr: list[dict[str, Any]], source_arr: list[dict[str, Any]], unique_key: str
    ) -> None:
        """Merge source array into target array by matching unique key.

        Strategy: Use user entries as base, merge in default fields for matched entries.
        - If user has entries: use user entries, but fill missing fields from defaults
        - If user has an explicit empty list: replace defaults with an empty list
          (an absent key never reaches here, so the template default is kept)
        """
        if not source_arr:
            # Explicit empty list is deliberate (e.g. last row removed): drop defaults
            target_arr.clear()
            return

        if not target_arr:
            # No defaults, use user's entries directly
            target_arr[:] = source_arr
            return

        # Build index of target items by unique_key (for default field lookup)
        target_by_key: dict[str, dict[str, Any]] = {}
        for target_item in target_arr:
            key_val_raw: Any = target_item.get(unique_key)
            key_val: str | None = str(key_val_raw) if key_val_raw is not None else None
            if key_val is not None:
                target_by_key[key_val] = target_item

        # Merge: source entries override, but preserve default fields from target
        result: list[dict[str, Any]] = []
        for source_item in source_arr:
            if not source_item:
                result.append(source_item)
                continue

            key_val_raw: Any = source_item.get(unique_key)
            key_str: str | None = str(key_val_raw) if key_val_raw is not None else None

            if key_str and key_str in target_by_key:
                # Merge: start with target's defaults, overlay source values
                merged: dict[str, Any] = dict(target_by_key[key_str])  # copy defaults
                merged.update(source_item)  # source overrides
                result.append(merged)
            else:
                # New entry from user, add as-is (no defaults to merge with)
                result.append(source_item)

        # DON'T add unmatched default entries - user entries replace entirely
        # (legacy migrations already created proper entries from old format)

        target_arr[:] = result

    def recursive_merge(target: dict[str, Any], source: dict[str, Any]) -> None:
        for key, value in source.items():
            if key in target:
                target_val: Any = target[key]
                if isinstance(target_val, dict) and isinstance(value, dict):
                    recursive_merge(
                        cast("dict[str, Any]", target_val), cast("dict[str, Any]", value)
                    )
                elif isinstance(target_val, list) and isinstance(value, list):
                    unique_key = ARRAY_UNIQUE_KEYS.get(key)
                    if unique_key:
                        # Type safety: ensure lists contain dicts
                        target_list: list[dict[str, Any]] = [
                            cast("dict[str, Any]", item)
                            for item in cast("list[Any]", target_val)
                            if isinstance(item, dict)
                        ]
                        source_list: list[dict[str, Any]] = [
                            cast("dict[str, Any]", item)
                            for item in cast("list[Any]", value)
                            if isinstance(item, dict)
                        ]
                        merge_arrays(target_list, source_list, unique_key)
                        target[key] = target_list
                    else:
                        target[key] = value
                else:
                    target[key] = value
            else:
                target[key] = value

    recursive_merge(default_cfg, user_cfg)


def _extract_critical_values(config: dict[str, Any]) -> dict[str, Any]:
    """Extract critical user values that should never be lost."""
    system: dict[str, Any] = config.get("system", {})
    inverter_profile = system.get("inverter_profile")

    # Also check root level for misplaced inverter_profile
    if inverter_profile is None and "inverter_profile" in config:
        inverter_profile = config.get("inverter_profile")
        if inverter_profile:
            logger.warning(
                "Found 'inverter_profile' at root level instead of 'system.inverter_profile'. "
                "This may indicate a migration issue."
            )

    return {
        "inverter_profile": inverter_profile,
        "has_ev_charger": system.get("has_ev_charger"),
        "has_water_heater": system.get("has_water_heater"),
        "latitude": system.get("location", {}).get("latitude"),
        "longitude": system.get("location", {}).get("longitude"),
        "solar_arrays_count": len(system.get("solar_arrays", [])),
        "min_soc": config.get("battery", {}).get("min_soc_percent"),
    }


def _validate_critical_values_preserved(before: dict[str, Any], after: dict[str, Any]) -> bool:
    """
    Verify that critical user values were preserved during merge.
    Returns True if all values are preserved, False otherwise.
    """
    critical_keys = [
        "inverter_profile",
        "has_ev_charger",
        "has_water_heater",
        "latitude",
        "longitude",
        "solar_arrays_count",
        "min_soc",
    ]

    issues: list[str] = []
    for key in critical_keys:
        before_val = before.get(key)
        after_val = after.get(key)

        # Skip if value was None before (not set)
        if before_val is None:
            continue

        # Check if value changed to a default
        if after_val != before_val:
            # Special case: allow solar_arrays_count to increase (adding default arrays)
            if key == "solar_arrays_count" and (after_val or 0) > (before_val or 0):
                continue
            issues.append(f"{key}: {before_val} -> {after_val}")

    if issues:
        logger.error(f"CRITICAL VALUES LOST DURING MIGRATION: {', '.join(issues)}")
        return False

    return True


async def migrate_config(
    config_path: str = "config.yaml",
    default_path: str = "config.default.yaml",
    strict_validation: bool = True,
) -> MigrationResult:
    """
    Run config migration at startup.
    Uses ruamel.yaml to preserve comments and structure.

    Args:
        config_path: Path to the user config file
        default_path: Path to the default config template
        strict_validation: If True, requires full production config structure.
                          If False, allows minimal configs (for tests).

    Returns:
        MigrationResult describing what actually happened.
    """
    return await asyncio.to_thread(
        _migrate_config_locked, config_path, default_path, strict_validation
    )


def _finish_without_template(
    path: Path,
    user_config: dict[str, Any],
    yaml: Any,
    strict_validation: bool,
    pre_merge_changes: bool,
) -> MigrationResult:
    """Outcome when the default template is unusable: write pending changes, else skip."""
    if not pre_merge_changes:
        return MigrationResult.SKIPPED
    if _write_config(path, user_config, yaml, strict_validation=strict_validation):
        return MigrationResult.MIGRATED
    return MigrationResult.FAILED


def _migrate_config_locked(
    config_path: str, default_path: str, strict_validation: bool
) -> MigrationResult:
    with CONFIG_WRITE_LOCK:
        return _migrate_config(config_path, default_path, strict_validation)


def _migrate_config(
    config_path: str, default_path: str, strict_validation: bool
) -> MigrationResult:
    path = Path(config_path)
    if not path.exists():
        logger.debug(f"Config file {config_path} not found, skipping migration")
        return MigrationResult.SKIPPED

    if YAML is None:
        logger.warning(
            "ruamel.yaml not installed, skipping auto-migration. Please update config manually."
        )
        return MigrationResult.SKIPPED

    # 1. Load User Config
    try:
        yaml = YAML()
        yaml.preserve_quotes = True
        yaml.indent(mapping=2, sequence=4, offset=2)
        yaml.width = 4096

        with path.open("r", encoding="utf-8") as f:
            user_config_raw = yaml.load(f)  # type: ignore[reportUnknownMemberType]

        if user_config_raw is None or not isinstance(user_config_raw, dict):
            logger.error(f"Config {config_path} is invalid or empty.")
            return MigrationResult.FAILED
        user_config: dict[str, Any] = cast("dict[str, Any]", user_config_raw)

        # SAFETY CHECK: Verify config has minimum expected structure
        # This prevents merging an empty/corrupted config with defaults
        if not _validate_config_structure(user_config, strict=strict_validation):
            logger.error(
                f"Config {config_path} failed structure validation. Aborting migration to prevent data loss."
            )
            return MigrationResult.FAILED

    except Exception as e:
        logger.error(f"Failed to read user config: {e}")
        return MigrationResult.FAILED

    # 2. Migrate fields that read deprecated keys BEFORE removing them
    # 2.1 Migrate global EV charger fields into per-device ev_chargers[] entries
    user_config, ev_migration_changes = _migrate_ev_charger_fields(user_config)
    pre_merge_changes = ev_migration_changes
    user_config, synthetic_changes = _migrate_synthetic_load(user_config)
    pre_merge_changes = pre_merge_changes or synthetic_changes

    # 2.1a Strip deprecated EV goal fields from ev_chargers[] entries
    user_config, ev_goal_field_changes = _remove_ev_goal_fields(user_config)
    if ev_goal_field_changes:
        pre_merge_changes = True

    # 2.1a1 Move the nominal grid voltage to system.grid (before the EV power
    # migration, which logs derived kW using it)
    user_config, voltage_changes = _migrate_nominal_voltage(user_config)
    if voltage_changes:
        pre_merge_changes = True

    # 2.1a1b Replace load_balancing.resume_margin_percent with target_margin_percent
    user_config, margin_changes = _migrate_target_margin(user_config)
    if margin_changes:
        pre_merge_changes = True

    # 2.1a1a Replace vacation_mode.end_date with local start/end datetimes
    user_config, vacation_changes = _migrate_vacation_window(user_config)
    if vacation_changes:
        pre_merge_changes = True

    # 2.1a1b0 Drop the unused load_safety_margin_percent keys
    user_config, dead_margin_changes = _remove_dead_load_safety_margin(user_config)
    if dead_margin_changes:
        pre_merge_changes = True

    # 2.1a1b1 Lower the old energy tax default (0.439) to 0.36
    user_config, energy_tax_changes = _migrate_energy_tax(user_config)
    if energy_tax_changes:
        pre_merge_changes = True

    # 2.1a1b2 Raise the old PV residual bound default (0.25) to 1.0
    user_config, pv_bound_changes = _migrate_pv_residual_bound(user_config)
    if pv_bound_changes:
        pre_merge_changes = True

    # 2.1a1c Move per-charger plug_in_reminder_minutes to the global notification setting
    user_config, reminder_changes = _migrate_plug_in_reminder_to_global(user_config)
    if reminder_changes:
        pre_merge_changes = True

    # 2.1a2 Migrate EV charger power keys to the derived power model
    user_config, ev_power_changes = _migrate_ev_charger_power(user_config)
    if ev_power_changes:
        pre_merge_changes = True
    _warn_ev_chargers_missing_phases(user_config)

    # 2.1b Migrate inverter config keys (must run before remove_deprecated_keys)
    user_config, inverter_migration_changes = _migrate_inverter_keys(user_config)
    if inverter_migration_changes:
        pre_merge_changes = True

    # 2.1c Add inverter.topology default for configs that have max_ac_power_kw but no topology
    user_config, topology_migration_changes = _migrate_inverter_topology(user_config)
    if topology_migration_changes:
        pre_merge_changes = True

    # 2.1d Migrate load-balancing priorities to give_way_order (must run before
    # remove_deprecated_keys, which sweeps load_balancing.charger_priority)
    user_config, give_way_changes = _migrate_give_way_order(user_config)
    if give_way_changes:
        pre_merge_changes = True

    # 2.1e Single-fuse settings -> first protection point (before the selection
    # materialisation below, which parses load_balancing, and before the sweep)
    user_config, protection_point_changes = _migrate_protection_points(user_config)
    if protection_point_changes:
        pre_merge_changes = True

    # Preserve legacy automatic participation once, then respect explicit selection.
    lb_raw: Any = user_config.get("load_balancing")
    if (
        isinstance(lb_raw, dict)
        and cast("dict[str, Any]", lb_raw).get("auto_include_devices") is not False
    ):
        from executor.config import effective_load_balancing_selection

        user_config["load_balancing"] = effective_load_balancing_selection(user_config)
        pre_merge_changes = True

    # 2.2 Sweep deprecated keys from user config
    user_config, deprecated_changes = remove_deprecated_keys(user_config)
    if deprecated_changes:
        pre_merge_changes = True

    # 2.5 Migrate water heater fields (must run after remove_deprecated_keys, before template merge)
    user_config, migration_changes = _migrate_water_heater_fields(user_config)
    if migration_changes:
        pre_merge_changes = True

    # 2.7 Migrate export floor from executor.override to export section
    user_config, export_floor_changes = _migrate_export_floor(user_config)
    if export_floor_changes:
        pre_merge_changes = True

    # 2.7b Migrate excess_pv.sink (single sink) to excess_pv.priority[] (must run
    # before remove_deprecated_keys/template merge)
    user_config, excess_pv_priority_changes = _migrate_excess_pv_sink_to_priority(user_config)
    if excess_pv_priority_changes:
        pre_merge_changes = True

    # 2.7c Move water heater load phases onto the device (before template merge)
    user_config, wh_phase_changes = _migrate_water_heater_load_phases(user_config)
    if wh_phase_changes:
        pre_merge_changes = True

    # 2.6 Remove energy_sensor from ev_chargers[] and water_heaters[]
    user_config, energy_sensor_changes = _remove_energy_sensor_fields(user_config)
    if energy_sensor_changes:
        pre_merge_changes = True

    # 2.8 Ensure config_version is at least CURRENT_CONFIG_VERSION.
    # Runs independently of the template merge so the version is always set.
    # Never downgrades a version that is already higher.
    current_version = user_config.get("config_version")
    if not isinstance(current_version, int) or current_version < CURRENT_CONFIG_VERSION:
        user_config["config_version"] = CURRENT_CONFIG_VERSION
        pre_merge_changes = True

    # 3. Load Default Config (The Template)
    def_path_obj = Path(default_path)
    if not def_path_obj.exists():
        logger.warning(f"{default_path} not found. Skipping template merge.")
        return _finish_without_template(
            path, user_config, yaml, strict_validation, pre_merge_changes
        )

    try:
        with def_path_obj.open("r", encoding="utf-8") as f:
            default_config_raw = yaml.load(f)  # type: ignore[reportUnknownMemberType]
        if default_config_raw is None or not isinstance(default_config_raw, dict):
            logger.error(f"Default config {default_path} is invalid or empty.")
            return _finish_without_template(
                path, user_config, yaml, strict_validation, pre_merge_changes
            )
        default_config: dict[str, Any] = cast("dict[str, Any]", default_config_raw)
    except Exception as e:
        logger.error(f"Failed to read default config: {e}")
        return _finish_without_template(
            path, user_config, yaml, strict_validation, pre_merge_changes
        )

    # 4. Perform Template Merge
    # Merge user values into the template structure
    try:
        # Capture user config as serialized string to detect structural changes after merge
        user_str_buf = io.StringIO()
        yaml.dump(user_config, user_str_buf)  # type: ignore[reportUnknownMemberType]
        user_str_before = user_str_buf.getvalue()

        final_config: dict[str, Any] = default_config

        # CAPTURE CRITICAL VALUES BEFORE MERGE
        critical_before = _extract_critical_values(user_config)
        logger.debug(f"Critical values before merge: {critical_before}")

        template_aware_merge(final_config, user_config)

        # Final cleanup - remove any deprecated keys that survived the merge
        final_config, cleanup_changed = remove_deprecated_keys(final_config)
        if cleanup_changed:
            logger.info("✅ Final deprecated keys cleanup successful")

        # VALIDATE CRITICAL VALUES AFTER MERGE
        critical_after = _extract_critical_values(final_config)
        logger.debug(f"Critical values after merge: {critical_after}")

        if not _validate_critical_values_preserved(critical_before, critical_after):
            logger.error("CRITICAL CONFIG VALUES WOULD BE LOST! Aborting migration.")
            logger.error("This usually means the user config failed to load properly.")
            logger.error(f"Please check {config_path} for corruption or file locks.")
            return MigrationResult.FAILED

        # 5. Save if anything changed (deprecated keys removed, or structure differs from template)
        final_str_buf = io.StringIO()
        yaml.dump(final_config, final_str_buf)  # type: ignore[reportUnknownMemberType]
        structure_changed = final_str_buf.getvalue() != user_str_before

        if pre_merge_changes or cleanup_changed or structure_changed:
            if _write_config(path, final_config, yaml, strict_validation=strict_validation):
                return MigrationResult.MIGRATED
            return MigrationResult.FAILED
        return MigrationResult.UNCHANGED

    except Exception as e:
        logger.error(f"Template merge failed: {e}", exc_info=True)
        return MigrationResult.FAILED


def create_timestamped_backup(path: Path, max_backups: int = 30) -> Path | None:
    """Create a timestamped backup of the file, pruning old ones. Returns backup path or None."""
    if not path.exists():
        return None

    try:
        backup_dir = _get_persistent_backup_dir(path)
        backup_dir.mkdir(parents=True, exist_ok=True)

        timestamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
        backup_path = backup_dir / f"{path.name}_{timestamp}.bak"

        shutil.copy2(path, backup_path)
        logger.info(f"💾 Created timestamped backup: {backup_path.name}")

        # Retention logic
        backups = sorted(
            backup_dir.glob(f"{path.name}_*.bak"),
            key=lambda p: p.stat().st_mtime,
            reverse=True,
        )

        if len(backups) > max_backups:
            for old_backup in backups[max_backups:]:
                old_backup.unlink()
                logger.info(f"🧹 Cleaned up old backup: {old_backup.name}")

        return backup_path
    except Exception as e:
        logger.error(f"Failed to create backup: {e}")
        return None


def write_config(
    path: Path, config: Any, yaml_instance: Any, strict_validation: bool = True
) -> bool:
    """Public wrapper for the shared config writer."""
    with CONFIG_WRITE_LOCK:
        return _write_config(path, config, yaml_instance, strict_validation=strict_validation)


def update_config(
    path: Path,
    mutator: Callable[[dict[str, Any]], dict[str, Any] | None],
    strict_validation: bool = True,
) -> bool:
    """Serialize a complete read-modify-write, preserving YAML comments.

    The process-wide lock assumes deployment with a single uvicorn worker.
    Async callers must run this helper in asyncio.to_thread.
    A mutator may return a replacement mapping or mutate the loaded mapping.
    """
    with CONFIG_WRITE_LOCK:
        if YAML is None:
            raise RuntimeError("ruamel.yaml is required to save configuration")
        yaml = YAML()
        yaml.preserve_quotes = True
        yaml.indent(mapping=2, sequence=4, offset=2)
        yaml.width = 4096
        with path.open(encoding="utf-8") as handle:
            loaded: Any = yaml.load(handle)  # type: ignore[reportUnknownMemberType]
        if not isinstance(loaded, dict):
            raise ValueError("Config must contain a YAML mapping")
        data = cast("dict[str, Any]", loaded)
        replacement = mutator(data)
        return _write_config(
            path,
            data if replacement is None else replacement,
            yaml,
            strict_validation=strict_validation,
        )


def _fsync_directory(path: Path) -> None:
    try:
        fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    except OSError as exc:
        logger.debug("Directory fsync unsupported for %s: %s", path, exc)


def _write_config(
    path: Path, config: Any, yaml_instance: Any, strict_validation: bool = True
) -> bool:
    """Validate and atomically write config to disk with timestamped backup.

    Returns True if the write succeeded, False if aborted or failed.
    """
    path = path.resolve()
    if os.environ.get("SUPERVISOR_TOKEN") and not path.is_relative_to(PERSISTENT_CONFIG_ROOT):
        logger.error(
            "Refusing config save: %s is not on persistent storage under %s",
            path,
            PERSISTENT_CONFIG_ROOT,
        )
        return False
    if not validate_config_for_write(config, strict=strict_validation):
        logger.error(f"Aborting write to {path} - validation failed.")
        return False

    temp_path = path.with_name(path.name + ".tmp")
    legacy_backup_path = path.with_name(path.name + ".bak")
    log_prefix = "[CONTAINER]" if Path("/.dockerenv").exists() else "[HOST]"
    success = False
    target_modified = False
    backup_created = False

    try:
        if path.exists():
            if create_timestamped_backup(path) is None:
                raise OSError("Unable to create config backup")
            # Existing shared backups may allow content writes without metadata
            # changes. New backups retain the source's restrictive permissions.
            if legacy_backup_path.exists():
                shutil.copyfile(path, legacy_backup_path)
            else:
                shutil.copy2(path, legacy_backup_path)
            backup_created = True

        logger.info(f"{log_prefix} Writing updated config to {temp_path}")
        with temp_path.open("w", encoding="utf-8") as f:
            yaml_instance.dump(config, f)
            f.flush()
            os.fsync(f.fileno())

        # Atomic Replace
        try:
            temp_path.replace(path)
            target_modified = True
            logger.info(f"✅ {log_prefix} Successfully updated {path} (Atomic)")

            # Post-write validation - verify written file is valid
            success = _verify_written_config(
                path, yaml_instance, strict_validation=strict_validation
            )

        except OSError as e:
            # Fallback for bind mounts (EBUSY/EXDEV/ETXTBSY).
            # The temp file already shares the target directory. Repeating the
            # same rename cannot overcome a single-file bind mount.
            if e.errno in (errno.EBUSY, errno.EXDEV, errno.ETXTBSY):
                logger.warning(
                    "%s Atomic replace unavailable; using guarded direct copy", log_prefix
                )
                target_modified = True
                shutil.copyfile(temp_path, path)
                with path.open("rb") as handle:
                    os.fsync(handle.fileno())
                success = _verify_written_config(
                    path, yaml_instance, strict_validation=strict_validation
                )
            else:
                raise

        _fsync_directory(path.parent)
        if not success:
            raise OSError("Post-write config verification failed")

    except Exception as e:
        logger.error(f"Write failed: {e}")
        if target_modified and backup_created:
            try:
                logger.warning(f"Restoring {path} from legacy backup...")
                shutil.copyfile(legacy_backup_path, path)
                with path.open("rb") as handle:
                    os.fsync(handle.fileno())
                _fsync_directory(path.parent)
            except OSError:
                logger.exception("Unable to restore config from %s", legacy_backup_path)
    finally:
        with contextlib.suppress(Exception):
            if temp_path.exists():
                temp_path.unlink()

    return success


def _verify_written_config(path: Path, yaml_instance: Any, strict_validation: bool = True) -> bool:
    """Read back the written config and verify it is valid. Returns True if valid."""
    try:
        with path.open("r", encoding="utf-8") as f:
            loaded = yaml_instance.load(f)

        if loaded is None or not isinstance(loaded, dict):
            logger.error("Post-write validation failed: config is empty or not a dict")
            return False
        loaded_dict: dict[str, Any] = cast("dict[str, Any]", loaded)

        if not strict_validation:
            return bool(loaded_dict) and validate_config_for_write(loaded_dict, strict=False)

        # Check for basic expected structure
        if "system" not in loaded_dict:
            logger.error("Post-write validation failed: missing 'system' section")
            return False

        # Check inverter_profile is in correct location
        system: dict[str, Any] = loaded_dict.get("system", {})
        if "inverter_profile" not in system:
            if "inverter_profile" in loaded:
                logger.warning(
                    "Post-write: 'inverter_profile' found at root level, "
                    "should be under 'system'. This may cause issues."
                )
            else:
                logger.warning("Post-write: 'inverter_profile' not found in config")

        logger.debug("✅ Post-write config validation passed")
        return True

    except Exception as e:
        logger.error(f"Post-write validation failed: {e}")
        return False


if __name__ == "__main__":
    import asyncio

    # Setup basic logging for standalone run
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    asyncio.run(migrate_config())
