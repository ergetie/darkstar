"""fuse-protection-points: per-minute recorder and the bucketed read."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from backend.learning.models import ProtectionPointSample
from executor.history import ExecutionHistory
from executor.load_balancer import LoadBalancerStatus, PointStatus
from executor.protection_history import ProtectionHistoryRecorder, read_history

T0 = datetime(2026, 1, 1, 12, 0, 5, tzinfo=UTC)


@pytest.fixture
def history(tmp_path):
    h = ExecutionHistory(str(tmp_path / "h.db"))
    ProtectionPointSample.__table__.create(h.engine, checkfirst=True)  # alembic creates it live
    return h


def _point(pid="main", current=(10.0, 11.0, 12.0), heat=50.0, stale_phases=(), relief=0.0):
    return PointStatus(
        id=pid,
        name=pid.title(),
        position="grid",
        rating_a=20,
        phase_current_a=dict(zip((1, 2, 3), current, strict=True)),
        phase_headroom_a={},
        phase_heat_percent=dict.fromkeys((1, 2, 3), heat),
        phase_heat_state={},
        fuse_safety_percent=80.0,
        heat_sampled_at=None,
        relief_a=relief,
        relief_active=relief > 0,
        stale=bool(stale_phases),
        stale_phases=list(stale_phases),
    )


def _status(*points, enabled=True):
    return LoadBalancerStatus(
        enabled=enabled,
        state="idle",
        reason="",
        main_fuse_a=20,
        phase_current_a={},
        phase_headroom_a={},
        points=list(points),
    )


def _rows(history):
    with history.Session() as session:
        return list(
            session.execute(
                select(ProtectionPointSample).order_by(ProtectionPointSample.sampled_at)
            ).scalars()
        )


def test_minute_is_written_as_mean_and_peak_when_it_finishes(history):
    rec = ProtectionHistoryRecorder(history, 10)
    rec.record(T0, _status(_point(current=(10.0, 10.0, 10.0))))
    rec.record(T0 + timedelta(seconds=20), _status(_point(current=(20.0, 10.0, 10.0), relief=2.0)))
    assert _rows(history) == []
    rec.record(T0 + timedelta(seconds=70), _status(_point()))
    (row,) = _rows(history)
    assert row.current_l1_a == pytest.approx(15.0)
    assert row.peak_l1_a == pytest.approx(20.0)
    assert row.relief_active == 1
    assert row.relief_max_a == pytest.approx(2.0)
    assert row.rating_a == 20


def test_minute_without_fresh_reading_stores_null_not_zero(history):
    rec = ProtectionHistoryRecorder(history, 10)
    rec.record(T0, _status(_point(stale_phases=(1, 2, 3))))
    rec.record(T0 + timedelta(seconds=70), _status(_point()))
    (row,) = _rows(history)
    assert row.current_l1_a is None
    assert row.peak_l1_a is None
    assert row.stale == 1


def test_tick_slower_than_a_minute_writes_every_tick(history):
    rec = ProtectionHistoryRecorder(history, 300)
    rec.record(T0, _status(_point()))
    rec.record(T0 + timedelta(seconds=300), _status(_point()))
    assert len(_rows(history)) == 2


def test_disabled_balancer_records_nothing(history):
    rec = ProtectionHistoryRecorder(history, 10)
    rec.record(T0, _status(_point(), enabled=False))
    rec.record(T0 + timedelta(seconds=70), _status(_point(), enabled=False))
    rec.record(T0 + timedelta(seconds=140), None)
    assert _rows(history) == []


def test_write_failure_never_raises_and_is_logged_once(history, caplog):
    rec = ProtectionHistoryRecorder(history, 300)
    history.engine.dispose()
    history.Session = lambda: (_ for _ in ()).throw(RuntimeError("db gone"))  # type: ignore[assignment]
    with caplog.at_level("WARNING"):
        rec.record(T0, _status(_point()))
        rec.record(T0 + timedelta(seconds=300), _status(_point()))
    assert sum("not written" in r.message for r in caplog.records) == 1


def test_read_buckets_and_reports_removed_points(history):
    rec = ProtectionHistoryRecorder(history, 300)
    now = T0 + timedelta(hours=1)
    for i in range(4):
        rec.record(T0 + timedelta(seconds=300 * i), _status(_point(), _point("old")))
    configured = {"main": {"name": "Main", "rating_a": 20, "safety_percent": 80.0}}
    result = read_history(history, hours=2, point_id=None, now=now, configured=configured)
    by_id = {p["id"]: p for p in result}
    assert by_id["main"]["configured"] is True
    assert by_id["old"]["configured"] is False
    assert by_id["main"]["samples"]
    assert by_id["main"]["samples"][0]["current_l1_a"] == pytest.approx(10.0)


def test_read_unknown_point_is_empty(history):
    assert read_history(history, hours=1, point_id="nope", now=T0, configured={}) == []


def test_read_hours_range_selects_buckets(history):
    rec = ProtectionHistoryRecorder(history, 300)
    rec.record(T0, _status(_point()))
    rec.record(T0 + timedelta(seconds=300), _status(_point()))
    configured = {"main": {"name": "Main", "rating_a": 20, "safety_percent": 80.0}}
    far = read_history(
        history, hours=1, point_id="main", now=T0 + timedelta(hours=5), configured=configured
    )
    assert far[0]["samples"] == []


def test_status_payload_shape():
    from executor.engine import _point_status_payload

    payload = _point_status_payload(_point("house", stale_phases=(2,)))
    assert payload["id"] == "house"
    assert payload["stale_phases"] == [2]
    assert set(payload) >= {
        "name",
        "position",
        "rating_a",
        "phase_current_a",
        "phase_heat_percent",
        "fuse_safety_percent",
        "relief_active",
        "carries",
        "worst",
    }


def test_read_reports_largest_relief_amount_per_bucket(history):
    rec = ProtectionHistoryRecorder(history, 300)
    rec.record(T0, _status(_point(relief=2.0)))
    rec.record(T0 + timedelta(seconds=300), _status(_point(relief=6.0)))
    rec.record(T0 + timedelta(seconds=600), _status(_point()))
    configured = {"main": {"name": "Main", "rating_a": 20, "safety_percent": 80.0}}
    (point,) = read_history(history, hours=24, point_id="main", now=T0 + timedelta(hours=1), configured=configured)
    assert max(s["relief_max_a"] or 0 for s in point["samples"]) == pytest.approx(6.0)
