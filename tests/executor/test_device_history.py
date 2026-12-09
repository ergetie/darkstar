"""load-balancer-executor-redesign: per-minute device recorder and the bucketed read."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from backend.learning.models import LoadBalancerDeviceSample
from executor.device_history import DeviceHistoryRecorder, read_device_history
from executor.history import ExecutionHistory

T0 = datetime(2026, 1, 1, 12, 0, 5, tzinfo=UTC)


@pytest.fixture
def history(tmp_path):
    h = ExecutionHistory(str(tmp_path / "h.db"))
    LoadBalancerDeviceSample.__table__.create(h.engine, checkfirst=True)  # alembic creates it live
    return h


def _ev(setpoint=16, planned=16, state="idle", **extra):
    return {
        "charger_id": "tesla",
        "charger_name": "Tesla",
        "setpoint_a": setpoint,
        "planned_target_a": planned,
        "measured_a": extra.pop("measured_a", None),
        "state": state,
        "reason": extra.pop("reason", ""),
        "phase_mode": extra.pop("phase_mode", 3),
        "relief_1p": extra.pop("relief_1p", False),
        "relief_reason": extra.pop("relief_reason", None),
        "phase_1_line": extra.pop("phase_1_line", 1),
        "paused": extra.pop("paused", False),
    }


def _status(ev=None, shed=None, battery=None, enabled=True):
    return {
        "enabled": enabled,
        "ev": [ev] if ev else [],
        "shed": shed or [],
        "battery": battery,
    }


def _rows(history):
    with history.Session() as session:
        return list(
            session.execute(
                select(LoadBalancerDeviceSample).order_by(
                    LoadBalancerDeviceSample.sampled_at, LoadBalancerDeviceSample.device_key
                )
            ).scalars()
        )


def test_cut_is_kept_as_min_applied_and_max_planned(history):
    rec = DeviceHistoryRecorder(history, 10)
    rec.record(T0, _status(_ev(16, 16, measured_a=9.0)))
    rec.record(T0 + timedelta(seconds=50), _status(_ev(10, 16, state="throttling", measured_a=7.0)))
    assert _rows(history) == []
    rec.record(T0 + timedelta(seconds=70), _status(_ev()))
    (row,) = _rows(history)
    assert row.device_key == "charger:tesla"
    assert row.device_type == "charger"
    assert row.name == "Tesla"
    assert row.planned == 16
    assert row.applied == 10
    assert row.measured == pytest.approx(8.0)
    assert row.state == "throttling"


def test_paused_charger_has_null_applied_not_zero(history):
    rec = DeviceHistoryRecorder(history, 300)
    rec.record(T0, _status(_ev(None, 16, state="paused", reason="below minimum")))
    (row,) = _rows(history)
    assert row.applied is None
    assert row.paused == 1
    assert row.reason == "below minimum"


def test_relief_1p_failsafe_and_phase_line(history):
    rec = DeviceHistoryRecorder(history, 300)
    rec.record(T0, _status(_ev(6, 16, relief_1p=True, phase_mode=1, phase_1_line=2, relief_reason="1-phase")))
    rec.record(T0 + timedelta(seconds=60), _status(_ev(6, 16, state="stale_fallback")))
    first, second = _rows(history)
    assert (first.relief_1p, first.phase_mode, first.phase_1_line, first.reason) == (1, 1, 2, "1-phase")
    assert second.failsafe == 1


def test_shed_load_on_off_and_state(history):
    rec = DeviceHistoryRecorder(history, 300)
    on = {"load_id": "water", "shed": False, "actively_shedding": False, "power_w": 3000, "reason": ""}
    shed = {**on, "shed": True, "actively_shedding": True, "reason": "over"}
    rec.record(T0, _status(shed=[on]))
    rec.record(T0 + timedelta(seconds=60), _status(shed=[shed]))
    first, second = _rows(history)
    assert (first.device_key, first.applied, first.state, first.measured) == ("shed:water", 1, "on", 3000)
    assert (second.applied, second.state, second.reason) == (0, "shed", "over")
    assert first.planned is None


def test_battery_sample(history):
    rec = DeviceHistoryRecorder(history, 300)
    rec.record(
        T0,
        _status(battery={"planned_w": 4000, "cap_w": 2100, "state": "throttling", "reason": "cap"}),
    )
    (row,) = _rows(history)
    assert (row.device_key, row.planned, row.applied, row.state) == ("battery", 4000, 2100, "throttling")


def test_disabled_drops_half_minute_and_writes_nothing(history):
    rec = DeviceHistoryRecorder(history, 10)
    rec.record(T0, _status(_ev()))
    rec.record(T0 + timedelta(seconds=10), _status(enabled=False))
    rec.record(T0 + timedelta(seconds=80), _status(enabled=False))
    assert _rows(history) == []


def test_device_missing_from_a_minute_has_no_row(history):
    rec = DeviceHistoryRecorder(history, 10)
    rec.record(T0, _status(_ev()))
    rec.record(T0 + timedelta(seconds=70), _status())
    rec.record(T0 + timedelta(seconds=140), _status())
    assert len(_rows(history)) == 1


def test_write_failure_is_logged_once_and_swallowed(history, caplog):
    rec = DeviceHistoryRecorder(history, 300)
    history.engine.dispose()
    LoadBalancerDeviceSample.__table__.drop(history.engine)
    with caplog.at_level("WARNING"):
        rec.record(T0, _status(_ev()))
        rec.record(T0 + timedelta(seconds=60), _status(_ev()))
    assert len([r for r in caplog.records if "device history" in r.message]) == 1


def test_read_buckets_use_min_applied_max_planned_and_last_state(history):
    rec = DeviceHistoryRecorder(history, 300)
    now = T0 + timedelta(hours=23)
    # 24 h range -> 3 minute buckets; three minutes inside one bucket.
    base = now - timedelta(hours=1)
    base = base.replace(minute=0, second=0)
    rec.record(base, _status(_ev(16, 16)))
    rec.record(base + timedelta(minutes=1), _status(_ev(8, 20, state="throttling", relief_1p=True)))
    rec.record(base + timedelta(minutes=2), _status(_ev(12, 18, state="idle")))
    devices = read_device_history(history, hours=24, now=now)
    (device,) = devices
    assert device["key"] == "charger:tesla"
    assert device["name"] == "Tesla"
    assert device["bucket_minutes"] == 3
    samples = device["samples"]
    assert len(samples) == 1
    assert samples[0]["planned"] == 20
    assert samples[0]["applied"] == 8
    assert samples[0]["relief_1p"] is True
    assert samples[0]["state"] == "idle"


def test_read_without_data_is_empty(history):
    assert read_device_history(history, hours=6, now=T0) == []


def test_engine_feeds_serialized_status_and_never_raises():
    from types import SimpleNamespace

    from executor.engine import ExecutorEngine

    seen = []
    fake = SimpleNamespace(
        _device_history=SimpleNamespace(record=lambda now, status: seen.append(status)),
        get_load_balancer_status=lambda: {"enabled": True, "ev": []},
    )
    on = SimpleNamespace(enabled=True)
    ExecutorEngine._record_device_history(fake, T0, on)  # type: ignore[arg-type]
    ExecutorEngine._record_device_history(fake, T0, SimpleNamespace(enabled=False))  # type: ignore[arg-type]
    ExecutorEngine._record_device_history(fake, T0, None)  # type: ignore[arg-type]
    assert seen == [{"enabled": True, "ev": []}, None, None]

    def boom():
        raise RuntimeError("x")

    fake.get_load_balancer_status = boom
    ExecutorEngine._record_device_history(fake, T0, on)  # type: ignore[arg-type]
