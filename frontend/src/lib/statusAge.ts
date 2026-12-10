import type { LoadBalancerStatusResponse } from './api'

/**
 * Age of balancer data, measured on the backend's clock.
 *
 * The browser clock is never compared with a server timestamp (they can differ
 * by minutes). A status carries `server_now` (backend time when it was sent) and
 * `heat_sampled_at` (backend time of the sample), so the age at receipt is their
 * difference; the time since receipt is a difference of two local readings.
 */

const receivedAt = new WeakMap<object, number>()

/** Record when (local ms) a status object arrived; a status keeps its first stamp. */
export function markReceived<T extends object>(status: T, at: number = Date.now()): T {
    if (!receivedAt.has(status)) receivedAt.set(status, at)
    return status
}

/** A derived copy (e.g. with live overlays) ages like the status it was made from. */
export function inheritReceived<T extends object>(from: object, to: T): T {
    const at = receivedAt.get(from)
    if (at !== undefined) receivedAt.set(to, at)
    return to
}

function receivedAtOf(status: object, fallback: number): number {
    const at = receivedAt.get(status)
    if (at !== undefined) return at
    receivedAt.set(status, fallback)
    return fallback
}

/**
 * Seconds since the sample was taken: its age when the status was sent plus the
 * time since the status arrived. Without a `server_now` stamp the sample is
 * taken to be as old as the arrival. Null when there is no sample time.
 */
export function sampleAgeSeconds(
    status: LoadBalancerStatusResponse,
    sampledAtIso: string | null | undefined,
    nowMs: number,
): number | null {
    const sampledAt = sampledAtIso ? Date.parse(sampledAtIso) : NaN
    if (!Number.isFinite(sampledAt)) return null
    const serverNow = status.server_now ? Date.parse(status.server_now) : NaN
    const ageAtReceiptS = Number.isFinite(serverNow) ? Math.max(0, (serverNow - sampledAt) / 1000) : 0
    return ageAtReceiptS + Math.max(0, (nowMs - receivedAtOf(status, nowMs)) / 1000)
}

/** Age of the whole feed: the status' own sample, else the time since it arrived. */
export function statusAgeSeconds(status: LoadBalancerStatusResponse, nowMs: number): number {
    const sampledAt = status.heat_sampled_at ?? status.points?.find((p) => p.heat_sampled_at)?.heat_sampled_at
    return sampleAgeSeconds(status, sampledAt, nowMs) ?? Math.max(0, (nowMs - receivedAtOf(status, nowMs)) / 1000)
}

/** The feed is stale when nothing newer arrived within max(3 ticks, 15 s). */
export function staleAfterSeconds(tickIntervalS: number | undefined): number {
    return Math.max(3 * (tickIntervalS ?? 300), 15)
}
