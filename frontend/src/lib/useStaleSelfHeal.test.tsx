import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoadBalancerStatusResponse } from './api'
import { markReceived } from './statusAge'

const connection = vi.hoisted(() => ({
    state: 'connected' as 'connecting' | 'connected' | 'offline',
    listeners: new Set<(v: string) => void>(),
}))
vi.mock('./socket', () => ({
    getConnectionState: () => connection.state,
    subscribeConnection: (l: (v: string) => void) => {
        connection.listeners.add(l)
        return () => connection.listeners.delete(l)
    },
}))

import { SELF_HEAL_INTERVAL_MS, useStaleSelfHeal } from './useStaleSelfHeal'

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
    heat_sampled_at: new Date(SERVER_NOW - 2_000).toISOString(),
    ...over,
})

const setConnection = (state: 'connecting' | 'connected' | 'offline') => {
    connection.state = state
    act(() => connection.listeners.forEach((l) => l(state)))
}

describe('useStaleSelfHeal', () => {
    beforeEach(() => {
        vi.useFakeTimers()
        vi.setSystemTime(SERVER_NOW + 7 * 3_600_000) // browser clock far from the server's
        connection.state = 'connected'
        connection.listeners.clear()
    })
    afterEach(() => vi.useRealTimers())

    it('does nothing while the feed is fresh', () => {
        const refetch = vi.fn()
        const s = markReceived(status())
        const { result } = renderHook(() => useStaleSelfHeal(s, refetch))
        act(() => {
            vi.advanceTimersByTime(30_000)
        })
        expect(result.current).toBe(false)
        expect(refetch).not.toHaveBeenCalled()
    })

    it('refetches once when it turns stale, then at most every 15 s while it stays stale', () => {
        const refetch = vi.fn()
        const s = markReceived(status())
        const { result } = renderHook(() => useStaleSelfHeal(s, refetch))
        act(() => {
            vi.advanceTimersByTime(44_000) // 46 s old, window is 45 s
        })
        expect(refetch).toHaveBeenCalledTimes(1)
        expect(result.current).toBe(true)

        act(() => {
            vi.advanceTimersByTime(SELF_HEAL_INTERVAL_MS - 1)
        })
        expect(refetch).toHaveBeenCalledTimes(1)
        act(() => {
            vi.advanceTimersByTime(1)
        })
        expect(refetch).toHaveBeenCalledTimes(2)
    })

    it('stops once a fresh status arrives', () => {
        const refetch = vi.fn()
        const old = markReceived(status())
        const { result, rerender } = renderHook(({ s }) => useStaleSelfHeal(s, refetch), { initialProps: { s: old } })
        act(() => {
            vi.advanceTimersByTime(50_000)
        })
        expect(refetch).toHaveBeenCalledTimes(1)

        const fresh = markReceived(
            status({
                server_now: new Date(SERVER_NOW + 50_000).toISOString(),
                heat_sampled_at: new Date(SERVER_NOW + 49_000).toISOString(),
            }),
        )
        rerender({ s: fresh })
        expect(result.current).toBe(false)
        act(() => {
            vi.advanceTimersByTime(60_000 - 50_000)
        })
        expect(refetch).toHaveBeenCalledTimes(1)
    })

    it('keeps retrying when the REST status is itself old (executor not ticking)', () => {
        const refetch = vi.fn()
        const s = markReceived(status({ heat_sampled_at: new Date(SERVER_NOW - 300_000).toISOString() }))
        const { result } = renderHook(() => useStaleSelfHeal(s, refetch))
        expect(result.current).toBe(true)
        expect(refetch).toHaveBeenCalledTimes(1)
        act(() => {
            vi.advanceTimersByTime(3 * SELF_HEAL_INTERVAL_MS)
        })
        expect(refetch).toHaveBeenCalledTimes(4)
    })

    it('shows offline as stale and does not mask it with a REST read', () => {
        const refetch = vi.fn()
        const s = markReceived(status())
        const { result } = renderHook(() => useStaleSelfHeal(s, refetch))
        expect(result.current).toBe(false)

        setConnection('offline')
        expect(result.current).toBe(true)
        act(() => {
            vi.advanceTimersByTime(60_000)
        })
        expect(refetch).not.toHaveBeenCalled()

        setConnection('connected')
        // Reconnected but the status is still old: heal resumes.
        expect(refetch).toHaveBeenCalledTimes(1)
    })

    it('ignores a disabled balancer', () => {
        const refetch = vi.fn()
        const s = markReceived(status({ enabled: false, state: 'disabled' }))
        const { result } = renderHook(() => useStaleSelfHeal(s, refetch))
        act(() => {
            vi.advanceTimersByTime(120_000)
        })
        expect(result.current).toBe(false)
        expect(refetch).not.toHaveBeenCalled()
    })
})
