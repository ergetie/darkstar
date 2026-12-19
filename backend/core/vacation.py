"""Single resolver for the effective vacation state.

Vacation is on when the Home Assistant vacation entity is on, when the config
window ``water_heating.vacation_mode.start``/``end`` contains now, or when
``enabled`` is true without an end (legacy, active until turned off).
"""

from __future__ import annotations

import asyncio
import logging
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING, Any, cast

import pytz

from utils.time_utils import dst_safe_localize

if TYPE_CHECKING:
    from collections.abc import Sequence

logger = logging.getLogger("darkstar.vacation")

# Water heating is not blocked during the last hours of a window so the tank is
# hot on arrival. Deliberately a constant, not a setting.
VACATION_PREHEAT_HOURS = 12

LOCAL_DATETIME_FORMAT = "%Y-%m-%dT%H:%M"


def parse_local_datetime(value: Any, tz: pytz.BaseTzInfo | str) -> datetime | None:
    """Parse a naive local ``YYYY-MM-DDTHH:MM`` string into an aware datetime.

    Empty or unset values return ``None``. Raises ``ValueError`` when the value
    is set but unparseable.
    """
    if value is None or value == "":
        return None
    if not isinstance(value, str):
        raise ValueError(f"expected a local datetime string (YYYY-MM-DDTHH:MM), got {value!r}")
    try:
        naive = datetime.strptime(value.strip(), LOCAL_DATETIME_FORMAT)
    except ValueError as exc:
        raise ValueError(f"{value!r} is not a local datetime (YYYY-MM-DDTHH:MM)") from exc
    return dst_safe_localize(naive, tz)


def format_local_datetime(value: datetime, tz: pytz.BaseTzInfo | str) -> str:
    """Format an aware datetime as local ``YYYY-MM-DDTHH:MM`` in ``tz``."""
    zone = pytz.timezone(tz) if isinstance(tz, str) else tz
    return value.astimezone(zone).strftime(LOCAL_DATETIME_FORMAT)


def _vacation_cfg(config: dict[str, Any]) -> dict[str, Any]:
    water: Any = config.get("water_heating")
    if not isinstance(water, dict):
        return {}
    vacation: Any = cast("dict[str, Any]", water).get("vacation_mode")
    return cast("dict[str, Any]", vacation) if isinstance(vacation, dict) else {}


def config_timezone(config: dict[str, Any]) -> pytz.BaseTzInfo:
    try:
        return pytz.timezone(str(config.get("timezone") or "Europe/Stockholm"))
    except pytz.UnknownTimeZoneError:
        return pytz.timezone("Europe/Stockholm")


@dataclass(frozen=True)
class VacationStatus:
    """Effective vacation state at one instant."""

    active: bool
    scheduled: bool
    source: str | None  # "ha", "ui" or None
    start: datetime | None
    end: datetime | None
    ha_on: bool = False
    window_enabled: bool = False

    def blocks(self, slot_start: datetime) -> bool:
        """True when water heating is blocked in the slot starting at ``slot_start``.

        A Home Assistant toggle blocks every slot. A config window blocks
        ``[start, end - VACATION_PREHEAT_HOURS)``; an empty end blocks from the
        start onward.
        """
        if self.ha_on:
            return True
        if not self.window_enabled:
            return False
        if self.start is not None and slot_start < self.start:
            return False
        if self.end is None:
            return True
        return slot_start < self.end - timedelta(hours=VACATION_PREHEAT_HOURS)


def resolve_vacation(config: dict[str, Any], ha_on: bool, now: datetime) -> VacationStatus:
    """Resolve the effective vacation state. ``now`` must be timezone-aware."""
    tz = config_timezone(config)
    cfg = _vacation_cfg(config)
    enabled = bool(cfg.get("enabled", False))
    start: datetime | None = None
    end: datetime | None = None
    if enabled:
        try:
            start = parse_local_datetime(cfg.get("start"), tz)
            end = parse_local_datetime(cfg.get("end"), tz)
        except ValueError as exc:
            logger.warning("Ignoring invalid vacation window: %s", exc)
            enabled = False
            start = end = None

    expired = enabled and end is not None and end <= now
    window_enabled = enabled and not expired
    window_active = (
        window_enabled and (start is None or start <= now) and (end is None or now < end)
    )
    scheduled = window_enabled and start is not None and start > now

    if ha_on:
        return VacationStatus(
            active=True,
            scheduled=scheduled,
            source="ha",
            start=start if window_enabled else None,
            end=end if window_enabled else None,
            ha_on=True,
            window_enabled=window_enabled,
        )
    return VacationStatus(
        active=window_active,
        scheduled=scheduled,
        source="ui" if window_active else None,
        start=start if window_enabled else None,
        end=end if window_enabled else None,
        ha_on=False,
        window_enabled=window_enabled,
    )


def _clear_if_expired(config: dict[str, Any], now: datetime) -> bool:
    cfg = _vacation_cfg(config)
    if not cfg.get("enabled", False):
        return False
    try:
        end = parse_local_datetime(cfg.get("end"), config_timezone(config))
    except ValueError:
        return False
    if end is None or end > now:
        return False
    cfg["enabled"] = False
    cfg["start"] = ""
    cfg["end"] = ""
    return True


def clear_expired_vacation_sync(config_path: str | Path, now: datetime | None = None) -> bool:
    """Clear an expired window in the config file. Returns True when it cleared."""
    from backend.config_migration import update_config
    from backend.core.secrets import load_yaml

    moment = now or datetime.now(pytz.UTC)
    # Cheap read-only check first: a rewrite (and backup) only happens when expired.
    if not _clear_if_expired(load_yaml(str(config_path)), moment):
        return False
    cleared = False

    def mutate(data: dict[str, Any]) -> None:
        nonlocal cleared
        cleared = _clear_if_expired(data, moment)

    wrote = update_config(Path(config_path), mutate)
    return cleared and wrote


async def clear_expired_vacation(config_path: str | Path, now: datetime | None = None) -> bool:
    """Async wrapper running the config write in a worker thread."""
    return await asyncio.to_thread(clear_expired_vacation_sync, config_path, now)


def vacation_slot_indices(
    status: VacationStatus,
    slots: Sequence[Any],
    now: datetime,
    tz: pytz.BaseTzInfo,
) -> tuple[list[int], list[int]]:
    """Slot indices for the planner: ``(blocked, ready_by)``.

    ``blocked`` are the slots whose start the resolver blocks. ``ready_by`` are the
    slots starting in ``[max(now, end - VACATION_PREHEAT_HOURS), end)`` when a window
    end lies inside the horizon and vacation is not a Home Assistant toggle; empty
    otherwise. Slot objects need a ``start_time`` and ``end_time`` (naive = local).
    """

    def aware(value: datetime) -> datetime:
        return value if value.tzinfo is not None else dst_safe_localize(value, tz)

    starts = [aware(s.start_time) for s in slots]
    blocked = [i for i, start in enumerate(starts) if status.blocks(start)]
    ready: list[int] = []
    end = status.end
    if end is not None and not status.ha_on and status.window_enabled and slots:
        horizon_end = aware(slots[-1].end_time)
        if end <= horizon_end:
            lower = max(now, end - timedelta(hours=VACATION_PREHEAT_HOURS))
            ready = [i for i, start in enumerate(starts) if lower <= start < end]
    return blocked, ready
