"""Fuse heat persists across restarts per protection point: round trip, rate limit, mismatch, failures."""

import json
import logging
import math
from datetime import datetime, timedelta

import pytest

from executor import fuse_heat_store
from executor.fuse_heat_store import FuseHeatStore
from executor.fuse_model import FuseHeatModel
from executor.load_balancer import LoadBalancer, PointReading
from tests.executor.lb_config import lb_config, lb_point

T0 = datetime(2026, 1, 1)


def cfg(**kwargs):
    return lb_config(enabled=True, main_fuse_a=20, ramp_up_window_s=0, **kwargs)


def new_model(**point_kwargs):
    return FuseHeatModel(lb_point(20, **point_kwargs), 15)


def hot_model(heat=0.7, **point_kwargs):
    m = new_model(**point_kwargs)
    m.relief_needed(1, 20, T0, False)
    m._heat[1] = heat
    return m


def models(**by_id):
    return by_id


def test_round_trip_cools_elapsed_time_at_the_rating(tmp_path):
    path = tmp_path / "heat.json"
    FuseHeatStore(path).save({"main": hot_model()}, T0, force=True)
    saved = json.loads(path.read_text())
    assert saved["version"] == 2
    assert set(saved["points"]) == {"main"}
    restored = new_model()
    FuseHeatStore(path).load({"main": restored}, T0 + timedelta(seconds=60))
    k0 = restored.first_anchor
    assert restored.heat(1) == pytest.approx(
        0.7 * math.exp(-60 * (1 - (1 / k0) ** 2) / restored.tau_s)
    )
    assert restored.heat(2) == 0


def test_round_trip_with_two_points(tmp_path):
    path = tmp_path / "heat.json"
    grid, house = hot_model(0.7), hot_model(0.4, fuse_preset="diazed_gg")
    FuseHeatStore(path).save({"grid": grid, "house": house}, T0, force=True)
    grid2, house2 = new_model(), new_model(fuse_preset="diazed_gg")
    FuseHeatStore(path).load({"grid": grid2, "house": house2}, T0)
    assert grid2.heat(1) == pytest.approx(0.7)
    assert house2.heat(1) == pytest.approx(0.4)


def test_one_point_changed_resets_only_that_point(tmp_path, caplog):
    path = tmp_path / "heat.json"
    FuseHeatStore(path).save({"grid": hot_model(0.7), "house": hot_model(0.4)}, T0, force=True)
    grid2, house2 = new_model(), new_model(fuse_preset="diazed_gg")
    with caplog.at_level(logging.INFO, logger="executor.fuse_heat_store"):
        FuseHeatStore(path).load({"grid": grid2, "house": house2}, T0)
    assert grid2.heat(1) == pytest.approx(0.7)
    assert house2.heat(1) == 0
    assert len(caplog.records) == 1


def test_version_one_file_restores_into_main_when_signature_matches(tmp_path):
    path = tmp_path / "heat.json"
    old = hot_model(0.6)
    path.write_text(json.dumps({"version": 1, **old.snapshot()}))
    main, other = new_model(), new_model()
    FuseHeatStore(path).load({"main": main, "house": other}, T0)
    assert main.heat(1) == pytest.approx(0.6)
    assert other.heat(1) == 0


def test_version_one_file_with_other_signature_is_ignored(tmp_path):
    path = tmp_path / "heat.json"
    path.write_text(
        json.dumps({"version": 1, **hot_model(0.6, fuse_preset="diazed_gg").snapshot()})
    )
    main = new_model()
    FuseHeatStore(path).load({"main": main}, T0)
    assert main.heat(1) == 0


def test_removed_point_is_dropped_at_the_next_write(tmp_path):
    path = tmp_path / "heat.json"
    store = FuseHeatStore(path)
    store.save({"grid": hot_model(), "house": hot_model()}, T0, force=True)
    store.save({"grid": hot_model()}, T0 + timedelta(seconds=60), force=True)
    assert set(json.loads(path.read_text())["points"]) == {"grid"}


def test_write_is_rate_limited_to_30_seconds(tmp_path):
    path = tmp_path / "heat.json"
    store = FuseHeatStore(path)
    m = hot_model()
    store.save({"main": m}, T0)
    m._heat[1] = 0.5

    def saved_heat():
        return json.loads(path.read_text())["points"]["main"]["phases"]["1"]["heat"]

    store.save({"main": m}, T0 + timedelta(seconds=29))
    assert saved_heat() == 0.7
    store.save({"main": m}, T0 + timedelta(seconds=30))
    assert saved_heat() == 0.5


def test_idle_zero_heat_is_not_rewritten(tmp_path, monkeypatch):
    store = FuseHeatStore(tmp_path / "heat.json")
    m = new_model()
    store.save({"main": m}, T0)
    writes = []
    monkeypatch.setattr(fuse_heat_store, "write_json_atomic", lambda *a, **k: writes.append(1))
    store.save({"main": m}, T0 + timedelta(seconds=300))
    assert writes == []


def test_balancer_writes_at_once_when_relief_starts_and_stops(tmp_path):
    path = tmp_path / "heat.json"
    lb = LoadBalancer(cfg(), interval_seconds=15, heat_store=FuseHeatStore(path))
    currents = {1: 5.0, 2: 5.0, 3: 60.0}

    def point():
        return json.loads(path.read_text())["points"]["main"]["phases"]["3"]

    def tick(seconds, l3):
        now = T0 + timedelta(seconds=seconds)
        currents[3] = l3
        lb.tick(now, dict(currents), dict.fromkeys((1, 2, 3), now), [])
        return point()["heat"]

    assert tick(0, 60) == 0.8  # urgent relief starts: written although never written before
    stamp = path.stat().st_mtime_ns
    tick(10, 60)
    assert path.stat().st_mtime_ns == stamp  # within 30 s, no transition
    tick(15, 5)  # relief stops: written at once
    assert point()["at"] == (T0 + timedelta(seconds=15)).isoformat()


def test_relief_transition_on_any_point_forces_a_write(tmp_path):
    path = tmp_path / "heat.json"
    config = lb_config(
        enabled=True,
        ramp_up_window_s=0,
        points=[lb_point(20, point_id="grid", name="Grid"), lb_point(20, point_id="house")],
    )
    lb = LoadBalancer(config, interval_seconds=15, heat_store=FuseHeatStore(path))
    calm = {1: 5.0, 2: 5.0, 3: 5.0}
    hot = {1: 5.0, 2: 5.0, 3: 60.0}

    def tick(seconds, house):
        now = T0 + timedelta(seconds=seconds)
        stamps = dict.fromkeys((1, 2, 3), now)
        lb.tick(
            now,
            calm,
            stamps,
            [],
            point_readings={
                "grid": PointReading(calm, stamps),
                "house": PointReading(house, stamps),
            },
        )

    tick(0, calm)
    tick(5, hot)  # relief starts on the house point only, within 30 s of the first write
    saved = json.loads(path.read_text())["points"]
    assert saved["house"]["phases"]["3"]["heat"] >= 0.8
    assert "3" not in saved["grid"]["phases"] or saved["grid"]["phases"]["3"]["heat"] == 0


def test_balancer_restores_on_first_tick(tmp_path):
    path = tmp_path / "heat.json"
    FuseHeatStore(path).save({"main": hot_model(0.7)}, T0, force=True)
    lb = LoadBalancer(cfg(), interval_seconds=15, heat_store=FuseHeatStore(path))
    now = T0 + timedelta(seconds=300)
    lb.tick(now, {1: 5.0, 2: 5.0, 3: 5.0}, dict.fromkeys((1, 2, 3), now), [])
    assert 0.3 < lb._fuse_model.heat(1) < 0.7


@pytest.mark.parametrize(
    "mutate",
    [
        lambda raw: raw.update(version=99),
        lambda raw: raw["points"]["main"]["signature"].__setitem__(1, 16),
        lambda raw: raw["points"]["main"]["signature"].__setitem__(0, "diazed_gg"),
        lambda raw: raw["points"]["main"]["phases"]["1"].update(heat="hot"),
        lambda raw: raw["points"]["main"]["phases"]["1"].update(at="yesterday"),
        lambda raw: raw["points"]["main"].update(phases=[]),
        lambda raw: raw.update(points=[]),
    ],
)
def test_mismatching_or_invalid_state_starts_at_zero_with_one_log_line(tmp_path, caplog, mutate):
    path = tmp_path / "heat.json"
    FuseHeatStore(path).save({"main": hot_model()}, T0, force=True)
    raw = json.loads(path.read_text())
    mutate(raw)
    path.write_text(json.dumps(raw))
    model = new_model()
    with caplog.at_level(logging.INFO, logger="executor.fuse_heat_store"):
        FuseHeatStore(path).load({"main": model}, T0 + timedelta(seconds=5))
    assert model.heat(1) == 0
    assert len(caplog.records) == 1


def test_missing_and_corrupt_files_start_at_zero(tmp_path, caplog):
    model = new_model()
    with caplog.at_level(logging.INFO, logger="executor.fuse_heat_store"):
        FuseHeatStore(tmp_path / "absent.json").load({"main": model}, T0)
        corrupt = tmp_path / "corrupt.json"
        corrupt.write_text("{not json")
        FuseHeatStore(corrupt).load({"main": model}, T0)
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
            store.save({"main": m}, T0 + timedelta(seconds=seconds), force=True)
    assert len(caplog.records) == 1


def test_runtime_signature_change_resets_heat_and_file_follows(tmp_path):
    path = tmp_path / "heat.json"
    lb = LoadBalancer(cfg(), interval_seconds=15, heat_store=FuseHeatStore(path))
    now = T0
    lb.tick(now, {1: 60.0, 2: 5.0, 3: 5.0}, dict.fromkeys((1, 2, 3), now), [])
    assert lb._fuse_model.heat(1) == 0.8
    lb.config = lb_config(enabled=True, main_fuse_a=16, ramp_up_window_s=0)
    assert lb._fuse_model.heat(1) == 0
    now = T0 + timedelta(seconds=40)
    lb.tick(now, {1: 5.0, 2: 5.0, 3: 5.0}, dict.fromkeys((1, 2, 3), now), [])
    saved = json.loads(path.read_text())["points"]["main"]
    assert saved["signature"][1] == 16
    assert saved["phases"]["1"]["heat"] == 0
