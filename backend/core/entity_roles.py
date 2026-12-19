"""Declarative role rules shared by discovery suggestions and readiness."""

from typing import Any

POWER_UNITS = ["W", "kW"]
ROLE_RULES: dict[str, dict[str, Any]] = {
    "battery_soc": {
        "domain": ["sensor"],
        "device_class": ["battery"],
        "unit": ["%"],
        "entity_id_regex": r"battery.*(soc|charge)|state_of_charge",
        "name_regex": r"battery|state.of.charge",
    },
}
for _role in (
    "pv_power",
    "load_power",
    "battery_power",
    "grid_power",
    "grid_import_power",
    "grid_export_power",
):
    _prefix = {
        "pv_power": r"pv|solar",
        "load_power": r"load|consumption",
        "battery_power": "battery",
        "grid_import_power": r"grid.*import|import.*power",
        "grid_export_power": r"grid.*export|export.*power",
        "grid_power": "grid",
    }[_role]
    ROLE_RULES[_role] = {
        "domain": ["sensor"],
        "device_class": ["power"],
        "unit": POWER_UNITS,
        "entity_id_regex": _prefix,
        "name_regex": _prefix,
    }
ROLE_RULES.update(
    {
        "water_heater_control": {
            "domain": ["switch", "input_boolean", "number", "input_number"],
            "entity_id_regex": r"water|boiler|heater",
            "name_regex": r"water|boiler|heater",
        },
        "water_heater_power": {
            "domain": ["sensor"],
            "device_class": ["power"],
            "unit": POWER_UNITS,
            "entity_id_regex": r"water|boiler|heater",
            "name_regex": r"water|boiler|heater",
        },
        "vacation_mode": {
            "domain": ["input_boolean", "switch"],
            "entity_id_regex": r"vacation|away|holiday|semester",
            "name_regex": r"vacation|away|holiday|semester",
        },
        "ev_switch": {
            "domain": ["switch", "input_boolean", "select", "input_select"],
            "entity_id_regex": r"ev|charg|wallbox",
            "name_regex": r"ev|charg|wallbox",
        },
        "ev_current": {
            "domain": ["number", "input_number"],
            "device_class": ["current"],
            "unit": ["A"],
            "entity_id_regex": r"current|amp",
            "name_regex": r"current|amp",
        },
        "ev_soc": {
            "domain": ["sensor"],
            "device_class": ["battery"],
            "unit": ["%"],
            "entity_id_regex": r"ev|car|vehicle|soc",
            "name_regex": r"ev|car|vehicle|charge",
        },
        "ev_plug": {
            "domain": ["binary_sensor"],
            "device_class": ["plug", "connectivity"],
            "entity_id_regex": r"plug|connect",
            "name_regex": r"plug|connect",
        },
        "ev_power": {
            "domain": ["sensor"],
            "device_class": ["power"],
            "unit": POWER_UNITS,
            "entity_id_regex": r"ev|charg|wallbox",
            "name_regex": r"ev|charg|wallbox",
        },
    }
)
# Phase current or power sensors of the grid protection point (the wizard's Fuse protection
# step); a current sensor is the better choice, power is converted to amps.
for _phase in (1, 2, 3):
    _phase_regex = rf"grid.*(l{_phase}|phase[_ ]?{_phase})|(l{_phase}|phase[_ ]?{_phase}).*grid"
    ROLE_RULES[f"grid_phase_l{_phase}"] = {
        "domain": ["sensor"],
        "device_class": ["current", "power"],
        "unit": ["A", *POWER_UNITS],
        "entity_id_regex": _phase_regex,
        "name_regex": _phase_regex,
    }
ROLE_PATHS = {
    role: f"input_sensors.{role}"
    for role in ROLE_RULES
    if not role.startswith(("ev_", "water_heater_", "grid_phase_"))
}
ROLE_PATHS.update(
    {
        "water_heater_control": "water_heaters.0.target_entity",
        "water_heater_power": "water_heaters.0.sensor",
        "ev_switch": "ev_chargers.0.switch_entity",
        "ev_current": "ev_chargers.0.current_entity",
        "ev_soc": "ev_chargers.0.soc_sensor",
        "ev_plug": "ev_chargers.0.plug_sensor",
        "ev_power": "ev_chargers.0.sensor",
        **{
            f"grid_phase_l{phase}": f"load_balancing.protection_points.0.phase_sensors.l{phase}"
            for phase in (1, 2, 3)
        },
    }
)
