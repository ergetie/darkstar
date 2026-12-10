import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoadBalancerStatusResponse } from '../lib/api'
import { markReceived } from '../lib/statusAge'
import { usePointStale } from './useFuseStatus'

const SERVER_NOW = Date.parse('2026-12-09T12:00:00Z')

const status = (over: Partial<LoadBalancerStatusResponse> = {}): LoadBalancerStatusResponse => ({
    enabled: true,
    state: 'idle',
    reason: '',
    main_fuse_a: 20,
    phase_current_a: {},
    phase_headroom_a: {},
    ev: [],
    shed: [],
    tick_interval_s: 15,
    server_now: new Date(SERVER_NOW).toISOString(),
    points: [
        {
            id: 'main',
            name: 'Main',
            position: 'grid',
            rating_a: 20,
            phase_current_a: {},
            phase_headroom_a: {},
            heat_sampled_at: new Date(SERVER_NOW - 2_000).toISOString(),
        },
    ],
    ...over,
})

describe('usePointStale', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    // The browser clock is set to wildly different offsets from the server clock;
    // staleness must follow the backend's own data age only.
    it.each([0, 5 * 60_000, -3 * 3_600_000, 26 * 3_600_000])(
        'is fresh then stale after max(3 ticks, 15 s) without an update (browser clock %i ms off)',
        (skewMs) => {
            vi.setSystemTime(SERVER_NOW + skewMs)
            const s = markReceived(status())
            const { result } = renderHook(() => usePointStale(s))
            expect(result.current).toEqual({ main: false })

            act(() => {
                vi.advanceTimersByTime(40_000) // 2 s old at arrival + 40 s = 42 s < 45 s
            })
            expect(result.current).toEqual({ main: false })

            act(() => {
                vi.advanceTimersByTime(5_000) // 47 s > 45 s
            })
            expect(result.current).toEqual({ main: true })
        },
    )

    it('a newer status clears it', () => {
        vi.setSystemTime(SERVER_NOW)
        const old = markReceived(status())
        const { result, rerender } = renderHook(({ s }) => usePointStale(s), { initialProps: { s: old } })
        act(() => {
            vi.advanceTimersByTime(60_000)
        })
        expect(result.current).toEqual({ main: true })

        const fresh = markReceived(
            status({
                server_now: new Date(SERVER_NOW + 60_000).toISOString(),
                points: [{ ...old.points![0], heat_sampled_at: new Date(SERVER_NOW + 59_000).toISOString() }],
            }),
        )
        rerender({ s: fresh })
        expect(result.current).toEqual({ main: false })
    })

    it('a replayed old snapshot reads stale immediately', () => {
        vi.setSystemTime(SERVER_NOW)
        const s = markReceived(
            status({
                points: [{ ...status().points![0], heat_sampled_at: new Date(SERVER_NOW - 120_000).toISOString() }],
            }),
        )
        const { result } = renderHook(() => usePointStale(s))
        expect(result.current).toEqual({ main: true })
    })
})
