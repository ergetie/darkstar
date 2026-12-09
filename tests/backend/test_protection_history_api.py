"""fuse-protection-points: GET /api/executor/load-balancer/history."""

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from backend.api.routers import executor as router
from executor.config import LoadBalancingConfig
from tests.executor.lb_config import lb_point


def _executor(history):
    cfg = LoadBalancingConfig(protection_points=[lb_point(20, name="Main fuse")])
    return SimpleNamespace(history=history, config=SimpleNamespace(load_balancing=cfg))


@pytest.mark.asyncio
async def test_no_history_returns_empty_points():
    out = await router.get_load_balancer_history(_executor(None), hours=24, point_id=None)
    assert out == {"hours": 24, "points": [], "devices": []}


@pytest.mark.asyncio
async def test_configured_points_are_listed_with_name_and_rating(monkeypatch):
    seen = {}

    def fake_read(history, **kwargs):
        seen.update(kwargs)
        return [{"id": "main", "samples": []}]

    monkeypatch.setattr(router, "read_history", fake_read)
    out = await router.get_load_balancer_history(_executor(object()), hours=6, point_id="main")
    assert out["points"] == [{"id": "main", "samples": []}]
    assert seen["hours"] == 6
    assert seen["point_id"] == "main"
    assert seen["configured"]["main"]["name"] == "Main fuse"
    assert seen["configured"]["main"]["rating_a"] == 20


@pytest.mark.asyncio
async def test_read_failure_is_a_500(monkeypatch):
    def boom(*_a, **_k):
        raise RuntimeError("x")

    monkeypatch.setattr(router, "read_history", boom)
    with pytest.raises(HTTPException) as exc:
        await router.get_load_balancer_history(_executor(object()), hours=24, point_id=None)
    assert exc.value.status_code == 500


@pytest.mark.asyncio
async def test_devices_are_returned_next_to_points(monkeypatch):
    monkeypatch.setattr(router, "read_history", lambda *_a, **_k: [])
    seen = {}

    def fake_devices(history, **kwargs):
        seen.update(kwargs)
        return [{"key": "battery", "samples": []}]

    monkeypatch.setattr(router, "read_device_history", fake_devices)
    out = await router.get_load_balancer_history(_executor(object()), hours=6, point_id=None)
    assert out["devices"] == [{"key": "battery", "samples": []}]
    assert seen["hours"] == 6


@pytest.mark.asyncio
async def test_device_read_failure_keeps_the_points(monkeypatch):
    monkeypatch.setattr(router, "read_history", lambda *_a, **_k: [{"id": "main", "samples": []}])

    def boom(*_a, **_k):
        raise RuntimeError("x")

    monkeypatch.setattr(router, "read_device_history", boom)
    out = await router.get_load_balancer_history(_executor(object()), hours=24, point_id=None)
    assert out["points"] == [{"id": "main", "samples": []}]
    assert out["devices"] == []
