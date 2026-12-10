import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Api, type LoadBalancerStatusResponse } from './api'
import { useSocket } from './hooks'
import { isLoadBalancerAvailable, useLoadBalancerStatus } from './useLoadBalancerStatus'
import { useStaleSelfHeal } from './useStaleSelfHeal'

vi.mock('./api', () => ({
    Api: { executor: { loadBalancerStatus: vi.fn() } },
}))
vi.mock('./hooks', () => ({ useSocket: vi.fn() }))
vi.mock('./useStaleSelfHeal', () => ({ useStaleSelfHeal: vi.fn() }))

function status(overrides: Partial<LoadBalancerStatusResponse> = {}): LoadBalancerStatusResponse {
    return {
        enabled: true,
        state: 'idle',
        reason: '',
        main_fuse_a: 20,
        phase_current_a: { '1': 5, '2': 5, '3': 5 },
        phase_headroom_a: { '1': 15, '2': 15, '3': 15 },
        ev: [],
        shed: [],
        ...overrides,
    }
}

/** Delivers a push to the listeners of the latest render (the fuse-phase overlay and the status feed). */
function emit(payload: unknown) {
    const calls = vi.mocked(useSocket).mock.calls.filter((c) => c[0] === 'live_metrics')
    act(() => {
        for (const [, callback] of calls.slice(-2)) (callback as (data: unknown) => void)(payload)
    })
}

beforeEach(() => {
    vi.mocked(useSocket).mockClear()
    vi.mocked(useStaleSelfHeal).mockClear()
    vi.mocked(Api.executor.loadBalancerStatus).mockReset()
})

describe('isLoadBalancerAvailable', () => {
    it('needs a known, enabled status that is not disabled', () => {
        expect(isLoadBalancerAvailable(null)).toBe(false)
        expect(isLoadBalancerAvailable(status({ enabled: false }))).toBe(false)
        expect(isLoadBalancerAvailable(status({ state: 'disabled' }))).toBe(false)
        expect(isLoadBalancerAvailable(status())).toBe(true)
    })
})

describe('useLoadBalancerStatus', () => {
    it('has no status and is unavailable until the initial read arrives', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(status())
        const { result } = renderHook(() => useLoadBalancerStatus())
        expect(result.current.status).toBeNull()
        expect(result.current.available).toBe(false)
        await waitFor(() => expect(result.current.available).toBe(true))
        expect(result.current.status?.state).toBe('idle')
    })

    it('stays unavailable while the balancer is disabled and when the read fails', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined)
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(status({ enabled: false, state: 'disabled' }))
        const { result } = renderHook(() => useLoadBalancerStatus())
        await waitFor(() => expect(result.current.status).not.toBeNull())
        expect(result.current.available).toBe(false)

        vi.mocked(Api.executor.loadBalancerStatus).mockRejectedValue(new Error('down'))
        const failing = renderHook(() => useLoadBalancerStatus())
        await waitFor(() => expect(console.error).toHaveBeenCalled())
        expect(failing.result.current.available).toBe(false)
    })

    it('follows live_metrics pushes and ignores deltas that do not carry the status', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(status())
        const { result } = renderHook(() => useLoadBalancerStatus())
        await waitFor(() => expect(result.current.available).toBe(true))

        emit({ load_balancing: status({ state: 'throttling' }) })
        expect(result.current.status?.state).toBe('throttling')
        expect(result.current.liveStatus?.state).toBe('throttling')

        emit({ pv_kw: 1.2 })
        emit({ fuse_phases: null })
        expect(result.current.status?.state).toBe('throttling')

        emit({ load_balancing: status({ enabled: false, state: 'disabled' }) })
        expect(result.current.available).toBe(false)
    })

    it('overlays live fuse phases on liveStatus only', async () => {
        const points = [
            {
                id: 'grid',
                name: 'Grid',
                fuse_a: 16,
                phase_current_a: { '1': 3 },
                heat_sampled_at: '2026-12-09T12:00:00Z',
            },
        ]
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(status({ points: points as never }))
        const { result } = renderHook(() => useLoadBalancerStatus())
        await waitFor(() => expect(result.current.available).toBe(true))

        emit({ fuse_phases: { points: { grid: { '1': 9 } }, sampled_at: '2026-12-09T12:00:05Z' } })
        expect(result.current.liveStatus?.points?.[0].phase_current_a['1']).toBe(9)
        expect(result.current.status?.points?.[0].phase_current_a['1']).toBe(3)
    })

    it('re-reads the status over REST when the stale self-heal asks for it', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(status())
        const { result } = renderHook(() => useLoadBalancerStatus())
        await waitFor(() => expect(result.current.available).toBe(true))

        const calls = vi.mocked(useStaleSelfHeal).mock.calls
        expect(calls[calls.length - 1][0]).toBe(result.current.status)
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(status({ state: 'shedding' }))
        act(() => calls[calls.length - 1][1]())
        await waitFor(() => expect(result.current.status?.state).toBe('shedding'))
    })
})
