"""Vacation entity changes request a replan; expired windows clear at plan start."""

import asyncio
from unittest.mock import AsyncMock, patch

import pytest

from backend.ha_socket import HAWebSocketClient
from backend.services import scheduler_service as sched_mod
from backend.services.planner_service import PlannerResult, PlannerService
from backend.services.scheduler_service import ReplanReason, SchedulerService, request_replan

ENTITY = "input_boolean.vacation"


def _client() -> HAWebSocketClient:
    config = {"input_sensors": {"battery_soc": "sensor.soc", "vacation_mode": ENTITY}}
    with (
        patch(
            "backend.ha_socket.load_home_assistant_config",
            return_value={"url": "http://ha.local", "token": "token"},
        ),
        patch("backend.ha_socket.load_yaml", return_value=config),
    ):
        return HAWebSocketClient()


def _push(client, value):
    with (
        patch("backend.events.emit_ha_entity_change") as emit,
        patch("backend.services.scheduler_service.request_replan") as replan,
    ):
        client._handle_state_change(ENTITY, {"state": value, "attributes": {}})
    return emit, replan


@pytest.mark.asyncio
async def test_vacation_change_replan_calls_trigger_now_once():
    svc = SchedulerService()
    svc.main_loop = asyncio.get_running_loop()
    svc.trigger_now = AsyncMock(
        return_value=PlannerResult(success=True, planned_at=__import__("datetime").datetime.now())
    )
    with patch.object(sched_mod, "scheduler_service", svc):
        request_replan(ReplanReason.VACATION_CHANGE)
        await asyncio.sleep(0)
        await asyncio.sleep(0)
    svc.trigger_now.assert_awaited_once()


def test_first_value_is_stored_without_replan():
    client = _client()
    emit, replan = _push(client, "on")
    emit.assert_called_once()
    replan.assert_not_called()


def test_off_to_on_and_on_to_off_each_replan_once():
    client = _client()
    _push(client, "off")
    emit, replan = _push(client, "on")
    emit.assert_called_once()
    replan.assert_called_once_with(ReplanReason.VACATION_CHANGE)
    _, replan = _push(client, "off")
    replan.assert_called_once_with(ReplanReason.VACATION_CHANGE)


def test_repeated_state_does_not_replan():
    client = _client()
    _push(client, "on")
    emit, replan = _push(client, "on")
    emit.assert_called_once()
    replan.assert_not_called()


def test_unavailable_is_ignored_and_reconnect_resets_baseline():
    client = _client()
    _push(client, "off")
    _, replan = _push(client, "unavailable")
    replan.assert_not_called()
    client._vacation_on = None  # what connect() does on every (re)connect
    _, replan = _push(client, "on")
    replan.assert_not_called()


@pytest.mark.asyncio
async def test_expired_window_is_cleared_and_event_emitted_before_planning():
    svc = PlannerService()
    svc._emit_progress = AsyncMock()
    svc._notify_error = AsyncMock()
    svc._notify_success = AsyncMock()
    svc._count_schedule_slots = lambda: 1
    order: list[str] = []

    async def clear(_path):
        order.append("clear")
        return True

    async def emit(event, _data, to=None):
        order.append(event)

    async def run_planner(**_kwargs):
        order.append("plan")
        return 0

    with (
        patch("backend.core.vacation.clear_expired_vacation", side_effect=clear),
        patch("backend.services.planner_service.ws_manager.emit", side_effect=emit),
        patch("bin.run_planner.main", side_effect=run_planner),
        patch.object(PlannerService, "_archive_run", new=AsyncMock()),
    ):
        result = await svc.run_once()
    assert result.success
    assert order.index("clear") < order.index("vacation_updated") < order.index("plan")


@pytest.mark.asyncio
async def test_clear_failure_does_not_block_planning():
    svc = PlannerService()
    svc._emit_progress = AsyncMock()
    svc._notify_error = AsyncMock()
    svc._notify_success = AsyncMock()
    svc._count_schedule_slots = lambda: 1
    with (
        patch("backend.core.vacation.clear_expired_vacation", side_effect=OSError("disk")),
        patch("bin.run_planner.main", new=AsyncMock(return_value=0)),
        patch.object(PlannerService, "_archive_run", new=AsyncMock()),
    ):
        assert (await svc.run_once()).success
