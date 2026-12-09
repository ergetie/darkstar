"""Build a LoadBalancingConfig with one protection point from the former single-fuse kwargs."""

from typing import Any

from executor.config import FuseCustomPoint, LoadBalancingConfig, ProtectionPointConfig

POINT_SENSORS = ("sensor.grid_l1", "sensor.grid_l2", "sensor.grid_l3")


def lb_point(
    main_fuse_a: int | None = 16,
    *,
    point_id: str = "main",
    name: str = "Protected fuse",
    position: str = "unspecified",
    fuse_preset: str = "typ_c",
    fuse_safety_percent: float | None = None,
    fuse_custom_points: list[FuseCustomPoint] | None = None,
    phase_sign: str = "import_positive",
    not_carried: tuple[str, ...] | None = None,
    sensors: tuple[str, str, str] = POINT_SENSORS,
) -> ProtectionPointConfig:
    """One protection point; `main_fuse_a` is its effective rating."""
    custom = tuple(fuse_custom_points) if fuse_custom_points is not None else None
    extra: dict[str, Any] = {"fuse_custom_points": custom} if custom is not None else {}
    return ProtectionPointConfig(
        id=point_id,
        name=name,
        position=position,
        rating_a=main_fuse_a,
        phase_sensors=sensors,
        phase_sign=phase_sign,
        fuse_preset=fuse_preset,
        fuse_safety_percent=fuse_safety_percent,
        not_carried=not_carried,
        **extra,
    )


def lb_config(main_fuse_a: int | None = None, **kwargs: Any) -> LoadBalancingConfig:
    """LoadBalancingConfig whose single point `main` has the given rating and curve kwargs.

    Point kwargs (fuse_preset, fuse_safety_percent, fuse_custom_points, phase_sign,
    not_carried) go to the point; everything else to LoadBalancingConfig. Without
    a rating no point exists (unconfigured). `points=[...]` sets several points.
    """
    if "points" in kwargs:
        return LoadBalancingConfig(protection_points=kwargs.pop("points"), **kwargs)
    point_keys = (
        "fuse_preset",
        "fuse_safety_percent",
        "fuse_custom_points",
        "phase_sign",
        "not_carried",
        "sensors",
    )
    point_kwargs = {k: kwargs.pop(k) for k in point_keys if k in kwargs}
    points = [lb_point(main_fuse_a, **point_kwargs)] if main_fuse_a is not None else []
    return LoadBalancingConfig(protection_points=points, **kwargs)
