from datetime import datetime

import sqlalchemy as sa
from sqlalchemy import Boolean, DateTime, Float, Integer, String, Text, UniqueConstraint, text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlalchemy.sql import ColumnElement, func

from backend.measurement_provenance import NON_DEVICE_COMPONENTS, UNMEASURED_DEVICE_METHODS


class Base(DeclarativeBase):
    pass


class SlotObservation(Base):
    __tablename__ = "slot_observations"

    slot_start: Mapped[str] = mapped_column(String, primary_key=True)
    slot_end: Mapped[str] = mapped_column(String)
    import_kwh: Mapped[float] = mapped_column(Float, default=0.0, server_default=text("0"))
    export_kwh: Mapped[float] = mapped_column(Float, default=0.0, server_default=text("0"))
    pv_kwh: Mapped[float] = mapped_column(Float, default=0.0, server_default=text("0"))
    load_kwh: Mapped[float] = mapped_column(Float, default=0.0, server_default=text("0"))
    water_kwh: Mapped[float] = mapped_column(Float, default=0.0, server_default=text("0"))
    ev_charging_kwh: Mapped[float] = mapped_column(Float, default=0.0, server_default=text("0"))
    batt_charge_kwh: Mapped[float | None] = mapped_column(Float)
    batt_discharge_kwh: Mapped[float | None] = mapped_column(Float)
    soc_start_percent: Mapped[float | None] = mapped_column(Float)
    soc_end_percent: Mapped[float | None] = mapped_column(Float)
    import_price_sek_kwh: Mapped[float | None] = mapped_column(Float)
    export_price_sek_kwh: Mapped[float | None] = mapped_column(Float)
    executed_action: Mapped[str | None] = mapped_column(String)
    quality_flags: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime | None] = mapped_column(DateTime, default=func.now())


def _sql_list(values: frozenset[str]) -> str:
    return ", ".join(f"'{value}'" for value in sorted(values))


# json_each must never see malformed JSON (SQLite does not promise AND short-circuiting).
_SAFE_FLAGS_SQL = "CASE WHEN json_valid({col}) THEN {col} ELSE '{{}}' END"
UNMEASURED_COMPONENTS_PATH = "'$.recording.components'"

UNMEASURED_DEVICE_SQL = (
    "(COALESCE(json_extract("
    + _SAFE_FLAGS_SQL.format(col="slot_observations.quality_flags")
    + ", '$.base_load.reliable') = 0, 0) OR EXISTS ("
    "SELECT 1 FROM json_each("
    + _SAFE_FLAGS_SQL.format(col="slot_observations.quality_flags")
    + f", {UNMEASURED_COMPONENTS_PATH}) AS je "
    f"WHERE (je.key NOT IN ({_sql_list(NON_DEVICE_COMPONENTS)}) "
    f"AND json_extract(je.value, '$.method') IN ({_sql_list(UNMEASURED_DEVICE_METHODS)})) "
    "OR (je.key = 'load' AND json_extract(je.value, '$.method') = 'unknown')))"
)

# Slots per device component whose recorded method is ``unknown``, in a slot_start range.
UNMEASURED_BY_COMPONENT_SQL = (
    "SELECT je.key, COUNT(*) FROM slot_observations AS o, json_each("
    + _SAFE_FLAGS_SQL.format(col="o.quality_flags")
    + f", {UNMEASURED_COMPONENTS_PATH}) AS je "
    "WHERE o.slot_start >= :start AND o.slot_start < :end "
    f"AND je.key NOT IN ({_sql_list(NON_DEVICE_COMPONENTS)}) "
    "AND json_extract(je.value, '$.method') = 'unknown' GROUP BY je.key"
)


def unmeasured_device_clause() -> ColumnElement[bool]:
    """SQL twin of ``ml.load_clean.has_unmeasured_device`` for ``slot_observations``.

    True when ``quality_flags.recording.components`` has a device component (anything but
    grid, load, pv and battery) with an unmeasured method, or ``load`` itself ``unknown``,
    or ``quality_flags.base_load.reliable`` is false (also without provenance).
    False, never NULL, for rows without parseable flags. Use ``~clause`` to keep
    slots whose load is a measured base load.
    """
    return sa.literal_column(UNMEASURED_DEVICE_SQL, type_=Boolean)


class EvChargerObservation(Base):
    """Per-charger recorded EV energy for one slot (sum over chargers = ev_charging_kwh)."""

    __tablename__ = "ev_charger_observations"

    slot_start: Mapped[str] = mapped_column(String, primary_key=True)
    charger_id: Mapped[str] = mapped_column(String, primary_key=True)
    energy_kwh: Mapped[float] = mapped_column(Float, nullable=False)
    # Car-side energy for the slot (ev-charging-losses D4): from the charger's
    # energy-added sensor ("sensor") or fresh SoC delta x capacity ("soc").
    car_energy_kwh: Mapped[float | None] = mapped_column(Float, nullable=True)
    car_energy_source: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime | None] = mapped_column(DateTime, default=func.now())


class LearnedParameter(Base):
    """One learned (or lockable) hardware parameter with evidence and lock state."""

    __tablename__ = "learned_parameters"

    key: Mapped[str] = mapped_column(String, primary_key=True)
    # Latest accepted estimate; applied_value is the step-limited value the planner uses.
    learned_value: Mapped[float | None] = mapped_column(Float, nullable=True)
    confidence: Mapped[float | None] = mapped_column(Float, nullable=True)
    evidence_json: Mapped[str] = mapped_column(Text, default="{}", server_default=text("'{}'"))
    estimated_at: Mapped[str | None] = mapped_column(String, nullable=True)
    applied_value: Mapped[float | None] = mapped_column(Float, nullable=True)
    applied_at: Mapped[str | None] = mapped_column(String, nullable=True)
    status_note: Mapped[str | None] = mapped_column(Text, nullable=True)
    locked: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    locked_value: Mapped[float | None] = mapped_column(Float, nullable=True)
    updated_at: Mapped[str | None] = mapped_column(String, nullable=True)


class LearnedParameterHistory(Base):
    """Every applied change, expiry, recovery and lock change of a learned parameter."""

    __tablename__ = "learned_parameter_history"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    key: Mapped[str] = mapped_column(String)
    at: Mapped[str] = mapped_column(String)
    event: Mapped[str] = mapped_column(String)
    old_value: Mapped[float | None] = mapped_column(Float, nullable=True)
    new_value: Mapped[float | None] = mapped_column(Float, nullable=True)
    confidence: Mapped[float | None] = mapped_column(Float, nullable=True)
    evidence_json: Mapped[str | None] = mapped_column(Text, nullable=True)
    notify_state: Mapped[str] = mapped_column(String, default="none", server_default=text("'none'"))
    notified_at: Mapped[str | None] = mapped_column(String, nullable=True)

    __table_args__ = (sa.Index("ix_learned_parameter_history_key_at", "key", "at"),)


class InverterLossObservation(Base):
    """Per-slot inverter loss energy from the optional loss sensor (never zero-filled)."""

    __tablename__ = "inverter_loss_observations"

    slot_start: Mapped[str] = mapped_column(String, primary_key=True)
    loss_kwh: Mapped[float] = mapped_column(Float, nullable=False)
    created_at: Mapped[datetime | None] = mapped_column(DateTime, default=func.now())


class SlotForecast(Base):
    __tablename__ = "slot_forecasts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    slot_start: Mapped[str] = mapped_column(String)
    pv_forecast_kwh: Mapped[float] = mapped_column(Float, default=0.0, server_default=text("0"))
    openmeteo_pv_forecast_kwh: Mapped[float | None] = mapped_column(Float)
    load_forecast_kwh: Mapped[float] = mapped_column(Float, default=0.0, server_default=text("0"))
    pv_ml_residual_raw_kwh: Mapped[float | None] = mapped_column(Float)
    pv_p10: Mapped[float | None] = mapped_column(Float)
    pv_p90: Mapped[float | None] = mapped_column(Float)
    load_p10: Mapped[float | None] = mapped_column(Float)
    load_p90: Mapped[float | None] = mapped_column(Float)
    base_load_forecast_kwh: Mapped[float] = mapped_column(
        Float, default=0.0, server_default=text("0.0")
    )
    base_load_p10: Mapped[float | None] = mapped_column(Float)
    base_load_p90: Mapped[float | None] = mapped_column(Float)
    temp_c: Mapped[float | None] = mapped_column(Float)

    forecast_version: Mapped[str] = mapped_column(String)
    created_at: Mapped[datetime | None] = mapped_column(DateTime, default=func.now())

    __table_args__ = (UniqueConstraint("slot_start", "forecast_version"),)


class SlotPlan(Base):
    __tablename__ = "slot_plans"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    slot_start: Mapped[str] = mapped_column(String, unique=True)
    # NULL = unknown (rows stored before this column existed); read as 15 min.
    slot_end: Mapped[str | None] = mapped_column(String)
    planned_charge_kwh: Mapped[float | None] = mapped_column(Float)
    planned_discharge_kwh: Mapped[float | None] = mapped_column(Float)
    planned_soc_percent: Mapped[float | None] = mapped_column(Float)
    projected_soc_percent: Mapped[float | None] = mapped_column(Float)
    planned_import_kwh: Mapped[float | None] = mapped_column(Float)
    planned_export_kwh: Mapped[float | None] = mapped_column(Float)
    planned_water_heating_kwh: Mapped[float | None] = mapped_column(Float)
    # Aggregate over all chargers. NULL = unknown (rows stored before this column existed).
    planned_ev_charging_kwh: Mapped[float | None] = mapped_column(Float)
    planned_cost_sek: Mapped[float | None] = mapped_column(Float)
    created_at: Mapped[datetime | None] = mapped_column(DateTime, default=func.now())


class ConfigVersion(Base):
    __tablename__ = "config_versions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    created_at: Mapped[datetime | None] = mapped_column(DateTime, default=func.now())
    yaml_blob: Mapped[str] = mapped_column(Text)
    reason: Mapped[str | None] = mapped_column(String)
    metrics_json: Mapped[str | None] = mapped_column(Text)
    applied: Mapped[bool] = mapped_column(Boolean, default=False)


class LearningRun(Base):
    __tablename__ = "learning_runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime, default=func.now())
    completed_at: Mapped[datetime | None] = mapped_column(DateTime)
    horizon_days: Mapped[int] = mapped_column(Integer, default=7)
    params_json: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(String, default="started")
    result_metrics_json: Mapped[str | None] = mapped_column(Text)
    error_message: Mapped[str | None] = mapped_column(Text)

    # ARC11: Unified Training Tracking
    training_type: Mapped[str | None] = mapped_column(String)  # "automatic", "manual"
    models_trained: Mapped[str | None] = mapped_column(Text)  # JSON array
    training_duration_seconds: Mapped[int | None] = mapped_column(Integer)
    partial_failure: Mapped[bool] = mapped_column(Boolean, default=False)


class LearningParamHistory(Base):
    __tablename__ = "learning_param_history"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_id: Mapped[int | None] = mapped_column(Integer)
    param_path: Mapped[str] = mapped_column(String)
    old_value: Mapped[str | None] = mapped_column(String)
    new_value: Mapped[str | None] = mapped_column(String)
    loop: Mapped[str | None] = mapped_column(String)
    reason: Mapped[str | None] = mapped_column(String)
    created_at: Mapped[datetime | None] = mapped_column(DateTime, default=func.now())


class PlannerDebug(Base):
    __tablename__ = "planner_debug"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    created_at: Mapped[str] = mapped_column(String)
    payload: Mapped[str] = mapped_column(Text)


class ProtectionPointSample(Base):
    """Per-minute current and fuse heat of one protection point (fuse-protection-points)."""

    __tablename__ = "protection_point_samples"
    __table_args__ = (sa.Index("ix_protection_point_samples_sampled_at", "sampled_at"),)

    # Minute start, UTC ISO ("+00:00"): DST-safe range queries and the prune format.
    sampled_at: Mapped[str] = mapped_column(String, primary_key=True)
    point_id: Mapped[str] = mapped_column(String, primary_key=True)
    current_l1_a: Mapped[float | None] = mapped_column(Float)
    current_l2_a: Mapped[float | None] = mapped_column(Float)
    current_l3_a: Mapped[float | None] = mapped_column(Float)
    peak_l1_a: Mapped[float | None] = mapped_column(Float)
    peak_l2_a: Mapped[float | None] = mapped_column(Float)
    peak_l3_a: Mapped[float | None] = mapped_column(Float)
    heat_l1_pct: Mapped[float | None] = mapped_column(Float)
    heat_l2_pct: Mapped[float | None] = mapped_column(Float)
    heat_l3_pct: Mapped[float | None] = mapped_column(Float)
    rating_a: Mapped[float] = mapped_column(Float)
    safety_percent: Mapped[float] = mapped_column(Float)
    relief_active: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    relief_max_a: Mapped[float | None] = mapped_column(Float)
    stale: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))


class LoadBalancerDeviceSample(Base):
    """Per-minute balancer action on one controlled device (load-balancer-executor-redesign).

    Units follow the device type: A for chargers, W for the battery and for the
    restore power (`measured`) of a shed load, whose `applied` is 1 (on) or 0 (off).
    """

    __tablename__ = "load_balancer_device_samples"
    __table_args__ = (sa.Index("ix_load_balancer_device_samples_sampled_at", "sampled_at"),)

    # Minute start, UTC ISO ("+00:00"): DST-safe range queries and the prune format.
    sampled_at: Mapped[str] = mapped_column(String, primary_key=True)
    device_key: Mapped[str] = mapped_column(String, primary_key=True)
    device_type: Mapped[str] = mapped_column(String)
    name: Mapped[str] = mapped_column(String)
    state: Mapped[str | None] = mapped_column(String)
    planned: Mapped[float | None] = mapped_column(Float)
    applied: Mapped[float | None] = mapped_column(Float)
    measured: Mapped[float | None] = mapped_column(Float)
    phase_mode: Mapped[int | None] = mapped_column(Integer)
    relief_1p: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    phase_1_line: Mapped[int | None] = mapped_column(Integer)
    failsafe: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    paused: Mapped[int] = mapped_column(Integer, default=0, server_default=text("0"))
    reason: Mapped[str | None] = mapped_column(String)


class SIndexHistory(Base):
    __tablename__ = "s_index_history"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    created_at: Mapped[str] = mapped_column(String, index=True)
    payload: Mapped[str] = mapped_column(Text)


class VacationState(Base):
    __tablename__ = "vacation_state"

    key: Mapped[str] = mapped_column(String, primary_key=True)
    value: Mapped[str | None] = mapped_column(String)
    updated_at: Mapped[str | None] = mapped_column(String)


class SystemState(Base):
    __tablename__ = "system_state"

    key: Mapped[str] = mapped_column(String, primary_key=True)
    value: Mapped[str | None] = mapped_column(Text)
    updated_at: Mapped[datetime | None] = mapped_column(DateTime, default=func.now())


class ExecutionLog(Base):
    __tablename__ = "execution_log"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    executed_at: Mapped[str] = mapped_column(String, index=True)
    slot_start: Mapped[str] = mapped_column(String, index=True)
    planned_charge_kw: Mapped[float | None] = mapped_column(Float)
    planned_discharge_kw: Mapped[float | None] = mapped_column(Float)
    planned_export_kw: Mapped[float | None] = mapped_column(Float)
    planned_water_kw: Mapped[float | None] = mapped_column(Float)
    planned_soc_target: Mapped[int | None] = mapped_column(Integer)
    planned_soc_projected: Mapped[int | None] = mapped_column(Integer)
    commanded_work_mode: Mapped[str | None] = mapped_column(String)
    commanded_grid_charging: Mapped[int | None] = mapped_column(Integer)
    commanded_charge_current_a: Mapped[float | None] = mapped_column(Float)
    commanded_discharge_current_a: Mapped[float | None] = mapped_column(Float)
    commanded_soc_target: Mapped[int | None] = mapped_column(Integer)
    commanded_water_temp: Mapped[int | None] = mapped_column(Integer)
    before_soc_percent: Mapped[float | None] = mapped_column(Float)
    before_work_mode: Mapped[str | None] = mapped_column(String)
    before_water_temp: Mapped[float | None] = mapped_column(Float)
    before_pv_kw: Mapped[float | None] = mapped_column(Float)
    before_load_kw: Mapped[float | None] = mapped_column(Float)
    override_active: Mapped[int] = mapped_column(Integer, default=0)
    override_type: Mapped[str | None] = mapped_column(String)
    override_reason: Mapped[str | None] = mapped_column(String)
    success: Mapped[int] = mapped_column(Integer)
    error_message: Mapped[str | None] = mapped_column(Text)
    duration_ms: Mapped[int | None] = mapped_column(Integer)
    source: Mapped[str] = mapped_column(String, default="native")
    executor_version: Mapped[str | None] = mapped_column(String)
    commanded_unit: Mapped[str] = mapped_column(String, default="A")
    action_results: Mapped[str | None] = mapped_column(Text)
    ev_charging_kw: Mapped[float | None] = mapped_column(Float)


class PriceForecast(Base):
    __tablename__ = "price_forecasts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    slot_start: Mapped[str] = mapped_column(String, index=True)
    issue_timestamp: Mapped[str] = mapped_column(String)
    days_ahead: Mapped[int] = mapped_column(Integer)
    spot_p10: Mapped[float | None] = mapped_column(Float)
    spot_p50: Mapped[float | None] = mapped_column(Float)
    spot_p90: Mapped[float | None] = mapped_column(Float)
    wind_index: Mapped[float | None] = mapped_column(Float)
    temperature_c: Mapped[float | None] = mapped_column(Float)
    cloud_cover: Mapped[float | None] = mapped_column(Float)
    radiation_wm2: Mapped[float | None] = mapped_column(Float)
    # End (exclusive, ISO) of the published-price horizon available at issue time
    known_prices_until: Mapped[str | None] = mapped_column(String, nullable=True)

    __table_args__ = (
        sa.Index("ix_price_forecasts_slot_start_issue_timestamp", "slot_start", "issue_timestamp"),
    )
