import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoadBalancerPointStatus, LoadBalancerStatusResponse } from './api'
import { overlayFusePhases, useLiveFusePhases, type FusePhasesPush } from './fuseLivePhases'
import { markReceived, statusAgeSeconds } from './statusAge'
import { useSocket } from './hooks'

vi.mock('./hooks', () => ({ useSocket: vi.fn() }))

const TICK_AT = '2026-12-09T12:00:00+00:00'
const LATER = '2026-12-09T12:00:07+00:00'
const EARLIER = '2026-12-09T11:59:59+00:00'

const point = (id: string, over: Partial<LoadBalancerPointStatus> = {}): LoadBalancerPointStatus => ({
    id,
    name: id,
    position: 'grid',
    rating_a: 20,
    phase_current_a: { 1: 5, 2: 6, 3: 7 },
    phase_headroom_a: {},
    phase_heat_percent: { 1: 10, 2: 20, 3: 30 },
    heat_sampled_at: TICK_AT,
    ...over,
})

const status = (points: LoadBalancerPointStatus[]): LoadBalancerStatusResponse => ({
    enabled: true,
    state: 'idle',
    reason: 'ok',
    main_fuse_a: 20,
    phase_current_a: points[0].phase_current_a,
    phase_headroom_a: {},
    ev: [],
    shed: [],
    points,
})

const push = (sampled_at: string, points: Record<string, Record<string, number>>): FusePhasesPush => ({
    sampled_at,
    points,
})

describe('overlayFusePhases', () => {
    it('lays live amps over the tick currents and leaves heat and state alone', () => {
        const base = status([point('main'), point('house')])
        const out = overlayFusePhases(base, push(LATER, { main: { 1: 11.5, 3: 2 }, house: { 2: 9 } }))

        expect(out.points?.[0].phase_current_a).toEqual({ 1: 11.5, 2: 6, 3: 2 })
        expect(out.points?.[1].phase_current_a).toEqual({ 1: 5, 2: 9, 3: 7 })
        expect(out.points?.[0].phase_heat_percent).toEqual({ 1: 10, 2: 20, 3: 30 })
        expect(out.state).toBe('idle')
        expect(out.phase_current_a).toEqual({ 1: 11.5, 2: 6, 3: 2 }) // mirrors the first point
        expect(base.points?.[0].phase_current_a).toEqual({ 1: 5, 2: 6, 3: 7 }) // input untouched
    })

    it('a tick status newer than the push wins', () => {
        const base = status([point('main')])
        expect(overlayFusePhases(base, push(EARLIER, { main: { 1: 99 } }))).toBe(base)
    })

    it('overlays only the points whose tick sample is older than the push', () => {
        const base = status([point('main'), point('house', { heat_sampled_at: '2026-12-09T12:01:00+00:00' })])
        const out = overlayFusePhases(base, push(LATER, { main: { 1: 1 }, house: { 1: 2 } }))
        expect(out.points?.[0].phase_current_a[1]).toBe(1)
        expect(out.points?.[1].phase_current_a[1]).toBe(5)
    })

    it('ignores unknown points, empty pushes and a cleared push', () => {
        const base = status([point('main')])
        expect(overlayFusePhases(base, push(LATER, { other: { 1: 1 } }))).toBe(base)
        expect(overlayFusePhases(base, push(LATER, { main: {} }))).toBe(base)
        expect(overlayFusePhases(base, null)).toBe(base)
    })

    it('does not make a stalled tick feed look fresh', () => {
        const base = markReceived(status([point('main')]), 0)
        const out = overlayFusePhases(base, push(LATER, { main: { 1: 1 } }))
        expect(out).not.toBe(base)
        expect(statusAgeSeconds(out, 60_000)).toBe(statusAgeSeconds(base, 60_000))
    })
})

describe('useLiveFusePhases', () => {
    beforeEach(() => vi.mocked(useSocket).mockClear())

    const emit = (payload: unknown) => {
        const calls = vi.mocked(useSocket).mock.calls
        const [, callback] = calls[calls.length - 1]
        act(() => callback(payload))
    }

    it('applies fuse_phases pushes from live_metrics and ignores other deltas', () => {
        const base = status([point('main')])
        const { result } = renderHook(() => useLiveFusePhases(base))
        expect(vi.mocked(useSocket).mock.calls[0][0]).toBe('live_metrics')
        expect(result.current).toBe(base)

        emit({ fuse_phases: push(LATER, { main: { 2: 12 } }) })
        expect(result.current?.points?.[0].phase_current_a[2]).toBe(12)

        emit({ pv_kw: 3 })
        expect(result.current?.points?.[0].phase_current_a[2]).toBe(12)

        emit({ fuse_phases: null })
        expect(result.current).toBe(base)
    })

    it('passes a missing status through', () => {
        const { result } = renderHook(() => useLiveFusePhases(null))
        expect(result.current).toBeNull()
    })
})
