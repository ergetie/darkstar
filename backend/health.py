"""
Health Check System

Centralized health monitoring for Darkstar.
Validates HA connection, entity availability, config validity, and planner metrics via SQLite.
"""

import asyncio
import logging
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, cast

import httpx
import pytz
import yaml

from backend.core.secrets import load_yaml
from backend.exceptions import PVForecastError

logger = logging.getLogger(__name__)

# REV F60: Forecast error tracking (like executor's recent_errors)
# Phase 8: Thread-safe access with lock
_forecast_errors: deque[dict[str, Any]] = deque(maxlen=10)
_forecast_status: str = "ok"  # "ok", "degraded", "error"
_forecast_lock: threading.Lock = threading.Lock()

# Share of estimated horizon slots above which the PV forecast banner turns critical
HEALTH_CHECK_TIMEOUT_S = 15.0
PV_ESTIMATED_CRITICAL_FRACTION = 0.5

# PV site sanity: the ratio is slow-moving, so it is computed at most this often.
PV_SITE_RATIO_CACHE_SECONDS = 6 * 3600.0
# After a failed computation, do not retry on every health poll.
PV_SITE_RATIO_RETRY_SECONDS = 600.0
# (monotonic time computed, ratio or None when there is not enough evidence)
_pv_site_ratio_cache: tuple[float, float | None] | None = None


# Battery warnings (capacity change, low delivered power) move slowly: computed at most this often.
BATTERY_WARNING_CACHE_SECONDS = 6 * 3600.0
BATTERY_WARNING_RETRY_SECONDS = 600.0
_battery_warning_cache: tuple[float, list[Any]] | None = None


def get_cached_pv_site_ratio() -> float | None:
    """The last computed PV site ratio, regardless of age (None if unknown)."""
    return _pv_site_ratio_cache[1] if _pv_site_ratio_cache is not None else None


# REV F65 Phase 5b: Load forecast status tracking
_load_forecast_status: str = "ok"  # "ok", "degraded"
_load_forecast_reason: str = ""  # "ml", "baseline", "demo", ""
_load_forecast_detail: str = ""  # e.g. which sensor's data was discarded, and why
_load_forecast_lock: threading.Lock = threading.Lock()


def record_forecast_error(error: Exception, context: dict[str, Any] | None = None) -> None:
    """Record a forecast error for health monitoring.

    Args:
        error: The exception that occurred
        context: Additional context about the forecast attempt
    """
    global _forecast_status

    error_entry: dict[str, Any] = {
        "timestamp": datetime.now(pytz.UTC).isoformat(),
        "type": type(error).__name__,
        "message": str(error),
        "context": context or {},
    }

    if isinstance(error, PVForecastError):
        error_entry["solar_arrays"] = getattr(error, "solar_arrays", 0)  # type: ignore[dict-item]
        error_entry["details"] = getattr(error, "details", {})  # type: ignore[dict-item]

    with _forecast_lock:
        _forecast_status = "error" if isinstance(error, PVForecastError) else "degraded"
        _forecast_errors.append(error_entry)

    logger.error("Forecast error recorded: %s", error_entry["message"])


def clear_forecast_errors() -> None:
    """Clear forecast errors (called after successful forecast)."""
    global _forecast_status
    with _forecast_lock:
        _forecast_errors.clear()
        _forecast_status = "ok"


def get_forecast_errors(limit: int = 5) -> list[dict[str, Any]]:
    """Get recent forecast errors (newest first)."""
    with _forecast_lock:
        return list(_forecast_errors)[-limit:]


def get_forecast_status() -> dict[str, Any]:
    """Get current forecast health status."""
    with _forecast_lock:
        return {
            "status": _forecast_status,
            "last_errors": list(_forecast_errors)[-5:],
            "error_count": len(_forecast_errors),
        }


def set_load_forecast_status(status: str, reason: str = "", detail: str = "") -> None:
    """Set load forecast status for health monitoring.

    Args:
        status: "ok" or "degraded"
        reason: "ml" (ML models working), "baseline" (using baseline avg),
                "demo" (using demo data), "no_ml" (ML unavailable but data exists),
                "stale" (stored load profile used, history could not be fetched),
                "partial" (load profile built from only some of the history days)
        detail: optional specifics, e.g. which sensor's data was discarded and why
                (distinguishes "sensor not configured" from "sensor configured but
                data discarded as implausible")
    """
    global _load_forecast_status, _load_forecast_reason, _load_forecast_detail
    with _load_forecast_lock:
        _load_forecast_status = status
        _load_forecast_reason = reason
        _load_forecast_detail = detail

    if status == "degraded":
        logger.warning(f"Load forecast degraded: {reason}" + (f" ({detail})" if detail else ""))


def get_load_forecast_status() -> dict[str, Any]:
    """Get current load forecast health status."""
    with _load_forecast_lock:
        return {
            "status": _load_forecast_status,
            "reason": _load_forecast_reason,
            "detail": _load_forecast_detail,
        }


def clear_load_forecast_status() -> None:
    """Clear load forecast degraded status (called after successful ML forecast)."""
    global _load_forecast_status, _load_forecast_reason, _load_forecast_detail
    with _load_forecast_lock:
        _load_forecast_status = "ok"
        _load_forecast_reason = ""
        _load_forecast_detail = ""


# Reasons set by the Home Assistant load-profile path (``get_load_profile_from_ha``).
# The ML forecast owns the others ("baseline", "no_ml") and must not be cleared by it.
_HA_LOAD_PROFILE_REASONS = frozenset({"stale", "partial", "demo"})


def clear_ha_load_profile_status() -> None:
    """Clear a degraded status set by the HA load-profile path, leaving ML-owned ones."""
    global _load_forecast_status, _load_forecast_reason, _load_forecast_detail
    with _load_forecast_lock:
        if _load_forecast_reason in _HA_LOAD_PROFILE_REASONS:
            _load_forecast_status = "ok"
            _load_forecast_reason = ""
            _load_forecast_detail = ""


@dataclass
class HealthIssue:
    """A single health issue with guidance."""

    category: str  # "ha_connection", "entity", "config", "planner", "executor"
    severity: str  # "critical", "warning", "info"
    message: str  # User-friendly message
    guidance: str  # How to fix
    entity_id: str | None = None  # Specific entity involved (if applicable)
    code: str | None = None  # Machine-readable error code
    details: dict[str, Any] | None = None  # Structured diagnostic data
    retry_in_s: int | None = None  # Seconds until next planner retry
    config_blocking: bool = False  # True when the error requires a config change to resolve
    acknowledge_id: str | None = None  # Set when the user may acknowledge (hide) this issue

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {
            "category": self.category,
            "severity": self.severity,
            "message": self.message,
            "guidance": self.guidance,
        }
        if self.entity_id is not None:
            d["entity_id"] = self.entity_id
        if self.code is not None:
            d["code"] = self.code
        if self.details is not None:
            d["details"] = self.details
        if self.retry_in_s is not None:
            d["retry_in_s"] = self.retry_in_s
        if self.config_blocking:
            d["config_blocking"] = True
        if self.acknowledge_id is not None:
            d["acknowledge_id"] = self.acknowledge_id
        return d


@dataclass
class HealthStatus:
    """Overall system health status."""

    healthy: bool
    issues: list[HealthIssue] = field(default_factory=list[HealthIssue])
    checked_at: str = ""

    def __post_init__(self):
        if not self.checked_at:
            self.checked_at = datetime.now(pytz.UTC).isoformat()

    def to_dict(self) -> dict[str, Any]:
        return {
            "healthy": self.healthy,
            "issues": [issue.to_dict() for issue in self.issues],
            "checked_at": self.checked_at,
            "critical_count": len([i for i in self.issues if i.severity == "critical"]),
            "warning_count": len([i for i in self.issues if i.severity == "warning"]),
        }


class HealthChecker:
    """
    Comprehensive system health checker.

    Validates:
    - Home Assistant connection
    - Configured entity availability
    - Config file validity
    """

    def __init__(self, config_path: str = "config.yaml"):
        self.config_path = Path(config_path)
        self._config: dict[str, Any] = {}
        self._secrets: dict[str, Any] = {}

    def check_planner(self) -> list[HealthIssue]:
        """Check planner service health from last error state and plan save status."""
        issues = self._check_planner_run_state()
        issues.extend(self._check_plan_store())
        return issues

    def _check_plan_store(self) -> list[HealthIssue]:
        """Warn while the latest plan could not be stored to slot_plans.

        Independent of the planner run state: a failed save does not fail the run.
        """
        try:
            from planner.errors import PlannerErrorCode, fix_hints, user_message
            from planner.plan_store_status import get_plan_store_failure

            failure = get_plan_store_failure()
            if failure is None:
                return []

            code = PlannerErrorCode.PLAN_STORE_FAILED
            return [
                HealthIssue(
                    category="planner",
                    severity="warning",
                    message=user_message(code),
                    guidance=fix_hints(code)[0],
                    code=code.value,
                    details={
                        "error": failure.summary,
                        "failed_at": failure.failed_at.isoformat(),
                    },
                )
            ]
        except Exception as e:
            logger.debug("Could not check plan store status: %s", e)
            return []

    def _check_planner_run_state(self) -> list[HealthIssue]:
        """Check planner service health from last error state."""
        issues: list[HealthIssue] = []

        try:
            from backend.services.planner_service import planner_service
            from planner.errors import fix_hints, is_config_blocking, user_message

            if planner_service.retry_suspended is True:
                code = planner_service.last_error_code
                if code is None:
                    issues.append(
                        HealthIssue(
                            category="planner",
                            severity="critical",
                            message="Automatic planning is suspended",
                            guidance=(
                                "Planning will retry automatically after the suspension ceiling "
                                "or when settings are saved."
                            ),
                        )
                    )
                    return issues

                issues.append(
                    HealthIssue(
                        category="planner",
                        severity="critical",
                        message=user_message(code),
                        guidance=(fix_hints(code) or [""])[0],
                        code=code.value,
                        details=planner_service.last_error_details,
                        retry_in_s=None,
                        config_blocking=is_config_blocking(code),
                    )
                )
                return issues

            if planner_service.last_error_code is None:
                return issues

            code = planner_service.last_error_code
            severity = "critical" if is_config_blocking(code) else "warning"
            hints = fix_hints(code)

            issues.append(
                HealthIssue(
                    category="planner",
                    severity=severity,
                    message=user_message(code),
                    guidance=hints[0] if hints else "",
                    code=code.value,
                    details=planner_service.last_error_details,
                    retry_in_s=planner_service.retry_in_s,
                    config_blocking=is_config_blocking(code),
                )
            )
        except Exception as e:
            logger.debug("Could not check planner health: %s", e)

        return issues

    async def check_all(self) -> HealthStatus:
        """Run all health checks and return combined status."""
        issues: list[HealthIssue] = []

        # Load config first (needed for other checks)
        config_issues = self.check_config_validity()
        issues.extend(config_issues)

        # If config is valid, proceed with other checks
        if not any(i.category == "config" and i.severity == "critical" for i in issues):
            issues.extend(await self.check_ha_connection())

            # Only check entities if HA is connected
            if not any(i.category == "ha_connection" for i in issues):
                issues.extend(await self.check_entities())
                issues.extend(await self.check_program_times())

        # Check executor health
        issues.extend(self.check_executor())

        # Check recorder health (REV // Complete Cost Reality Fix)
        issues.extend(self.check_recorder())

        # Check the live-update websocket listener (fail-open, warning only)
        issues.extend(self.check_ha_socket())

        # Check forecast health (REV F60)
        issues.extend(self.check_forecast())

        # Check load forecast health (REV F65 Phase 5c)
        issues.extend(self.check_load_forecast())

        # Check planner health (error codes + retry policy)
        issues.extend(self.check_planner())

        # Informational PV site plausibility notice (fail-open)
        issues.extend(await self.check_pv_site_sanity())

        # Warn-only battery checks: capacity change, low delivered power (fail-open)
        issues.extend(await self.check_battery_warnings())

        # Runtime invariant monitors (stabilization-review-2) — fail-open
        issues.extend(self.check_monitors())

        # Determine overall health
        has_critical = any(i.severity == "critical" for i in issues)
        healthy = not has_critical

        return HealthStatus(healthy=healthy, issues=issues)

    async def _pv_site_ratio(self) -> float | None:
        """Recorded PV / baseline on clear days, cached for PV_SITE_RATIO_CACHE_SECONDS."""
        global _pv_site_ratio_cache
        cached = _pv_site_ratio_cache
        if cached is not None and time.monotonic() - cached[0] < PV_SITE_RATIO_CACHE_SECONDS:
            return cached[1]

        from backend.core.forecasts import get_forecast_db_path
        from backend.learning.pv_site_sanity import compute_pv_site_ratio
        from backend.learning.store import LearningStore

        db_path = get_forecast_db_path()
        if not Path(db_path).exists():
            return None
        store = LearningStore(
            db_path, pytz.timezone(str(self._config.get("timezone", "Europe/Stockholm")))
        )
        try:
            result = await compute_pv_site_ratio(store, self._config)
        except Exception:
            # Back-dated so the failure expires after PV_SITE_RATIO_RETRY_SECONDS.
            stamp = time.monotonic() - (PV_SITE_RATIO_CACHE_SECONDS - PV_SITE_RATIO_RETRY_SECONDS)
            _pv_site_ratio_cache = (stamp, None)
            raise
        finally:
            await store.close()
        ratio = result[0] if result is not None else None
        _pv_site_ratio_cache = (time.monotonic(), ratio)
        return ratio

    async def check_pv_site_sanity(self) -> list[HealthIssue]:
        """Informational notice when recorded PV is implausible on clear days.

        The user can acknowledge it; it then stays hidden unless the ratio gets clearly worse
        or crosses to the other side of the plausible range. Never raises.
        """
        try:
            from backend.core.onboarding_state import clear_acknowledged_warning, read_state
            from backend.learning.pv_site_sanity import (
                NOTICE_HIGH,
                NOTICE_LOW,
                notice_code,
                should_show,
            )

            ratio = await self._pv_site_ratio()
            if ratio is None:
                return []

            code = notice_code(ratio)
            acknowledged = read_state().acknowledged_warnings
            if code is None:
                # Back inside the plausible range: a later recurrence must be shown again.
                for notice_id in (NOTICE_LOW, NOTICE_HIGH):
                    if notice_id in acknowledged:
                        clear_acknowledged_warning(notice_id)
                return []

            # Crossing to the other side of the range makes the notice new again.
            other = NOTICE_HIGH if code == NOTICE_LOW else NOTICE_LOW
            if other in acknowledged:
                clear_acknowledged_warning(other)
            if not should_show(ratio, acknowledged.get(code)):
                return []

            percent = round(ratio * 100)
            if code == NOTICE_LOW:
                message = (
                    "Your solar panels produce much less than forecast on clear days "
                    f"(about {percent} % of forecast)."
                )
                guidance = (
                    "This can be shading, a wrong panel setting, or a missing string. "
                    "Darkstar still learns and adjusts the forecast."
                )
            else:
                message = (
                    "Your solar panels produce much more than forecast on clear days "
                    f"(about {percent} % of forecast)."
                )
                guidance = (
                    "This can be panels set up smaller than they really are, or production "
                    "measured twice. Darkstar still learns and adjusts the forecast."
                )
            return [
                HealthIssue(
                    category="forecast",
                    severity="info",
                    message=message,
                    guidance=guidance,
                    code=code,
                    acknowledge_id=code,
                )
            ]
        except Exception as e:
            logger.debug("Could not check PV site sanity: %s", e)
            return []

    async def check_battery_warnings(self) -> list[HealthIssue]:
        """Snoozable warnings when measured battery capacity or power departs from the plan.

        Warn-only: nothing is changed. Cached like the PV site ratio. Never raises.
        """
        try:
            system = self._config.get("system")
            if isinstance(system, dict) and not cast("dict[str, Any]", system).get(
                "has_battery", True
            ):
                return []
            return await self._battery_warning_issues()
        except Exception as e:
            logger.debug("Could not check battery warnings: %s", e)
            return []

    async def _battery_warning_issues(self) -> list[HealthIssue]:
        global _battery_warning_cache
        cached = _battery_warning_cache
        if cached is not None and time.monotonic() - cached[0] < BATTERY_WARNING_CACHE_SECONDS:
            return cast("list[HealthIssue]", cached[1])

        from backend.core.forecasts import get_forecast_db_path
        from backend.learning.battery_warnings import (
            CAPACITY_WINDOW_COUNT,
            CAPACITY_WINDOW_DAYS,
            POWER_WINDOW_DAYS,
            capacity_change_warning,
            power_shortfall_warning,
        )
        from backend.learning.learned_parameters import resolve_effective_config
        from backend.learning.store import LearningStore
        from planner.solver.adapter import config_to_kepler_config

        db_path = get_forecast_db_path()
        if not Path(db_path).exists():
            return []
        tz = pytz.timezone(str(self._config.get("timezone", "Europe/Stockholm")))
        now = datetime.now(tz)
        try:
            effective, _ = await resolve_effective_config(self._config, db_path, now)
            kepler = config_to_kepler_config(effective)
            start = tz.localize(
                datetime.combine(
                    now.date() - timedelta(days=CAPACITY_WINDOW_COUNT * CAPACITY_WINDOW_DAYS + 2),
                    datetime.min.time(),
                )
            )
            store = LearningStore(db_path, tz)
            try:
                rows = await store.get_slot_observation_rows(start, now)
                plans = await store.get_plans_range(now - timedelta(days=POWER_WINDOW_DAYS))
            finally:
                await store.close()
            capacity = await asyncio.to_thread(capacity_change_warning, rows, kepler, now)
            shortfalls = await asyncio.to_thread(power_shortfall_warning, rows, plans, kepler, now)
        except Exception:
            # Back-dated so the failure expires after BATTERY_WARNING_RETRY_SECONDS.
            stamp = time.monotonic() - (
                BATTERY_WARNING_CACHE_SECONDS - BATTERY_WARNING_RETRY_SECONDS
            )
            _battery_warning_cache = (stamp, [])
            raise

        issues: list[HealthIssue] = []
        guidance_unchanged = "Darkstar does not change this setting by itself."
        if capacity is not None:
            issues.append(
                HealthIssue(
                    category="battery",
                    severity="warning",
                    message=(
                        f"Measured battery capacity changed: about {capacity.latest_kwh[0]:.0f} kWh "
                        f"over the last two weeks, was about {capacity.baseline_kwh:.0f} kWh before "
                        f"(configured {capacity.configured_kwh:.0f} kWh)."
                    ),
                    guidance=(
                        "A battery module may be offline, or the capacity setting may be wrong. "
                        + guidance_unchanged
                    ),
                    code="battery_capacity_change",
                    details={
                        "baseline_kwh": round(capacity.baseline_kwh, 1),
                        "latest_kwh": [round(v, 1) for v in capacity.latest_kwh],
                        "configured_kwh": capacity.configured_kwh,
                    },
                )
            )
        for shortfall in shortfalls:
            verb = "charges" if shortfall.direction == "charge" else "discharges"
            issues.append(
                HealthIssue(
                    category="battery",
                    severity="warning",
                    message=(
                        f"The battery {verb} slower than planned: the plan asked for about "
                        f"{shortfall.planned_kw:.1f} kW, the battery delivered about "
                        f"{shortfall.delivered_kw:.1f} kW "
                        f"({shortfall.slots} slots in the last 14 days)."
                    ),
                    guidance=(
                        "Check the battery's power limits and its state (temperature, modules, "
                        "inverter settings). " + guidance_unchanged
                    ),
                    code=f"battery_{shortfall.direction}_power_shortfall",
                    details={
                        "direction": shortfall.direction,
                        "planned_kw": round(shortfall.planned_kw, 2),
                        "delivered_kw": round(shortfall.delivered_kw, 2),
                        "limit_kw": shortfall.limit_kw,
                        "slots": shortfall.slots,
                    },
                )
            )
        _battery_warning_cache = (time.monotonic(), issues)
        return issues

    def check_monitors(self) -> list[HealthIssue]:
        """Surface active invariant violations from the runtime monitors."""
        issues: list[HealthIssue] = []
        try:
            from backend.monitors import invariant_monitors

            for d in invariant_monitors.health_issues():
                issues.append(
                    HealthIssue(
                        category=d["category"],
                        severity=d["severity"],
                        message=d["message"],
                        guidance=d["guidance"],
                        code=d.get("code"),
                        details=d.get("details"),
                    )
                )
        except Exception as e:
            logger.debug("Could not check invariant monitors: %s", e)
        return issues

    def check_config_validity(self) -> list[HealthIssue]:
        """Validate config.yaml exists and has required structure."""
        issues: list[HealthIssue] = []

        # Load config
        if not self.config_path.exists():
            issues.append(
                HealthIssue(
                    category="config",
                    severity="critical",
                    message="Configuration file not found",
                    guidance=(
                        f"Copy config.default.yaml to {self.config_path} "
                        "and configure your settings."
                    ),
                )
            )
            return issues

        try:
            self._config = load_yaml(str(self.config_path)) or {}
        except yaml.YAMLError as e:
            issues.append(
                HealthIssue(
                    category="config",
                    severity="critical",
                    message=f"Invalid YAML syntax in config file: {e}",
                    guidance=(
                        "Fix the YAML syntax error in config.yaml. "
                        "Check for incorrect indentation or special characters."
                    ),
                )
            )
            return issues

        # Load secrets
        secrets_path = Path("secrets.yaml")
        if not secrets_path.exists():
            issues.append(
                HealthIssue(
                    category="config",
                    severity="critical",
                    message="Secrets file not found",
                    guidance=(
                        "Create secrets.yaml with your Home Assistant URL and token. "
                        "See README for format."
                    ),
                )
            )
        else:
            try:
                self._secrets = load_yaml("secrets.yaml") or {}
            except yaml.YAMLError as e:
                issues.append(
                    HealthIssue(
                        category="config",
                        severity="critical",
                        message=f"Invalid YAML syntax in secrets file: {e}",
                        guidance="Fix the YAML syntax error in secrets.yaml.",
                    )
                )

        # Validate required config sections
        issues.extend(self._validate_config_structure())

        return issues

    def _vacation_config_issues(self) -> list[HealthIssue]:
        from backend.core.vacation import config_timezone, parse_local_datetime

        issues: list[HealthIssue] = []
        sensors: Any = self._config.get("input_sensors") or {}
        entity: Any = (
            cast("dict[str, Any]", sensors).get("vacation_mode")
            if isinstance(sensors, dict)
            else None
        )
        if isinstance(entity, str) and entity:
            domain = entity.split(".", 1)[0]
            if domain not in ("input_boolean", "switch"):
                issues.append(
                    HealthIssue(
                        category="config",
                        severity="warning",
                        message=f"Vacation entity {entity} cannot be turned off by Darkstar",
                        guidance=(
                            "Darkstar can only switch input_boolean or switch entities. Use one "
                            "of those for input_sensors.vacation_mode, or turn vacation off in "
                            "Home Assistant."
                        ),
                        entity_id=entity,
                        code="VACATION_ENTITY_READ_ONLY",
                    )
                )

        water: Any = self._config.get("water_heating") or {}
        vacation: Any = (
            cast("dict[str, Any]", water).get("vacation_mode") if isinstance(water, dict) else None
        )
        if isinstance(vacation, dict):
            tz = config_timezone(self._config)
            window = cast("dict[str, Any]", vacation)
            problem: str | None = None
            try:
                start = parse_local_datetime(window.get("start"), tz)
                end = parse_local_datetime(window.get("end"), tz)
                if start is not None and end is not None and end <= start:
                    problem = "end is not after start"
            except ValueError as exc:
                problem = str(exc)
            if problem:
                issues.append(
                    HealthIssue(
                        category="config",
                        severity="warning",
                        message=f"Vacation window is invalid: {problem}",
                        guidance=(
                            "Set water_heating.vacation_mode.start and .end as local "
                            "YYYY-MM-DDTHH:MM with end after start, or clear both. Until fixed "
                            "the window is ignored."
                        ),
                        code="VACATION_WINDOW_INVALID",
                    )
                )
        return issues

    def _validate_config_structure(self) -> list[HealthIssue]:
        """Validate config has required sections and correct types."""
        issues: list[HealthIssue] = []

        if not self._config:
            return issues

        # Check input_sensors section exists
        if not self._config.get("input_sensors"):
            issues.append(
                HealthIssue(
                    category="config",
                    severity="warning",
                    message="No input_sensors configured",
                    guidance=(
                        "Add input_sensors section to config.yaml "
                        "to enable Home Assistant integration."
                    ),
                )
            )

        # Validate HA secrets
        if self._secrets:
            ha_config = self._secrets.get("home_assistant", {})
            if not ha_config.get("url"):
                issues.append(
                    HealthIssue(
                        category="config",
                        severity="critical",
                        message="Home Assistant URL not configured",
                        guidance=(
                            "Add home_assistant.url to secrets.yaml "
                            "(e.g., http://homeassistant.local:8123)"
                        ),
                    )
                )
            if not ha_config.get("token"):
                issues.append(
                    HealthIssue(
                        category="config",
                        severity="critical",
                        message="Home Assistant token not configured",
                        guidance=(
                            "Add home_assistant.token to secrets.yaml. "
                            "Generate a Long-Lived Access Token in HA."
                        ),
                    )
                )

        # REV LCL01: Validate system profile toggle consistency
        system_cfg = self._config.get("system", {})
        battery_cfg = self._config.get("battery", {})

        # Battery misconfiguration = critical (breaks MILP solver)
        if system_cfg.get("has_battery", True):
            capacity = battery_cfg.get("capacity_kwh", 0)
            try:
                capacity = float(capacity) if capacity else 0.0
            except (ValueError, TypeError):
                capacity = 0.0
            if capacity <= 0:
                issues.append(
                    HealthIssue(
                        category="config",
                        severity="critical",
                        message="Battery enabled but capacity not configured",
                        guidance=(
                            "Set battery.capacity_kwh to your battery's capacity (e.g., 27.0), "
                            "or set system.has_battery to false."
                        ),
                    )
                )

        # Water heater misconfiguration = warning (feature disabled, not broken)
        if system_cfg.get("has_water_heater", True):
            water_heaters = self._config.get("water_heaters", [])
            has_power = any(
                h.get("enabled", True) and float(h.get("power_kw", 0) or 0) > 0
                for h in water_heaters
            )
            if not has_power:
                issues.append(
                    HealthIssue(
                        category="config",
                        severity="warning",
                        message="Water heater enabled but power not configured",
                        guidance="Set water_heaters[].power_kw to your heater's power (e.g., 3.0), "
                        "or set system.has_water_heater to false.",
                    )
                )

        # Vacation setup (water heating only): the HA entity must be switchable by
        # Darkstar, and a configured window must parse with end after start.
        if system_cfg.get("has_water_heater", True):
            issues.extend(self._vacation_config_issues())

        # Solar misconfiguration = warning (PV forecasts will be zero)
        if system_cfg.get("has_solar", True):
            solar_arrays: list[dict[str, Any]] = system_cfg.get("solar_arrays", []) or []
            has_kwp = any(float(a.get("kwp", 0) or 0) > 0 for a in solar_arrays)
            # An empty list is a valid zero-PV configuration; only arrays that exist
            # but have no positive kWp look like a misconfiguration.
            if solar_arrays and not has_kwp:
                issues.append(
                    HealthIssue(
                        category="config",
                        severity="warning",
                        message="Solar enabled but panel size not configured",
                        guidance="Set system.solar_arrays[].kwp to your PV capacity (e.g., 10.0), "
                        "or set system.has_solar to false.",
                    )
                )

        # REV F61: Check for deprecated executor.ev_charger.penalty_levels
        executor_cfg = self._config.get("executor", {})
        ev_cfg = executor_cfg.get("ev_charger", {})
        if ev_cfg.get("penalty_levels"):
            issues.append(
                HealthIssue(
                    category="config",
                    severity="warning",
                    message="Deprecated setting: executor.ev_charger.penalty_levels",
                    guidance="This setting is deprecated and ignored. Use per-charger penalty levels in the EV Chargers section instead (accessible in Settings > Parameters).",
                )
            )

        # Task 10.3: Detect deprecated executor.ev_charger section (switch_entity, replan_*)
        # These fields have moved to per-device ev_chargers[].switch_entity etc.
        deprecated_executor_ev_fields = [
            k
            for k in ("switch_entity", "replan_on_plugin", "replan_on_unplug")
            if ev_cfg.get(k) not in (None, "", False)
        ]
        if deprecated_executor_ev_fields:
            issues.append(
                HealthIssue(
                    category="config",
                    severity="warning",
                    message=(
                        f"Deprecated setting(s) in executor.ev_charger: "
                        f"{', '.join(deprecated_executor_ev_fields)}"
                    ),
                    guidance=(
                        "These fields have moved to per-device settings in ev_chargers[]. "
                        "Run config migration (Settings > Advanced > Migrate Config) or manually "
                        "move them to each charger's switch_entity / replan_on_plugin / replan_on_unplug field."
                    ),
                )
            )

        return issues

    async def check_ha_connection(
        self, connection: dict[str, Any] | None = None
    ) -> list[HealthIssue]:
        """Check if Home Assistant is reachable."""
        issues: list[HealthIssue] = []

        if connection is None and not self._secrets:
            return issues  # Already reported in config check

        ha_config = (
            connection if connection is not None else self._secrets.get("home_assistant", {})
        )
        url = ha_config.get("url", "").rstrip("/")
        token = ha_config.get("token", "")

        if not url or not token:
            return issues  # Already reported in config check

        try:
            from backend.core.ha_client import get_ha_http_client

            client = get_ha_http_client()
            response = await client.get(
                f"{url}/api/",
                headers={"Authorization": f"Bearer {token}"},
                timeout=10.0,
            )

            if response.status_code == 401:
                issues.append(
                    HealthIssue(
                        category="ha_connection",
                        severity="critical",
                        message="Home Assistant authentication failed",
                        guidance=(
                            "Your HA token is invalid or expired. "
                            "Generate a new Long-Lived Access Token in HA → Profile → Security."
                        ),
                    )
                )
            elif response.status_code != 200:
                issues.append(
                    HealthIssue(
                        category="ha_connection",
                        severity="critical",
                        message=f"Home Assistant returned error: HTTP {response.status_code}",
                        guidance="Check that your Home Assistant URL is correct and HA is running.",
                    )
                )

        except httpx.TimeoutException:
            issues.append(
                HealthIssue(
                    category="ha_connection",
                    severity="critical",
                    message="Home Assistant connection timed out",
                    guidance="Home Assistant is slow or unreachable. Check network connectivity.",
                )
            )
        except httpx.RequestError as e:
            issues.append(
                HealthIssue(
                    category="ha_connection",
                    severity="critical",
                    message=f"Cannot connect to Home Assistant: {e}",
                    guidance=f"Check that Home Assistant is running and reachable at {url}",
                )
            )
        except Exception as e:
            issues.append(
                HealthIssue(
                    category="ha_connection",
                    severity="critical",
                    message=f"Unexpected error connecting to HA: {e}",
                    guidance="Check your network and Home Assistant configuration.",
                )
            )

        return issues

    async def check_entities(self) -> list[HealthIssue]:
        """Check if configured entities exist in Home Assistant."""
        issues: list[HealthIssue] = []

        if not self._config or not self._secrets:
            return issues

        ha_config = self._secrets.get("home_assistant", {})
        url = ha_config.get("url", "").rstrip("/")
        token = ha_config.get("token", "")

        if not url or not token:
            return issues

        # Feature flags
        system_cfg = self._config.get("system", {})
        has_battery = system_cfg.get("has_battery", True)
        has_water_heater = system_cfg.get("has_water_heater", True)
        has_solar = system_cfg.get("has_solar", True)

        # Collect all entity IDs from config with feature context
        # (entity_id, config_key, required)
        entities_to_check: list[tuple[str, str, bool]] = []

        # Input sensors
        input_sensors = self._config.get("input_sensors", {})

        # Grid meter configuration
        grid_meter_type = system_cfg.get("grid_meter_type", "net")
        is_net_metering = grid_meter_type == "net"

        # Define which sensors are HARD requirements for core functionality
        # If False, a missing entity is a WARNING, not a CRITICAL error.
        # NOTE: today_* sensors are DEPRECATED (v2.6.1-beta) - energy data comes from DB

        sensor_requirements = {
            # Core energy sensors (CRITICAL)
            "battery_soc": has_battery,
            "load_power": True,
            "pv_power": has_solar,
            "grid_power": is_net_metering,
            "grid_import_power": not is_net_metering,
            "grid_export_power": not is_net_metering,
            # Features (WARNING if missing but enabled)
            # ARC15: water_power and water_heater_consumption removed - now in water_heaters[]
            "alarm_state": False,  # Optional
            "vacation_mode": False,  # Optional
        }

        # Sensors that should be completely skipped if not relevant for current meter type
        sensors_to_skip = []
        if is_net_metering:
            sensors_to_skip = ["grid_import_power", "grid_export_power"]
        else:
            sensors_to_skip = ["grid_power"]

        for key, entity_id in input_sensors.items():
            if key in sensors_to_skip:
                continue

            if entity_id and isinstance(entity_id, str):
                # Is this sensor tied to a hardware toggle?
                hardware_enabled = sensor_requirements.get(key, True)

                # Skip checking if hardware is disabled
                if hardware_enabled is False and key in ["battery_soc", "pv_power"]:
                    continue

                entities_to_check.append((entity_id, f"input_sensors.{key}", hardware_enabled))

        # Executor entities
        executor = self._config.get("executor", {})
        if executor:
            # Inverter entities - Require has_battery
            if has_battery:
                inverter = executor.get("inverter", {})
                for key in [
                    "work_mode_entity",
                    "grid_charging_entity",
                    "max_charging_current_entity",
                    "max_discharging_current_entity",
                ]:
                    entity_id = inverter.get(key)
                    if entity_id:
                        entities_to_check.append((entity_id, f"executor.inverter.{key}", True))

                # Check soc_target_entity (requires battery)
                soc_target = executor.get("soc_target_entity")
                if soc_target:
                    entities_to_check.append((soc_target, "executor.soc_target_entity", True))

            # ARC15: Water heater sensors now in water_heaters[] array
            # Per-heater checks are handled below

            # General toggle entities - Always check
            for key in ["automation_toggle_entity"]:
                entity_id = executor.get(key)
                if entity_id:
                    entities_to_check.append((entity_id, f"executor.{key}", True))

        # NEW: Check for MISSING required sensors that aren't even in input_sensors
        for req_key, is_required in sensor_requirements.items():
            if is_required and req_key not in input_sensors:
                # Core sensor is missing from config entirely
                issues.append(
                    HealthIssue(
                        category="config",
                        severity="critical",
                        message=f"Missing required sensor: {req_key}",
                        guidance=(
                            f"Add '{req_key}' to input_sensors in config.yaml. "
                            f"This is required for {grid_meter_type} metering."
                        ),
                    )
                )

        # ARC15: Per-heater health checks for water_heaters[] array
        if has_water_heater:
            water_heaters = self._config.get("water_heaters", [])
            for idx, heater in enumerate(water_heaters):
                if heater.get("enabled", True):
                    heater_name = heater.get("name", f"Water Heater {idx + 1}")
                    if not heater.get("sensor"):
                        issues.append(
                            HealthIssue(
                                category="config",
                                severity="warning",
                                message=f"Water heater '{heater_name}' missing power sensor",
                                guidance=(
                                    f"Add 'sensor' to water_heaters[{idx}] in config.yaml "
                                    f"for power monitoring and load disaggregation."
                                ),
                            )
                        )

        # Check each entity concurrently using asyncio.gather
        headers = {"Authorization": f"Bearer {token}"}

        async def check_single_entity(entity_data: tuple[str, str, bool]) -> HealthIssue | None:
            """Check a single entity and return a HealthIssue if there's a problem."""
            entity_id, config_key, is_required = entity_data
            try:
                from backend.core.ha_client import get_ha_http_client

                client = get_ha_http_client()
                response = await client.get(
                    f"{url}/api/states/{entity_id}",
                    headers=headers,
                    timeout=5.0,
                )

                if response.status_code == 404:
                    # Downgrade severity if not a hard requirement
                    severity = "critical" if is_required else "warning"
                    return HealthIssue(
                        category="entity",
                        severity=severity,
                        message=f"Entity not found: {entity_id}",
                        guidance=(
                            f"Check that '{entity_id}' exists in Home Assistant. "
                            f"Update {config_key} in config.yaml if renamed."
                        ),
                        entity_id=entity_id,
                    )
                elif response.status_code == 200:
                    # Check for unavailable state
                    state_data = response.json()
                    state_value = state_data.get("state")
                    if state_value == "unavailable":
                        return HealthIssue(
                            category="entity",
                            severity="warning",
                            message=f"Entity unavailable: {entity_id}",
                            guidance=(
                                f"The entity '{entity_id}' exists but is "
                                "currently unavailable. Check your device/integration."
                            ),
                            entity_id=entity_id,
                        )
            except httpx.RequestError:
                # Connection issues already reported in check_ha_connection
                pass
            return None

        # Run all entity checks concurrently
        entity_results = await asyncio.gather(
            *[check_single_entity(entity_data) for entity_data in entities_to_check],
            return_exceptions=True,
        )

        # Collect results (filter out None and exceptions)
        for result in entity_results:
            if isinstance(result, HealthIssue):
                issues.append(result)
            elif isinstance(result, Exception):
                # Log unexpected errors but don't fail the entire health check
                logger.debug(f"Unexpected error checking entity: {result}")

        return issues

    async def check_program_times(self) -> list[HealthIssue]:
        """Deye only: warn when Time of Use program times are not all 00:00.

        Darkstar writes program 6 SoC, which is only active all day when every
        program time is 00:00. Unverifiable setups (helper entity, missing or
        unavailable time entities) produce no issue; the setup notice in the UI
        covers that case.
        """
        from backend.core.program_times import (
            PROGRAM_TIMES_PROFILE,
            configured_soc_target,
            verify_program_times,
        )

        system_cfg = cast("dict[str, Any]", self._config.get("system") or {})
        if system_cfg.get("inverter_profile") != PROGRAM_TIMES_PROFILE:
            return []
        if not system_cfg.get("has_battery", True):
            return []
        ha_config = cast("dict[str, Any]", self._secrets.get("home_assistant") or {})
        url = str(ha_config.get("url") or "").rstrip("/")
        token = str(ha_config.get("token") or "")
        if not url or not token:
            return []

        from backend.core.ha_client import get_ha_http_client, make_ha_headers

        headers = make_ha_headers(token)

        async def fetch_state(entity_id: str) -> dict[str, Any] | None:
            try:
                response = await get_ha_http_client().get(
                    f"{url}/api/states/{entity_id}", headers=headers, timeout=5.0
                )
            except httpx.RequestError:
                return None
            return response.json() if response.status_code == 200 else None

        result = await verify_program_times(configured_soc_target(self._config), fetch_state)
        if result["status"] != "mismatch":
            return []
        listed = ", ".join(f"{m['entity_id']} = {m['value']}" for m in result["mismatches"])
        return [
            HealthIssue(
                category="config",
                severity="warning",
                message=f"Deye program times are not all 00:00: {listed}",
                guidance=(
                    "Set all six Time of Use program times to 00:00 so program 6 is "
                    "active all day. Darkstar controls the program 6 SoC."
                ),
                entity_id=result["mismatches"][0]["entity_id"],
                code="DEYE_PROGRAM_TIMES",
                details={"mismatches": result["mismatches"]},
            )
        ]

    def check_executor(self) -> list[HealthIssue]:
        """Check executor health status.

        Reads the status of the existing executor instance; never creates one.
        Fails open (no issue) on internal errors, logged at warning level.
        """
        issues: list[HealthIssue] = []

        try:
            from backend.api.routers.executor import (
                executor_health_snapshot,
                peek_executor_instance,
            )

            executor = peek_executor_instance()
            if executor is None:
                executor_cfg = cast("dict[str, Any]", self._config.get("executor") or {})
                if executor_cfg.get("enabled"):
                    issues.append(
                        HealthIssue(
                            category="executor",
                            severity="critical",
                            message="Executor is enabled but was not initialised",
                            guidance=(
                                "The executor failed to initialise at startup or never "
                                "started. Check the startup logs and the Home Assistant "
                                "connection, then restart the service."
                            ),
                            code="EXECUTOR_NOT_INITIALIZED",
                        )
                    )
                return issues

            snapshot = executor_health_snapshot(executor)

            if snapshot["should_be_running"] and not snapshot["is_running"]:
                issues.append(
                    HealthIssue(
                        category="executor",
                        severity="critical",
                        message="Executor should be running but is not active",
                        guidance=(
                            "The executor is enabled in config but not running. "
                            "Check executor logs or restart the service."
                        ),
                        code="EXECUTOR_NOT_RUNNING",
                    )
                )
            elif snapshot["is_stale"]:
                age_min = int((snapshot["last_run_age_seconds"] or 0) // 60)
                issues.append(
                    HealthIssue(
                        category="executor",
                        severity="warning",
                        message=f"Executor has not run a tick for {age_min} minutes",
                        guidance=(
                            "The executor loop is alive but not ticking. "
                            "Check executor logs; restart the service if it stays stuck."
                        ),
                        code="EXECUTOR_STALE",
                    )
                )
            if snapshot["has_error"]:
                error_msg = str(snapshot.get("error") or "Unknown error")
                issues.append(
                    HealthIssue(
                        category="executor",
                        severity="warning",
                        message=f"Executor last run failed: {error_msg}",
                        guidance=(
                            "Check executor logs for details. "
                            "The error may be transient or indicate a configuration issue."
                        ),
                        code="EXECUTOR_LAST_RUN_FAILED",
                    )
                )
        except Exception as e:
            logger.warning("Could not check executor health: %s", e, exc_info=True)
            # Fail open: a broken executor check must not break the health response
            return []

        return issues

    def check_recorder(self) -> list[HealthIssue]:
        """Check recorder service health."""
        issues: list[HealthIssue] = []

        try:
            from backend.services.recorder_service import recorder_service

            status = recorder_service.status
            if not status.running:
                issues.append(
                    HealthIssue(
                        category="recorder",
                        severity="critical",
                        message="Recorder service is not running",
                        guidance="The observation recorder is inactive. This prevents 'Real' data from appearing in charts. Check server logs.",
                    )
                )
            elif status.last_error:
                issues.append(
                    HealthIssue(
                        category="recorder",
                        severity="warning",
                        message=f"Recorder encountered an error: {status.last_error}",
                        guidance="Check recorder logs for recent failures. Some observations may be missing.",
                    )
                )

            # Check if last recording was too long ago (e.g., > 30 mins)
            if status.last_record_at:
                from datetime import UTC, datetime

                delta = datetime.now(UTC) - status.last_record_at
                if delta.total_seconds() > 1800:  # 30 minutes
                    issues.append(
                        HealthIssue(
                            category="recorder",
                            severity="warning",
                            message=f"Recorder has not saved data in {int(delta.total_seconds() / 60)} minutes",
                            guidance="The recorder appears to be stalled. Check server logs.",
                        )
                    )
        except Exception as e:
            logger.debug("Could not check recorder health: %s", e)

        return issues

    def check_ha_socket(self) -> list[HealthIssue]:
        """Warn when the HA websocket listener is dead or failing authentication.

        Planner and executor use REST, so this is never critical. Silent when the
        client was never started.
        """
        issues: list[HealthIssue] = []
        try:
            from backend.ha_socket import get_ha_socket_status

            status = get_ha_socket_status()
            auth_error = status.get("last_auth_error")
            if status.get("status") == "dead":
                issues.append(
                    HealthIssue(
                        category="ha_socket",
                        severity="warning",
                        message="Live updates from Home Assistant are unavailable: the listener has stopped",
                        guidance="Save the configuration to restart the listener, or restart Darkstar. Check server logs for the cause.",
                        code="HA_SOCKET_DEAD",
                    )
                )
            elif status.get("status") == "running" and auth_error:
                issues.append(
                    HealthIssue(
                        category="ha_socket",
                        severity="warning",
                        message="Live updates from Home Assistant are unavailable: authentication was rejected",
                        guidance="Check the Home Assistant long-lived access token in secrets.yaml. Darkstar retries automatically and picks up a corrected token.",
                        code="HA_SOCKET_AUTH_FAILED",
                        details={"last_auth_error": auth_error},
                    )
                )
        except Exception as e:
            logger.debug("Could not check HA websocket health: %s", e)

        return issues

    def check_forecast(self) -> list[HealthIssue]:
        """Check PV forecast health status."""
        issues: list[HealthIssue] = []

        forecast_info = get_forecast_status()
        status = forecast_info.get("status", "ok")

        if status == "error":
            # Get the most recent error
            recent_errors = forecast_info.get("last_errors", [])
            if recent_errors:
                latest = recent_errors[-1]
                error_msg = latest.get("message", "Unknown forecast error")

                issues.append(
                    HealthIssue(
                        category="forecast",
                        severity="critical",
                        message=f"PV Forecast Failed: {error_msg}",
                        guidance=(
                            "The PV forecast system is unable to generate accurate solar predictions. "
                            "Planning may be using outdated or invalid data. "
                            "Check your solar array configuration and Open-Meteo service availability."
                        ),
                    )
                )
        elif status == "degraded":
            recent_errors = forecast_info.get("last_errors", [])
            context: dict[str, Any] = recent_errors[-1].get("context", {}) if recent_errors else {}
            estimated = context.get("estimated_slots")
            total = context.get("total_slots")
            if isinstance(estimated, int) and isinstance(total, int) and total > 0:
                base_msg = str(recent_errors[-1].get("message", "Using last known forecast"))
                critical = estimated / total > PV_ESTIMATED_CRITICAL_FRACTION
                issues.append(
                    HealthIssue(
                        category="forecast",
                        severity="critical" if critical else "warning",
                        message=f"{base_msg} ({estimated} slots estimated)",
                        guidance=(
                            "Live PV forecast data is unavailable; missing slots are estimated "
                            "from the last known Open-Meteo forecast and may differ from the "
                            "real weather. Check Open-Meteo service availability."
                        ),
                    )
                )
            else:
                issues.append(
                    HealthIssue(
                        category="forecast",
                        severity="warning",
                        message="PV forecast experiencing issues",
                        guidance="Some forecast requests have failed but the system is still operational.",
                    )
                )

        return issues

    def check_load_forecast(self) -> list[HealthIssue]:
        """Check Load forecast health status (REV F65 Phase 5c)."""
        issues: list[HealthIssue] = []

        load_info = get_load_forecast_status()
        status = load_info.get("status", "ok")
        reason = load_info.get("reason", "")
        detail = load_info.get("detail", "")

        if status == "degraded":
            if reason == "demo":
                if detail:
                    issues.append(
                        HealthIssue(
                            category="forecast",
                            severity="warning",
                            message="Load forecast using demo data (0.5 kWh flat)",
                            guidance=(
                                f"{detail}. The sensor is configured. This resolves "
                                "automatically once it reports usable history again."
                            ),
                        )
                    )
                else:
                    issues.append(
                        HealthIssue(
                            category="forecast",
                            severity="warning",
                            message="Load forecast using demo data (0.5 kWh flat)",
                            guidance=(
                                "No historical load data available. The system is using a flat demo profile. "
                                "Configure the 'load_power' sensor in input_sensors to enable accurate load forecasting."
                            ),
                        )
                    )
            elif reason == "stale":
                issues.append(
                    HealthIssue(
                        category="forecast",
                        severity="warning",
                        message="Load forecast using a stored load profile",
                        guidance=(
                            f"{detail}. This resolves automatically once Home Assistant "
                            "returns the history again."
                        ),
                    )
                )
            elif reason == "partial":
                issues.append(
                    HealthIssue(
                        category="forecast",
                        severity="info",
                        message="Load profile built from part of the history",
                        guidance=(
                            f"{detail}. This resolves automatically once all days can "
                            "be fetched from Home Assistant."
                        ),
                    )
                )
            elif reason == "baseline":
                issues.append(
                    HealthIssue(
                        category="forecast",
                        severity="info",
                        message="Load forecast using baseline average (insufficient training data)",
                        guidance=(
                            "Not enough historical data to train ML models. The system is using baseline average (0.5 kWh/slot). "
                            "After 4+ days of data collection, statistical corrections will be applied. "
                            "After 14+ days, ML models will be trained for accurate predictions."
                        ),
                    )
                )
            elif reason == "no_ml":
                issues.append(
                    HealthIssue(
                        category="forecast",
                        severity="warning",
                        message="Load forecast ML models unavailable",
                        guidance=(
                            "Historical data exists but ML models are not trained. "
                            "Run the ML training pipeline to enable accurate load predictions. "
                            "Current forecast uses HA historical profile."
                        ),
                    )
                )

        return issues


async def get_health_status(config_path: str = "config.yaml") -> HealthStatus:
    """Convenience function to get current health status."""
    checker = HealthChecker(config_path)
    try:
        return await asyncio.wait_for(checker.check_all(), timeout=HEALTH_CHECK_TIMEOUT_S)
    except TimeoutError:
        return HealthStatus(
            healthy=False,
            issues=[
                HealthIssue(
                    category="ha_connection",
                    severity="critical",
                    message=f"Health check timed out after {HEALTH_CHECK_TIMEOUT_S:g} seconds",
                    guidance="The system is experiencing connectivity issues. Check network and Home Assistant availability.",
                )
            ],
        )
