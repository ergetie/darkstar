"""Snapshot replay of the cached live state (request_snapshot / connect)."""

from unittest.mock import AsyncMock, patch

import pytest

from backend import events


@pytest.fixture(autouse=True)
def _caches():
    metrics = {
        "water_kw": 3.0,
        "pv_kw": 1.0,
        "fuse_phases": {"points": {"main": {"1": 4.0}}, "sampled_at": "2026-12-09T10:00:00+00:00"},
        "load_balancing": {"enabled": True, "server_now": "tick-time"},
    }
    status = {"shadow_mode": True}
    with (
        patch.dict(events._LATEST_METRICS, metrics, clear=True),
        patch.dict(events._LATEST_STATUS, status, clear=True),
    ):
        yield


@pytest.mark.asyncio
async def test_request_snapshot_replays_cache_to_the_requesting_sid_only():
    with patch.object(events.ws_manager, "emit", new=AsyncMock()) as emit:
        ack = await events.handle_request_snapshot("sid-1")

    assert ack == {"ok": True, "sent": ["live_metrics", "executor_status"]}
    sent = {call.args[0]: call.args[1] for call in emit.await_args_list}
    assert sent["live_metrics"]["water_kw"] == 3.0
    assert sent["live_metrics"]["fuse_phases"]["points"] == {"main": {"1": 4.0}}
    assert sent["executor_status"] == {"shadow_mode": True}
    assert all(call.kwargs == {"to": "sid-1"} for call in emit.await_args_list)


@pytest.mark.asyncio
async def test_request_snapshot_restamps_load_balancing_with_send_time():
    with patch.object(events.ws_manager, "emit", new=AsyncMock()) as emit:
        await events.handle_request_snapshot("sid-1", {"events": ["live_metrics"]})

    sent = emit.await_args_list[0].args[1]
    assert sent["load_balancing"]["server_now"] != "tick-time"
    assert sent["load_balancing"]["enabled"] is True
    # The cache itself is untouched.
    assert events._LATEST_METRICS["load_balancing"]["server_now"] == "tick-time"


@pytest.mark.asyncio
async def test_request_snapshot_only_sends_requested_known_events():
    with patch.object(events.ws_manager, "emit", new=AsyncMock()) as emit:
        ack = await events.handle_request_snapshot(
            "sid-1", {"events": ["executor_status", "schedule_updated"]}
        )

    assert ack["sent"] == ["executor_status"]
    assert [call.args[0] for call in emit.await_args_list] == ["executor_status"]


@pytest.mark.asyncio
async def test_empty_cache_sends_nothing():
    with (
        patch.dict(events._LATEST_METRICS, clear=True),
        patch.dict(events._LATEST_STATUS, clear=True),
        patch.object(events.ws_manager, "emit", new=AsyncMock()) as emit,
    ):
        ack = await events.handle_request_snapshot("sid-1")

    assert ack == {"ok": True, "sent": []}
    emit.assert_not_awaited()


@pytest.mark.asyncio
async def test_connect_sends_the_same_snapshot():
    with patch.object(events.ws_manager, "emit", new=AsyncMock()) as emit:
        await events.handle_connect("sid-2", {})

    assert [call.args[0] for call in emit.await_args_list] == ["live_metrics", "executor_status"]
    assert all(call.kwargs == {"to": "sid-2"} for call in emit.await_args_list)
