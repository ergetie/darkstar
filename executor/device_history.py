"""Per-minute history of what the load balancer did to each controlled device.

The serialized balancer status of every tick (`Executor.get_load_balancer_status`)
is accumulated per device and minute and a finished minute is written as one row
of `load_balancer_device_samples`. Aggregation keeps interventions visible: the
highest planned and the lowest applied value of the minute, never their mean.
A device that is not part of the status in a minute has no row. Nothing here may
disturb the executor tick: failures are logged once per cause.
"""

import logging
import math
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING, Any, cast

from sqlalchemy import select

from backend.learning.models import LoadBalancerDeviceSample

if TYPE_CHECKING:
    from .history import ExecutionHistory

logger = logging.getLogger(__name__)

TARGET_BUCKETS = 600
MAX_REASON_CHARS = 200
BATTERY_KEY = "battery"


def _minute_start(moment: datetime) -> str:
    """UTC ISO text of the minute start (the primary-key and prune format)."""
    return moment.astimezone(UTC).replace(second=0, microsecond=0).isoformat()


def _num(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value) if math.isfinite(value) else None


@dataclass
class _Tick:
    """One tick of one device, normalised across device types."""

    key: str
    device_type: str
    name: str
    state: str | None
    planned: float | None
    applied: float | None
    measured: float | None
    phase_mode: int | None
    relief_1p: bool
    phase_1_line: int | None
    failsafe: bool
    paused: bool
    reason: str | None


def _entries(status: dict[str, Any], key: str) -> list[dict[str, Any]]:
    return cast("list[dict[str, Any]]", status.get(key) or [])


def ticks_of(status: dict[str, Any] | None) -> list[_Tick]:
    """Devices of a serialized balancer status (empty when disabled)."""
    if not status or not status.get("enabled"):
        return []
    ticks: list[_Tick] = []
    for ev in _entries(status, "ev"):
        state = str(ev.get("state") or "idle")
        applied = _num(ev.get("setpoint_a"))
        ticks.append(
            _Tick(
                key=f"charger:{ev.get('charger_id')}",
                device_type="charger",
                name=str(ev.get("charger_name") or ev.get("charger_id")),
                state=state,
                planned=_num(ev.get("planned_target_a")),
                applied=applied,
                measured=_num(ev.get("measured_a")),
                phase_mode=int(ev["phase_mode"]) if _num(ev.get("phase_mode")) else None,
                relief_1p=bool(ev.get("relief_1p")),
                phase_1_line=int(ev["phase_1_line"]) if _num(ev.get("phase_1_line")) else None,
                failsafe=state == "stale_fallback",
                paused=bool(ev.get("paused")) or (applied is None and state == "paused"),
                reason=str(ev.get("relief_reason") or ev.get("reason") or "") or None,
            )
        )
    for load in _entries(status, "shed"):
        shed = bool(load.get("shed"))
        ticks.append(
            _Tick(
                key=f"shed:{load.get('load_id')}",
                device_type="shed",
                name=str(load.get("load_id")),
                state="shed" if load.get("actively_shedding") else ("off" if shed else "on"),
                planned=None,
                applied=0.0 if shed else 1.0,
                measured=_num(load.get("power_w")),
                phase_mode=None,
                relief_1p=False,
                phase_1_line=None,
                failsafe=False,
                paused=False,
                reason=str(load.get("reason") or "") or None,
            )
        )
    battery = cast("dict[str, Any] | None", status.get("battery"))
    if battery:
        state = str(battery.get("state") or "idle")
        ticks.append(
            _Tick(
                key=BATTERY_KEY,
                device_type="battery",
                name="Battery",
                state=state,
                planned=_num(battery.get("planned_w")),
                applied=_num(battery.get("cap_w")),
                measured=None,
                phase_mode=None,
                relief_1p=False,
                phase_1_line=None,
                failsafe=False,
                paused=state == "paused",
                reason=str(battery.get("reason") or "") or None,
            )
        )
    return ticks


@dataclass
class _Minute:
    """Accumulator of one device's ticks within one minute."""

    sampled_at: str
    device_type: str = ""
    name: str = ""
    state: str | None = None
    planned: float | None = None
    applied: float | None = None
    applied_seen: bool = False
    measured_sum: float = 0.0
    measured_count: int = 0
    phase_mode: int | None = None
    relief_1p: bool = False
    phase_1_line: int | None = None
    failsafe: bool = False
    paused: bool = False
    reason: str | None = None

    def add(self, tick: _Tick) -> None:
        self.device_type = tick.device_type
        self.name = tick.name
        self.state = tick.state
        if tick.planned is not None:
            self.planned = tick.planned if self.planned is None else max(self.planned, tick.planned)
        if tick.applied is not None:
            self.applied = tick.applied if self.applied is None else min(self.applied, tick.applied)
        if tick.measured is not None:
            self.measured_sum += tick.measured
            self.measured_count += 1
        if tick.phase_mode is not None:
            self.phase_mode = tick.phase_mode
        self.relief_1p = self.relief_1p or tick.relief_1p
        if tick.phase_1_line is not None:
            self.phase_1_line = tick.phase_1_line
        self.failsafe = self.failsafe or tick.failsafe
        self.paused = self.paused or tick.paused
        if tick.reason:
            self.reason = tick.reason[:MAX_REASON_CHARS]

    def row(self, key: str) -> LoadBalancerDeviceSample:
        return LoadBalancerDeviceSample(
            sampled_at=self.sampled_at,
            device_key=key,
            device_type=self.device_type,
            name=self.name,
            state=self.state,
            planned=self.planned,
            # A paused charger has no setpoint: null, never zero.
            applied=self.applied,
            measured=self.measured_sum / self.measured_count if self.measured_count else None,
            phase_mode=self.phase_mode,
            relief_1p=int(self.relief_1p),
            phase_1_line=self.phase_1_line,
            failsafe=int(self.failsafe),
            paused=int(self.paused),
            reason=self.reason,
        )


class DeviceHistoryRecorder:
    """Accumulates the balancer's device actions per minute and writes finished minutes."""

    def __init__(self, history: "ExecutionHistory", interval_seconds: float = 60.0) -> None:
        self._history = history
        self._interval_seconds = interval_seconds
        self._minutes: dict[str, _Minute] = {}
        self._failure: str | None = None

    def set_interval(self, interval_seconds: float) -> None:
        self._interval_seconds = interval_seconds

    def record(self, now: datetime, status: dict[str, Any] | None) -> None:
        """Feed one tick's serialized status; never raises."""
        try:
            self._record(now, status)
        except Exception as exc:
            self._log_failure(exc)

    def _record(self, now: datetime, status: dict[str, Any] | None) -> None:
        if not status or not status.get("enabled"):
            # Disabled: nothing is sampled; a half-finished minute is dropped.
            self._minutes.clear()
            return
        ticks = ticks_of(status)
        minute = _minute_start(now)
        finished: list[LoadBalancerDeviceSample] = []
        current = {t.key for t in ticks}
        for key in list(self._minutes):
            if key not in current or self._minutes[key].sampled_at != minute:
                finished.append(self._minutes.pop(key).row(key))
        for tick in ticks:
            self._minutes.setdefault(tick.key, _Minute(minute)).add(tick)
        if self._interval_seconds > 60:
            # A tick slower than a minute is its own sample.
            finished.extend(acc.row(key) for key, acc in self._minutes.items())
            self._minutes.clear()
        if finished:
            self._write(finished)

    def _write(self, rows: list[LoadBalancerDeviceSample]) -> None:
        try:
            with self._history.Session() as session:
                for row in rows:
                    session.merge(row)
                session.commit()
            self._failure = None
        except Exception as exc:
            self._log_failure(exc)

    def _log_failure(self, exc: Exception) -> None:
        cause = f"{type(exc).__name__}: {str(exc).splitlines()[0] if str(exc) else ''}"
        if cause != self._failure:
            logger.warning("Load balancer device history not written: %s", cause)
        self._failure = cause


def _opt(value: float | None, ndigits: int = 2) -> float | None:
    return None if value is None else round(value, ndigits)


def read_device_history(
    history: "ExecutionHistory", *, hours: int, now: datetime
) -> list[dict[str, Any]]:
    """Bucketed device history for the last `hours` (empty list when none).

    Buckets are as wide as the point history's. Within a bucket `planned` is the
    maximum, `applied` the minimum, `measured` the mean, the flags any, and state,
    phase mode, phase line and reason those of the last sample. Devices are listed
    by key, named from their latest sample.
    """
    since = (now.astimezone(UTC) - timedelta(hours=hours)).replace(second=0, microsecond=0)
    bucket_minutes = max(1, math.ceil(hours * 60 / TARGET_BUCKETS))
    with history.Session() as session:
        rows = list(
            session.execute(
                select(LoadBalancerDeviceSample)
                .where(LoadBalancerDeviceSample.sampled_at >= since.isoformat())
                .order_by(LoadBalancerDeviceSample.sampled_at)
            ).scalars()
        )
    by_device: dict[str, list[LoadBalancerDeviceSample]] = {}
    for row in rows:
        by_device.setdefault(row.device_key, []).append(row)

    result: list[dict[str, Any]] = []
    for key in sorted(by_device):
        device_rows = by_device[key]
        buckets: dict[int, list[LoadBalancerDeviceSample]] = {}
        for row in device_rows:
            moment = datetime.fromisoformat(row.sampled_at)
            index = int((moment - since).total_seconds() // 60) // bucket_minutes
            buckets.setdefault(index, []).append(row)
        samples: list[dict[str, Any]] = []
        for index in sorted(buckets):
            group = buckets[index]
            last = group[-1]
            planned = [r.planned for r in group if r.planned is not None]
            applied = [r.applied for r in group if r.applied is not None]
            measured = [r.measured for r in group if r.measured is not None]
            samples.append(
                {
                    "t": (since + timedelta(minutes=index * bucket_minutes)).isoformat(),
                    "state": last.state,
                    "planned": _opt(max(planned)) if planned else None,
                    "applied": _opt(min(applied)) if applied else None,
                    "measured": _opt(sum(measured) / len(measured)) if measured else None,
                    "phase_mode": next(
                        (r.phase_mode for r in reversed(group) if r.phase_mode), None
                    ),
                    "relief_1p": any(r.relief_1p for r in group),
                    "phase_1_line": next(
                        (r.phase_1_line for r in reversed(group) if r.phase_1_line), None
                    ),
                    "failsafe": any(r.failsafe for r in group),
                    "paused": any(r.paused for r in group),
                    "reason": next((r.reason for r in reversed(group) if r.reason), None),
                }
            )
        latest = device_rows[-1]
        result.append(
            {
                "key": key,
                "type": latest.device_type,
                "name": latest.name,
                "bucket_minutes": bucket_minutes,
                "samples": samples,
            }
        )
    return result
