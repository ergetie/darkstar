import { useMemo, useState } from 'react'
import type { LoadBalancerStatusResponse } from './api'
import { useSocket } from './hooks'
import { inheritReceived } from './statusAge'

/** Phase currents (A) per protection point, pushed whenever a phase sensor changes. */
export type FusePhasesPush = {
    points: Record<string, Record<string, number>>
    /** Backend time of the push */
    sampled_at: string
} | null

/**
 * The status with live phase currents laid over each point's tick values. A
 * point is only overlaid when the push is newer than its tick sample (both on
 * the backend clock), so the next tick status always wins. Heat, decisions and
 * state stay tick-based; the result ages like the status it came from.
 */
export function overlayFusePhases(
    status: LoadBalancerStatusResponse,
    live: FusePhasesPush,
): LoadBalancerStatusResponse {
    if (!live || !status.enabled || !status.points?.length) return status
    const liveAt = Date.parse(live.sampled_at)
    if (!Number.isFinite(liveAt)) return status
    let changed = false
    const points = status.points.map((point) => {
        const amps = live.points[point.id]
        const sampled = point.heat_sampled_at ? Date.parse(point.heat_sampled_at) : NaN
        if (!amps || Object.keys(amps).length === 0 || (Number.isFinite(sampled) && liveAt <= sampled)) return point
        changed = true
        return { ...point, phase_current_a: { ...point.phase_current_a, ...amps } }
    })
    if (!changed) return status
    // The top-level phase fields mirror the first point.
    const mirrored = points[0] === status.points[0] ? {} : { phase_current_a: points[0].phase_current_a }
    return inheritReceived(status, { ...status, ...mirrored, points })
}

/** Status with live phase currents from the `fuse_phases` pushes (see overlayFusePhases). */
export function useLiveFusePhases(status: LoadBalancerStatusResponse | null): LoadBalancerStatusResponse | null {
    const [live, setLive] = useState<FusePhasesPush>(null)
    useSocket('live_metrics', (data: unknown) => {
        const payload = (data as { fuse_phases?: FusePhasesPush }).fuse_phases
        if (payload !== undefined) setLive(payload)
    })
    return useMemo(() => (status ? overlayFusePhases(status, live) : status), [status, live])
}
