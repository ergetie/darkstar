import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'

const { bundle, lb } = vi.hoisted(() => ({
    bundle: { current: {} as Record<string, unknown> },
    lb: { current: { status: null, liveStatus: null, available: false } as Record<string, unknown> },
}))

vi.mock('../lib/api', () => ({
    Api: new Proxy(
        { dashboardBundle: () => Promise.resolve(bundle.current) },
        {
            get: (target, prop: string) =>
                prop in target
                    ? (target as Record<string, unknown>)[prop]
                    : new Proxy(() => Promise.reject(new Error('not mocked')), {
                          get: () => () => Promise.reject(new Error('not mocked')),
                      }),
        },
    ),
}))
vi.mock('../lib/hooks', () => ({ useSocket: () => undefined, useSocketStatus: () => 'connected' }))
vi.mock('../lib/useEvChargers', () => ({ useEvChargers: () => ({ chargers: [], refresh: vi.fn() }) }))
vi.mock('../lib/useToast', () => ({ useToast: () => ({ toast: vi.fn() }) }))
vi.mock('../lib/useLoadBalancerStatus', () => ({ useLoadBalancerStatus: () => lb.current }))
vi.mock('../components/ChartCard', () => ({ default: () => null }))
vi.mock('../components/PowerFlowHouse', () => ({ computeHouseKw: () => 0 }))
vi.mock('../components/CommandBar', () => ({ default: () => null }))
vi.mock('../components/PowerFlowPanel', () => ({ default: () => <div>flow-card</div> }))
vi.mock('../components/BatteryStrategyCard', () => ({ default: () => <div>battery-card</div> }))
vi.mock('../components/gridFinancial/GridFinancialCard', () => ({ default: () => <div>finance-card</div> }))
vi.mock('../components/LoadBalancerCard', () => ({
    default: ({ status }: { status: { state: string } | null }) => <div>{`lb-card ${status?.state}`}</div>,
}))
vi.mock('../components/EvCard', () => ({
    default: ({ loadBalancing }: { loadBalancing: { state: string } | null }) => (
        <div>{`ev-card ${loadBalancing?.state}`}</div>
    ),
}))

import Dashboard from './Dashboard'

function setBundle(hasEvCharger: boolean) {
    bundle.current = { config: { system: { has_ev_charger: hasEvCharger } } }
}

const cardsIn = (testId: string) =>
    within(screen.getByTestId(testId))
        .queryAllByText(/-card/)
        .map((el) => el.textContent?.split(' ')[0])

describe('Dashboard bento', () => {
    beforeEach(() => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined)
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)
        lb.current = { status: { state: 'idle' }, liveStatus: { state: 'idle' }, available: true }
    })

    it('places the EV card under Battery and Load Balancer under Flow when both exist, sharing one feed', async () => {
        setBundle(true)
        render(<Dashboard />)
        await waitFor(() => expect(screen.queryByText(/^ev-card/)).toBeTruthy())
        expect(cardsIn('bento-col-middle')).toEqual(['flow-card', 'lb-card'])
        expect(cardsIn('bento-col-right')).toEqual(['battery-card', 'ev-card'])
        expect(screen.getByText('lb-card idle')).toBeTruthy()
        expect(screen.getByText('ev-card idle')).toBeTruthy()
    })

    it('has no EV card when no EV charger is configured', async () => {
        setBundle(false)
        render(<Dashboard />)
        await waitFor(() => expect(screen.getByText('lb-card idle')).toBeTruthy())
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(screen.queryByText(/^ev-card/)).toBeNull()
        expect(cardsIn('bento-col-right')).toEqual(['battery-card'])
    })

    it('moves the EV card under Flow when the load balancer is not available', async () => {
        lb.current = { status: null, liveStatus: null, available: false }
        setBundle(true)
        render(<Dashboard />)
        await waitFor(() => expect(screen.queryByText(/^ev-card/)).toBeTruthy())
        expect(cardsIn('bento-col-middle')).toEqual(['flow-card', 'ev-card'])
        expect(screen.queryByText(/^lb-card/)).toBeNull()
    })
})
