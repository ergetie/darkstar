import asyncio
import logging
import math
import re
from pathlib import Path
from typing import Any, TypeGuard, cast

from fastapi import APIRouter, Body, HTTPException
from fastapi.responses import FileResponse
from ruamel.yaml import YAML

from backend.api.routers.executor import peek_executor_instance
from backend.config_migration import (
    remove_deprecated_keys,
    template_aware_merge,
    update_config,
    write_config,
)
from backend.core.currency import price_unit
from backend.core.ha_client import get_ha_entity_state, resolve_power_unit
from backend.core.power_sensors import (
    ENTITY_ID_PATTERN,
    POINT_PHASE_POWER,
    referenced_entity_ids,
)
from backend.core.prices import (
    NORDPOOL_CACHE_KEY,
    TRANSFER_FEE_MODE_FLAT,
    TRANSFER_FEE_MODE_TOU,
    parse_rule_fee,
)
from backend.core.secrets import load_home_assistant_config, load_notifications_config, load_yaml
from backend.core.time_windows import parse_window
from backend.core.water_heating import infer_control_type, validate_water_heating_config
from backend.loads.base import EV_CHARGER_LOAD_TYPES, WATER_HEATER_LOAD_TYPES
from backend.services.installation_stats_contract import (
    effective_installation_stats,
    is_valid_telemetry_endpoint,
)
from executor.config import (
    EV_PLUG_IN_REMINDER_MINUTES_RANGE,
    MAX_STEP_INTERVAL_RANGE,
    MIN_ON_OFF_RANGE,
    PENDING_TIMEOUT_RANGE,
    PHASE_KEYS,
    RAMP_UP_WINDOW_RANGE,
    RESUME_CONFIRM_RANGE,
    TARGET_MARGIN_RANGE,
    WRITE_DEADBAND_RANGE,
    LoadBalancingConfig,
    effective_load_balancing_selection,
    point_path,
    validate_fuse_settings,
    validate_protection_points,
)
from executor.load_balancer import classify_phase_sensor_unit
from executor.profiles import get_profile_from_config

logger = logging.getLogger("darkstar.api.config")

router = APIRouter(tags=["config"])


@router.get(
    "/api/config",
    summary="Get System Configuration",
    description="Returns sanitized configuration with secrets redacted.",
)
async def get_config() -> dict[str, Any]:
    """Get sanitized config."""
    try:
        conf: dict[str, Any] = load_yaml("config.yaml") or {}

        # Old configs may be read before startup migration completes. Keep the
        # UI's effective defaults aligned with the shipped configuration.
        conf["installation_stats"] = effective_installation_stats(conf)
        conf["load_balancing"] = effective_load_balancing_selection(conf)
        lb_config = conf["load_balancing"]
        for key in (
            "max_step_interval_s",
            "write_deadband_percent",
            "pending_timeout_s",
        ):
            lb_config.setdefault(key, getattr(LoadBalancingConfig, key))

        # Merge Home Assistant secrets
        ha_secrets = load_home_assistant_config()
        if ha_secrets:
            if "home_assistant" not in conf:
                conf["home_assistant"] = {}
            # Update only keys that exist in secrets (overwriting config.yaml placeholders)
            cast("dict[str, Any]", conf["home_assistant"]).update(ha_secrets)

        # Merge Notification secrets
        notif_secrets = load_notifications_config()
        if notif_secrets:
            if "notifications" not in conf:
                conf["notifications"] = {}
            cast("dict[str, Any]", conf["notifications"]).update(notif_secrets)

        # Sanitize secrets before returning
        if "home_assistant" in conf:
            cast("dict[str, Any]", conf["home_assistant"]).pop("token", None)
        if "notifications" in conf:
            for key in ["api_key", "token", "password", "webhook_url"]:
                cast("dict[str, Any]", conf.get("notifications", {})).pop(key, None)

        return conf
    except Exception as e:
        return {"error": str(e)}


@router.get(
    "/api/config/validate",
    summary="Validate Configuration",
    description="Returns validation warnings without saving. Use to check for incomplete configuration.",
)
async def validate_config() -> dict[str, Any]:
    """Validate current config and return warnings (no save)."""
    try:
        conf: dict[str, Any] = load_yaml("config.yaml") or {}
        phase_sensor_units = await _phase_sensor_units_for_config(conf)
        validation_issues = _validate_config_for_save(conf, phase_sensor_units)
        warnings = [i for i in validation_issues if i["severity"] == "warning"]
        return {"status": "success", "warnings": warnings}
    except Exception as e:
        return {"error": str(e)}


@router.get(
    "/api/config/download",
    summary="Download Configuration",
    description="Returns config.yaml exactly as stored on disk.",
)
async def download_config() -> FileResponse:
    """Download the configuration file as stored on disk."""
    config_path = Path("config.yaml")
    if not config_path.is_file():
        raise HTTPException(status_code=404, detail="Config file not found")

    return FileResponse(path=config_path, filename="config.yaml", media_type="application/x-yaml")


@router.post(
    "/api/config/save",
    summary="Save Configuration",
    description="Updates config.yaml with new values.",
)
async def save_config(
    payload: dict[str, Any] = Body(...),
) -> dict[str, Any]:
    """Save config.yaml."""
    try:
        if "installation_stats" in payload:
            stats_patch = payload["installation_stats"]
            if not isinstance(stats_patch, dict):
                raise HTTPException(
                    400,
                    detail={
                        "message": "Configuration has critical errors",
                        "errors": [
                            {
                                "severity": "error",
                                "message": "installation_stats must be an object",
                                "guidance": "Set installation_stats.enabled and installation_stats.endpoint.",
                            }
                        ],
                    },
                )
            stats_patch = cast("dict[str, Any]", stats_patch)
            if "enabled" in stats_patch and not isinstance(stats_patch["enabled"], bool):
                raise HTTPException(
                    400,
                    detail={
                        "message": "Configuration has critical errors",
                        "errors": [
                            {
                                "severity": "error",
                                "message": "installation_stats.enabled must be a boolean",
                                "guidance": "Use true or false.",
                            }
                        ],
                    },
                )
            if "endpoint" in stats_patch and not is_valid_telemetry_endpoint(
                stats_patch["endpoint"]
            ):
                raise HTTPException(
                    400,
                    detail={
                        "message": "Configuration has critical errors",
                        "errors": [
                            {
                                "severity": "error",
                                "message": "installation_stats.endpoint must be an absolute HTTPS URL without credentials, query, or fragment",
                                "guidance": "Enter an HTTPS URL such as https://telemetry.example/api/ping.",
                            }
                        ],
                    },
                )
        yaml_handler = YAML()
        yaml_handler.preserve_quotes = True
        yaml_handler.width = 4096  # Prevent wrapping of long entity IDs (REV F16)

        # We might want to merge payload into existing to preserve comments?
        # Or just dump. webapp.py usually did a load-update-dump cycle using ruamel.
        # EXCLUSION FILTER: Ensure secrets from secrets.yaml never leak into config.yaml
        # These keys should only live in secrets.yaml
        SECRET_KEYS: dict[str, Any] = {
            "home_assistant": {"token"},
            "notifications": {"api_key", "token", "password", "webhook_url", "discord_webhook_url"},
            "openrouter_api_key": None,
        }

        def filter_secrets(overrides: dict[str, Any], exclusions: dict[str, Any] | None) -> None:
            """Recursively remove keys that are marked as secrets from the payload."""
            if exclusions is None:
                return

            for key in list(overrides.keys()):
                if key in exclusions:
                    excl_val: Any = exclusions[key]
                    if excl_val is None:
                        logger.warning(
                            f"Security: Stripped sensitive block '{key}' from config save."
                        )
                        overrides.pop(key)
                    elif isinstance(overrides[key], dict):
                        if isinstance(excl_val, set):
                            for subkey in list(overrides[key].keys()):
                                if subkey in excl_val:
                                    logger.warning(
                                        f"Security: Stripped sensitive sub-key '{key}.{subkey}' from config save."
                                    )
                                    overrides[key].pop(subkey)
                        elif isinstance(excl_val, dict):
                            filter_secrets(overrides[key], cast("dict[str, Any]", excl_val))

                        if not overrides[key]:
                            overrides.pop(key)

        # Deep merge helper - FIXED to preserve YAML structure and coerce types
        def deep_update(
            source: dict[str, Any],
            overrides: dict[str, Any],
            schema: dict[str, Any] | None = None,
        ) -> dict[str, Any]:
            """Recursively merge overrides into source, preserving structure and types."""
            for key, value in overrides.items():
                # Get expected type from schema if available
                expected_val = schema.get(key) if schema else None

                if isinstance(value, dict) and value:
                    # Ensure parent key exists as dict before merging
                    if key not in source:
                        source[key] = {}
                    elif not isinstance(source[key], dict):
                        logger.warning(f"Config key '{key}' exists but isn't a dict - replacing")
                        source[key] = {}

                    # Recursively merge the nested dict, passing sub-schema
                    sub_schema: dict[str, Any] | None = (
                        cast("dict[str, Any]", expected_val)
                        if isinstance(expected_val, dict)
                        else None
                    )
                    deep_update(
                        cast("dict[str, Any]", source[key]),
                        cast("dict[str, Any]", value),
                        sub_schema,
                    )
                else:
                    # Type Coercion Logic
                    coerced_value: Any
                    if isinstance(value, dict):
                        coerced_value = cast("dict[str, Any]", value)
                    else:
                        coerced_value = value
                    if (
                        expected_val is not None
                        and value is not None
                        and not isinstance(value, dict)
                    ):
                        try:
                            if isinstance(expected_val, bool) and not isinstance(value, bool):
                                if str(value).lower() in ("true", "1", "yes"):
                                    coerced_value = True
                                elif str(value).lower() in ("false", "0", "no"):
                                    coerced_value = False
                            elif isinstance(expected_val, int) and not isinstance(value, int):
                                coerced_value = int(float(value))
                            elif isinstance(expected_val, float) and not isinstance(
                                value, int | float
                            ):
                                coerced_value = float(value)
                        except (ValueError, TypeError):
                            logger.warning(
                                f"Failed to coerce '{key}': {value} -> {type(expected_val)}"
                            )

                    source[key] = coerced_value
            return source

        config_path = Path("config.yaml")
        default_path = Path("config.default.yaml")

        # Fetch live sensor metadata before entering the synchronous write transaction.
        def validation_snapshot() -> dict[str, Any]:
            with config_path.open(encoding="utf-8") as handle:
                current: dict[str, Any] = yaml_handler.load(handle) or {}  # type: ignore[reportUnknownMemberType]
            return deep_update(current, payload)

        snapshot = await asyncio.to_thread(validation_snapshot)
        phase_sensor_units = await _phase_sensor_units_for_config(snapshot)
        previous_pricing: Any = None
        data: dict[str, Any] = {}
        warnings: list[dict[str, Any]] = []

        def mutate(user_data: dict[str, Any]) -> dict[str, Any]:
            nonlocal previous_pricing, data, warnings
            # REV F57: ALWAYS start with fresh template (preserves structure/comments)
            if not default_path.exists():
                raise HTTPException(500, "config.default.yaml not found")

            # Load template as base (has all comments and structure)
            with default_path.open(encoding="utf-8") as df:
                template_config: dict[str, Any] = yaml_handler.load(df) or {}  # type: ignore[no-untyped-call]

            # Snapshot pricing so the processed Nordpool price cache can be
            # invalidated when fees/tariff rules change (prices embed them).
            previous_pricing = _plain(user_data.get("pricing"))

            # Filter secrets before merging
            filter_secrets(payload, SECRET_KEYS)

            # Merge payload into user data first
            # We use template_config as schema for type coercion
            deep_update(user_data, payload, template_config)

            # Then merge user values into fresh template (preserves template structure)
            template_aware_merge(template_config, user_data)

            # Clean deprecated keys
            template_config, cleanup_changed = remove_deprecated_keys(template_config)
            if cleanup_changed:
                logger.info("Backend save: Removed deprecated keys")

            # template_config now has: template structure + comments + user values
            data = template_config

            # REV LCL01: Validate config before saving and collect warnings/errors
            validation_issues = _validate_config_for_save(data, phase_sensor_units)
            errors = [i for i in validation_issues if i["severity"] == "error"]
            warnings = [i for i in validation_issues if i["severity"] == "warning"]

            # Heater pairing errors only block a save that edits water_heaters;
            # a stale hand-edited mismatch must not trap saves from other tabs.
            if "water_heaters" not in payload:
                for issue in errors[:]:
                    if str(issue.get("field", "")).startswith("water_heaters."):
                        issue["severity"] = "warning"
                        errors.remove(issue)
                        warnings.append(issue)

            # If there are critical errors, reject the save
            if errors:
                raise HTTPException(
                    400,
                    detail={
                        "message": "Configuration has critical errors",
                        "errors": errors,
                        "warnings": warnings,
                    },
                )

            stale_overrides = _prune_sensor_unit_overrides(data)
            if stale_overrides:
                logger.info(
                    "Dropped sensor_unit_overrides for unreferenced sensors: %s",
                    ", ".join(stale_overrides),
                )

            return data

        if not await asyncio.to_thread(update_config, config_path, mutate):
            raise HTTPException(
                500,
                detail={
                    "message": "Config save failed; ensure config targets persistent storage and check server logs"
                },
            )

        if _plain(data.get("pricing")) != previous_pricing:
            from backend.core.cache import cache_sync

            cache_sync.invalidate(NORDPOOL_CACHE_KEY)
            logger.info("Nordpool price cache invalidated after pricing change")

        # REV F53: Notify executor to reload config after successful save
        # Never creates an executor here: no instance is reported by the
        # EXECUTOR_NOT_INITIALIZED health issue instead.
        try:
            executor = peek_executor_instance()
            if executor is not None:
                executor.reload_config()
                logger.info("Executor configuration reloaded after config save")
        except Exception as e:
            # Log but don't fail the save if executor reload fails
            logger.warning("Failed to reload executor config after save: %s", e)
        else:
            # reload_config() does not start the loop thread. Start it when the
            # save enabled the executor. Disabling needs no stop: the loop
            # re-reads the config every iteration and idles (no ticks, no writes).
            try:
                thread = getattr(executor, "_thread", None) if executor is not None else None
                if (
                    executor is not None
                    and executor.config.enabled
                    and not (thread and thread.is_alive())
                ):
                    executor.start()
                    logger.info("Executor started after config save (enabled in config)")
            except Exception as e:
                logger.warning("Failed to start executor after config save: %s", e)

        # Re-arm the HA websocket listener against the saved entity IDs.
        # This call lived in the Flask config-save endpoint and was lost with
        # backend/webapp.py in 2c9e0386; without it the listener kept watching
        # whatever entities existed at startup, so any entity added or changed
        # in settings was silently ignored until the next restart.
        try:
            from backend.ha_socket import reload_ha_socket_client_async

            added = await reload_ha_socket_client_async()
            logger.info(
                "HA websocket entities reloaded after config save (%d newly monitored)",
                len(added),
            )
        except Exception as e:
            logger.warning("Failed to reload HA websocket entities after save: %s", e)

        # Refresh LearningEngine singleton so next forecast uses saved values
        try:
            from backend.learning import get_learning_engine

            get_learning_engine().refresh_config()
            logger.info("LearningEngine config refreshed after config save")
        except Exception as e:
            logger.warning("Failed to refresh LearningEngine config after save: %s", e)

        # Clear planner retry suspension so planning resumes after config fix
        try:
            from backend.services.planner_service import planner_service

            planner_service.clear_retry_suspension()
            logger.info("Planner retry suspension cleared after config save")
        except Exception as e:
            logger.warning("Failed to clear planner retry suspension: %s", e)

        try:
            from backend.services.installation_stats_service import installation_stats_service

            installation_stats_service.notify_config_changed()
        except Exception as e:
            logger.warning("Failed to notify installation statistics service: %s", e)

        # Return success with any warnings
        if warnings:
            return {"status": "success", "warnings": warnings}  # type: ignore[return-value]
        return {"status": "success"}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(500, str(e)) from e


async def _fetch_phase_sensor_units(entity_ids: list[str]) -> dict[str, dict[str, str]]:
    """Best-effort fetch of unit_of_measurement/device_class for the given
    phase sensor entity ids, for unit-recognition validation.

    Never raises — if Home Assistant isn't configured or unreachable, the
    unit-recognition check is simply skipped for this validation pass rather
    than blocking a config save on a network hiccup.
    """
    if not entity_ids:
        return {}
    ha_config = load_home_assistant_config()
    if not ha_config.get("url") or not ha_config.get("token"):
        return {}

    result: dict[str, dict[str, str]] = {}
    for entity_id in entity_ids:
        state = await get_ha_entity_state(entity_id)
        if state is None:
            continue
        attrs = cast("dict[str, Any]", state.get("attributes") or {})
        result[entity_id] = {
            "unit_of_measurement": str(attrs.get("unit_of_measurement") or ""),
            "device_class": str(attrs.get("device_class") or ""),
        }
    return result


async def _phase_sensor_units_for_config(config: dict[str, Any]) -> dict[str, dict[str, str]]:
    """Resolve unit metadata for the phase sensors of every protection point, if
    load balancing is enabled (skipped otherwise since it's not needed)."""
    lb: Any = config.get("load_balancing", {})
    if not isinstance(lb, dict) or not cast("dict[str, Any]", lb).get("enabled", False):
        return {}
    entity_ids: list[str] = []
    points: Any = cast("dict[str, Any]", lb).get("protection_points")
    for point in cast("list[Any]", points) if isinstance(points, list) else []:
        sensors: Any = (
            cast("dict[str, Any]", point).get("phase_sensors") if isinstance(point, dict) else None
        )
        if not isinstance(sensors, dict):
            continue
        for key in PHASE_KEYS:
            entity = cast("dict[str, Any]", sensors).get(key)
            if isinstance(entity, str) and entity and entity not in entity_ids:
                entity_ids.append(entity)
    return await _fetch_phase_sensor_units(entity_ids)


def _plain(value: Any) -> Any:
    """Convert ruamel containers to plain dicts/lists for equality checks."""
    if isinstance(value, dict):
        return {k: _plain(v) for k, v in cast("dict[Any, Any]", value).items()}
    if isinstance(value, list):
        return [_plain(v) for v in cast("list[Any]", value)]
    return value


def _validate_transfer_fee_rules(config: dict[str, Any]) -> list[dict[str, str]]:
    """Validate ``pricing.transfer_fee_mode`` and ``pricing.transfer_fee_rules``."""
    pricing: Any = config.get("pricing")
    if not isinstance(pricing, dict):
        return []
    pricing = cast("dict[str, Any]", pricing)
    issues: list[dict[str, str]] = []

    mode: Any = pricing.get("transfer_fee_mode", TRANSFER_FEE_MODE_FLAT)
    if mode not in (TRANSFER_FEE_MODE_FLAT, TRANSFER_FEE_MODE_TOU):
        issues.append(
            {
                "severity": "error",
                "message": f"pricing.transfer_fee_mode must be 'flat' or 'time_of_use' (got {mode})",
                "guidance": "Choose Flat or Time-of-use in Settings > System > Pricing & Timezone.",
            }
        )

    rules: Any = pricing.get("transfer_fee_rules")
    if rules is None:
        rules = []
    if not isinstance(rules, list):
        issues.append(
            {
                "severity": "error",
                "message": "pricing.transfer_fee_rules must be a list of rules",
                "guidance": "Each rule has optional months, weekdays and hours plus a fee_sek.",
            }
        )
        return issues

    for index, rule in enumerate(cast("list[Any]", rules), start=1):
        try:
            parse_window(rule)
            parse_rule_fee(rule)
        except ValueError as exc:
            issues.append(
                {
                    "severity": "error",
                    "message": f"Transfer fee rule {index} is invalid: {exc}",
                    "guidance": "Months are 1-12, weekdays 0-6 (Mon-Sun), hours a start 0-23 and "
                    "a different end 1-24, and fee_sek a non-negative number.",
                }
            )

    if mode == TRANSFER_FEE_MODE_TOU and not rules:
        issues.append(
            {
                "severity": "warning",
                "message": "Time-of-use transfer fee is enabled but has no rules",
                "guidance": "Add at least one rule, or switch back to Flat. Until then the flat "
                "transfer fee applies to every slot.",
            }
        )
    return issues


FIXED_FEE_KEYS = (
    "subscription_fee_sek_per_month",
    "supplier_fee_sek_per_year",
    "supplier_markup_sek_kwh",
)


def _validate_fixed_fees(config: dict[str, Any]) -> list[dict[str, str]]:
    """Validate that the fixed fee and supplier markup keys are non-negative numbers."""
    pricing: Any = config.get("pricing")
    if not isinstance(pricing, dict):
        return []
    pricing = cast("dict[str, Any]", pricing)
    issues: list[dict[str, str]] = []
    for key in FIXED_FEE_KEYS:
        value: Any = pricing.get(key)
        if value is None:
            continue
        if not _is_number(value) or float(value) < 0:
            issues.append(
                {
                    "severity": "error",
                    "message": f"pricing.{key} must be a non-negative number (got {value!r})",
                    "guidance": "Enter the amount excl. VAT, or 0 to disable it.",
                }
            )
    return issues


def _is_number(value: Any) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


def _is_positive_number(value: Any) -> bool:
    return _is_number(value) and float(value) > 0


def _validate_ev_charger_power(ev: dict[str, Any], label: str) -> list[dict[str, str]]:
    """Validate one charger's power model (see backend.core.ev_power)."""
    issues: list[dict[str, str]] = []
    display_name = str(ev.get("name") or label)
    control_type = str(ev.get("type", "binary") or "binary").lower()
    if control_type == "current":
        max_a = ev.get("max_current_a")
        if not _is_positive_number(max_a):
            issues.append(
                {
                    "severity": "error",
                    "message": f"EV charger '{label}' has invalid max_current_a: {max_a}",
                    "guidance": "Current-controlled chargers derive their power from max_current_a "
                    "and phases. Set max_current_a to a positive number of amps (e.g., 16).",
                }
            )
        phases = ev.get("phases")
        if not isinstance(phases, list) or not phases:
            issues.append(
                {
                    "severity": "error",
                    "message": f"Configure phases for {display_name} to enable planning",
                    "guidance": "Current-controlled chargers derive their power from max_current_a "
                    "x phases x nominal voltage. Select the phases the charger is wired to "
                    "(e.g., L1, L2, L3).",
                }
            )
    else:
        rated = ev.get("rated_power_kw")
        if not _is_positive_number(rated):
            issues.append(
                {
                    "severity": "error",
                    "message": f"EV charger '{label}' has invalid rated_power_kw: {rated}",
                    "guidance": "Binary (on/off) chargers need rated_power_kw set to the "
                    "charger's power when on (e.g., 3.7).",
                }
            )
    return issues


def _validate_ev_planning(config: dict[str, Any]) -> list[dict[str, str]]:
    """Validate ``ev_planning.*`` deferral risk-margin settings."""
    issues: list[dict[str, str]] = []
    section: Any = config.get("ev_planning")
    if not isinstance(section, dict):
        return issues
    section = cast("dict[str, Any]", section)

    base: Any = section.get("deferral_risk_margin_percent")
    base_value = 12.0
    if base is not None:
        if not _is_number(base) or not 0 <= base <= 100:
            issues.append(
                {
                    "severity": "error",
                    "message": f"ev_planning.deferral_risk_margin_percent must be between 0 and 100 (got {base})",
                    "guidance": "Set the base deferral risk margin to a percentage from 0 to 100 (default 12).",
                }
            )
        else:
            base_value = float(base)

    max_pct: Any = section.get("deferral_risk_margin_max_percent")
    if max_pct is not None and (not _is_number(max_pct) or not base_value <= max_pct <= 200):
        issues.append(
            {
                "severity": "error",
                "message": f"ev_planning.deferral_risk_margin_max_percent must be between the base margin ({base_value:g}) and 200 (got {max_pct})",
                "guidance": "Set the maximum deferral risk margin at or above the base margin and at most 200 (default 50).",
            }
        )

    ramp: Any = section.get("deferral_risk_ramp_hours")
    if ramp is not None and (not _is_number(ramp) or not 1 <= ramp <= 168):
        issues.append(
            {
                "severity": "error",
                "message": f"ev_planning.deferral_risk_ramp_hours must be between 1 and 168 (got {ramp})",
                "guidance": "Set the ramp window to 1-168 hours before the deadline (default 48).",
            }
        )
    return issues


def _validate_balanced_load_fields(
    load: dict[str, Any], index: int, device_id: Any
) -> list[dict[str, str]]:
    """Checks for loads[].power_kw and the per-load min_on_s / min_off_s."""
    issues: list[dict[str, str]] = []
    power = load.get("power_kw")
    if power is not None and (
        isinstance(power, bool)
        or not isinstance(power, int | float)
        or not math.isfinite(power)
        or power <= 0
    ):
        issues.append(
            {
                "severity": "error",
                "message": f"load_balancing.loads[{index}] ('{device_id}') has an invalid "
                f"power_kw: {power}",
                "guidance": "Set power_kw to the load's power in kW (a positive number), or "
                "remove it to restore the load only when its whole phase is free.",
            }
        )
    low, high = MIN_ON_OFF_RANGE
    for key in ("min_on_s", "min_off_s"):
        value = load.get(key)
        if value is None:
            continue
        if (
            isinstance(value, bool)
            or not isinstance(value, int | float)
            or not low <= value <= high
        ):
            issues.append(
                {
                    "severity": "error",
                    "message": f"load_balancing.loads[{index}] ('{device_id}') {key} must be "
                    f"a number in the range {low:g}-{high:g} s: {value}",
                    "guidance": f"Set load_balancing.loads[].{key} between {low:g} and {high:g}.",
                }
            )
    return issues


def _validate_graceful_degradation_ranges(lb_cfg: Any) -> list[dict[str, str]]:
    """Range checks for the load-balancer graceful-degradation settings."""
    if not isinstance(lb_cfg, dict):
        return []
    lb = cast("dict[str, Any]", lb_cfg)
    specs: list[tuple[str, tuple[float, float], bool, str]] = [
        ("target_margin_percent", TARGET_MARGIN_RANGE, False, "%"),
        ("resume_confirm_s", RESUME_CONFIRM_RANGE, True, " s"),
        ("ramp_up_window_s", RAMP_UP_WINDOW_RANGE, True, " s"),
        ("max_step_interval_s", MAX_STEP_INTERVAL_RANGE, True, " s"),
        ("write_deadband_percent", WRITE_DEADBAND_RANGE, False, "%"),
        ("pending_timeout_s", PENDING_TIMEOUT_RANGE, True, " s"),
    ]
    issues: list[dict[str, str]] = []
    if "auto_include_devices" in lb and not isinstance(lb["auto_include_devices"], bool):
        issues.append(
            {
                "severity": "error",
                "message": "load_balancing.auto_include_devices must be a boolean",
                "guidance": "Use false for explicit give-way selection.",
            }
        )
    for key, (low, high), integer, unit in specs:
        if key not in lb or lb[key] is None:
            continue
        value = lb[key]
        valid_type = (
            isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value)
        )
        if valid_type and integer and float(value) != int(value):
            valid_type = False
        if not valid_type or not low <= float(value) <= high:
            issues.append(
                {
                    "severity": "error",
                    "message": (
                        f"load_balancing.{key} must be {'an integer' if integer else 'a number'} "
                        f"in the range {low:g}-{high:g}{unit}: {value}"
                    ),
                    "guidance": f"Set load_balancing.{key} to a value between {low:g} and {high:g}.",
                }
            )
    if "resume_margin_percent" in lb and "target_margin_percent" not in lb:
        issues.append(
            {
                "severity": "warning",
                "message": "load_balancing.resume_margin_percent is superseded by target_margin_percent",
                "guidance": "It is migrated automatically on startup; set load_balancing.target_margin_percent instead.",
            }
        )
    return issues


def _validate_plug_in_reminder(config: dict[str, Any]) -> list[dict[str, str]]:
    """executor.notifications.ev_plug_in_reminder_minutes must be an integer in range."""
    executor_cfg: Any = config.get("executor")
    if not isinstance(executor_cfg, dict):
        return []
    notif: Any = cast("dict[str, Any]", executor_cfg).get("notifications")
    if not isinstance(notif, dict):
        return []
    raw: Any = cast("dict[str, Any]", notif).get("ev_plug_in_reminder_minutes")
    if raw is None:
        return []
    low, high = EV_PLUG_IN_REMINDER_MINUTES_RANGE
    valid = (
        isinstance(raw, int | float)
        and not isinstance(raw, bool)
        and float(raw) == int(raw)
        and low <= raw <= high
    )
    if valid:
        return []
    return [
        {
            "severity": "error",
            "message": (
                "executor.notifications.ev_plug_in_reminder_minutes must be an integer "
                f"in the range {low}-{high} minutes: {raw}"
            ),
            "guidance": f"Set the plug-in reminder lead time to {low}-{high} minutes (default 30).",
        }
    ]


def _validate_phase_1_line(ev: dict[str, Any], charger_label: Any) -> list[dict[str, str]]:
    """ev_chargers[].phase_1_line must be 1-3 and one of the charger's phases."""
    raw = ev.get("phase_1_line", 1)
    phases_raw = ev.get("phases")
    phases = (
        [int(p) for p in cast("list[Any]", phases_raw) if isinstance(p, int | float)]
        if isinstance(phases_raw, list)
        else [1, 2, 3]
    )
    if isinstance(raw, bool) or not isinstance(raw, int) or raw not in (1, 2, 3):
        return [
            {
                "severity": "error",
                "message": f"EV charger '{charger_label}' ev_chargers[].phase_1_line must be 1, 2 or 3: {raw}",
                "guidance": "Set phase_1_line to the grid phase the charger uses in 1-phase mode (L1 for most chargers).",
            }
        ]
    if phases and raw not in phases:
        return [
            {
                "severity": "error",
                "message": (
                    f"EV charger '{charger_label}' ev_chargers[].phase_1_line (L{raw}) "
                    f"is not one of the charger's phases {phases}"
                ),
                "guidance": "Pick a phase_1_line among the charger's configured phases.",
            }
        ]
    return []


_EV_LOSS_RANGES: dict[str, tuple[float, float, str]] = {
    "charge_overhead_kw": (0.0, 2.0, "kW"),
    "start_loss_kwh": (0.0, 1.0, "kWh"),
    "charge_efficiency": (0.5, 1.0, ""),
    "energy_added_reset_threshold_kwh": (0.0, 5.0, "kWh"),
}


def _validate_ev_loss_settings(ev: dict[str, Any], charger_label: Any) -> list[dict[str, str]]:
    """ev-charging-losses: per-charger loss settings must be numbers within range."""
    issues: list[dict[str, str]] = []
    for key, (low, high, unit) in _EV_LOSS_RANGES.items():
        if key not in ev:
            continue
        raw = ev[key]
        if isinstance(raw, bool) or not isinstance(raw, int | float) or not low <= raw <= high:
            issues.append(
                {
                    "severity": "error",
                    "message": f"EV charger '{charger_label}' ev_chargers[].{key} must be {low}-{high}: {raw}",
                    "guidance": f"Set {key} to a number between {low} and {high} {unit}".rstrip()
                    + ".",
                }
            )
    return issues


def _validate_sensor_unit_overrides(overrides: Any) -> list[dict[str, str]]:
    """Errors for ``sensor_unit_overrides`` entries that are not ``<entity id>: W|kW``."""
    if overrides is None:
        return []
    if not isinstance(overrides, dict):
        return [
            {
                "severity": "error",
                "field": "sensor_unit_overrides",
                "message": "sensor_unit_overrides must be a map of entity id to W or kW",
                "guidance": "Choose W or kW for the sensor in Settings.",
            }
        ]
    issues: list[dict[str, str]] = []
    for entity_id, unit in cast("dict[Any, Any]", overrides).items():
        if not isinstance(entity_id, str) or not ENTITY_ID_PATTERN.match(entity_id):
            issues.append(
                {
                    "severity": "error",
                    "field": "sensor_unit_overrides",
                    "message": f"sensor_unit_overrides entry {entity_id!r} is not an entity id",
                    "guidance": "Use the Home Assistant entity id, for example sensor.house_power.",
                }
            )
        elif unit not in ("W", "kW"):
            issues.append(
                {
                    "severity": "error",
                    "field": f"sensor_unit_overrides.{entity_id}",
                    "message": f"sensor_unit_overrides.{entity_id} must be W or kW, got {unit!r}",
                    "guidance": "Choose W or kW for this sensor.",
                }
            )
    return issues


def _prune_sensor_unit_overrides(config: dict[str, Any]) -> list[str]:
    """Drop overrides whose entity is not configured as a power sensor; return the dropped ids."""
    overrides = config.get("sensor_unit_overrides")
    if not isinstance(overrides, dict) or not overrides:
        return []
    table = cast("dict[str, Any]", overrides)
    referenced = referenced_entity_ids(config, active_only=False)
    stale = [entity_id for entity_id in table if entity_id not in referenced]
    for entity_id in stale:
        del table[entity_id]
    return stale


def _s_index_base_factor_issues(s_index_cfg: Any) -> list[dict[str, str]]:
    """Warn about an out-of-range s_index.base_factor (never blocks the save)."""

    def _number(value: Any) -> TypeGuard[int | float]:
        return isinstance(value, int | float) and not isinstance(value, bool)

    if not isinstance(s_index_cfg, dict):
        return []
    s_index = cast("dict[str, Any]", s_index_cfg)
    base_factor = s_index.get("base_factor")
    if not _number(base_factor):
        return []
    max_factor = s_index.get("max_factor", 1.5)
    if base_factor < 1.0:
        return [
            {
                "severity": "warning",
                "field": "s_index.base_factor",
                "message": f"s_index.base_factor is below 1.0 (got {base_factor})",
                "guidance": "A base factor below 1.0 shrinks the load margin used for "
                "battery planning. Use 1.0 or higher (default 1.1).",
            }
        ]
    if _number(max_factor) and base_factor > max_factor:
        return [
            {
                "severity": "warning",
                "field": "s_index.base_factor",
                "message": f"s_index.base_factor ({base_factor}) is above "
                f"s_index.max_factor ({max_factor})",
                "guidance": "Lower the base factor or raise the maximum factor so the "
                "base factor does not exceed it.",
            }
        ]
    return []


def _validate_config_for_save(
    config: dict[str, Any],
    phase_sensor_units: dict[str, dict[str, str]] | None = None,
) -> list[dict[str, str]]:
    """Validate config and return list of issues.

    REV LCL01: Run on every config save to catch misconfigurations immediately.
    ARC15: Added validation for water_heaters[] and ev_chargers[] arrays.
    REV UI23: Downgrade missing required entities to warnings instead of blocking saves.
    Returns list of {"severity": "error"|"warning", "message": str, "guidance": str}
    """
    issues: list[dict[str, str]] = []
    stats_cfg = config.get("installation_stats", {})
    if not isinstance(stats_cfg, dict):
        issues.append(
            {
                "severity": "error",
                "message": "installation_stats must be an object",
                "guidance": "Set installation_stats.enabled and installation_stats.endpoint.",
            }
        )
    else:
        stats_cfg = cast("dict[str, Any]", stats_cfg)
        if "enabled" in stats_cfg and not isinstance(stats_cfg["enabled"], bool):
            issues.append(
                {
                    "severity": "error",
                    "message": "installation_stats.enabled must be a boolean",
                    "guidance": "Use true or false.",
                }
            )
        if "endpoint" in stats_cfg and not is_valid_telemetry_endpoint(stats_cfg["endpoint"]):
            issues.append(
                {
                    "severity": "error",
                    "message": "installation_stats.endpoint must be an absolute HTTPS URL without credentials, query, or fragment",
                    "guidance": "Enter an HTTPS URL such as https://telemetry.example/api/ping.",
                }
            )
    system_cfg = config.get("system", {})
    water_cfg = config.get("water_heating", {})
    battery_cfg = config.get("battery", {})
    config_version = config.get("config_version", 1)

    for key in ("charge_efficiency", "discharge_efficiency"):
        if key not in battery_cfg:
            continue
        efficiency = battery_cfg[key]
        if (
            isinstance(efficiency, bool)
            or not isinstance(efficiency, int | float)
            or not 0 < efficiency <= 1
        ):
            issues.append(
                {
                    "severity": "error",
                    "field": f"battery.{key}",
                    "message": f"battery.{key} must be greater than 0 and at most 1",
                    "guidance": "Enter a percentage greater than 0 and at most 100 in Settings (a fraction in YAML).",
                }
            )

    issues.extend(_validate_sensor_unit_overrides(config.get("sensor_unit_overrides")))

    try:
        validate_water_heating_config(config)
    except ValueError as exc:
        issues.append(
            {
                "severity": "error",
                "message": str(exc),
                "guidance": "Correct the water-heating setting explicitly; invalid values are not clamped.",
            }
        )

    # Battery: ERROR if enabled but no capacity (breaks MILP solver)
    if system_cfg.get("has_battery", True):
        try:
            capacity = float(battery_cfg.get("capacity_kwh", 0) or 0)
        except (ValueError, TypeError):
            capacity = 0.0
        if capacity <= 0:
            issues.append(
                {
                    "severity": "error",
                    "message": "Battery enabled but capacity not configured",
                    "guidance": "Set battery.capacity_kwh to your battery's capacity, "
                    "or set system.has_battery to false.",
                }
            )

    # S-Index base factor: WARNING below 1.0 (shrinks the load margin) or above max_factor
    issues.extend(_s_index_base_factor_issues(config.get("s_index")))

    # Kepler solver time limit: ERROR outside 10-600 s
    kepler_cfg: dict[str, Any] = config.get("kepler") or {}
    raw_time_limit: Any = kepler_cfg.get("solver_time_limit_s")
    if raw_time_limit is not None:
        try:
            time_limit_ok = 10 <= float(raw_time_limit) <= 600
        except (ValueError, TypeError):
            time_limit_ok = False
        if not time_limit_ok:
            issues.append(
                {
                    "severity": "error",
                    "message": f"kepler.solver_time_limit_s must be between 10 and 600 seconds (got {raw_time_limit})",
                    "guidance": "Set the solver time limit to a value from 10 to 600 seconds (default 90).",
                }
            )

    # Kepler solver threads: ERROR unless an integer 0-64 (0 = auto)
    raw_threads: Any = kepler_cfg.get("solver_threads")
    if raw_threads is not None and (
        isinstance(raw_threads, bool)
        or not isinstance(raw_threads, int)
        or not 0 <= raw_threads <= 64
    ):
        issues.append(
            {
                "severity": "error",
                "message": f"kepler.solver_threads must be an integer between 0 and 64 (got {raw_threads})",
                "guidance": "Set the solver thread count to 0 (auto) or an integer from 1 to 64.",
            }
        )

    # EV shortfall penalty: ERROR when not a positive number
    raw_penalty: Any = kepler_cfg.get("ev_shortfall_penalty_sek_per_kwh")
    if raw_penalty is not None and (
        isinstance(raw_penalty, bool)
        or not isinstance(raw_penalty, int | float)
        or raw_penalty <= 0
    ):
        issues.append(
            {
                "severity": "error",
                "message": f"kepler.ev_shortfall_penalty_sek_per_kwh must be a positive number (got {raw_penalty})",
                "guidance": f"Set the EV shortfall penalty to a positive {price_unit(config)} value (default 50).",
            }
        )

    issues.extend(_validate_ev_planning(config))
    issues.extend(_validate_transfer_fee_rules(config))
    issues.extend(_validate_fixed_fees(config))

    # Nominal grid voltage: ERROR outside 100-260 V (single value for all kW<->A conversion)
    raw_voltage: Any = None
    grid_section: Any = cast("dict[str, Any]", config.get("system") or {}).get("grid")
    if isinstance(grid_section, dict):
        raw_voltage = cast("dict[str, Any]", grid_section).get("nominal_voltage_v")
    if raw_voltage is not None and (not _is_number(raw_voltage) or not 100 <= raw_voltage <= 260):
        issues.append(
            {
                "severity": "error",
                "message": f"system.grid.nominal_voltage_v must be between 100 and 260 V (got {raw_voltage})",
                "guidance": "Set the nominal grid voltage per phase (EU standard 230 V).",
            }
        )

    # Inverter: WARNING if AC power not configured
    inverter_cfg = system_cfg.get("inverter", {})
    if (
        system_cfg.get("has_battery", True) or system_cfg.get("has_solar", True)
    ) and not inverter_cfg.get("max_ac_power_kw"):
        issues.append(
            {
                "severity": "warning",
                "message": "Inverter AC power limit not configured",
                "guidance": "Set system.inverter.max_ac_power_kw to your inverter's maximum AC output power. "
                "Without this, the planner may schedule more export than your inverter can deliver.",
            }
        )

    # Inverter: WARNING if DC input not configured (only relevant with solar)
    if system_cfg.get("has_solar", True) and not inverter_cfg.get("max_dc_input_kw"):
        issues.append(
            {
                "severity": "warning",
                "message": "Inverter DC input limit not configured",
                "guidance": "Set system.inverter.max_dc_input_kw to your inverter's maximum DC input from PV strings. "
                "Without this, PV forecasts above your inverter's capacity won't be clipped.",
            }
        )

    # Water heater: WARNING (feature disabled, system still works)
    # ARC15: Also validate new water_heaters[] array format
    if system_cfg.get("has_water_heater", True):
        water_heaters = config.get("water_heaters", [])

        if config_version >= 2 and water_heaters:
            # Validate new array format
            existing_ids: set[str] = set()
            for i, wh in enumerate(water_heaters):
                # Check for required fields
                if not wh.get("id"):
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"Water heater {i + 1} is missing required field 'id'",
                            "guidance": "Each water heater must have a unique 'id' field (e.g., 'main_tank').",
                        }
                    )
                elif wh["id"] in existing_ids:
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"Duplicate water heater ID: '{wh['id']}'",
                            "guidance": "Each water heater must have a unique ID.",
                        }
                    )
                else:
                    existing_ids.add(wh["id"])

                if not wh.get("name"):
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"Water heater '{wh.get('id', i + 1)}' is missing required field 'name'",
                            "guidance": "Each water heater must have a display name.",
                        }
                    )

                # Validate power values are positive
                power_kw = wh.get("power_kw", 0)
                if not isinstance(power_kw, int | float) or power_kw <= 0:
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"Water heater '{wh.get('id', i + 1)}' has invalid power_kw: {power_kw}",
                            "guidance": "power_kw must be a positive number (e.g., 3.0).",
                        }
                    )

                # phases is optional (default [1, 2, 3]); when set it must be 1-3, distinct, non-empty
                if "phases" in wh and wh.get("phases") is not None:
                    wh_phases: Any = wh["phases"]
                    phase_values: list[Any] = (
                        cast("list[Any]", wh_phases) if isinstance(wh_phases, list) else []
                    )
                    if (
                        not phase_values
                        or any(
                            not isinstance(p, int) or isinstance(p, bool) or p not in (1, 2, 3)
                            for p in phase_values
                        )
                        or len(set(phase_values)) != len(phase_values)
                    ):
                        issues.append(
                            {
                                "severity": "error",
                                "field": f"water_heaters.{i}.phases",
                                "message": f"Water heater '{wh.get('id', i + 1)}' has invalid phases: {wh_phases}",
                                "guidance": "phases must be a non-empty list of distinct phase numbers from 1 to 3, e.g. [3] or [1, 2, 3].",
                            }
                        )

                # Validate sensor format
                sensor = wh.get("sensor", "")
                if sensor and not sensor.startswith("sensor."):
                    issues.append(
                        {
                            "severity": "warning",
                            "message": f"Water heater '{wh.get('id', i + 1)}' sensor may be invalid: {sensor}",
                            "guidance": "Sensors should be valid Home Assistant entity IDs (e.g., 'sensor.vvb_power').",
                        }
                    )

                # Control type is separate from the load-model `type` field.
                # When missing/empty it follows the target entity domain.
                heater_label = wh.get("id", i + 1)
                control_field = f"water_heaters.{i}.control_type"
                target_entity = wh.get("target_entity")
                target_entity = str(target_entity).strip() if target_entity else ""
                inferred_type = infer_control_type(target_entity)
                raw_control_type = wh.get("control_type")
                control_type = str(raw_control_type or "").strip().lower()
                if not control_type:
                    if inferred_type:
                        control_type = inferred_type
                        wh["control_type"] = inferred_type
                    else:
                        control_type = "temperature"
                elif control_type not in {"temperature", "switch"}:
                    issues.append(
                        {
                            "severity": "warning",
                            "field": control_field,
                            "message": (
                                f"Water heater '{heater_label}' uses unsupported control_type: "
                                f"'{raw_control_type}'"
                            ),
                            "guidance": "control_type must be 'temperature' or 'switch'; treating it as 'temperature'.",
                        }
                    )
                    control_type = "temperature"

                # A disabled heater is skipped by the executor, so its entity pairing
                # must never block a save (disabling it is the way out of a mismatch).
                entity_severity = "error" if wh.get("enabled", True) else "warning"
                if target_entity:
                    if inferred_type is None:
                        issues.append(
                            {
                                "severity": entity_severity,
                                "field": control_field,
                                "message": (
                                    f"Water heater '{heater_label}' target_entity '{target_entity}' "
                                    "has an unsupported domain"
                                ),
                                "guidance": (
                                    "Supported entities: switch., input_boolean. (switch control) or "
                                    "number., input_number. (temperature control)."
                                ),
                            }
                        )
                    elif inferred_type != control_type:
                        domain_label = (
                            "a switch"
                            if inferred_type == "switch"
                            else "a temperature control entity"
                        )
                        issues.append(
                            {
                                "severity": entity_severity,
                                "field": control_field,
                                "message": (
                                    f"Water heater '{heater_label}' target_entity '{target_entity}' is "
                                    f"{domain_label} — set control_type to '{inferred_type}' to control this heater"
                                ),
                                "guidance": (
                                    "Temperature control requires number./input_number.; switch control requires "
                                    "switch./input_boolean."
                                ),
                            }
                        )

                # Validate water heater type
                wh_type = wh.get("type", "binary") or "binary"
                if wh_type not in WATER_HEATER_LOAD_TYPES:
                    issues.append(
                        {
                            "severity": "warning",
                            "message": f"Water heater '{wh.get('id', i + 1)}' uses unsupported type: '{wh_type}'",
                            "guidance": "type must be 'binary' (ON/OFF switch) or 'modulating' (variable power output).",
                        }
                    )

            # Check if at least one water heater is enabled
            if not any(wh.get("enabled", True) for wh in water_heaters):
                issues.append(
                    {
                        "severity": "warning",
                        "message": "All water heaters are disabled",
                        "guidance": "Enable at least one water heater or set system.has_water_heater to false.",
                    }
                )
        else:
            # Legacy validation for config_version < 2
            try:
                power_kw = float(water_cfg.get("power_kw", 0) or 0)
            except (ValueError, TypeError):
                power_kw = 0.0
            if power_kw <= 0:
                issues.append(
                    {
                        "severity": "warning",
                        "message": "Water heater enabled but power not configured",
                        "guidance": "Set water_heating.power_kw to your heater's power (e.g., 3.0), "
                        "or set system.has_water_heater to false.",
                    }
                )

    # EV Charger: WARNING (feature disabled, system still works)
    # ARC15: Validate new ev_chargers[] array format
    if system_cfg.get("has_ev_charger", False):
        ev_chargers = config.get("ev_chargers", [])

        if config_version >= 2 and ev_chargers:
            # Validate new array format
            existing_ev_ids: set[str] = set()
            for i, ev in enumerate(ev_chargers):
                # Check for required fields
                if not ev.get("id"):
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"EV charger {i + 1} is missing required field 'id'",
                            "guidance": "Each EV charger must have a unique 'id' field (e.g., 'main_ev').",
                        }
                    )
                elif ev["id"] in existing_ev_ids:
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"Duplicate EV charger ID: '{ev['id']}'",
                            "guidance": "Each EV charger must have a unique ID.",
                        }
                    )
                else:
                    existing_ev_ids.add(ev["id"])

                if not ev.get("name"):
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"EV charger '{ev.get('id', i + 1)}' is missing required field 'name'",
                            "guidance": "Each EV charger must have a display name.",
                        }
                    )

                # Validate the power model (ev-charging-power): current chargers
                # derive power from amps x phases; binary chargers need rated_power_kw.
                issues.extend(_validate_ev_charger_power(ev, str(ev.get("id", i + 1))))

                # Validate battery capacity
                capacity = ev.get("battery_capacity_kwh", 0)
                if not isinstance(capacity, int | float) or capacity <= 0:
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"EV charger '{ev.get('id', i + 1)}' has invalid battery_capacity_kwh: {capacity}",
                            "guidance": "battery_capacity_kwh must be a positive number (e.g., 82.0).",
                        }
                    )

                # Validate sensor format
                sensor = ev.get("sensor", "")
                if sensor and not sensor.startswith("sensor."):
                    issues.append(
                        {
                            "severity": "warning",
                            "message": f"EV charger '{ev.get('id', i + 1)}' sensor may be invalid: {sensor}",
                            "guidance": "Sensors should be valid Home Assistant entity IDs (e.g., 'sensor.tesla_power').",
                        }
                    )

                # REV F77 / universal-load-balancing 1.6: Validate EV charger type
                ev_type = ev.get("type", "binary") or "binary"
                if ev_type not in EV_CHARGER_LOAD_TYPES:
                    issues.append(
                        {
                            "severity": "warning",
                            "message": f"EV charger '{ev.get('id', i + 1)}' uses unsupported type: '{ev_type}'",
                            "guidance": "type must be 'binary' (ON/OFF switch) or 'current' (variable ampere setpoint).",
                        }
                    )
                elif ev_type == "current":
                    if not ev.get("current_entity"):
                        issues.append(
                            {
                                "severity": "error",
                                "message": f"EV charger '{ev.get('id', i + 1)}' has type 'current' but no current_entity",
                                "guidance": "Set ev_chargers[].current_entity to the HA number entity that controls charge current (A).",
                            }
                        )
                    if ev.get("enabled", True) and not str(ev.get("switch_entity") or "").strip():
                        issues.append(
                            {
                                "severity": "error",
                                "message": f"EV charger '{ev.get('id', i + 1)}' has type 'current' but no switch_entity",
                                "guidance": "Set ev_chargers[].switch_entity to the Charging Control Entity (switch or select) used to start and stop charging. The ampere setpoint alone cannot stop a charger.",
                            }
                        )
                    max_current = ev.get("max_current_a")
                    if (
                        max_current is None
                        or not isinstance(max_current, int | float)
                        or max_current <= 0
                    ):
                        issues.append(
                            {
                                "severity": "error",
                                "message": f"EV charger '{ev.get('id', i + 1)}' has type 'current' but invalid max_current_a: {max_current}",
                                "guidance": "Set ev_chargers[].max_current_a to your charger's maximum current (e.g., 16).",
                            }
                        )
                    min_current = ev.get("min_current_a", 6)
                    if not isinstance(min_current, int | float) or min_current <= 0:
                        issues.append(
                            {
                                "severity": "error",
                                "message": f"EV charger '{ev.get('id', i + 1)}' has invalid min_current_a: {min_current}",
                                "guidance": "min_current_a must be a positive number (e.g., 6).",
                            }
                        )

                # excess-pv-priority-dispatch 1.5: phase switching requires a phase-mode entity
                charger_label = ev.get("id", i + 1)
                issues.extend(_validate_ev_loss_settings(ev, charger_label))
                phase_switching_enabled = bool(ev.get("phase_switching_enabled"))
                phase_mode_entity = str(ev.get("phase_mode_entity") or "").strip()
                phase_1_value = str(ev.get("phase_1_value", "1") or "").strip()
                phase_3_value = str(ev.get("phase_3_value", "3") or "").strip()
                if phase_switching_enabled:
                    if not phase_mode_entity:
                        issues.append(
                            {
                                "severity": "error",
                                "message": f"EV charger '{charger_label}' has phase_switching_enabled but no phase_mode_entity",
                                "guidance": "Set ev_chargers[].phase_mode_entity to a Home Assistant select or input_select entity, or disable phase_switching_enabled.",
                            }
                        )
                    elif not phase_mode_entity.startswith(("select.", "input_select.")):
                        issues.append(
                            {
                                "severity": "error",
                                "message": f"EV charger '{charger_label}' phase_mode_entity must be a select or input_select entity: {phase_mode_entity}",
                                "guidance": "Use a Home Assistant select.* or input_select.* entity for commanded phase mode.",
                            }
                        )
                    issues.extend(_validate_phase_1_line(ev, charger_label))
                    if not phase_1_value or not phase_3_value:
                        issues.append(
                            {
                                "severity": "error",
                                "message": f"EV charger '{charger_label}' phase_1_value and phase_3_value must be non-empty",
                                "guidance": "Set both phase option values when phase switching is enabled.",
                            }
                        )
                    elif phase_1_value == phase_3_value:
                        issues.append(
                            {
                                "severity": "error",
                                "message": f"EV charger '{charger_label}' phase_1_value and phase_3_value must differ",
                                "guidance": "Choose distinct Home Assistant options for one-phase and three-phase mode.",
                            }
                        )

                # Validate per-device switch_entity format
                switch_entity = str(ev.get("switch_entity") or "").strip()
                switch_domain = switch_entity.split(".", 1)[0] if "." in switch_entity else ""
                if switch_entity and switch_domain not in {
                    "switch",
                    "input_boolean",
                    "select",
                    "input_select",
                }:
                    issues.append(
                        {
                            "severity": "warning",
                            "message": f"EV charger '{charger_label}' switch_entity may be invalid: {switch_entity}",
                            "guidance": "Charging Control Entity must be a switch, input_boolean, select, or input_select entity.",
                        }
                    )
                if switch_domain in {"select", "input_select"}:
                    charge_enabled_value = str(ev.get("charge_enabled_value", "on") or "").strip()
                    charge_disabled_value = str(
                        ev.get("charge_disabled_value", "off") or ""
                    ).strip()
                    if not charge_enabled_value or not charge_disabled_value:
                        issues.append(
                            {
                                "severity": "error",
                                "message": f"EV charger '{charger_label}' select charging mappings must be non-empty",
                                "guidance": "Set charge_enabled_value and charge_disabled_value to the Home Assistant options to send.",
                            }
                        )
                    elif charge_enabled_value == charge_disabled_value:
                        issues.append(
                            {
                                "severity": "error",
                                "message": f"EV charger '{charger_label}' charge_enabled_value and charge_disabled_value must differ",
                                "guidance": "Choose distinct Home Assistant options for charging enabled and disabled.",
                            }
                        )

                if "plugged_in_states" in ev:
                    plugged_in_states = str(ev.get("plugged_in_states") or "")
                    if not any(token.strip() for token in plugged_in_states.split(",")):
                        issues.append(
                            {
                                "severity": "error",
                                "message": f"EV charger '{charger_label}' plugged_in_states must contain at least one non-empty state",
                                "guidance": "Provide one or more comma-separated Home Assistant states, for example 'on,true,connected'.",
                            }
                        )

                # Goal entities must be the domains the sync actually parses.
                # A ready-by pointed at anything but an input_datetime parses
                # as None (parse_ha_datetime_state requires a date), which
                # leaves the charger with no deadline and no error anywhere.
                ready_by_entity = ev.get("ha_ready_by_entity", "")
                if ready_by_entity and not ready_by_entity.startswith("input_datetime."):
                    issues.append(
                        {
                            "severity": "warning",
                            "message": f"EV charger '{ev.get('id', i + 1)}' ha_ready_by_entity is not an input_datetime: {ready_by_entity}",
                            "guidance": "Ready-by must be a Home Assistant input_datetime helper with BOTH date and time enabled "
                            "(e.g. 'input_datetime.ev_ready_by'). Any other entity cannot be read as a deadline, "
                            "and goal charging will never be planned.",
                        }
                    )

                target_soc_entity = ev.get("ha_target_soc_entity", "")
                if target_soc_entity and not target_soc_entity.startswith(
                    ("input_number.", "number.", "sensor.")
                ):
                    issues.append(
                        {
                            "severity": "warning",
                            "message": f"EV charger '{ev.get('id', i + 1)}' ha_target_soc_entity may be invalid: {target_soc_entity}",
                            "guidance": "Target SoC should be a numeric Home Assistant entity, normally an input_number helper "
                            "(e.g. 'input_number.ev_target_soc').",
                        }
                    )

            # Check if at least one EV charger is enabled
            if not any(ev.get("enabled", True) for ev in ev_chargers):
                issues.append(
                    {
                        "severity": "warning",
                        "message": "All EV chargers are disabled",
                        "guidance": "Enable at least one EV charger or set system.has_ev_charger to false.",
                    }
                )

    # Solar: WARNING (PV forecasts will be zero)
    if system_cfg.get("has_solar", True):
        # REV F60 Phase 9: Validate location coordinates
        location = system_cfg.get("location", {})
        latitude = location.get("latitude")
        longitude = location.get("longitude")

        if latitude is None or longitude is None:
            issues.append(
                {
                    "severity": "error",
                    "message": "Solar enabled but location not configured",
                    "guidance": "Set system.location.latitude and system.location.longitude for PV forecasting.",
                }
            )
        else:
            try:
                lat_val = float(latitude)
                lon_val = float(longitude)
                if not (-90 <= lat_val <= 90):
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"Invalid latitude: {latitude}",
                            "guidance": "Latitude must be between -90 and 90 degrees.",
                        }
                    )
                if not (-180 <= lon_val <= 180):
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"Invalid longitude: {longitude}",
                            "guidance": "Longitude must be between -180 and 180 degrees.",
                        }
                    )
            except (ValueError, TypeError):
                issues.append(
                    {
                        "severity": "error",
                        "message": "Location coordinates must be numeric",
                        "guidance": "Check system.location.latitude and system.location.longitude values.",
                    }
                )

        solar_arrays: list[dict[str, Any]] = system_cfg.get("solar_arrays", [])
        if not isinstance(solar_arrays, list):  # type: ignore[unnecessary-else]
            issues.append(
                {
                    "severity": "error",
                    "message": "system.solar_arrays must be a list",
                    "guidance": "Check your config.yaml structure.",
                }
            )
        elif len(solar_arrays) > 6:
            issues.append(
                {
                    "severity": "error",
                    "message": "Too many solar arrays (max 6)",
                    "guidance": "Darkstar supports up to 6 PV arrays.",
                }
            )
        else:
            total_kwp = 0.0
            # REV F60 Phase 9: Track duplicate array names
            array_names: set[str] = set()

            for i, array in enumerate(solar_arrays):
                # Check for duplicate names
                array_name = array.get("name", f"Array {i + 1}")
                if array_name in array_names:
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"Duplicate solar array name: '{array_name}'",
                            "guidance": "Each solar array must have a unique name.",
                        }
                    )
                else:
                    array_names.add(array_name)

                # Check for invalid characters in name
                if not re.match(r"^[\w\s\-\.]", array_name):
                    issues.append(
                        {
                            "severity": "warning",
                            "message": f"Array {i + 1} name contains special characters: '{array_name}'",
                            "guidance": "Use only letters, numbers, spaces, hyphens, and periods in array names.",
                        }
                    )

                kwp = float(array.get("kwp", 0) or 0)
                total_kwp += kwp
                if kwp <= 0:
                    issues.append(
                        {
                            "severity": "warning",
                            "message": f"Solar array {i + 1} ('{array_name}') has no capacity",
                            "guidance": "Set kwp for each PV array.",
                        }
                    )
                if kwp > 50:
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"Solar array {i + 1} exceeds max capacity (50kWp)",
                            "guidance": "Individual arrays are capped at 50kWp for forecasting accuracy.",
                        }
                    )

                # Azimuth/Tilt range checks
                tilt = float(array.get("tilt", 0) or 0)
                if tilt < 0 or tilt > 90:
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"Array {i + 1} tilt must be 0-90°",
                            "guidance": "Check solar_arrays configuration.",
                        }
                    )

                # REV F60: Add azimuth validation
                azimuth = float(array.get("azimuth", 0) or 0)
                if azimuth < 0 or azimuth > 360:
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"Array {i + 1} azimuth must be 0-360°",
                            "guidance": "0° = North, 90° = East, 180° = South, 270° = West.",
                        }
                    )

            if total_kwp > 500:
                issues.append(
                    {
                        "severity": "error",
                        "message": "Total PV capacity exceeds 500kWp",
                        "guidance": "Darkstar is optimized for residential systems.",
                    }
                )

    # Executor: Critical entities - downgraded to WARNING to allow incremental setup
    # REV IP2: Input validation is now Profile-Aware.
    # We ask the active profile which entities are strictly required.
    # REV UI23: Downgrade missing critical entities to warnings to allow incremental setup.
    executor_cfg = config.get("executor", {})
    executor_enabled = executor_cfg.get("enabled", True)
    has_battery = system_cfg.get("has_battery", True)
    input_sensors = config.get("input_sensors", {})

    if executor_enabled and has_battery:
        try:
            active_profile = get_profile_from_config(config)

            # Check for missing required entities as defined by the profile
            # REV UI23: Always downgrade to warnings to never block saves
            missing_entities = active_profile.get_missing_entities(config)

            for missing_key in missing_entities:
                entity_def = active_profile.entities.get(missing_key)
                entity_category = entity_def.category if entity_def is not None else "system"
                recommended_tab = "Battery" if entity_category == "battery" else "System"

                issues.append(
                    {
                        "severity": "warning",
                        "message": f"Profile '{active_profile.metadata.name}' requires {missing_key} to be configured.",
                        "guidance": f"Please configure {missing_key} in the Settings - {recommended_tab} tab.",
                    }
                )

            # Global Requirement: Battery SoC is always needed for battery operations
            # REV UI23: Downgrade to warning to allow incremental setup
            if not input_sensors.get("battery_soc"):
                issues.append(
                    {
                        "severity": "warning",
                        "message": "Executor requires input_sensors.battery_soc (Battery State of Charge).",
                        "guidance": "Please configure input_sensors.battery_soc in the Settings - Battery tab.",
                    }
                )

        except Exception as e:
            # Fallback if profile loading fails
            issues.append(
                {
                    "severity": "warning",
                    "message": f"Could not load inverter profile for validation: {e!s}",
                    "guidance": "Check system logs.",
                }
            )

    # Export floor validation (0-100 range)
    export_cfg = config.get("export", {})
    export_floor = export_cfg.get("export_floor_soc_percent")
    if export_floor is not None:
        try:
            val = float(export_floor)
            if val < 0 or val > 100:
                issues.append(
                    {
                        "severity": "warning",
                        "message": "Export floor SoC should be between 0 and 100%.",
                        "guidance": "Check export.export_floor_soc_percent.",
                    }
                )
        except (ValueError, TypeError):
            issues.append(
                {
                    "severity": "error",
                    "message": "Export floor SoC must be a number.",
                    "guidance": "Set export.export_floor_soc_percent to a valid percentage.",
                }
            )

    # Load balancing: ERROR on any missing prerequisite when enabled (universal-load-balancing 1.5)
    lb_cfg = config.get("load_balancing", {})
    issues.extend(_validate_graceful_degradation_ranges(lb_cfg))
    issues.extend(_validate_plug_in_reminder(config))
    if not lb_cfg.get("enabled", False):
        # The curve settings of configured points are checked even while disabled.
        issues.extend(
            {
                "severity": "error",
                "message": error,
                "guidance": "Check the fuse preset, safety percentage and custom curve points.",
            }
            for index, point in enumerate(cast("list[Any]", lb_cfg.get("protection_points") or []))
            if isinstance(point, dict)
            for error in validate_fuse_settings(
                cast("dict[str, Any]", point), point_path(point, index)
            )
        )
    if lb_cfg.get("enabled", False):
        grid_cfg = system_cfg.get("grid", {})
        issues.extend(
            {
                "severity": "error",
                "message": error,
                "guidance": "Fix the protection point in Settings > Load Balancing "
                "(rating, three phase sensors, curve and carries list).",
            }
            for error in validate_protection_points(
                lb_cfg.get("protection_points"), grid_cfg.get("main_fuse_a")
            )
        )
        for point_index, point in enumerate(
            cast("list[Any]", lb_cfg.get("protection_points") or [])
        ):
            sensors: Any = (
                cast("dict[str, Any]", point).get("phase_sensors")
                if isinstance(point, dict)
                else None
            )
            if not isinstance(sensors, dict):
                continue
            for phase_key in PHASE_KEYS:
                entity_id: Any = cast("dict[str, Any]", sensors).get(phase_key)
                entity_attrs = (phase_sensor_units or {}).get(entity_id) if entity_id else None
                if entity_attrs is None:
                    continue
                unit = entity_attrs.get("unit_of_measurement")
                if not (unit or "").strip():
                    # A unit the user chose for a sensor Home Assistant gives none counts.
                    raw_overrides: Any = config.get("sensor_unit_overrides")
                    chosen = resolve_power_unit(
                        entity_id,
                        unit,
                        cast("dict[str, str]", raw_overrides)
                        if isinstance(raw_overrides, dict)
                        else {},
                        path_key=POINT_PHASE_POWER,
                        warn_unitless=False,
                    )
                    if chosen.source == "override":
                        unit = chosen.unit
                kind = classify_phase_sensor_unit(unit, entity_attrs.get("device_class"))
                if kind == "unrecognized":
                    issues.append(
                        {
                            "severity": "error",
                            "message": (
                                f"{point_path(point, point_index)}.phase_sensors.{phase_key} "
                                f"('{entity_id}') has an unrecognized unit: "
                                f"'{entity_attrs.get('unit_of_measurement', '')}'"
                            ),
                            "guidance": (
                                "This sensor must report current (A) or power (W/kW) to be "
                                "used for load balancing."
                            ),
                        }
                    )

        known_ev_chargers = {ev.get("id"): ev for ev in config.get("ev_chargers", [])}
        current_type_ev_ids = {
            ev_id for ev_id, ev in known_ev_chargers.items() if ev.get("type") == "current"
        }

        lb_loads = lb_cfg.get("loads", [])
        if not lb_loads and not current_type_ev_ids and lb_cfg.get("auto_include_devices", True):
            issues.append(
                {
                    "severity": "error",
                    "message": "load_balancing.enabled but load_balancing.loads is empty",
                    "guidance": "Add at least one entry to load_balancing.loads, or an ev_chargers[] device with type: current.",
                }
            )
        else:
            known_wh_ids = {wh.get("id") for wh in config.get("water_heaters", [])}
            for i, load in enumerate(lb_loads):
                device_type = load.get("device_type", "")
                device_id = load.get("device_id", "")
                if device_type == "ev_charger" and device_id in current_type_ev_ids:
                    issues.append(
                        {
                            "severity": "error",
                            "message": (
                                f"load_balancing.loads[{i}] references EV charger '{device_id}', "
                                "which has type: current"
                            ),
                            "guidance": (
                                "type: current chargers appear in the give-way list "
                                "(load_balancing.give_way_order) when selected and must not "
                                "be listed in load_balancing.loads — remove this entry."
                            ),
                        }
                    )
                elif device_type == "ev_charger" and device_id not in known_ev_chargers:
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"load_balancing.loads[{i}] references unknown EV charger id: '{device_id}'",
                            "guidance": "device_id must match an id in ev_chargers[].",
                        }
                    )
                elif device_type == "water_heater" and device_id not in known_wh_ids:
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"load_balancing.loads[{i}] references unknown water heater id: '{device_id}'",
                            "guidance": "device_id must match an id in water_heaters[].",
                        }
                    )
                issues.extend(_validate_balanced_load_fields(load, i, device_id))
                if device_type == "water_heater":
                    # Phases live on the water_heaters[] device. A leftover key without
                    # a matching device was kept by the migration and is ignored.
                    if "phases" in load and device_id not in known_wh_ids:
                        issues.append(
                            {
                                "severity": "warning",
                                "message": (
                                    f"load_balancing.loads[{i}] ('{device_id}') has phases but "
                                    "no matching water heater"
                                ),
                                "guidance": "Phases of a water heater are set on the water_heaters[] device and ignored here; the heater is treated as wired to all 3 phases until it matches.",
                            }
                        )
                elif not load.get("phases"):
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"load_balancing.loads[{i}] ('{device_id}') has an empty phases list",
                            "guidance": "Set load_balancing.loads[].phases to the phase number(s) this load is wired to, e.g. [1] or [1, 2, 3].",
                        }
                    )

        # give_way_order reference validation (load-balancing-completion 2.1):
        # dangling entries are self-healed away at load time, so these are
        # warnings, not errors.
        give_way_order = lb_cfg.get("give_way_order", [])
        known_load_ids = {
            str(cast("dict[str, Any]", load).get("device_id", ""))
            for load in cast("list[Any]", lb_loads)
            if isinstance(load, dict)
        }
        if isinstance(give_way_order, list):
            for i, entry_raw in enumerate(cast("list[Any]", give_way_order)):
                if not isinstance(entry_raw, dict):
                    continue
                entry = cast("dict[str, Any]", entry_raw)
                kind = str(entry.get("kind", ""))
                entry_id = str(entry.get("id", ""))
                if kind == "charger" and entry_id not in current_type_ev_ids:
                    issues.append(
                        {
                            "severity": "warning",
                            "message": (
                                f"load_balancing.give_way_order[{i}] references charger "
                                f"'{entry_id}', which is not a type: current EV charger"
                            ),
                            "guidance": (
                                "The entry will be dropped automatically — it likely refers "
                                "to a charger that was removed or changed type."
                            ),
                        }
                    )
                elif kind == "shed" and entry_id not in known_load_ids:
                    issues.append(
                        {
                            "severity": "warning",
                            "message": (
                                f"load_balancing.give_way_order[{i}] references shed load "
                                f"'{entry_id}', which has no matching load_balancing.loads entry"
                            ),
                            "guidance": (
                                "The entry will be dropped automatically — add a matching "
                                "loads[] entry or remove it from the give-way list."
                            ),
                        }
                    )

        # Slow executor tick makes fuse protection nearly useless (2.2) —
        # non-blocking: shadow-mode/test setups legitimately run slow.
        interval_seconds = executor_cfg.get("interval_seconds", 300)
        try:
            interval_seconds = int(interval_seconds)
        except (TypeError, ValueError):
            interval_seconds = 300
        if interval_seconds > 15:
            issues.append(
                {
                    "severity": "warning",
                    "message": (
                        f"load_balancing.enabled but executor.interval_seconds is "
                        f"{interval_seconds} s — the balancer reacts and reports only once "
                        "per tick"
                    ),
                    "guidance": (
                        "Set executor.interval_seconds to 15 or less (5 s typical) so the "
                        "load balancer can protect the main fuse in time."
                    ),
                }
            )

    # type: current charger without a SoC sensor (2.3) — plan-time SoC silently
    # assumes 0%, so charging progress and throttling shortfall are untrackable.
    # Warned regardless of load_balancing.enabled: it affects planning too.
    for ev_raw in cast("list[Any]", config.get("ev_chargers", [])):
        if not isinstance(ev_raw, dict):
            continue
        ev = cast("dict[str, Any]", ev_raw)
        if not ev.get("enabled", True):
            continue
        if ev.get("type") == "current" and not ev.get("soc_sensor"):
            charger_name = str(ev.get("name") or ev.get("id", "unknown"))
            issues.append(
                {
                    "severity": "warning",
                    "message": (
                        f"EV charger '{charger_name}' uses dynamic current control but has "
                        "no soc_sensor configured"
                    ),
                    "guidance": (
                        "Darkstar cannot track this car's charging progress or recover "
                        "throttling shortfall (plan-time SoC is assumed 0%). Set the "
                        "charger's SoC sensor in the EV tab."
                    ),
                }
            )

    # excess-pv-priority-dispatch 1.5: validate the priority-ordered sink list
    excess_pv_cfg = executor_cfg.get("excess_pv", {})
    priority_list = excess_pv_cfg.get("priority", [])
    if isinstance(priority_list, list) and priority_list:
        current_type_ev_ids_for_excess_pv: set[str] = set()
        for ev_raw in cast("list[Any]", config.get("ev_chargers", [])):
            if not isinstance(ev_raw, dict):
                continue
            ev = cast("dict[str, Any]", ev_raw)
            if ev.get("type") == "current":
                current_type_ev_ids_for_excess_pv.add(str(ev.get("id")))
        base_reward = float(excess_pv_cfg.get("boost_reward_sek_per_kwh", 0.5) or 0.0)
        effective_rewards: list[float] = []
        for i, entry_raw in enumerate(cast("list[Any]", priority_list)):
            if not isinstance(entry_raw, dict):
                continue
            entry = cast("dict[str, Any]", entry_raw)
            entry_type = str(entry.get("type", ""))
            override = entry.get("reward_sek_per_kwh")

            if entry_type not in ("ev", "water_heater_boost", "custom_entity"):
                issues.append(
                    {
                        "severity": "error",
                        "message": f"executor.excess_pv.priority[{i}] has unknown type: '{entry_type}'",
                        "guidance": "type must be 'ev', 'water_heater_boost', or 'custom_entity'.",
                    }
                )
                continue

            if entry_type == "ev":
                charger_id = entry.get("charger_id")
                if not charger_id or str(charger_id) not in current_type_ev_ids_for_excess_pv:
                    issues.append(
                        {
                            "severity": "error",
                            "message": f"executor.excess_pv.priority[{i}] (type: ev) references unknown or non-current charger_id: '{charger_id}'",
                            "guidance": "charger_id must match an ev_chargers[].id with type: current.",
                        }
                    )
            elif entry_type == "custom_entity" and not entry.get("entity"):
                issues.append(
                    {
                        "severity": "error",
                        "message": f"executor.excess_pv.priority[{i}] (type: custom_entity) is missing 'entity'",
                        "guidance": "Set executor.excess_pv.priority[].entity to the Home Assistant entity ID to toggle.",
                    }
                )

            try:
                effective_rewards.append(
                    float(override) if override is not None else base_reward * (1 - i * 0.15)
                )
            except (TypeError, ValueError):
                effective_rewards.append(base_reward * (1 - i * 0.15))

        # Rank monotonicity: a per-entry override should never exceed an earlier
        # (higher-priority) entry's effective reward — otherwise the solver would
        # prefer the lower-priority sink, inverting the user's intended order.
        for i in range(1, len(effective_rewards)):
            if effective_rewards[i] > max(effective_rewards[:i]):
                issues.append(
                    {
                        "severity": "warning",
                        "message": (
                            f"executor.excess_pv.priority[{i}] has an effective reward "
                            f"({effective_rewards[i]:.3f} {price_unit(config)}) higher than a "
                            "higher-priority entry"
                        ),
                        "guidance": (
                            "A reward_sek_per_kwh override on a lower-priority entry can "
                            "make the solver prefer it over a higher-priority sink. "
                            "Remove the override or lower it to preserve priority order."
                        ),
                    }
                )

    return issues


@router.post(
    "/api/config/reset",
    summary="Reset Configuration",
    description="Resets config.yaml to defaults.",
)
async def reset_config() -> dict[str, str]:
    """Reset to default config."""
    default_cfg = Path("config.default.yaml")
    if default_cfg.exists():

        def reset() -> bool:
            yaml = YAML()
            with default_cfg.open(encoding="utf-8") as handle:
                defaults: Any = yaml.load(handle)  # type: ignore[reportUnknownMemberType]
            return write_config(Path("config.yaml"), defaults, yaml)

        if not await asyncio.to_thread(reset):
            raise HTTPException(
                500, "Config reset failed; verify persistent storage and server logs"
            )
        return {"status": "success"}
    return {"status": "error", "message": "Default config not found"}
