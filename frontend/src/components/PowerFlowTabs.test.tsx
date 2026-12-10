import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import PowerFlowTabs from './PowerFlowTabs'
import { Api, type LoadBalancerStatusResponse } from '../lib/api'
import { useSocket } from '../lib/hooks'
import type { PowerFlowData } from './PowerFlowRegistry'

vi.mock('../lib/api', () => ({
    Api: {
        executor: {
            loadBalancerStatus: vi.fn(),
        },
    },
}))

vi.mock('../lib/hooks', () => ({
    useSocket: vi.fn(),
}))

vi.mock('./PowerFlowCard', () => ({
    default: () => <div data-testid="flow-view">flow</div>,
}))

vi.mock('./LoadBalancerCompactView', () => ({
    default: () => <div data-testid="lb-view">lb</div>,
}))

// jsdom's localStorage is unavailable under this Node version's built-in
// (disabled without a flag) global localStorage shadowing it — stub a
// simple in-memory implementation instead of relying on the real one.
function makeMemoryStorage(): Storage {
    const store = new Map<string, string>()
    return {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
        clear: () => store.clear(),
        key: (index: number) => Array.from(store.keys())[index] ?? null,
        get length() {
            return store.size
        },
    } as Storage
}

/** The Load Balancer view is always mounted (hidden on the Flow tab); it counts as shown when not aria-hidden. */
const lbShown = () => {
    const el = screen.queryByTestId('lb-view')
    return !!el && !el.closest('[aria-hidden="true"]')
}

const flowData: PowerFlowData = {
    solar: { kw: 0 },
    battery: { kw: 0, soc: 50 },
    grid: { kw: 0 },
    house: { kw: 0 },
    water: { kw: 0 },
    ev: { kw: 0 },
}

function baseStatus(overrides: Partial<LoadBalancerStatusResponse> = {}): LoadBalancerStatusResponse {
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

function emitLiveMetrics(status: LoadBalancerStatusResponse) {
    const calls = vi.mocked(useSocket).mock.calls.filter((c) => c[0] === 'live_metrics')
    const [, callback] = calls[calls.length - 1]
    act(() => {
        ;(callback as (data: unknown) => void)({ load_balancing: status })
    })
}

beforeEach(() => {
    vi.stubGlobal('localStorage', makeMemoryStorage())
    vi.mocked(useSocket).mockClear()
})

describe('PowerFlowTabs visibility', () => {
    it('shows no tab strip and only the flow view when load balancing is disabled', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(baseStatus({ enabled: false, state: 'disabled' }))

        render(<PowerFlowTabs data={flowData} />)

        expect(await screen.findByTestId('flow-view')).toBeInTheDocument()
        expect(screen.queryByText('Load Balancer')).not.toBeInTheDocument()
        expect(lbShown()).toBe(false)
    })

    it('shows the tab strip once load balancing reports enabled', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(baseStatus())

        render(<PowerFlowTabs data={flowData} />)

        expect(await screen.findByText('Load Balancer')).toBeInTheDocument()
        expect(screen.getByTestId('flow-view')).toBeInTheDocument()
    })
})

describe('PowerFlowTabs persisted-tab fallback', () => {
    it('falls back to the flow view when the persisted tab is unavailable', async () => {
        localStorage.setItem('darkstar-powerflow-tab', 'lb')
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(baseStatus({ enabled: false, state: 'disabled' }))

        render(<PowerFlowTabs data={flowData} />)

        expect(await screen.findByTestId('flow-view')).toBeInTheDocument()
        expect(lbShown()).toBe(false)
        expect(screen.queryByText('Load Balancer')).not.toBeInTheDocument()
    })

    it('restores the persisted Load Balancer tab once enabled', async () => {
        localStorage.setItem('darkstar-powerflow-tab', 'lb')
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(baseStatus())

        render(<PowerFlowTabs data={flowData} />)

        await waitFor(() => expect(lbShown()).toBe(true))
    })

    it('reserves the same body height on both tabs so the card does not resize', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(baseStatus())

        render(<PowerFlowTabs data={flowData} />)
        const flowBody = (await screen.findByTestId('flow-view')).parentElement!.parentElement as HTMLElement
        const flowMin = flowBody.style.minHeight
        expect(flowMin).toMatch(/^\d+px$/)

        fireEvent.click(screen.getByRole('button', { name: 'Load Balancer' }))
        await waitFor(() => expect(lbShown()).toBe(true))
        const lbBody = screen.getByTestId('lb-view').parentElement!.parentElement as HTMLElement
        expect(lbBody.style.minHeight).toBe(flowMin)
    })

    it('keeps the Load Balancer view mounted but hidden on the Flow tab and shows the grid only there', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(baseStatus())

        render(<PowerFlowTabs data={flowData} />)
        await screen.findByTestId('flow-view')
        await waitFor(() => expect(screen.getByTestId('lb-view')).toBeInTheDocument())
        expect(lbShown()).toBe(false)
        expect(screen.getByTestId('pf-grid')).toBeInTheDocument()

        fireEvent.click(screen.getByRole('button', { name: 'Load Balancer' }))
        await waitFor(() => expect(lbShown()).toBe(true))
        expect(screen.queryByTestId('pf-grid')).not.toBeInTheDocument()
    })
})

describe('PowerFlowTabs auto-switch-once-per-episode', () => {
    it('switches to the Load Balancer tab on a non-intervening -> intervening transition', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(baseStatus({ state: 'idle' }))

        render(<PowerFlowTabs data={flowData} />)
        expect(await screen.findByTestId('flow-view')).toBeInTheDocument()

        emitLiveMetrics(baseStatus({ state: 'shedding' }))

        await waitFor(() => expect(lbShown()).toBe(true))
    })

    it('does not re-trigger switching between intervening states, and stays on flow after the user switches back mid-episode', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(baseStatus({ state: 'idle' }))

        render(<PowerFlowTabs data={flowData} />)
        await screen.findByTestId('flow-view')

        emitLiveMetrics(baseStatus({ state: 'shedding' }))
        await waitFor(() => expect(lbShown()).toBe(true))

        // user manually switches back to Flow
        screen.getByText('Flow').click()
        expect(await screen.findByTestId('flow-view')).toBeInTheDocument()

        // intervening -> intervening transition must not force the tab again
        emitLiveMetrics(baseStatus({ state: 'throttling' }))
        expect(screen.getByTestId('flow-view')).toBeInTheDocument()
        expect(lbShown()).toBe(false)
    })

    it('auto-switches again once a new episode begins after recovery', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(baseStatus({ state: 'idle' }))

        render(<PowerFlowTabs data={flowData} />)
        await screen.findByTestId('flow-view')

        emitLiveMetrics(baseStatus({ state: 'shedding' }))
        await waitFor(() => expect(lbShown()).toBe(true))

        screen.getByText('Flow').click()
        expect(await screen.findByTestId('flow-view')).toBeInTheDocument()

        // balancer recovers to idle, still on Flow (no forced switch on recovery)
        emitLiveMetrics(baseStatus({ state: 'idle' }))
        expect(screen.getByTestId('flow-view')).toBeInTheDocument()

        // new episode starts -> auto-switch fires again
        emitLiveMetrics(baseStatus({ state: 'throttling' }))
        await waitFor(() => expect(lbShown()).toBe(true))
    })
})

describe('PowerFlowTabs warning dot', () => {
    it('shows a warning dot on the Load Balancer tab label while intervening and unseen', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(baseStatus({ state: 'idle' }))

        render(<PowerFlowTabs data={flowData} />)
        await screen.findByTestId('flow-view')

        emitLiveMetrics(baseStatus({ state: 'shedding' }))
        await waitFor(() => expect(lbShown()).toBe(true))

        // switch back to Flow while shedding is still active -> dot should show
        screen.getByText('Flow').click()
        await screen.findByTestId('flow-view')

        const tabButton = screen.getByText('Load Balancer').closest('button')
        expect(tabButton?.querySelector('span.bg-bad')).toBeTruthy()
    })

    it('shows no warning dot while idle', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(baseStatus({ state: 'idle' }))

        render(<PowerFlowTabs data={flowData} />)
        await screen.findByTestId('flow-view')

        const tabButton = screen.getByText('Load Balancer').closest('button')
        expect(tabButton?.querySelector('span.bg-bad')).toBeFalsy()
    })
})

describe('PowerFlowTabs shedding provenance', () => {
    const load = (actively_shedding: boolean, load_id = 'main_tank') => ({
        load_id,
        device_type: 'water_heater',
        shed: true,
        actively_shedding,
        reason: actively_shedding ? 'Overload' : 'Planned off',
    })

    it('ignores routine off and startup holds, then clears attention on cancellation', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(baseStatus())
        render(<PowerFlowTabs data={flowData} />)
        await screen.findByTestId('flow-view')
        for (const reason of ['Planned off', 'restore waits for room']) {
            emitLiveMetrics(baseStatus({ shed: [{ ...load(false), reason }] }))
            expect(screen.getByTestId('flow-view')).toBeInTheDocument()
            expect(screen.getByText('Load Balancer').closest('button')?.querySelector('span.bg-bad')).toBeFalsy()
        }
        emitLiveMetrics(baseStatus({ state: 'shedding', shed: [load(true)] }))
        await waitFor(() => expect(lbShown()).toBe(true))
        screen.getByText('Flow').click()
        await screen.findByTestId('flow-view')
        expect(screen.getByText('Load Balancer').closest('button')?.querySelector('span.bg-bad')).toBeTruthy()
        emitLiveMetrics(baseStatus({ shed: [load(false)] }))
        expect(screen.getByTestId('flow-view')).toBeInTheDocument()
        expect(screen.getByText('Load Balancer').closest('button')?.querySelector('span.bg-bad')).toBeFalsy()
    })

    it('keeps attention when cancellation leaves another intervention active', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(baseStatus())
        render(<PowerFlowTabs data={flowData} />)
        await screen.findByTestId('flow-view')
        emitLiveMetrics(baseStatus({ state: 'shedding', shed: [load(true), load(true, 'pump')] }))
        await waitFor(() => expect(lbShown()).toBe(true))
        screen.getByText('Flow').click()
        await screen.findByTestId('flow-view')
        emitLiveMetrics(baseStatus({ state: 'shedding', shed: [load(false), load(true, 'pump')] }))
        expect(screen.getByTestId('flow-view')).toBeInTheDocument()
        expect(screen.getByText('Load Balancer').closest('button')?.querySelector('span.bg-bad')).toBeTruthy()
    })
})
