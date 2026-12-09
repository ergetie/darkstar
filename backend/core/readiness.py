"""Readiness diagnostics and fresh planning without schedule or hardware publication."""

import asyncio
import copy
import math
from datetime import UTC, datetime
from typing import Any, cast

from backend.core.entity_matcher import value_at_path
from backend.core.entity_roles import POWER_UNITS
from backend.core.ha_client import get_ha_entity_state
from backend.core.ha_registry import discover_entities
from backend.core.ha_timestamps import reading_timestamp
from backend.core.power_sensors import compute_unit_needed
from backend.core.secrets import load_home_assistant_config, load_yaml
from backend.health import HealthChecker
from planner.preflight import check_battery_config

PLAN_TIMEOUT_SECONDS = 60
DEFAULT_SENSOR_STALE_AFTER_S = 30
UNIT_CHOICE_HINT = "Choose W or kW for this sensor."


async def run_isolated_plan(config: dict[str, Any]) -> int:
    """Calculate a new result independently of the live planner service."""
    from backend.core.forecasts import get_all_input_data
    from planner.pipeline import generate_schedule

    inputs = await get_all_input_data()
    result = await generate_schedule(
        inputs, config=copy.deepcopy(config), save_to_file=False, publish_state=False
    )
    return len(result)


async def check_readiness(config: dict[str, Any]) -> dict[str, Any]:
    from backend.api.routers.config import _validate_config_for_save  # type: ignore[import-private]
    from backend.core.prices import get_nordpool_data
    from executor.actions import _STANDARD_INVERTER_KEYS  # type: ignore[import-private]
    from executor.profiles import get_profile_from_config

    checks: list[dict[str, Any]] = []
    system = config.get("system", {})

    def add(
        check_id: str,
        group: str,
        status: str,
        message: str,
        path: str,
        hint: str = "",
        action: dict[str, str] | None = None,
    ) -> None:
        check: dict[str, Any] = {
            "id": check_id,
            "group": group,
            "status": status,
            "message": message,
            "fix_hint": hint or ("Review this setting." if status in ("fail", "warn") else ""),
            "settings_path": path,
        }
        if action is not None:
            check["action"] = action
        checks.append(check)

    credentials = load_home_assistant_config()
    if not credentials.get("url") or not credentials.get("token"):
        add(
            "ha_connection",
            "connection",
            "fail",
            "HA is not configured.",
            "home_assistant",
            "Set the Home Assistant URL and token.",
        )
    else:
        issues = await HealthChecker().check_ha_connection(credentials)
        add(
            "ha_connection",
            "connection",
            "fail" if issues else "pass",
            issues[0].message if issues else "Home Assistant is reachable.",
            "home_assistant",
            issues[0].guidance if issues else "",
        )
    try:
        discovery = await discover_entities()
        states = {entity["entity_id"]: entity for entity in discovery["entities"]}
    except Exception:
        states = {}
        add("ha_discovery", "connection", "fail", "Cannot read live HA entities.", "home_assistant")

    unit_needed = compute_unit_needed(config, states)
    # Listed sensors with an override are fine (the manual unit check passes); only the
    # unchosen ones need the user's action.
    unchosen = [item for item in unit_needed if item["override"] is None]
    unit_needed_by_path = {item["settings_path"]: item for item in unchosen}
    raw_overrides = config.get("sensor_unit_overrides")
    overrides = cast("dict[str, Any]", raw_overrides) if isinstance(raw_overrides, dict) else {}
    unit_checked: set[str] = set()

    def manual_unit(path: str, entity_id: str) -> str | None:
        """The user-chosen unit of a sensor Home Assistant gives no unit, else None."""
        manual = overrides.get(entity_id)
        reported = states[entity_id].get("unit_of_measurement") if entity_id in states else None
        if manual in ("W", "kW") and not reported:
            unit_checked.add(path)
            return str(manual)
        return None

    def add_unit_needed(check_id: str, group: str, label: str, path: str) -> None:
        item = unit_needed_by_path[path]
        unit_checked.add(path)
        add(
            check_id,
            group,
            "warn",
            f"{label}: no unit reported by Home Assistant. {UNIT_CHOICE_HINT}",
            path,
            UNIT_CHOICE_HINT,
            {"kind": "set_sensor_unit", "entity_id": item["entity_id"], "path": path},
        )

    dual = system.get("grid_meter_type", "net") == "dual"
    sensor_flags = {
        "load_power": True,
        "battery_soc": system.get("has_battery", True),
        "battery_power": system.get("has_battery", True),
        "pv_power": system.get("has_solar", True),
        "grid_power": not dual,
        "grid_import_power": dual,
        "grid_export_power": dual,
    }
    non_negative_power_roles = {"pv_power", "load_power", "grid_import_power", "grid_export_power"}

    def sensor_hint(role: str) -> str:
        if role == "battery_soc":
            return "Choose a battery state-of-charge sensor reporting between 0 and 100 %."
        non_negative = " non-negative" if role in non_negative_power_roles else ""
        return f"Choose a power sensor with a live numeric{non_negative} value in W or kW."

    for role, enabled in sensor_flags.items():
        path = f"input_sensors.{role}"
        if not enabled:
            add(role, "sensors", "skipped", "Not used by this system.", path)
            continue
        entity = states.get(value_at_path(config, path))
        if entity is None:
            add(
                role,
                "sensors",
                "fail",
                f"{role}: entity missing.",
                path,
                "Choose an existing HA sensor.",
            )
            continue
        try:
            value = float(entity.get("state"))
            if not math.isfinite(value):
                raise ValueError("Non-finite sensor value")
        except (ValueError, TypeError):
            add(
                role,
                "sensors",
                "fail",
                f"{role}: live state is unavailable or non-numeric.",
                path,
                sensor_hint(role),
            )
            continue
        unit = entity.get("unit_of_measurement")
        manual = None
        if role != "battery_soc":
            if path in unit_needed_by_path:
                add_unit_needed(role, "sensors", role, path)
                continue
            manual = manual_unit(path, str(entity["entity_id"]))
            unit = unit or manual
        plausible = (
            unit == "%" and 0 <= value <= 100 if role == "battery_soc" else unit in POWER_UNITS
        )
        if (
            role in ("pv_power", "load_power", "grid_import_power", "grid_export_power")
            and value < 0
        ):
            plausible = False
        add(
            role,
            "sensors",
            "pass" if plausible else "warn",
            f"{role}: {value} {unit or '(no unit)'}{' (set manually)' if manual else ''}.",
            path,
            "" if plausible else sensor_hint(role),
        )

    if system.get("has_battery", True):
        try:
            check_battery_config(config)
            add("battery_limits", "battery", "pass", "Battery limits are valid.", "battery")
        except (ValueError, TypeError, ArithmeticError) as exc:
            add("battery_limits", "battery", "fail", str(exc), "battery")
        except Exception as exc:
            field = getattr(exc, "details", {}).get("field")
            add(
                "battery_limits",
                "battery",
                "fail",
                f"{exc} ({field})" if field else str(exc),
                "battery",
                "Set capacity, positive max charge/discharge for the active control unit "
                "(Amps or Watts) and min SoC below max SoC.",
            )
        try:
            profile = get_profile_from_config(config)
            for key, definition in profile.get_required_entities().items():
                path = (
                    f"executor.inverter.{key}"
                    if key in _STANDARD_INVERTER_KEYS
                    else f"executor.inverter.custom_entities.{key}"
                )
                custom = (
                    config.get("executor", {})
                    .get("inverter", {})
                    .get("custom_entities", {})
                    .get(key)
                )
                eid = custom or value_at_path(config, path) or definition.default_entity
                add(
                    f"profile_{key}",
                    "profile",
                    "pass" if eid in states else "fail",
                    f"{key}: " + ("entity exists." if eid in states else "entity missing."),
                    path,
                )
        except Exception as exc:
            add("profile", "profile", "fail", str(exc), "system.inverter_profile")
    else:
        add("battery_limits", "battery", "skipped", "Battery disabled.", "battery")
        add("profile", "profile", "skipped", "Battery disabled.", "system.inverter_profile")

    solar = system.get("has_solar", True)
    if solar:
        arrays: list[dict[str, Any]] = system.get("solar_arrays", []) or []
        try:
            kwps = [float(a.get("kwp", 0)) for a in arrays]
        except (ValueError, TypeError):
            pv_status, pv_message = "fail", "Set a numeric kWp for each PV array."
        else:
            positive = [k for k in kwps if math.isfinite(k) and k > 0]
            if not kwps:
                # No arrays is a valid zero-PV configuration.
                pv_status, pv_message = "pass", "No PV arrays configured; PV forecast is zero."
            elif len(positive) == len(kwps):
                pv_status, pv_message = "pass", "PV arrays have positive kWp."
            elif positive:
                pv_status = "warn"
                pv_message = "Some PV arrays have no positive kWp and are ignored."
            else:
                pv_status = "warn"
                pv_message = "No PV array has positive kWp; PV forecast is zero."
        add(
            "pv_arrays",
            "solar",
            pv_status,
            pv_message,
            "system.solar_arrays",
        )
        location = system.get("location", {})
        default_location = load_yaml("config.default.yaml").get("system", {}).get("location", {})
        try:
            lat, lon = float(location["latitude"]), float(location["longitude"])
            valid_location = (
                math.isfinite(lat)
                and math.isfinite(lon)
                and -90 <= lat <= 90
                and -180 <= lon <= 180
                and (lat, lon)
                != (
                    float(default_location.get("latitude", 0)),
                    float(default_location.get("longitude", 0)),
                )
            )
        except (KeyError, ValueError, TypeError):
            valid_location = False
        add(
            "location",
            "solar",
            "pass" if valid_location else "fail",
            "Location configured."
            if valid_location
            else "Location is missing, invalid or still the shipped placeholder.",
            "system.location",
        )
    else:
        for name in ("pv_arrays", "location"):
            add(
                name,
                "solar",
                "skipped",
                "Solar disabled.",
                f"system.{'solar_arrays' if name == 'pv_arrays' else name}",
            )

    for flag, section, group in (
        ("has_water_heater", "water_heaters", "water_heater"),
        ("has_ev_charger", "ev_chargers", "ev"),
    ):
        if not system.get(flag, group == "water_heater"):
            add(group, group, "skipped", "Feature disabled.", section)
            continue
        scoped = copy.deepcopy(config)
        scoped["system"] = {
            **system,
            "has_battery": False,
            "has_solar": False,
            "has_water_heater": flag == "has_water_heater",
            "has_ev_charger": flag == "has_ev_charger",
        }
        issues = _validate_config_for_save(scoped)
        # Save validation includes unrelated pricing/grid rules; retain this feature's issues.
        words = (
            ("water heater", "water_heater", "water heating")
            if group == "water_heater"
            else ("ev ", "ev_", "charger")
        )
        relevant = [i for i in issues if any(word in i["message"].lower() for word in words)]
        entries = [(i, e) for i, e in enumerate(config.get(section, [])) if e.get("enabled", True)]
        failures = [i["message"] for i in relevant if i.get("severity") == "error"]
        if not entries:
            failures.append("Configure at least one enabled device.")
        add(
            group,
            group,
            "fail" if failures else "pass",
            "; ".join(failures) if failures else "Device configuration is valid.",
            section,
        )
        for index, entry in entries:
            required = (
                ["target_entity"]
                if group == "water_heater"
                else ["switch_entity", "soc_sensor", "plug_sensor"]
                + (["current_entity"] if entry.get("type") == "current" else [])
            )
            fields = set(required) | {"sensor"}
            if group == "ev":
                fields |= {
                    "phase_sensor_l1",
                    "phase_sensor_l2",
                    "phase_sensor_l3",
                    "phase_mode_entity",
                    "ha_ready_by_entity",
                    "ha_target_soc_entity",
                }
            for field in sorted(fields):
                eid = entry.get(field)
                if not eid and field not in required:
                    continue
                path = f"{section}.{index}.{field}"
                if field == "sensor" and eid in states:
                    if path in unit_needed_by_path:
                        add_unit_needed(f"{group}_{index}_{field}", group, field, path)
                        continue
                    manual = manual_unit(path, str(eid))
                    if manual:
                        add(
                            f"{group}_{index}_{field}",
                            group,
                            "pass",
                            f"{field}: entity exists, {manual} (set manually).",
                            path,
                        )
                        continue
                add(
                    f"{group}_{index}_{field}",
                    group,
                    "pass" if eid in states else "fail",
                    f"{field}: " + ("entity exists." if eid in states else "entity missing."),
                    path,
                )
    await _check_protection_points(
        config, states, overrides, unit_needed_by_path, unit_checked, add, add_unit_needed
    )
    # Power sensors without a dedicated check above (for example load power sensors).
    for item in unchosen:
        if item["settings_path"] not in unit_checked:
            add_unit_needed(
                f"unit_{item['settings_path']}",
                "sensors",
                item["settings_path"].rsplit(".", 1)[-1],
                item["settings_path"],
            )
    try:
        prices = await get_nordpool_data()
        add(
            "prices",
            "pricing",
            "pass" if prices else "fail",
            f"{len(prices)} Nordpool slots available.",
            "pricing.price_area",
        )
    except Exception:
        add("prices", "pricing", "fail", "Nordpool prices unavailable.", "pricing.price_area")
    try:
        slots = await asyncio.wait_for(run_isolated_plan(config), timeout=PLAN_TIMEOUT_SECONDS)
        add(
            "plan",
            "planner",
            "pass" if slots > 0 else "fail",
            f"Fresh test plan produced {slots} slots.",
            "automation",
        )
    except TimeoutError:
        add(
            "plan",
            "planner",
            "warn",
            "Test planning timed out.",
            "automation",
            "Retry readiness once input services respond.",
        )
    except Exception as exc:
        add("plan", "planner", "fail", f"Test planning failed: {exc}", "automation")
    return {
        "ready": not any(c["status"] == "fail" for c in checks),
        "checks": checks,
        "unit_needed": unit_needed,
    }


async def _check_protection_points(
    config: dict[str, Any],
    states: dict[str, dict[str, Any]],
    overrides: dict[str, Any],
    unit_needed_by_path: dict[str, dict[str, Any]],
    unit_checked: set[str],
    add: Any,
    add_unit_needed: Any,
) -> None:
    """One check per phase sensor of every protection point, named by point.

    The balancer needs L1 to L3 of each point: the entity must exist with a numeric state,
    report a unit it can read (A, W or kW, or one chosen in the unit overrides) and have
    reported within ``load_balancing.sensor_stale_after_s``.
    """
    from backend.core.power_sensors import ENTITY_ID_PATTERN
    from executor.load_balancer import classify_phase_sensor_unit

    balancing_raw = config.get("load_balancing")
    balancing = cast("dict[str, Any]", balancing_raw) if isinstance(balancing_raw, dict) else {}
    base = "load_balancing.protection_points"
    if not balancing.get("enabled"):
        add(
            "load_balancing",
            "load_balancing",
            "skipped",
            "Load balancing is off.",
            "load_balancing",
        )
        return
    points_raw = balancing.get("protection_points")
    points = cast("list[Any]", points_raw) if isinstance(points_raw, list) else []
    if not points:
        add(
            "load_balancing",
            "load_balancing",
            "fail",
            "Load balancing is on but no fuse is configured.",
            base,
            "Add a fuse with L1, L2 and L3 sensors, or turn load balancing off.",
        )
        return
    try:
        stale_after_s = float(balancing.get("sensor_stale_after_s", DEFAULT_SENSOR_STALE_AFTER_S))
    except (TypeError, ValueError):
        stale_after_s = float(DEFAULT_SENSOR_STALE_AFTER_S)
    now = datetime.now(UTC)
    fetched: dict[str, dict[str, Any] | None] = {}

    for index, raw_point in enumerate(points):
        point = cast("dict[str, Any]", raw_point) if isinstance(raw_point, dict) else {}
        name = str(point.get("name") or point.get("id") or f"Fuse {index + 1}")
        sensors_raw = point.get("phase_sensors")
        sensors = cast("dict[str, Any]", sensors_raw) if isinstance(sensors_raw, dict) else {}
        for key in ("l1", "l2", "l3"):
            label = f"{name} {key.upper()}"
            check_id = f"lb_point_{point.get('id') or index}_{key}"
            path = f"{base}.{index}.phase_sensors.{key}"
            hint = f"Choose the {key.upper()} current (A) or power (W/kW) sensor of {name}."
            entity_id = str(sensors.get(key) or "").strip()
            if not entity_id:
                add(check_id, "load_balancing", "fail", f"{label}: no sensor selected.", path, hint)
                continue
            live = states.get(entity_id)
            if live is None or not ENTITY_ID_PATTERN.match(entity_id):
                add(check_id, "load_balancing", "fail", f"{label}: entity missing.", path, hint)
                continue
            try:
                value = float(live.get("state"))  # type: ignore[arg-type]
                if not math.isfinite(value):
                    raise ValueError("Non-finite sensor value")
            except (TypeError, ValueError):
                add(
                    check_id,
                    "load_balancing",
                    "fail",
                    f"{label}: live state is unavailable or non-numeric.",
                    path,
                    hint,
                )
                continue
            if path in unit_needed_by_path:
                add_unit_needed(check_id, "load_balancing", label, path)
                continue
            reported = str(live.get("unit_of_measurement") or "").strip()
            manual = overrides.get(entity_id) if not reported else None
            unit = reported or (str(manual) if manual in ("W", "kW") else "")
            if manual in ("W", "kW"):
                unit_checked.add(path)
            if classify_phase_sensor_unit(unit, str(live.get("device_class") or "")) == (
                "unrecognized"
            ):
                add(
                    check_id,
                    "load_balancing",
                    "fail",
                    f"{label}: unit {unit or '(none)'} is not A, W or kW.",
                    path,
                    "Phase sensors must report current (A) or power (W/kW).",
                )
                continue
            if entity_id not in fetched:
                try:
                    fetched[entity_id] = await get_ha_entity_state(entity_id)
                except Exception:
                    fetched[entity_id] = None
            reported_at = reading_timestamp(fetched[entity_id])
            age_s = (now - reported_at).total_seconds() if reported_at is not None else None
            if age_s is not None and age_s > stale_after_s:
                add(
                    check_id,
                    "load_balancing",
                    "warn",
                    f"{label}: last update {int(age_s)} s ago (limit {stale_after_s:g} s).",
                    path,
                    "The balancer treats a sensor as stale after this time and falls back to "
                    "safe limits. Pick a sensor that updates every few seconds.",
                )
                continue
            add(
                check_id,
                "load_balancing",
                "pass",
                f"{label}: {value:g} {unit or '(no unit)'}"
                f"{' (set manually)' if manual in ('W', 'kW') else ''}.",
                path,
            )
