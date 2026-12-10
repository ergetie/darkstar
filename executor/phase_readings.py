"""Protection-point phase readings: one sensor-state -> amps conversion.

Shared by the executor tick (REST reads) and the Home Assistant websocket push
(cached states), so both paths convert W/kW to A with the same voltage, sign
and unit rules.
"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any, cast

from backend.core.ha_client import resolve_power_unit
from backend.core.ha_timestamps import reading_timestamp
from backend.core.power_sensors import POINT_PHASE_POWER

from .load_balancer import PointReading, classify_phase_sensor_unit, power_to_current_a

if TYPE_CHECKING:
    from collections.abc import Callable
    from datetime import datetime

    from .config import ProtectionPointConfig

logger = logging.getLogger("darkstar.executor.phase_readings")


def parse_point_reading(
    point: ProtectionPointConfig,
    results: dict[str, Any],
    voltage_entities: dict[int, str],
    nominal_voltage_v: float,
    safe_float: Callable[[str | None, Any], float | None],
    *,
    warn_unrecognized: bool = True,
) -> tuple[PointReading, set[int]]:
    """One protection point's phase currents (A) and reading times, plus the
    phases that read as export, from entity states.

    `results` maps `phase_entity:<entity_id>` and `grid_voltage_l<phase>` to HA
    state dicts; `safe_float` parses a raw state (None when unusable).
    """
    import_sign = -1.0 if point.phase_sign == "import_negative" else 1.0
    current_a: dict[int, float] = {}
    updated_at: dict[int, datetime] = {}
    export_phases: set[int] = set()
    for phase, entity in enumerate(point.phase_sensors, start=1):
        if not entity:
            continue
        phase_state = results.get(f"phase_entity:{entity}")
        if not isinstance(phase_state, dict):
            continue
        phase_state = cast("dict[str, Any]", phase_state)
        raw_value = safe_float(entity, phase_state.get("state"))
        if raw_value is None:
            continue
        # Import sign convention (the point's phase_sign); no abs(): export
        # (negative after the sign) counts as 0 A below.
        raw_value *= import_sign

        attributes = cast("dict[str, Any]", phase_state.get("attributes") or {})
        unit_of_measurement = cast("str | None", attributes.get("unit_of_measurement"))
        device_class = cast("str | None", attributes.get("device_class"))
        if not (unit_of_measurement or "").strip():
            # A sensor Home Assistant gives no unit reads as the user chose (W or kW).
            chosen = resolve_power_unit(
                entity,
                unit_of_measurement,
                path_key=POINT_PHASE_POWER,
                warn_unitless=False,
            )
            if chosen.source == "override":
                unit_of_measurement = chosen.unit
        kind = classify_phase_sensor_unit(unit_of_measurement, device_class)
        power_updated_at = reading_timestamp(phase_state)

        if kind == "current":
            current_a[phase] = max(0.0, raw_value)
            if raw_value < 0:
                export_phases.add(phase)
            if power_updated_at is not None:
                updated_at[phase] = power_updated_at
            continue

        if kind not in ("power_w", "power_kw"):
            logger.warning(
                "Point %s phase L%d sensor %s has unrecognized unit %r; skipping reading",
                point.id,
                phase,
                entity,
                unit_of_measurement,
            )
            continue

        power_w = raw_value * 1000 if kind == "power_kw" else raw_value
        voltage_entity = voltage_entities.get(phase)
        if voltage_entity:
            voltage_state = results.get(f"grid_voltage_l{phase}")
            if not isinstance(voltage_state, dict):
                # Configured-but-missing voltage entity: skip this phase
                # entirely (no current entry) so the balancer's stale check
                # treats it as missing → stale fail-safe fires (force
                # min_current_a, then pause). Never substitute the nominal
                # voltage for a configured-but-unreadable sensor.
                continue
            voltage_state = cast("dict[str, Any]", voltage_state)
            parsed_voltage = safe_float(voltage_entity, voltage_state.get("state"))
            if parsed_voltage is None:
                continue
            voltage_v = parsed_voltage
            voltage_updated_at = reading_timestamp(voltage_state)
            if power_updated_at is None or voltage_updated_at is None:
                reading_updated_at = None
            else:
                reading_updated_at = min(power_updated_at, voltage_updated_at)
        else:
            voltage_v = nominal_voltage_v
            reading_updated_at = power_updated_at

        if voltage_v <= 0:
            continue

        amps = power_to_current_a(power_w, voltage_v)
        current_a[phase] = max(0.0, amps)
        if amps < 0:
            export_phases.add(phase)
        if reading_updated_at is not None:
            updated_at[phase] = reading_updated_at
    return PointReading(current_a, updated_at), export_phases
