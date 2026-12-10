import { useEffect, useState } from 'react'
import type { LoadBalancerPointStatus, LoadBalancerStatusResponse } from '../lib/api'
import { sampleAgeSeconds, staleAfterSeconds } from '../lib/statusAge'
import { useSocketOffline } from '../lib/useStaleSelfHeal'

/** Points of a status; a response without `points` is treated as its single top-level point. */
export function statusPoints(status: LoadBalancerStatusResponse | null): LoadBalancerPointStatus[] {
    if (!status) return []
    if (status.points && status.points.length > 0) return status.points
    return [
        {
            id: 'main',
            name: '',
            position: 'unspecified',
            rating_a: status.main_fuse_a,
            phase_current_a: status.phase_current_a,
            phase_headroom_a: status.phase_headroom_a,
            phase_heat_percent: status.phase_heat_percent,
            phase_heat_state: status.phase_heat_state,
            fuse_safety_percent: status.fuse_safety_percent,
            heat_sampled_at: status.heat_sampled_at,
        },
    ]
}

/** The point closest to its limit (status.worst_point), else the first. */
export function worstPoint(status: LoadBalancerStatusResponse): LoadBalancerPointStatus | undefined {
    const points = statusPoints(status)
    return points.find((p) => p.id === status.worst_point) ?? points.find((p) => p.worst) ?? points[0]
}

function sampleAgeStale(status: LoadBalancerStatusResponse, point: LoadBalancerPointStatus, now: number): boolean {
    const age = sampleAgeSeconds(status, point.heat_sampled_at, now)
    return age !== null && age > staleAfterSeconds(status.tick_interval_s)
}

/**
 * Stale flag per point id. A point is stale when the feed is stale, the backend
 * reports it stale, its phase heat is frozen or its heat snapshot is too old; a
 * fresh point is never marked stale because another one is.
 */
export function usePointStale(
    status: LoadBalancerStatusResponse | null,
    feedStale = false,
    includePhase = true,
): Record<string, boolean> {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
    }, [])
    const offline = useSocketOffline()
    const result: Record<string, boolean> = {}
    if (!status?.enabled) return result
    const points = statusPoints(status)
    const multiple = points.length > 1
    for (const point of points) {
        result[point.id] =
            feedStale ||
            offline ||
            (multiple && point.stale === true) ||
            (includePhase && Object.values(point.phase_heat_state ?? {}).includes('stale')) ||
            sampleAgeStale(status, point, now)
    }
    return result
}

/** Whether any point is stale (headline and single-point display). */
export function useFuseStale(
    status: LoadBalancerStatusResponse | null,
    feedStale = false,
    includePhase = true,
): boolean {
    return Object.values(usePointStale(status, feedStale, includePhase)).some(Boolean)
}

export function fuseStatusLabel(status: LoadBalancerStatusResponse, stale: boolean): string | null {
    if (!status.enabled) return null
    if (stale) return 'Readings Stale'
    if (
        [...status.ev.map((ev) => ev.reason), status.battery?.reason, ...status.shed.map((load) => load.reason)].some(
            (reason) => reason?.includes('relieved or heat is rising'),
        )
    )
        return 'Increase Hold'
    if (
        status.state === 'idle' &&
        statusPoints(status).some((point) => Object.values(point.phase_heat_state ?? {}).includes('heating'))
    )
        return 'Monitoring Overload'
    return null
}
