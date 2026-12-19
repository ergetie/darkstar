"""
Executor Configuration

Loads and validates the executor configuration from config.yaml.
"""

import copy
import logging
import math
import re
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
from typing import Any, cast

from ruamel.yaml import YAML

from backend.core.ev_plug import (
    DEFAULT_PLUG_UNREACHABLE_GRACE_MINUTES,
    plug_unreachable_grace_minutes,
)
from backend.core.ev_power import DEFAULT_NOMINAL_VOLTAGE_V, nominal_voltage_v
from backend.core.load_balancing_margin import (
    TARGET_MARGIN_RANGE,
    resolve_target_margin_percent,
)
from backend.core.water_heating import infer_control_type

from .profiles import get_profile_from_config

logger = logging.getLogger(__name__)

# Charging-goal fields live in data/ev_multi_day_state.json (dashboard/API), never
# in config.yaml. Any of these present on an ev_chargers[] entry triggers a single
# deprecation warning per charger and are otherwise ignored.
DEPRECATED_EV_GOAL_FIELDS = (
    "target_soc_percent",
    "ready_by",
    "repeat",
    "n_days",
    "ready_by_date",
    "keep_on_after_target",
    "departure_time",
    "penalty_levels",
)


def _str_or_none(value: Any) -> str | None:
    """Convert config value to str or None. Empty strings become None.

    Used to normalize entity IDs from YAML - empty values should be None, not empty strings.
    This ensures `if not entity:` guards work correctly in executor actions.

    Args:
        value: Any value from config (str, None, or other)

    Returns:
        str if value is non-empty string, None otherwise
    """
    if value is None or value == "" or str(value).strip() == "":
        return None
    return str(value)


@dataclass
class InverterConfig:
    """Inverter control entity configuration."""

    # Standardized names (Rev IP4)
    work_mode: str | None = None
    soc_target: str | None = None
    grid_charging_enable: str | None = None
    grid_charge_power: str | None = None
    minimum_reserve: str | None = None
    grid_max_export_power: str | None = None
    max_charge_current: str | None = None
    max_discharge_current: str | None = None
    grid_max_export_power_switch: str | None = None
    max_charge_power: str | None = None
    max_discharge_power: str | None = None

    # Control unit (A or W)
    control_unit: str = "A"

    # Dynamic entities for complex profiles (Rev IP2)
    custom_entities: dict[str, str | None] = field(default_factory=dict[str, str | None])


@dataclass
class WaterHeaterGlobalConfig:
    """Global water heater temperature configuration (house-level preferences)."""

    temp_normal: int = 60
    temp_off: int = 40
    temp_boost: int = 70
    temp_max: int = 85


# Backward compatibility alias
WaterHeaterConfig = WaterHeaterGlobalConfig


@dataclass
class ExcessPVSinkEntry:
    """One entry in the excess-PV sink priority list (executor.excess_pv.priority[]).

    List order is priority order (index 0 = highest); the house battery is
    always implicitly first (gated separately via `soc_threshold_percent`).
    Fields not relevant to `type` are left at their defaults.
    """

    type: str = "custom_entity"  # "ev" | "water_heater_boost" | "custom_entity"
    charger_id: str | None = None  # type == "ev": id of an ev_chargers[] entry (type: current)
    surplus_deadband_kw: float = 0.2  # type == "ev": deadband for the surplus feedback loop
    reward_sek_per_kwh: float | None = None  # optional override of the rank-scaled reward
    entity: str | None = None  # type == "custom_entity"
    on_value: str = "1"
    off_value: str = "0"
    power_kw: float = 1.0  # type == "custom_entity": estimated power draw


@dataclass
class ExcessPVConfig:
    """Excess PV dispatch configuration."""

    priority: list[ExcessPVSinkEntry] = field(default_factory=lambda: [])
    boost_reward_sek_per_kwh: float = 0.5
    soc_threshold_percent: float = 95.0


@dataclass
class WaterHeaterDeviceConfig:
    """Per-device water heater control configuration."""

    id: str = ""
    name: str = ""
    target_entity: str | None = None
    power_kw: float = 3.0
    # Control mode for the target entity; distinct from the load-model `type`.
    control_type: str = "temperature"


@dataclass
class EVChargerDeviceConfig:
    """Per-device EV charger configuration."""

    id: str = ""
    name: str = ""
    switch_entity: str | None = None
    charge_enabled_value: str = "on"
    charge_disabled_value: str = "off"
    plugged_in_states: str = "on,true,1,connected"
    # Car SoC (%) and plug sensors, read by the executor only while a manual
    # charge is active (ev-manual-charge end detection).
    soc_sensor: str | None = None
    plug_sensor: str | None = None
    phase_1_value: str = "1"
    phase_3_value: str = "3"
    battery_capacity_kwh: float | None = None
    replan_on_plugin: bool = True
    replan_on_unplug: bool = False
    # Hours a missed goal stays active while the car is still plugged in
    # (ev-missed-goal-recovery). 0 disables the grace window.
    missed_goal_grace_hours: float = 4.0

    # Minutes the executor keeps the last known plug state while the plug sensor
    # is unreachable (ev-plug-unreachable-grace). 0 disables the grace window.
    plug_unreachable_grace_minutes: float = DEFAULT_PLUG_UNREACHABLE_GRACE_MINUTES

    # HA entities the charging goal (set in the dashboard, stored in
    # data/ev_multi_day_state.json) is mirrored to/from. The goal itself is
    # never read from config.
    ha_ready_by_entity: str | None = None
    ha_target_soc_entity: str | None = None

    # Variable-current control (universal-load-balancing)
    type: str = "binary"  # "binary" (switch) or "current" (ampere setpoint)
    current_entity: str | None = None  # HA number entity for the ampere setpoint
    min_current_a: int = 6  # Floor below which charging pauses instead
    max_current_a: int | None = None
    phases: list[int] = field(default_factory=lambda: [1, 2, 3])

    # Per-phase draw measurement, used to derive active_phases (optional)
    phase_sensor_l1: str | None = None
    phase_sensor_l2: str | None = None
    phase_sensor_l3: str | None = None

    # Commanded 1<->3 phase switching (excess-pv-priority-dispatch)
    phase_mode_entity: str | None = None  # HA select/entity for commanded phase mode
    phase_switching_enabled: bool = False
    phase_switch_hysteresis_kw: float = 0.5
    phase_switch_min_dwell_s: int = 600
    # Grid phase (1-3) the charger draws on in 1-phase mode
    # (load-balancer-graceful-degradation D6). Must be one of `phases`.
    phase_1_line: int = 1
    # type == "binary": charging power when on (kW); the restore power of a
    # shed binary charger. None = unknown (worst-case restore).
    rated_power_kw: float | None = None

    # Charging-loss model (ev-charging-losses D1/D6)
    charge_overhead_kw: float = 0.25
    start_loss_kwh: float = 0.15
    charge_efficiency: float = 0.95
    energy_added_sensor: str | None = None


class BalancedLoadType(Enum):
    """Type of device a load-balancing entry refers to."""

    EV_CHARGER = "ev_charger"
    WATER_HEATER = "water_heater"
    CUSTOM_ENTITY = "custom_entity"


@dataclass
class BalancedLoadConfig:
    """A single shed-able on/off load managed by the real-time load balancer.

    EV chargers configured with type="current" get dedicated ampere throttling
    (see EVChargerDeviceConfig) and do not need an entry here; this is for
    on/off shedding (water heaters, custom entities, and binary-type chargers).
    Give-way ordering lives in LoadBalancingConfig.give_way_order, not here.
    """

    device_type: BalancedLoadType = BalancedLoadType.WATER_HEATER
    device_id: str = ""
    phases: list[int] = field(default_factory=lambda: [])
    # Custom entity actuation (only used when device_type == CUSTOM_ENTITY)
    entity: str | None = None
    on_value: str = "1"
    off_value: str = "0"
    # custom_entity only: estimated power draw (kW) and an optional live power
    # sensor, used to decide whether a shed load fits back in (restore). Unset
    # = worst case (a full main fuse on its phases).
    power_kw: float | None = None
    power_sensor: str | None = None
    # Minimum seconds the load stays on / off (anti-wear): plan switching and
    # restores respect them; an overload shed stays immediate.
    min_on_s: int = 300
    min_off_s: int = 300


# Fixed id of the single battery give-way entry (battery-load-balancing D1).
BATTERY_GIVE_WAY_ID = "battery"


@dataclass
class GiveWayOrderEntry:
    """One entry in the unified give-way order (top gives way first).

    kind="charger" references a type="current" ev_chargers[].id (throttle to
    floor, then pause); kind="shed" references a loads[].device_id (switch off);
    kind="battery" (single entry, id always BATTERY_GIVE_WAY_ID) is the house
    battery's planned grid charging (cap the charge power, then stop grid
    charging for the tick).
    """

    kind: str = "shed"  # "charger" | "shed" | "battery"
    id: str = ""

    @property
    def key(self) -> str:
        """Carries-list device key: charger:<id>, shed:<id> or battery."""
        return device_key(self.kind, self.id)


def device_key(kind: str, entry_id: str) -> str:
    """Key of a give-way entry in a protection point's carries list."""
    return "battery" if kind == "battery" else f"{kind}:{entry_id}"


@dataclass(frozen=True)
class FuseCustomPoint:
    overload_percent: float
    time_s: float


POINT_POSITIONS = ("grid", "house", "unspecified")
MAX_PROTECTION_POINTS = 4
DEFAULT_PHASE_SIGN = "import_positive"
PHASE_KEYS = ("l1", "l2", "l3")
_DEFAULT_CUSTOM_POINTS = (FuseCustomPoint(130, 1200), FuseCustomPoint(300, 4))


@dataclass(frozen=True)
class ProtectionPointConfig:
    """One protection point: a measurement location with its own rating and curve.

    `rating_a` is the effective rating (a `grid` point's is system.grid.main_fuse_a,
    resolved at load). `not_carried` lists the device keys the point does not pass;
    None means absent (default: everything carried, except the battery on a
    `house` point).
    """

    id: str
    name: str = ""
    position: str = "unspecified"
    rating_a: int | None = None
    phase_sensors: tuple[str, str, str] = ("", "", "")
    phase_sign: str = DEFAULT_PHASE_SIGN
    fuse_preset: str = "typ_c"
    fuse_safety_percent: float | None = None
    fuse_custom_points: tuple[FuseCustomPoint, ...] = _DEFAULT_CUSTOM_POINTS
    not_carried: tuple[str, ...] | None = None

    @property
    def label(self) -> str:
        return self.name or self.id

    @property
    def effective_safety_percent(self) -> float:
        """The action threshold: explicit, else the preset's default (Diazed gG 65, else 80)."""
        if self.fuse_safety_percent is not None:
            return self.fuse_safety_percent
        return 65 if self.fuse_preset == "diazed_gg" else 80

    def carries(self, key: str) -> bool:
        """Whether the device `key` passes through this point."""
        if self.not_carried is None:
            return not (key == "battery" and self.position == "house")
        return key not in self.not_carried


@dataclass
class LoadBalancingConfig:
    """Real-time per-phase load balancing (fuse protection) configuration."""

    enabled: bool = False
    # Protection points (at most MAX_PROTECTION_POINTS); each has its own
    # sensors, rating, curve and carries list.
    protection_points: list[ProtectionPointConfig] = field(default_factory=lambda: [])
    # Set when the points cannot be used (invalid list, or legacy single-fuse
    # keys left unmigrated); the balancer then reports unconfigured with it.
    unconfigured_reason: str | None = None
    # Anti-flap delay for restoring shed loads, escalating a stale phase
    # sensor from the minimum-current fallback to a pause, and the EV surplus
    # controller's resume. Balancer-paused chargers re-fit via
    # resume_confirm_s instead (load-balancer-graceful-degradation D17).
    resume_delay_s: int = 120
    # A balancer-paused charger re-fits once its phases have fitted the
    # minimum current (momentary reading, within target_margin_percent) for
    # this long; repeated pauses shortly after a re-fit lengthen it (D17).
    resume_confirm_s: int = 10
    # Increases, resume, restore and the return to 3-phase keep every phase's
    # averaged current at or below this share of the point's rating (supersedes the
    # legacy resume_margin_percent). Never triggers a reduction by itself.
    target_margin_percent: float = 85.0
    # Rolling-average window for increases/resume/restore/return to 3-phase.
    ramp_up_window_s: int = 60
    increase_step_a: int = 1
    sensor_stale_after_s: int = 30
    # Sourced from system.grid.nominal_voltage_v (the single nominal grid
    # voltage). Used to convert a power-mode phase to current when that phase
    # has no configured grid_voltage_l* entity. Unrelated to
    # ControllerConfig.nominal_voltage_v (DC battery voltage).
    nominal_voltage_v: float = DEFAULT_NOMINAL_VOLTAGE_V
    loads: list[BalancedLoadConfig] = field(default_factory=lambda: [])
    # Unified give-way order across chargers and shed loads; the top entry
    # gives way first. Self-healed on load (see heal_give_way_order).
    give_way_order: list[GiveWayOrderEntry] = field(default_factory=lambda: [])
    # Missing in old configs: retain legacy auto-inclusion until migrated.
    auto_include_devices: bool = True
    # Notify (HA notify / Discord fallback) on shed, pause, and stale-fallback
    # transitions. Routine throttle/ramp adjustments never notify.
    notify_interventions: bool = False
    # Anti-wear / coordination (coordinated ramping): an actuator's next
    # increase step waits for the previous one to settle, at most this long
    # (D10); changes below the deadband (never below one profile step) are not
    # written; a granted increase counts against the room until measured or
    # this long (D1).
    max_step_interval_s: int = 30
    write_deadband_percent: float = 2.0
    pending_timeout_s: int = 60


@dataclass
class NotificationConfig:
    """Notification settings per action type."""

    service: str | None = None
    on_charge_start: bool = True
    on_charge_stop: bool = False
    on_export_start: bool = True
    on_export_stop: bool = True
    on_water_heat_start: bool = True
    on_water_heat_stop: bool = False
    on_ev_charge_start: bool = True
    on_ev_charge_stop: bool = False
    on_soc_target_change: bool = False
    on_override_activated: bool = True
    on_error: bool = True
    on_ev_soc_stale: bool = True
    on_vacation_change: bool = True
    on_learned_parameter_change: bool = True
    on_inverter_mode_revert: bool = True
    on_ev_plug_in_reminder: bool = False
    ev_plug_in_reminder_minutes: int = 30


@dataclass
class ControllerConfig:
    """Controller parameters for current/power calculations."""

    battery_capacity_kwh: float = 27.0
    nominal_voltage_v: float = 48.0
    min_voltage_v: float = 46.0
    min_charge_a: float = 10.0
    max_charge_a: float = 185.0
    max_discharge_a: float = 185.0
    round_step_a: float = 5.0
    write_threshold_a: float = 5.0
    # Watt-based limits
    max_charge_w: float = 5000.0
    max_discharge_w: float = 5000.0
    min_charge_w: float = 500.0
    round_step_w: float = 100.0
    write_threshold_w: float = 100.0
    charge_efficiency: float = 0.92
    # battery.min_soc_percent; guards discharge at the minimum (min-soc-floor-tracking D2).
    # Same fallback as the planner adapter so both agree when the key is absent.
    min_soc_percent: float = 10.0


@dataclass
class ExecutorConfig:
    """Main executor configuration."""

    enabled: bool = False
    shadow_mode: bool = False  # Log only, don't execute
    interval_seconds: int = 300  # 5 minutes

    automation_toggle_entity: str | None = None
    manual_override_entity: str | None = None

    inverter: InverterConfig = field(default_factory=InverterConfig)
    water_heater: WaterHeaterGlobalConfig = field(default_factory=WaterHeaterGlobalConfig)
    water_heater_devices: list[WaterHeaterDeviceConfig] = field(default_factory=lambda: [])
    ev_chargers: list[EVChargerDeviceConfig] = field(default_factory=lambda: [])
    notifications: NotificationConfig = field(default_factory=NotificationConfig)
    controller: ControllerConfig = field(default_factory=ControllerConfig)
    excess_pv: ExcessPVConfig = field(default_factory=ExcessPVConfig)
    load_balancing: LoadBalancingConfig = field(default_factory=LoadBalancingConfig)
    # Nominal grid voltage for EV kW<->A conversion; same source as the
    # planner's charger-power model (backend.core.ev_power).
    ev_nominal_voltage_v: float = DEFAULT_NOMINAL_VOLTAGE_V

    schedule_path: str = "data/schedule.json"
    timezone: str = "Europe/Stockholm"
    pause_reminder_minutes: int = 30  # Send notification after N minutes paused
    max_schedule_age_hours: int = 2  # Reject stale schedules older than this
    # Replan when live SoC deviates from the plan by more than this many points
    # for 5 minutes. 0 disables.
    soc_deviation_replan_percent: float = 10.0

    # System profile toggles (Rev O1)
    has_solar: bool = True
    has_battery: bool = True
    has_water_heater: bool = True
    inverter_profile: str = "generic"


def load_yaml(path: str) -> dict[str, Any]:
    """Load YAML file with strict typing."""
    try:
        with Path(path).open(encoding="utf-8") as f:
            yaml_loader = YAML(typ="safe")
            raw_data = yaml_loader.load(f)  # pyright: ignore[reportUnknownMemberType]
            return cast("dict[str, Any]", raw_data) if isinstance(raw_data, dict) else {}
    except FileNotFoundError:
        return {}
    except Exception as e:
        logger.error("Failed to load YAML %s: %s", path, e)
        return {}


# Valid ranges (inclusive) for the graceful-degradation settings; shared with
# backend/api/routers/config.py validation. The target-margin range, legacy
# default and resolver live in backend.core.load_balancing_margin (shared with
# the planner).
FUSE_SAFETY_RANGE: tuple[float, float] = (50.0, 100.0)
FUSE_PRESETS = ("typ_c", "diazed_gg", "custom")
RESUME_CONFIRM_RANGE: tuple[float, float] = (5.0, 300.0)
RAMP_UP_WINDOW_RANGE: tuple[float, float] = (10.0, 600.0)
MAX_STEP_INTERVAL_RANGE: tuple[float, float] = (5.0, 300.0)
WRITE_DEADBAND_RANGE: tuple[float, float] = (0.0, 20.0)
PENDING_TIMEOUT_RANGE: tuple[float, float] = (10.0, 600.0)
MIN_ON_OFF_RANGE: tuple[float, float] = (0.0, 3600.0)
PHASE_SIGN_VALUES: tuple[str, ...] = ("import_positive", "import_negative")


def validate_fuse_settings(lb: dict[str, Any], path: str = "load_balancing") -> list[str]:
    """Shared loader/API validation of one point's curve settings; inactive custom points are ignored."""
    errors: list[str] = []
    preset = lb.get("fuse_preset", "typ_c")
    if preset not in FUSE_PRESETS:
        errors.append(f"{path}.fuse_preset must be typ_c, diazed_gg or custom")
    safety = lb.get("fuse_safety_percent")
    if safety is not None and (
        isinstance(safety, bool) or not isinstance(safety, int | float) or not 50 <= safety <= 100
    ):
        errors.append(f"{path}.fuse_safety_percent must be a number in range 50-100")
    if preset == "custom":
        raw_points: Any = lb.get(
            "fuse_custom_points",
            [{"overload_percent": 130, "time_s": 1200}, {"overload_percent": 300, "time_s": 4}],
        )
        points: list[dict[str, Any]] = []
        valid = isinstance(raw_points, list) and len(cast("list[Any]", raw_points)) == 2
        if valid:
            for raw_point in cast("list[Any]", raw_points):
                if not isinstance(raw_point, dict):
                    valid = False
                    break
                point = cast("dict[str, Any]", raw_point)
                points.append(point)
                for key, low, high in (("overload_percent", 101, 1000), ("time_s", 0.5, 86400)):
                    value: Any = point.get(key)
                    if (
                        isinstance(value, bool)
                        or not isinstance(value, int | float)
                        or not low <= value <= high
                    ):
                        valid = False
        if not valid:
            errors.append(
                f"{path}.fuse_custom_points must contain exactly two points: overload_percent 101-1000, time_s 0.5-86400"
            )
        else:
            first, second = sorted(points, key=lambda p: p["overload_percent"])
            if (
                first["overload_percent"] == second["overload_percent"]
                or first["time_s"] <= second["time_s"]
            ):
                errors.append(
                    f"{path}.fuse_custom_points: higher overload_percent must have strictly shorter time_s"
                )
    return errors


POINT_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")


def point_path(raw: Any, index: int) -> str:
    """Config path naming one protection point: by id when it has one, else by index."""
    point_id: Any = cast("dict[str, Any]", raw).get("id") if isinstance(raw, dict) else None
    label = point_id if isinstance(point_id, str) and point_id else str(index)
    return f"load_balancing.protection_points[{label}]"


def _valid_rating(value: Any) -> bool:
    return (
        isinstance(value, int | float)
        and not isinstance(value, bool)
        and math.isfinite(value)
        and 1 <= value <= 125
        and float(value).is_integer()
    )


def validate_protection_points(
    raw_points: Any, main_fuse_a: Any, *, require_points: bool = True
) -> list[str]:
    """Shared loader/API validation of load_balancing.protection_points (enabled only).

    Every message names `load_balancing.protection_points`, the point and the fix.
    """
    base = "load_balancing.protection_points"
    errors: list[str] = []
    if raw_points is None:
        raw_points = []
    if not isinstance(raw_points, list):
        return [f"{base} must be a list of protection points"]
    points = cast("list[Any]", raw_points)
    if not points:
        if require_points:
            errors.append(f"{base} is empty — add at least one protection point")
        return errors
    if len(points) > MAX_PROTECTION_POINTS:
        errors.append(f"{base} has {len(points)} points — at most {MAX_PROTECTION_POINTS} allowed")
    seen_ids: set[str] = set()
    positions: dict[str, int] = {}
    for index, raw in enumerate(points):
        path = point_path(raw, index)
        if not isinstance(raw, dict):
            errors.append(f"{path} must be an object")
            continue
        point = cast("dict[str, Any]", raw)
        point_id = point.get("id")
        if not isinstance(point_id, str) or not POINT_ID_PATTERN.match(point_id):
            errors.append(f"{path}.id must be a slug (lowercase letters, digits, '-' or '_')")
        elif point_id in seen_ids:
            errors.append(f"{path}.id is a duplicate — give every point its own id")
        else:
            seen_ids.add(point_id)
        position = point.get("position", "unspecified")
        if position not in POINT_POSITIONS:
            errors.append(f"{path}.position must be one of {', '.join(POINT_POSITIONS)}")
        else:
            positions[position] = positions.get(position, 0) + 1
            if position in ("grid", "house") and positions[position] > 1:
                errors.append(f"{path}.position: only one {position} point is allowed")
        if position == "grid":
            if not _valid_rating(main_fuse_a):
                errors.append(
                    f"{path} (grid) needs system.grid.main_fuse_a between 1 and 125 A — "
                    "set it in the System settings"
                )
        elif not _valid_rating(point.get("rating_a")):
            errors.append(f"{path}.rating_a must be a whole number of amperes between 1 and 125")
        sensors: Any = point.get("phase_sensors")
        for key in PHASE_KEYS:
            value = cast("dict[str, Any]", sensors).get(key) if isinstance(sensors, dict) else None
            if not isinstance(value, str) or not value.strip():
                errors.append(
                    f"{path}.phase_sensors.{key} is not configured — select the "
                    f"{key.upper()} current or power sensor"
                )
        sign = point.get("phase_sign")
        if sign is not None and sign not in PHASE_SIGN_VALUES:
            errors.append(f"{path}.phase_sign must be one of {', '.join(PHASE_SIGN_VALUES)}")
        errors.extend(validate_fuse_settings(point, path))
        not_carried = point.get("not_carried")
        if not_carried is not None and (
            not isinstance(not_carried, list)
            or not all(isinstance(k, str) for k in cast("list[Any]", not_carried))
        ):
            errors.append(f"{path}.not_carried must be a list of device keys")
    return errors


def _parse_point(raw: dict[str, Any], main_fuse_a: int | None) -> ProtectionPointConfig:
    """Lenient parse of one point; validation is a separate step (enabled only)."""
    point_id = str(raw.get("id", "")).strip()
    position = raw.get("position", "unspecified")
    if position not in POINT_POSITIONS:
        position = "unspecified"
    if position == "grid":
        rating = main_fuse_a
    else:
        rating_raw = raw.get("rating_a")
        rating = int(cast("float", rating_raw)) if _valid_rating(rating_raw) else None
    sensors_raw: Any = raw.get("phase_sensors")
    sensors = tuple(
        str(cast("dict[str, Any]", sensors_raw).get(key) or "").strip()
        if isinstance(sensors_raw, dict)
        else ""
        for key in PHASE_KEYS
    )
    fuse_errors = validate_fuse_settings(raw, point_path(raw, 0))
    preset = raw.get("fuse_preset", "typ_c")
    safety = raw.get("fuse_safety_percent")
    custom = _DEFAULT_CUSTOM_POINTS
    if fuse_errors:
        for error in fuse_errors:
            logger.warning("%s — using default fuse settings", error)
        preset, safety = "typ_c", None
    elif preset == "custom" and isinstance(raw.get("fuse_custom_points"), list):
        custom = tuple(
            FuseCustomPoint(float(p["overload_percent"]), float(p["time_s"]))
            for p in sorted(raw["fuse_custom_points"], key=lambda p: p["overload_percent"])
        )
    not_carried_raw: Any = raw.get("not_carried")
    not_carried = (
        tuple(str(k) for k in cast("list[Any]", not_carried_raw))
        if isinstance(not_carried_raw, list)
        else None
    )
    return ProtectionPointConfig(
        id=point_id,
        name=str(raw.get("name") or ""),
        position=position,
        rating_a=rating,
        phase_sensors=cast("tuple[str, str, str]", sensors),
        phase_sign=_phase_sign(raw.get("phase_sign")),
        fuse_preset=preset,
        fuse_safety_percent=float(safety) if safety is not None else None,
        fuse_custom_points=custom,
        not_carried=not_carried,
    )


# Single-fuse keys replaced by protection_points; found on load means the boot
# migration did not complete (no fallback to them).
LEGACY_FUSE_KEYS: tuple[tuple[str, ...], ...] = (
    ("load_balancing", "protected_fuse_a"),
    ("load_balancing", "fuse_preset"),
    ("load_balancing", "fuse_safety_percent"),
    ("load_balancing", "fuse_custom_points"),
    ("load_balancing", "phase_sign"),
    ("input_sensors", "grid_current_l1"),
    ("input_sensors", "grid_current_l2"),
    ("input_sensors", "grid_current_l3"),
)
_legacy_warned = False


def legacy_fuse_keys(data: dict[str, Any]) -> list[str]:
    """Dotted names of the single-fuse keys still present in `data`."""
    found: list[str] = []
    for section, key in LEGACY_FUSE_KEYS:
        container: Any = data.get(section)
        if isinstance(container, dict) and key in container:
            found.append(f"{section}.{key}")
    return found


def _ranged_number(raw: Any, key: str, valid: tuple[float, float], default: float) -> float:
    """Parse a number in an inclusive range; invalid/out-of-range -> default (logged)."""
    try:
        value = float(raw)
    except (TypeError, ValueError):
        logger.warning("Invalid %s value %r — using default %s", key, raw, default)
        return float(default)
    if math.isnan(value) or not valid[0] <= value <= valid[1]:
        logger.warning(
            "%s=%r is outside the valid range %g-%g — using default %s",
            key,
            raw,
            valid[0],
            valid[1],
            default,
        )
        return float(default)
    return value


SOC_DEVIATION_REPLAN_RANGE: tuple[float, float] = (0.0, 50.0)
SOC_DEVIATION_REPLAN_DEFAULT = 10.0

EV_PLUG_IN_REMINDER_MINUTES_RANGE: tuple[int, int] = (1, 1440)


def _parse_reminder_minutes(raw: Any) -> int:
    """Parse ``executor.notifications.ev_plug_in_reminder_minutes`` (absent -> default)."""
    default = NotificationConfig.ev_plug_in_reminder_minutes
    if raw is None:
        return default
    lo, hi = EV_PLUG_IN_REMINDER_MINUTES_RANGE
    return int(_ranged_number(raw, "ev_plug_in_reminder_minutes", (lo, hi), default))


def _parse_phase_1_line(charger: dict[str, Any], charger_id: str, phases: list[int]) -> int:
    """ev_chargers[].phase_1_line: 1-3 and one of the charger's phases.

    An invalid value falls back to the default line (logged). The balancer
    only offers 1-phase relief when the line is among the charger's phases,
    so a bad value can never make relief target an unwired phase.
    """
    raw = charger.get("phase_1_line", EVChargerDeviceConfig.phase_1_line)
    try:
        line = int(raw)
    except (TypeError, ValueError):
        line = 0
    if line not in (1, 2, 3) or (phases and line not in phases):
        logger.warning(
            "ev_chargers[%s].phase_1_line=%r must be one of the charger's phases %s — "
            "using %s (1-phase relief disabled unless that line is wired)",
            charger_id,
            raw,
            phases,
            EVChargerDeviceConfig.phase_1_line,
        )
        return EVChargerDeviceConfig.phase_1_line
    return line


def _positive_float_or_none(raw: Any, key: str) -> float | None:
    """Optional positive number (e.g. loads[].power_kw); invalid -> None (logged)."""
    if raw is None or raw == "":
        return None
    try:
        value = float(raw)
    except (TypeError, ValueError):
        value = math.nan
    if isinstance(raw, bool) or not math.isfinite(value) or value <= 0:
        logger.warning("load_balancing.loads[].%s=%r must be a positive number — ignored", key, raw)
        return None
    return value


def _phase_sign(raw: Any) -> str:
    """A point's phase_sign: invalid -> the import_positive default (logged)."""
    if raw is None:
        return DEFAULT_PHASE_SIGN
    value = str(raw).strip().lower()
    if value in PHASE_SIGN_VALUES:
        return value
    logger.warning(
        "protection point phase_sign=%r must be one of %s — using %s",
        raw,
        ", ".join(PHASE_SIGN_VALUES),
        DEFAULT_PHASE_SIGN,
    )
    return DEFAULT_PHASE_SIGN


def _water_heater_phases(data: dict[str, Any], device_id: str) -> list[int]:
    """water_heaters[<device_id>].phases (1-3, distinct); [1, 2, 3] when missing or invalid."""
    default = [1, 2, 3]
    heaters_raw: Any = data.get("water_heaters")
    if not isinstance(heaters_raw, list):
        return default
    for heater in cast("list[Any]", heaters_raw):
        if (
            not isinstance(heater, dict)
            or str(cast("dict[str, Any]", heater).get("id")) != device_id
        ):
            continue
        raw: Any = cast("dict[str, Any]", heater).get("phases")
        if raw is None:
            return default
        lines: set[int] = set()
        if isinstance(raw, list):
            lines = {
                p
                for p in cast("list[Any]", raw)
                if isinstance(p, int) and not isinstance(p, bool) and p in (1, 2, 3)
            }
        if not lines:
            logger.warning(
                "water_heaters[%s].phases=%r must be a list of 1-3 — using [1, 2, 3]",
                device_id,
                cast("object", raw),
            )
            return default
        return sorted(lines)
    return default


def _parse_load_balancing_config(
    data: dict[str, Any], system_data: dict[str, Any]
) -> LoadBalancingConfig:
    """Parse system.grid.main_fuse_a/nominal_voltage_v and the top-level load_balancing: section."""
    grid_data: dict[str, Any] = (
        system_data.get("grid", {}) if isinstance(system_data.get("grid"), dict) else {}
    )
    main_fuse_a_raw = grid_data.get("main_fuse_a")
    main_fuse_a: int | None
    try:
        main_fuse_a = int(main_fuse_a_raw) if main_fuse_a_raw is not None else None
    except (TypeError, ValueError):
        logger.warning("Invalid system.grid.main_fuse_a value: %r", main_fuse_a_raw)
        main_fuse_a = None

    lb_data: dict[str, Any] = (
        data.get("load_balancing", {}) if isinstance(data.get("load_balancing"), dict) else {}
    )

    enabled = bool(lb_data.get("enabled", False))
    raw_points: Any = lb_data.get("protection_points")
    points: list[ProtectionPointConfig] = []
    unconfigured_reason: str | None = None
    if isinstance(raw_points, list):
        points = [
            _parse_point(cast("dict[str, Any]", item), main_fuse_a)
            for item in cast("list[Any]", raw_points)
            if isinstance(item, dict)
        ][:MAX_PROTECTION_POINTS]
    legacy = legacy_fuse_keys(data)
    if legacy and not points:
        # The boot migration did not complete: never fall back to the old keys.
        global _legacy_warned
        unconfigured_reason = (
            "Legacy single-fuse settings were not migrated to "
            f"load_balancing.protection_points ({', '.join(legacy)}); restart to retry the migration"
        )
        if not _legacy_warned:
            _legacy_warned = True
            logger.warning("%s — load balancing is unconfigured", unconfigured_reason)
    elif enabled:
        errors = validate_protection_points(raw_points, main_fuse_a)
        if errors:
            unconfigured_reason = errors[0] + (
                f" (+{len(errors) - 1} more)" if len(errors) > 1 else ""
            )
            logger.warning("Load balancing unconfigured: %s", "; ".join(errors))

    loads_raw = lb_data.get("loads", [])
    loads: list[BalancedLoadConfig] = []
    if isinstance(loads_raw, list):
        for item in cast("list[Any]", loads_raw):
            if not isinstance(item, dict):
                continue
            load_item = cast("dict[str, Any]", item)
            type_raw = str(load_item.get("device_type", "water_heater")).lower()
            try:
                device_type = BalancedLoadType(type_raw)
            except ValueError:
                logger.warning(
                    "load_balancing.loads: unknown device_type %r, skipping entry", type_raw
                )
                continue
            device_id = str(load_item.get("device_id", ""))
            if device_type == BalancedLoadType.WATER_HEATER:
                # Wiring is a property of the device; loads[].phases is ignored
                phases = _water_heater_phases(data, device_id)
            else:
                phases_raw = load_item.get("phases", [])
                phases = (
                    [int(p) for p in cast("list[Any]", phases_raw)]
                    if isinstance(phases_raw, list)
                    else []
                )
            loads.append(
                BalancedLoadConfig(
                    device_type=device_type,
                    device_id=device_id,
                    phases=phases,
                    entity=_str_or_none(load_item.get("entity")),
                    on_value=str(load_item.get("on_value", "1")),
                    off_value=str(load_item.get("off_value", "0")),
                    power_kw=_positive_float_or_none(load_item.get("power_kw"), "power_kw"),
                    power_sensor=_str_or_none(load_item.get("power_sensor")),
                    min_on_s=int(
                        _ranged_number(
                            load_item.get("min_on_s", BalancedLoadConfig.min_on_s),
                            "load_balancing.loads[].min_on_s",
                            MIN_ON_OFF_RANGE,
                            BalancedLoadConfig.min_on_s,
                        )
                    ),
                    min_off_s=int(
                        _ranged_number(
                            load_item.get("min_off_s", BalancedLoadConfig.min_off_s),
                            "load_balancing.loads[].min_off_s",
                            MIN_ON_OFF_RANGE,
                            BalancedLoadConfig.min_off_s,
                        )
                    ),
                )
            )

    give_way_raw = lb_data.get("give_way_order", [])
    give_way_order: list[GiveWayOrderEntry] = []
    if isinstance(give_way_raw, list):
        for item in cast("list[Any]", give_way_raw):
            if not isinstance(item, dict):
                continue
            entry_item = cast("dict[str, Any]", item)
            kind = str(entry_item.get("kind", "")).lower()
            entry_id = str(entry_item.get("id", ""))
            if kind == "battery":
                if any(e.kind == "battery" for e in give_way_order):
                    logger.warning(
                        "load_balancing.give_way_order: duplicate battery entry %r, skipping",
                        entry_item,
                    )
                    continue
                give_way_order.append(GiveWayOrderEntry(kind="battery", id=BATTERY_GIVE_WAY_ID))
                continue
            if kind not in ("charger", "shed") or not entry_id:
                logger.warning(
                    "load_balancing.give_way_order: invalid entry %r, skipping", entry_item
                )
                continue
            give_way_order.append(GiveWayOrderEntry(kind=kind, id=entry_id))

    return LoadBalancingConfig(
        enabled=enabled,
        protection_points=points,
        unconfigured_reason=unconfigured_reason,
        resume_delay_s=int(lb_data.get("resume_delay_s", LoadBalancingConfig.resume_delay_s)),
        target_margin_percent=_ranged_number(
            resolve_target_margin_percent(lb_data),
            "load_balancing.target_margin_percent",
            TARGET_MARGIN_RANGE,
            LoadBalancingConfig.target_margin_percent,
        ),
        resume_confirm_s=int(
            _ranged_number(
                lb_data.get("resume_confirm_s", LoadBalancingConfig.resume_confirm_s),
                "load_balancing.resume_confirm_s",
                RESUME_CONFIRM_RANGE,
                LoadBalancingConfig.resume_confirm_s,
            )
        ),
        ramp_up_window_s=int(
            _ranged_number(
                lb_data.get("ramp_up_window_s", LoadBalancingConfig.ramp_up_window_s),
                "load_balancing.ramp_up_window_s",
                RAMP_UP_WINDOW_RANGE,
                LoadBalancingConfig.ramp_up_window_s,
            )
        ),
        increase_step_a=int(lb_data.get("increase_step_a", LoadBalancingConfig.increase_step_a)),
        sensor_stale_after_s=int(
            lb_data.get("sensor_stale_after_s", LoadBalancingConfig.sensor_stale_after_s)
        ),
        nominal_voltage_v=nominal_voltage_v(data),
        loads=loads,
        give_way_order=give_way_order,
        auto_include_devices=lb_data.get("auto_include_devices", True) is not False,
        notify_interventions=bool(lb_data.get("notify_interventions", False)),
        max_step_interval_s=int(
            _ranged_number(
                lb_data.get("max_step_interval_s", LoadBalancingConfig.max_step_interval_s),
                "load_balancing.max_step_interval_s",
                MAX_STEP_INTERVAL_RANGE,
                LoadBalancingConfig.max_step_interval_s,
            )
        ),
        write_deadband_percent=_ranged_number(
            lb_data.get("write_deadband_percent", LoadBalancingConfig.write_deadband_percent),
            "load_balancing.write_deadband_percent",
            WRITE_DEADBAND_RANGE,
            LoadBalancingConfig.write_deadband_percent,
        ),
        pending_timeout_s=int(
            _ranged_number(
                lb_data.get("pending_timeout_s", LoadBalancingConfig.pending_timeout_s),
                "load_balancing.pending_timeout_s",
                PENDING_TIMEOUT_RANGE,
                LoadBalancingConfig.pending_timeout_s,
            )
        ),
    )


def heal_give_way_order(
    lb: LoadBalancingConfig,
    current_type_charger_ids: list[str],
    battery_available: bool = False,
) -> None:
    """Self-heal load_balancing.give_way_order on config load (in place).

    - Drops entries referencing devices that no longer exist, or chargers no
      longer type="current" (logged warning).
    - Appends current-type chargers missing from the list after the last
      charger entry (at the top when there is none).
    - Appends loads[] entries missing from the list at the end.
    - Keeps one battery entry while a controllable battery exists
      (battery_available: an inverter profile with a `charge` mode is
      loaded), drops it otherwise, and appends it at the very end when it is
      missing (battery-load-balancing D9).
    """
    shed_ids = [ld.device_id for ld in lb.loads if ld.device_id]

    healed: list[GiveWayOrderEntry] = []
    for entry in lb.give_way_order:
        if entry.kind == "battery":
            if not battery_available:
                logger.warning(
                    "load_balancing.give_way_order: dropping battery entry — no inverter "
                    "profile with a charge mode is loaded"
                )
            elif any(e.kind == "battery" for e in healed):
                logger.warning("load_balancing.give_way_order: dropping duplicate battery entry")
            else:
                healed.append(GiveWayOrderEntry(kind="battery", id=BATTERY_GIVE_WAY_ID))
            continue
        if (entry.kind == "charger" and entry.id in current_type_charger_ids) or (
            entry.kind == "shed" and entry.id in shed_ids
        ):
            healed.append(entry)
        else:
            logger.warning(
                "load_balancing.give_way_order: dropping %s entry '%s' — no matching "
                "%s (device removed or charger no longer type: current)",
                entry.kind,
                entry.id,
                "type: current EV charger" if entry.kind == "charger" else "loads[] entry",
            )

    if not lb.auto_include_devices:
        lb.give_way_order = healed
        return

    listed_chargers = {e.id for e in healed if e.kind == "charger"}
    missing_chargers = [c for c in current_type_charger_ids if c not in listed_chargers]
    if missing_chargers:
        last_charger_idx = max((i for i, e in enumerate(healed) if e.kind == "charger"), default=-1)
        for offset, charger_id in enumerate(missing_chargers):
            healed.insert(
                last_charger_idx + 1 + offset, GiveWayOrderEntry(kind="charger", id=charger_id)
            )
            logger.info("load_balancing.give_way_order: appended missing charger '%s'", charger_id)

    listed_sheds = {e.id for e in healed if e.kind == "shed"}
    for shed_id in shed_ids:
        if shed_id not in listed_sheds:
            healed.append(GiveWayOrderEntry(kind="shed", id=shed_id))
            logger.info("load_balancing.give_way_order: appended missing shed load '%s'", shed_id)

    if battery_available and not any(e.kind == "battery" for e in healed):
        healed.append(GiveWayOrderEntry(kind="battery", id=BATTERY_GIVE_WAY_ID))
        logger.info("load_balancing.give_way_order: appended missing battery entry")

    lb.give_way_order = healed


def battery_give_way_available(data: dict[str, Any]) -> bool:
    """Whether the battery give-way entry is controllable for this config:
    the system has a battery and its inverter profile (falling back to
    generic, like the executor) loads with a `charge` mode."""
    system_raw: Any = data.get("system", {})
    system_data: dict[str, Any] = (
        cast("dict[str, Any]", system_raw) if isinstance(system_raw, dict) else {}
    )
    if not bool(system_data.get("has_battery", True)):
        return False
    try:
        profile = get_profile_from_config(data)
    except Exception as e:
        logger.warning("Battery give-way: inverter profile could not be loaded: %s", e)
        return False
    return "charge" in profile.modes


def parse_load_balancing(data: dict[str, Any]) -> LoadBalancingConfig:
    """The load_balancing config of an already-loaded config.yaml dict.

    Same parse as `load_executor_config`, for callers that hold the raw dict
    (the websocket phase push) and need the protection points and voltage.
    """
    system = data.get("system", {})
    return _parse_load_balancing_config(
        data, cast("dict[str, Any]", system) if isinstance(system, dict) else {}
    )


def effective_load_balancing_selection(data: dict[str, Any]) -> dict[str, Any]:
    """Materialize legacy automatic participation without mutating input or disk."""
    raw = data.get("load_balancing", {})
    result: dict[str, Any] = (
        copy.deepcopy(cast("dict[str, Any]", raw)) if isinstance(raw, dict) else {}
    )
    if result.get("auto_include_devices") is False:
        return result
    system = data.get("system", {})
    parsed = _parse_load_balancing_config(
        data, cast("dict[str, Any]", system) if isinstance(system, dict) else {}
    )
    raw_chargers = data.get("ev_chargers", [])
    charger_ids: list[str] = []
    if isinstance(raw_chargers, list):
        for idx, item in enumerate(cast("list[Any]", raw_chargers)):
            if not isinstance(item, dict):
                continue
            charger = cast("dict[str, Any]", item)
            if charger.get("enabled", True) and charger.get("type", "binary") == "current":
                charger_ids.append(str(charger.get("id", f"ev_charger_{idx}")))
    heal_give_way_order(parsed, charger_ids, battery_give_way_available(data))
    result["give_way_order"] = [
        {"kind": entry.kind, "id": entry.id} for entry in parsed.give_way_order
    ]
    result["auto_include_devices"] = False
    return result


def _parse_min_soc_percent(battery_data: dict[str, Any]) -> float:
    """Read battery.min_soc_percent for the controller (min-soc-floor-tracking D2).

    Falls back to ControllerConfig.min_soc_percent (10.0), the same fallback as
    the planner adapter, so planner and executor agree when the key is absent.
    """
    value = battery_data.get("min_soc_percent")
    if value is None:
        return ControllerConfig.min_soc_percent
    return float(str(value))


def load_executor_config(config_path: str = "config.yaml") -> ExecutorConfig:
    """
    Load executor configuration from config.yaml.

    Falls back to defaults if executor section is missing. Settings that live
    outside the executor: section (timezone, load_balancing,
    battery.min_soc_percent) are applied on both paths.
    """
    try:
        with Path(config_path).open(encoding="utf-8") as f:
            yaml_loader = YAML(typ="safe")
            raw_data = yaml_loader.load(f)  # pyright: ignore[reportUnknownMemberType]
            data: dict[str, Any] = (
                cast("dict[str, Any]", raw_data) if isinstance(raw_data, dict) else {}
            )
    except FileNotFoundError:
        logger.warning("Config file not found at %s, using defaults", config_path)
        return ExecutorConfig()
    except Exception as e:
        logger.error("Failed to load config: %s", e)
        return ExecutorConfig()

    # Get timezone from root config
    timezone = str(data.get("timezone", "Europe/Stockholm"))

    # System toggles (Rev O1)
    system_data: dict[str, Any] = (
        data.get("system", {}) if isinstance(data.get("system"), dict) else {}
    )
    has_solar = bool(system_data.get("has_solar", True))
    has_battery = bool(system_data.get("has_battery", True))
    has_water_heater = bool(system_data.get("has_water_heater", True))
    inverter_profile = str(system_data.get("inverter_profile", "generic"))

    # Load balancing config (top-level key, independent of the executor: section)
    load_balancing = _parse_load_balancing_config(data, system_data)

    # Self-heal give_way_order against the enabled type="current" chargers,
    # before the executor-section branch so both return paths are covered.
    ev_chargers_raw = data.get("ev_chargers", [])
    current_type_charger_ids: list[str] = []
    if isinstance(ev_chargers_raw, list):
        for idx, item in enumerate(cast("list[Any]", ev_chargers_raw)):
            if not isinstance(item, dict):
                continue
            charger_item = cast("dict[str, Any]", item)
            if not charger_item.get("enabled", True):
                continue
            if str(charger_item.get("type", "binary")).lower() != "current":
                continue
            current_type_charger_ids.append(str(charger_item.get("id", f"ev_charger_{idx}")))
    heal_give_way_order(load_balancing, current_type_charger_ids, battery_give_way_available(data))

    # Root battery config (New SSOT for REV F17)
    battery_data: dict[str, Any] = (
        data.get("battery", {}) if isinstance(data.get("battery"), dict) else {}
    )
    # battery.min_soc_percent lives outside the executor: section, so it is read
    # before the executor-section branch and applies on both return paths.
    min_soc_percent = _parse_min_soc_percent(battery_data)

    executor_data: dict[str, Any] = (
        data.get("executor", {}) if isinstance(data.get("executor"), dict) else {}
    )
    if not executor_data:
        logger.info("No executor section in config, using defaults")
        return ExecutorConfig(
            timezone=timezone,
            load_balancing=load_balancing,
            controller=ControllerConfig(min_soc_percent=min_soc_percent),
        )

    # Parse nested configs
    inverter_data: dict[str, Any] = (
        executor_data.get("inverter", {}) if isinstance(executor_data.get("inverter"), dict) else {}
    )

    # Helper for fallback loading
    def get_ent(key: str, old_key: str) -> str | None:
        return _str_or_none(inverter_data.get(key) or inverter_data.get(old_key))

    inverter = InverterConfig(
        work_mode=get_ent("work_mode", "work_mode_entity"),
        soc_target=_str_or_none(
            inverter_data.get("soc_target")
            or inverter_data.get("soc_target_entity")
            or executor_data.get("soc_target_entity")  # Fallback to legacy root location
        ),
        grid_charging_enable=get_ent("grid_charging_enable", "grid_charging_entity"),
        grid_charge_power=get_ent("grid_charge_power", "grid_charge_power_entity"),
        minimum_reserve=get_ent("minimum_reserve", "minimum_reserve_entity"),
        grid_max_export_power=get_ent("grid_max_export_power", "grid_max_export_power_entity"),
        grid_max_export_power_switch=get_ent(
            "grid_max_export_power_switch", "grid_max_export_power_switch_entity"
        ),
        max_charge_current=get_ent("max_charge_current", "max_charging_current_entity"),
        max_discharge_current=get_ent("max_discharge_current", "max_discharging_current_entity"),
        max_charge_power=get_ent("max_charge_power", "max_charging_power_entity"),
        max_discharge_power=get_ent("max_discharge_power", "max_discharging_power_entity"),
        control_unit=str(inverter_data.get("control_unit", "A")),
        # Capture all other keys as custom entities (Rev IP2)
        # REV F71: Add "custom_entities" to exclusion set to prevent stringification of nested dict
        custom_entities={
            k: _str_or_none(v)
            for k, v in inverter_data.items()
            if k
            not in {
                "work_mode",
                "work_mode_entity",
                "soc_target",
                "soc_target_entity",
                "grid_charging_enable",
                "grid_charging_entity",
                "grid_charge_power",
                "grid_charge_power_entity",
                "minimum_reserve",
                "minimum_reserve_entity",
                "grid_max_export_power",
                "grid_max_export_power_entity",
                "grid_max_export_power_switch",
                "grid_max_export_power_switch_entity",
                "max_charge_current",
                "max_charging_current_entity",
                "max_discharge_current",
                "max_discharging_current_entity",
                "max_charge_power",
                "max_charging_power_entity",
                "max_discharge_power",
                "max_discharging_power_entity",
                "control_unit",
                "custom_entities",  # REV F71: Don't stringify nested custom_entities dict
            }
        },
    )

    # REV F71: Explicitly merge nested custom_entities from YAML
    # This handles the case where users define custom_entities as a nested dict
    nested_custom: dict[str, Any] = (
        inverter_data.get("custom_entities", {})
        if isinstance(inverter_data.get("custom_entities"), dict)
        else {}
    )
    for k, v in nested_custom.items():
        if k not in inverter.custom_entities or inverter.custom_entities.get(k) is None:
            inverter.custom_entities[k] = _str_or_none(v)

    water_data: dict[str, Any] = (
        executor_data.get("water_heater", {})
        if isinstance(executor_data.get("water_heater"), dict)
        else {}
    )

    # Global water heater temperature config (house-level preferences, from executor.water_heater)
    water_heater = WaterHeaterGlobalConfig(
        temp_normal=int(water_data.get("temp_normal", WaterHeaterGlobalConfig.temp_normal)),
        temp_off=int(water_data.get("temp_off", WaterHeaterGlobalConfig.temp_off)),
        temp_boost=int(water_data.get("temp_boost", WaterHeaterGlobalConfig.temp_boost)),
        temp_max=int(water_data.get("temp_max", WaterHeaterGlobalConfig.temp_max)),
    )

    # Per-device water heater configs (from water_heaters[] array)
    water_heaters_array = data.get("water_heaters", [])
    water_heater_devices_list: list[WaterHeaterDeviceConfig] = []
    for idx, heater in enumerate(cast("list[dict[str, Any]]", water_heaters_array)):
        if not heater.get("enabled", True):
            continue
        target_ent = _str_or_none(heater.get("target_entity"))
        if not target_ent:
            continue  # Only include heaters with a target_entity
        heater_id = str(heater.get("id", f"water_heater_{idx}"))
        raw_control_type = heater.get("control_type")
        control_type = str(raw_control_type or "").strip().lower()
        if control_type not in ("switch", "temperature"):
            # Missing/unrecognised: follow the entity domain, else legacy default
            control_type = infer_control_type(target_ent) or "temperature"

        valid_prefixes = (
            ("switch.", "input_boolean.")
            if control_type == "switch"
            else (
                "number.",
                "input_number.",
            )
        )
        if not target_ent.startswith(valid_prefixes):
            logger.warning(
                "Skipping water heater '%s': control_type '%s' does not match target entity '%s'",
                heater_id,
                control_type,
                target_ent,
            )
            continue

        water_heater_devices_list.append(
            WaterHeaterDeviceConfig(
                id=heater_id,
                name=str(heater.get("name", heater_id)),
                target_entity=target_ent,
                power_kw=float(heater.get("power_kw", WaterHeaterDeviceConfig.power_kw)),
                control_type=control_type,
            )
        )

    # Per-device EV charger config (multi-device support)
    ev_chargers_array = data.get("ev_chargers", [])
    ev_chargers_list: list[EVChargerDeviceConfig] = []
    for idx, charger in enumerate(cast("list[dict[str, Any]]", ev_chargers_array)):
        if not charger.get("enabled", True):
            continue
        charger_id = str(charger.get("id", f"ev_charger_{idx}"))
        charger_phases_raw = charger.get("phases")
        charger_phases = (
            [int(p) for p in cast("list[Any]", charger_phases_raw)]
            if isinstance(charger_phases_raw, list)
            else [1, 2, 3]
        )

        deprecated_fields_present = [f for f in DEPRECATED_EV_GOAL_FIELDS if f in charger]
        if deprecated_fields_present:
            logger.warning(
                "EV charger '%s': %s is set in config but ignored — charging goals are "
                "set in the dashboard (stored in data/ev_multi_day_state.json), not config.yaml.",
                charger_id,
                ", ".join(sorted(deprecated_fields_present)),
            )

        grace_raw: Any = charger.get("missed_goal_grace_hours")
        missed_goal_grace_hours = (
            max(0.0, float(grace_raw))
            if grace_raw is not None
            else EVChargerDeviceConfig.missed_goal_grace_hours
        )

        ev_chargers_list.append(
            EVChargerDeviceConfig(
                id=charger_id,
                name=str(charger.get("name") or charger_id),
                switch_entity=_str_or_none(charger.get("switch_entity")),
                charge_enabled_value=(
                    str(charger["charge_enabled_value"]).strip()
                    if "charge_enabled_value" in charger
                    and charger["charge_enabled_value"] is not None
                    else EVChargerDeviceConfig.charge_enabled_value
                ),
                charge_disabled_value=(
                    str(charger["charge_disabled_value"]).strip()
                    if "charge_disabled_value" in charger
                    and charger["charge_disabled_value"] is not None
                    else EVChargerDeviceConfig.charge_disabled_value
                ),
                plugged_in_states=(
                    str(charger["plugged_in_states"]).strip()
                    if "plugged_in_states" in charger and charger["plugged_in_states"] is not None
                    else EVChargerDeviceConfig.plugged_in_states
                ),
                soc_sensor=_str_or_none(charger.get("soc_sensor")),
                plug_sensor=_str_or_none(charger.get("plug_sensor")),
                phase_1_value=(
                    str(charger["phase_1_value"]).strip()
                    if "phase_1_value" in charger and charger["phase_1_value"] is not None
                    else EVChargerDeviceConfig.phase_1_value
                ),
                phase_3_value=(
                    str(charger["phase_3_value"]).strip()
                    if "phase_3_value" in charger and charger["phase_3_value"] is not None
                    else EVChargerDeviceConfig.phase_3_value
                ),
                battery_capacity_kwh=charger.get("battery_capacity_kwh"),
                replan_on_plugin=bool(
                    charger.get("replan_on_plugin", EVChargerDeviceConfig.replan_on_plugin)
                ),
                replan_on_unplug=bool(
                    charger.get("replan_on_unplug", EVChargerDeviceConfig.replan_on_unplug)
                ),
                missed_goal_grace_hours=missed_goal_grace_hours,
                plug_unreachable_grace_minutes=plug_unreachable_grace_minutes(charger),
                ha_ready_by_entity=_str_or_none(charger.get("ha_ready_by_entity")),
                ha_target_soc_entity=_str_or_none(charger.get("ha_target_soc_entity")),
                type=str(charger.get("type", EVChargerDeviceConfig.type)).lower(),
                current_entity=_str_or_none(charger.get("current_entity")),
                min_current_a=int(
                    charger.get("min_current_a", EVChargerDeviceConfig.min_current_a)
                ),
                max_current_a=(
                    int(charger["max_current_a"])
                    if charger.get("max_current_a") is not None
                    else None
                ),
                phases=charger_phases,
                rated_power_kw=_positive_float_or_none(
                    charger.get("rated_power_kw"), "rated_power_kw"
                ),
                phase_sensor_l1=_str_or_none(charger.get("phase_sensor_l1")),
                phase_sensor_l2=_str_or_none(charger.get("phase_sensor_l2")),
                phase_sensor_l3=_str_or_none(charger.get("phase_sensor_l3")),
                phase_mode_entity=_str_or_none(charger.get("phase_mode_entity")),
                phase_switching_enabled=bool(
                    charger.get(
                        "phase_switching_enabled", EVChargerDeviceConfig.phase_switching_enabled
                    )
                ),
                phase_switch_hysteresis_kw=float(
                    charger.get(
                        "phase_switch_hysteresis_kw",
                        EVChargerDeviceConfig.phase_switch_hysteresis_kw,
                    )
                ),
                phase_switch_min_dwell_s=int(
                    charger.get(
                        "phase_switch_min_dwell_s",
                        EVChargerDeviceConfig.phase_switch_min_dwell_s,
                    )
                ),
                phase_1_line=_parse_phase_1_line(charger, charger_id, charger_phases),
                charge_overhead_kw=float(
                    charger.get("charge_overhead_kw", EVChargerDeviceConfig.charge_overhead_kw)
                ),
                start_loss_kwh=float(
                    charger.get("start_loss_kwh", EVChargerDeviceConfig.start_loss_kwh)
                ),
                charge_efficiency=float(
                    charger.get("charge_efficiency", EVChargerDeviceConfig.charge_efficiency)
                ),
                energy_added_sensor=_str_or_none(charger.get("energy_added_sensor")),
            )
        )

    notif_data: dict[str, Any] = (
        executor_data.get("notifications", {})
        if isinstance(executor_data.get("notifications"), dict)
        else {}
    )
    notifications = NotificationConfig(
        service=_str_or_none(notif_data.get("service", NotificationConfig.service)),
        on_charge_start=bool(notif_data.get("on_charge_start", NotificationConfig.on_charge_start)),
        on_charge_stop=bool(notif_data.get("on_charge_stop", NotificationConfig.on_charge_stop)),
        on_export_start=bool(notif_data.get("on_export_start", NotificationConfig.on_export_start)),
        on_export_stop=bool(notif_data.get("on_export_stop", NotificationConfig.on_export_stop)),
        on_water_heat_start=bool(
            notif_data.get("on_water_heat_start", NotificationConfig.on_water_heat_start)
        ),
        on_water_heat_stop=bool(
            notif_data.get("on_water_heat_stop", NotificationConfig.on_water_heat_stop)
        ),
        on_ev_charge_start=bool(
            notif_data.get("on_ev_charge_start", NotificationConfig.on_ev_charge_start)
        ),
        on_ev_charge_stop=bool(
            notif_data.get("on_ev_charge_stop", NotificationConfig.on_ev_charge_stop)
        ),
        on_soc_target_change=bool(
            notif_data.get("on_soc_target_change", NotificationConfig.on_soc_target_change)
        ),
        on_override_activated=bool(
            notif_data.get("on_override_activated", NotificationConfig.on_override_activated)
        ),
        on_error=bool(notif_data.get("on_error", NotificationConfig.on_error)),
        on_ev_soc_stale=bool(notif_data.get("on_ev_soc_stale", NotificationConfig.on_ev_soc_stale)),
        on_vacation_change=bool(
            notif_data.get("on_vacation_change", NotificationConfig.on_vacation_change)
        ),
        on_inverter_mode_revert=bool(
            notif_data.get("on_inverter_mode_revert", NotificationConfig.on_inverter_mode_revert)
        ),
        on_learned_parameter_change=bool(
            notif_data.get(
                "on_learned_parameter_change", NotificationConfig.on_learned_parameter_change
            )
        ),
        on_ev_plug_in_reminder=bool(
            notif_data.get("on_ev_plug_in_reminder", NotificationConfig.on_ev_plug_in_reminder)
        ),
        ev_plug_in_reminder_minutes=_parse_reminder_minutes(
            notif_data.get("ev_plug_in_reminder_minutes")
        ),
    )

    ctrl_data: dict[str, Any] = (
        executor_data.get("controller", {})
        if isinstance(executor_data.get("controller"), dict)
        else {}
    )

    # Function to get with fallback (Rev F17 Migration)
    def get_fb(
        key: str,
        legacy_key: str,
        default: Any,
        source: dict[str, Any] = battery_data,
        legacy_source: dict[str, Any] = ctrl_data,
    ) -> Any:
        # 1. Try new source
        val: Any = source.get(key)
        if val is not None:
            return val
        # 2. Try legacy source
        val = legacy_source.get(legacy_key)
        if val is not None:
            # logger.warning(f"Using legacy config key '{legacy_key}'. Please move to battery section.") # Logged by migration module
            return val
        return default

    controller = ControllerConfig(
        battery_capacity_kwh=float(
            str(
                get_fb(
                    "capacity_kwh", "battery_capacity_kwh", ControllerConfig.battery_capacity_kwh
                )
            )
        ),
        nominal_voltage_v=float(
            str(get_fb("nominal_voltage_v", "system_voltage_v", ControllerConfig.nominal_voltage_v))
        ),
        min_voltage_v=float(
            str(get_fb("min_voltage_v", "worst_case_voltage_v", ControllerConfig.min_voltage_v))
        ),
        min_charge_a=float(str(ctrl_data.get("min_charge_a", ControllerConfig.min_charge_a))),
        max_charge_a=float(
            str(get_fb("max_charge_a", "max_charge_a", ControllerConfig.max_charge_a))
        ),
        max_discharge_a=float(
            str(get_fb("max_discharge_a", "max_discharge_a", ControllerConfig.max_discharge_a))
        ),
        round_step_a=float(str(ctrl_data.get("round_step_a", ControllerConfig.round_step_a))),
        write_threshold_a=float(
            str(ctrl_data.get("write_threshold_a", ControllerConfig.write_threshold_a))
        ),
        max_charge_w=float(
            str(get_fb("max_charge_w", "max_charge_w", ControllerConfig.max_charge_w))
        ),
        max_discharge_w=float(
            str(get_fb("max_discharge_w", "max_discharge_w", ControllerConfig.max_discharge_w))
        ),
        min_charge_w=float(str(ctrl_data.get("min_charge_w", ControllerConfig.min_charge_w))),
        round_step_w=float(str(ctrl_data.get("round_step_w", ControllerConfig.round_step_w))),
        write_threshold_w=float(
            str(ctrl_data.get("write_threshold_w", ControllerConfig.write_threshold_w))
        ),
        charge_efficiency=float(
            str(
                get_fb("charge_efficiency", "charge_efficiency", ControllerConfig.charge_efficiency)
            )
        ),
        min_soc_percent=min_soc_percent,
    )

    excess_pv_data: dict[str, Any] = (
        executor_data.get("excess_pv", {})
        if isinstance(executor_data.get("excess_pv"), dict)
        else {}
    )
    priority_raw: Any = excess_pv_data.get("priority", [])
    priority_entries: list[ExcessPVSinkEntry] = []
    if isinstance(priority_raw, list):
        for entry_raw in cast("list[Any]", priority_raw):
            if not isinstance(entry_raw, dict):
                continue
            entry = cast("dict[str, Any]", entry_raw)
            entry_type = str(entry.get("type", "")).lower()
            if entry_type not in ("ev", "water_heater_boost", "custom_entity"):
                logger.warning(
                    "Ignoring excess_pv.priority[] entry with unknown type: %r", entry_type
                )
                continue
            reward_override = entry.get("reward_sek_per_kwh")
            priority_entries.append(
                ExcessPVSinkEntry(
                    type=entry_type,
                    charger_id=_str_or_none(entry.get("charger_id")),
                    surplus_deadband_kw=float(
                        entry.get("surplus_deadband_kw", ExcessPVSinkEntry.surplus_deadband_kw)
                    ),
                    reward_sek_per_kwh=(
                        float(reward_override) if reward_override is not None else None
                    ),
                    entity=_str_or_none(entry.get("entity")),
                    on_value=str(entry.get("on_value", "1")),
                    off_value=str(entry.get("off_value", "0")),
                    power_kw=float(entry.get("power_kw", 1.0)),
                )
            )

    excess_pv = ExcessPVConfig(
        priority=priority_entries,
        boost_reward_sek_per_kwh=float(excess_pv_data.get("boost_reward_sek_per_kwh", 0.5)),
        soc_threshold_percent=float(excess_pv_data.get("soc_threshold_percent", 95.0)),
    )

    return ExecutorConfig(
        enabled=bool(executor_data.get("enabled", False)),
        shadow_mode=bool(executor_data.get("shadow_mode", False)),
        interval_seconds=int(executor_data.get("interval_seconds", 300)),
        automation_toggle_entity=_str_or_none(executor_data.get("automation_toggle_entity")),
        manual_override_entity=_str_or_none(executor_data.get("manual_override_entity")),
        inverter=inverter,
        water_heater=water_heater,
        water_heater_devices=water_heater_devices_list,
        ev_chargers=ev_chargers_list,
        notifications=notifications,
        controller=controller,
        excess_pv=excess_pv,
        load_balancing=load_balancing,
        ev_nominal_voltage_v=nominal_voltage_v(data),
        schedule_path=str(executor_data.get("schedule_path", "data/schedule.json")),
        timezone=timezone,
        pause_reminder_minutes=int(executor_data.get("pause_reminder_minutes", 30)),
        max_schedule_age_hours=int(executor_data.get("max_schedule_age_hours", 2)),
        soc_deviation_replan_percent=_ranged_number(
            executor_data.get("soc_deviation_replan_percent", SOC_DEVIATION_REPLAN_DEFAULT),
            "soc_deviation_replan_percent",
            SOC_DEVIATION_REPLAN_RANGE,
            SOC_DEVIATION_REPLAN_DEFAULT,
        ),
        has_solar=has_solar,
        has_battery=has_battery,
        has_water_heater=has_water_heater,
        inverter_profile=inverter_profile,
    )


def validate_ev_chargers(config: ExecutorConfig) -> list[str]:
    """Return blocking configuration errors for enabled EV chargers.

    A `type: current` charger is started and stopped via its `switch_entity`
    (the ampere setpoint alone cannot stop charging), so it is required. For
    select-like entities the enabled/disabled options must be non-empty and
    different. Errors are logged; the executor skips actuation for such a
    charger until it is configured.
    """
    errors: list[str] = []
    for charger in config.ev_chargers:
        if charger.type != "current":
            continue
        switch_entity = (charger.switch_entity or "").strip()
        if not switch_entity:
            errors.append(
                f"EV charger '{charger.id}' has type 'current' but no switch_entity — "
                "set the charging-control entity used to start and stop charging"
            )
            continue
        domain = switch_entity.split(".", 1)[0] if "." in switch_entity else ""
        if domain in {"select", "input_select"}:
            enabled = charger.charge_enabled_value.strip()
            disabled = charger.charge_disabled_value.strip()
            if not enabled or not disabled:
                errors.append(
                    f"EV charger '{charger.id}' select charging mappings must be non-empty"
                )
            elif enabled == disabled:
                errors.append(
                    f"EV charger '{charger.id}' charge_enabled_value and "
                    "charge_disabled_value must differ"
                )

    for error in errors:
        logger.error("Config validation: %s", error)
    return errors


_MOCK_ENTITY_PATTERNS = ("mock", "test")


def _is_mock_entity(entity: str | None) -> bool:
    if not entity:
        return False
    lowered = entity.lower()
    return any(pattern in lowered for pattern in _MOCK_ENTITY_PATTERNS)


def check_mock_entities(config: ExecutorConfig) -> list[str]:
    """Warn (non-blocking) when an enabled device targets a mock/test entity id.

    A production instance should never silently plan capacity around a phantom
    device; the operator's local mock setup is legitimate but should be visible.
    """
    warnings: list[str] = []

    for heater in config.water_heater_devices:
        if _is_mock_entity(heater.target_entity):
            warnings.append(
                f"Water heater '{heater.name}' is ENABLED but targets a mock/test "
                f"entity: {heater.target_entity}"
            )

    for charger in config.ev_chargers:
        if _is_mock_entity(charger.switch_entity):
            warnings.append(
                f"EV charger '{charger.id}' is ENABLED but targets a mock/test "
                f"entity: {charger.switch_entity}"
            )

    if config.has_battery:
        inverter_entities = {
            "work_mode": config.inverter.work_mode,
            "soc_target": config.inverter.soc_target,
            "grid_charging_enable": config.inverter.grid_charging_enable,
            "grid_charge_power": config.inverter.grid_charge_power,
            "minimum_reserve": config.inverter.minimum_reserve,
            "grid_max_export_power": config.inverter.grid_max_export_power,
            "max_charge_current": config.inverter.max_charge_current,
            "max_discharge_current": config.inverter.max_discharge_current,
            "max_charge_power": config.inverter.max_charge_power,
            "max_discharge_power": config.inverter.max_discharge_power,
        }
        mock_field = next(
            (
                field_name
                for field_name, entity in inverter_entities.items()
                if _is_mock_entity(entity)
            ),
            None,
        )
        if mock_field:
            warnings.append(
                f"Inverter is ENABLED but targets a mock/test entity "
                f"({mock_field}): {inverter_entities[mock_field]}"
            )

    for warning in warnings:
        logger.warning(warning)

    return warnings
