"""Vacation resolver, window parsing and expiry clearing."""

from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest
import pytz

from backend.core.vacation import (
    VACATION_PREHEAT_HOURS,
    clear_expired_vacation_sync,
    parse_local_datetime,
    resolve_vacation,
    vacation_slot_indices,
)

TZ = pytz.timezone("Europe/Stockholm")


def _cfg(**vacation):
    return {"timezone": "Europe/Stockholm", "water_heating": {"vacation_mode": vacation}}


def _local(text: str) -> datetime:
    return TZ.localize(datetime.strptime(text, "%Y-%m-%dT%H:%M"))


def test_window_contains_now_is_active_ui():
    status = resolve_vacation(
        _cfg(enabled=True, start="2026-12-20T08:00", end="2026-12-30T18:00"),
        False,
        _local("2026-12-21T12:00"),
    )
    assert status.active and not status.scheduled and status.source == "ui"
    assert status.start == _local("2026-12-20T08:00")
    assert status.end == _local("2026-12-30T18:00")


def test_window_edges_start_inclusive_end_exclusive():
    cfg = _cfg(enabled=True, start="2026-12-20T08:00", end="2026-12-30T18:00")
    assert resolve_vacation(cfg, False, _local("2026-12-20T08:00")).active
    assert not resolve_vacation(cfg, False, _local("2026-12-20T07:59")).active
    assert resolve_vacation(cfg, False, _local("2026-12-30T17:59")).active
    assert not resolve_vacation(cfg, False, _local("2026-12-30T18:00")).active


def test_future_window_is_scheduled_not_active():
    status = resolve_vacation(
        _cfg(enabled=True, start="2026-12-24T08:00", end="2026-12-30T18:00"),
        False,
        _local("2026-12-21T12:00"),
    )
    assert status.scheduled and not status.active and status.source is None


def test_expired_window_is_inactive():
    status = resolve_vacation(
        _cfg(enabled=True, start="", end="2026-12-20T10:00"), False, _local("2026-12-21T12:00")
    )
    assert not status.active and not status.scheduled
    assert not status.blocks(_local("2026-12-21T13:00"))


def test_legacy_enabled_without_end_stays_active():
    status = resolve_vacation(
        _cfg(enabled=True, start="", end=""), False, _local("2030-01-01T00:00")
    )
    assert status.active and status.source == "ui" and status.end is None
    assert status.blocks(_local("2030-01-02T00:00"))


def test_disabled_window_is_inactive():
    status = resolve_vacation(
        _cfg(enabled=False, start="2026-12-20T08:00", end="2026-12-30T18:00"),
        False,
        _local("2026-12-21T12:00"),
    )
    assert not status.active and not status.scheduled


def test_ha_on_is_active_without_end_and_blocks_everything():
    status = resolve_vacation(_cfg(enabled=False), True, _local("2026-12-21T12:00"))
    assert status.active and status.source == "ha" and status.end is None
    assert status.blocks(_local("2027-06-01T00:00"))


def test_ha_wins_source_but_window_is_still_reported():
    status = resolve_vacation(
        _cfg(enabled=True, start="2026-12-20T08:00", end="2026-12-30T18:00"),
        True,
        _local("2026-12-21T12:00"),
    )
    assert status.source == "ha"
    assert status.end == _local("2026-12-30T18:00")


def test_ha_off_without_window_is_inactive():
    assert not resolve_vacation(_cfg(enabled=False), False, _local("2026-12-21T12:00")).active


def test_blocked_range_stops_preheat_hours_before_end():
    status = resolve_vacation(
        _cfg(enabled=True, start="2026-12-20T08:00", end="2026-12-22T18:00"),
        False,
        _local("2026-12-21T00:00"),
    )
    cutoff = _local("2026-12-22T18:00") - timedelta(hours=VACATION_PREHEAT_HOURS)
    assert status.blocks(cutoff - timedelta(minutes=15))
    assert not status.blocks(cutoff)
    assert not status.blocks(_local("2026-12-20T07:45"))
    assert status.blocks(_local("2026-12-20T08:00"))


def test_end_one_minute_before_midnight_local():
    cfg = _cfg(enabled=True, start="", end="2026-12-24T23:59")
    assert resolve_vacation(cfg, False, datetime(2026, 12, 24, 22, 58, 30, tzinfo=pytz.UTC)).active
    assert not resolve_vacation(
        cfg, False, datetime(2026, 12, 24, 22, 59, 30, tzinfo=pytz.UTC)
    ).active


def test_invalid_window_is_ignored():
    status = resolve_vacation(_cfg(enabled=True, end="garbage"), False, _local("2026-12-21T12:00"))
    assert not status.active


def test_dst_spring_forward_parse():
    # 02:30 does not exist on 2027-03-28 in Stockholm; parsing must not raise.
    assert parse_local_datetime("2027-03-28T02:30", TZ) is not None
    # Fall back: ambiguous 02:30 on 2026-10-25 also parses.
    assert parse_local_datetime("2026-10-25T02:30", TZ) is not None


def test_dst_window_across_change_is_local_time():
    cfg = _cfg(enabled=True, start="", end="2027-03-28T12:00")
    # 12:00 CEST is 10:00 UTC; 11:00 UTC is already past it.
    assert resolve_vacation(cfg, False, datetime(2027, 3, 28, 9, 59, tzinfo=pytz.UTC)).active
    assert not resolve_vacation(cfg, False, datetime(2027, 3, 28, 10, 0, tzinfo=pytz.UTC)).active


@pytest.mark.parametrize("value", ["2026-12-24", "24/12/2026 10:00", 5])
def test_parse_rejects_bad_values(value):
    with pytest.raises(ValueError):
        parse_local_datetime(value, TZ)


def test_parse_empty_is_none():
    assert parse_local_datetime("", TZ) is None
    assert parse_local_datetime(None, TZ) is None


def _slots(first: str, count: int):
    start = _local(first)
    return [
        SimpleNamespace(
            start_time=start + timedelta(minutes=15 * i),
            end_time=start + timedelta(minutes=15 * (i + 1)),
        )
        for i in range(count)
    ]


def test_slot_indices_ready_window_inside_horizon():
    now = _local("2026-12-21T12:00")
    status = resolve_vacation(
        _cfg(enabled=True, start="2026-12-20T08:00", end="2026-12-22T00:00"), False, now
    )
    slots = _slots("2026-12-21T12:00", 96)  # 24 h
    blocked, ready = vacation_slot_indices(status, slots, now, TZ)
    # blocked until 12:00 on the 21st (end - 12 h) -> none; ready 12:00..24:00
    assert blocked == []
    assert ready == list(range(0, 48))


def test_slot_indices_return_within_preheat_hours_starts_at_now():
    now = _local("2026-12-21T12:00")
    status = resolve_vacation(
        _cfg(enabled=True, start="2026-12-20T08:00", end="2026-12-21T17:00"), False, now
    )
    slots = _slots("2026-12-21T12:00", 96)
    _, ready = vacation_slot_indices(status, slots, now, TZ)
    assert ready == list(range(0, 20))


def test_slot_indices_end_beyond_horizon_has_no_ready_by():
    now = _local("2026-12-21T12:00")
    status = resolve_vacation(
        _cfg(enabled=True, start="2026-12-20T08:00", end="2026-12-30T00:00"), False, now
    )
    slots = _slots("2026-12-21T12:00", 96)
    blocked, ready = vacation_slot_indices(status, slots, now, TZ)
    assert blocked == list(range(96))
    assert ready == []


def test_slot_indices_ha_has_no_ready_by():
    now = _local("2026-12-21T12:00")
    status = resolve_vacation(_cfg(enabled=True, start="", end="2026-12-22T00:00"), True, now)
    blocked, ready = vacation_slot_indices(status, _slots("2026-12-21T12:00", 96), now, TZ)
    assert len(blocked) == 96 and ready == []


def _write_default_config(path, end: str) -> None:
    from ruamel.yaml import YAML

    yaml = YAML()
    with open("config.default.yaml", encoding="utf-8") as handle:
        data = yaml.load(handle)
    data["water_heating"]["vacation_mode"].update(enabled=True, start="", end=end)
    with path.open("w", encoding="utf-8") as handle:
        yaml.dump(data, handle)


def test_clear_expired_vacation_keeps_other_keys_and_comments(tmp_path):
    config = tmp_path / "config.yaml"
    _write_default_config(config, "2020-01-01T10:00")
    before = config.read_text(encoding="utf-8")
    assert clear_expired_vacation_sync(config, _local("2026-12-21T12:00")) is True
    text = config.read_text(encoding="utf-8")
    # Comments and unrelated keys survive
    assert "# Vacation Mode (anti-legionella)" in text
    assert "anti_legionella_interval_days: 7" in text
    assert text.count("#") >= before.count("#") - 1

    from ruamel.yaml import YAML

    data = YAML().load(text)
    vac = data["water_heating"]["vacation_mode"]
    assert vac["enabled"] is False and vac["start"] == "" and vac["end"] == ""
    assert data["water_heating"]["comfort_level"] == 3


def test_clear_expired_vacation_noop_when_not_expired(tmp_path):
    config = tmp_path / "config.yaml"
    _write_default_config(config, "2099-01-01T10:00")
    original = config.read_text(encoding="utf-8")
    assert clear_expired_vacation_sync(config, _local("2026-12-21T12:00")) is False
    assert config.read_text(encoding="utf-8") == original
