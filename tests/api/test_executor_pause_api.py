"""POST /api/executor/pause: no duration, real response fields, pause until resumed."""

import threading
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend.api.routers import executor as executor_router
from executor.engine import ExecutorEngine


def _make_engine() -> ExecutorEngine:
    """Real ExecutorEngine.pause()/get_pause_status() on a minimal instance."""
    engine = ExecutorEngine.__new__(ExecutorEngine)
    engine.config = SimpleNamespace(timezone="Europe/Stockholm")
    engine._lock = threading.RLock()
    engine._paused_at = None
    engine._pause_reminder_sent = False
    engine.status = SimpleNamespace(is_paused=False)
    return engine


@pytest.fixture
def client_and_engine():
    engine = _make_engine()
    app = FastAPI()
    app.include_router(executor_router.router)
    with patch("backend.api.routers.executor.get_executor_instance", return_value=engine):
        yield TestClient(app), engine


def test_pause_succeeds(client_and_engine):
    client, engine = client_and_engine
    resp = client.post("/api/executor/pause")
    assert resp.status_code == 200
    body = resp.json()
    assert body["success"] is True
    assert body["status"] == "success"
    assert body["paused_at"] == engine._paused_at.isoformat()
    assert "paused_until" not in body
    assert engine.status.is_paused is True


def test_second_pause_reports_already_paused(client_and_engine):
    client, _ = client_and_engine
    first = client.post("/api/executor/pause").json()
    second = client.post("/api/executor/pause")
    assert second.status_code == 200
    body = second.json()
    assert body["success"] is False
    assert body["status"] == "error"
    assert "already paused" in body["error"].lower()
    assert body["paused_at"] == first["paused_at"]
    assert "paused_until" not in body
