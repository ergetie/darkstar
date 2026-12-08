"""Fuse heat persists across restarts: round trip, rate limit, mismatch, failures."""

import json
import logging
import math
from datetime import datetime, timedelta

import pytest

from executor import fuse_heat_store
from executor.config import LoadBalancingConfig
from executor.fuse_heat_store import FuseHeatStore
from executor.fuse_model import FuseHeatModel
from executor.load_balancer import LoadBalancer

T0 = datetime(2026, 1, 1)


def cfg(**kwargs):
    return LoadBalancingConfig(enabled=True, main_fuse_a=20, ramp_up_window_s=0, **kwargs)


def hot_model(heat=0.7):
    m = FuseHeatModel(cfg(), 15)
    m.relief_needed(1, 20, T0, False)
    m._heat[1] = heat
    return m


def test_round_trip_cools_elapsed_time_at_the_rating(tmp_path):
    path = tmp_path / "heat.json"
    FuseHeatStore(path).save(hot_model(), T0, force=True)
    saved = json.loads(path.read_text())
    assert saved["version"] == 1
    restored = FuseHeatModel(cfg(), 15)
    FuseHeatStore(path).load(restored, T0 + timedelta(seconds=60))
    k0 = restored.first_anchor
    assert restored.heat(1) == pytest.approx(
        0.7 * math.exp(-60 * (1 - (1 / k0) ** 2) / restored.tau_s)
    )
    assert restored.heat(2) == 0


def test_write_is_rate_limited_to_30_seconds(tmp_path):
    path = tmp_path / "heat.json"
    store = FuseHeatStore(path)
    m = hot_model()
    store.save(m, T0)
    m._heat[1] = 0.5
    store.save(m, T0 + timedelta(seconds=29))
    assert json.loads(path.read_text())["phases"]["1"]["heat"] == 0.7
    store.save(m, T0 + timedelta(seconds=30))
    assert json.loads(path.read_text())["phases"]["1"]["heat"] == 0.5


def test_idle_zero_heat_is_not_rewritten(tmp_path, monkeypatch):
    store = FuseHeatStore(tmp_path / "heat.json")
    m = FuseHeatModel(cfg(), 15)
    store.save(m, T0)
    writes = []
    monkeypatch.setattr(fuse_heat_store, "write_json_atomic", lambda *a, **k: writes.append(1))
    store.save(m, T0 + timedelta(seconds=300))
    assert writes == []


def test_balancer_writes_at_once_when_relief_starts_and_stops(tmp_path):
    path = tmp_path / "heat.json"
    lb = LoadBalancer(cfg(), interval_seconds=15, heat_store=FuseHeatStore(path))
    currents = {1: 5.0, 2: 5.0, 3: 60.0}

    def tick(seconds, l3):
        now = T0 + timedelta(seconds=seconds)
        currents[3] = l3
        lb.tick(now, dict(currents), dict.fromkeys((1, 2, 3), now), [])
        return json.loads(path.read_text())["phases"]["3"]["heat"]

    assert tick(0, 60) == 0.8  # urgent relief starts: written although never written before
    stamp = path.stat().st_mtime_ns
    tick(10, 60)
    assert path.stat().st_mtime_ns == stamp  # within 30 s, no transition
    tick(15, 5)  # relief stops: written at once
    assert json.loads(path.read_text())["phases"]["3"]["at"] == (
        T0 + timedelta(seconds=15)
    ).isoformat()


def test_balancer_restores_on_first_tick(tmp_path):
    path = tmp_path / "heat.json"
    FuseHeatStore(path).save(hot_model(0.7), T0, force=True)
    lb = LoadBalancer(cfg(), interval_seconds=15, heat_store=FuseHeatStore(path))
    now = T0 + timedelta(seconds=300)
    lb.tick(now, {1: 5.0, 2: 5.0, 3: 5.0}, dict.fromkeys((1, 2, 3), now), [])
    assert 0.3 < lb._fuse_model.heat(1) < 0.7


@pytest.mark.parametrize(
    "mutate",
    [
        lambda raw: raw.update(version=99),
        lambda raw: raw["signature"].__setitem__(1, 16),
        lambda raw: raw["signature"].__setitem__(0, "diazed_gg"),
        lambda raw: raw["phases"]["1"].update(heat="hot"),
        lambda raw: raw["phases"]["1"].update(at="yesterday"),
        lambda raw: raw.update(phases=[]),
        lambda raw: raw.update(version=99),
    ],
)
def test_mismatching_or_invalid_state_starts_at_zero_with_one_log_line(
    tmp_path, caplog, mutate
):
    path = tmp_path / "heat.json"
    FuseHeatStore(path).save(hot_model(), T0, force=True)
    raw = json.loads(path.read_text())
    mutate(raw)
    path.write_text(json.dumps(raw))
    model = FuseHeatModel(cfg(), 15)
    with caplog.at_level(logging.INFO, logger="executor.fuse_heat_store"):
        FuseHeatStore(path).load(model, T0 + timedelta(seconds=5))
    assert model.heat(1) == 0
    assert len(caplog.records) == 1


def test_missing_and_corrupt_files_start_at_zero(tmp_path, caplog):
    model = FuseHeatModel(cfg(), 15)
    with caplog.at_level(logging.INFO, logger="executor.fuse_heat_store"):
        FuseHeatStore(tmp_path / "absent.json").load(model, T0)
        corrupt = tmp_path / "corrupt.json"
        corrupt.write_text("{not json")
        FuseHeatStore(corrupt).load(model, T0)
    assert model.heat(1) == 0
    assert len(caplog.records) == 2


def test_write_failure_is_logged_once_and_never_raised(tmp_path, monkeypatch, caplog):
    def boom(*args, **kwargs):
        raise OSError("disk full")

    monkeypatch.setattr(fuse_heat_store, "write_json_atomic", boom)
    store = FuseHeatStore(tmp_path / "heat.json")
    m = hot_model()
    with caplog.at_level(logging.WARNING, logger="executor.fuse_heat_store"):
        for seconds in (0, 40, 80):
            store.save(m, T0 + timedelta(seconds=seconds), force=True)
    assert len(caplog.records) == 1


def test_runtime_signature_change_resets_heat_and_file_follows(tmp_path):
    path = tmp_path / "heat.json"
    lb = LoadBalancer(cfg(), interval_seconds=15, heat_store=FuseHeatStore(path))
    now = T0
    lb.tick(now, {1: 60.0, 2: 5.0, 3: 5.0}, dict.fromkeys((1, 2, 3), now), [])
    assert lb._fuse_model.heat(1) == 0.8
    lb.config = LoadBalancingConfig(enabled=True, main_fuse_a=16, ramp_up_window_s=0)
    assert lb._fuse_model.heat(1) == 0
    now = T0 + timedelta(seconds=40)
    lb.tick(now, {1: 5.0, 2: 5.0, 3: 5.0}, dict.fromkeys((1, 2, 3), now), [])
    saved = json.loads(path.read_text())
    assert saved["signature"][1] == 16
    assert saved["phases"]["1"]["heat"] == 0
