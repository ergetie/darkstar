import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'

const { bundle, vacation } = vi.hoisted(() => ({
    bundle: { current: {} as Record<string, unknown> },
    vacation: { current: {} as Record<string, unknown> },
}))

vi.mock('../lib/api', () => ({
    Api: new Proxy(
        {
            dashboardBundle: () => Promise.resolve(bundle.current),
            vacation: { status: () => Promise.resolve(vacation.current) },
        },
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
vi.mock('../components/ChartCard', () => ({ default: () => null }))
vi.mock('../components/PowerFlowPanel', () => ({ default: () => null }))
vi.mock('../components/LoadBalancerCard', () => ({ default: () => null }))
vi.mock('../components/EvCard', () => ({ default: () => null }))
vi.mock('../lib/useLoadBalancerStatus', () => ({
    useLoadBalancerStatus: () => ({ status: null, liveStatus: null, available: false }),
}))
vi.mock('../components/PowerFlowHouse', () => ({ computeHouseKw: () => 0 }))
vi.mock('../components/CommandBar', () => ({ default: () => null }))
vi.mock('../components/BatteryStrategyCard', () => ({ default: () => null }))
vi.mock('../components/gridFinancial/GridFinancialCard', () => ({ default: () => null }))

import Dashboard from './Dashboard'

function setVacation(overrides: Record<string, unknown> = {}) {
    vacation.current = {
        active: true,
        scheduled: false,
        source: 'ui',
        start: '2026-12-20T08:00',
        end: '2026-12-30T18:00',
        timezone: 'Europe/Stockholm',
        ha_entity_id: null,
        ha_state: null,
        ha_controllable: false,
        ...overrides,
    }
}

function setBundle(hasWaterHeater: boolean) {
    setVacation()
    bundle.current = {
        config: {
            system: { has_water_heater: hasWaterHeater },
            water_heaters: [],
        },
        water_boost: { boost: true, expires_at: null, heaters: {} },
    }
}

describe('Dashboard water banners', () => {
    beforeEach(() => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined)
        vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    })

    it('shows the vacation and boost banners when a water heater is configured', async () => {
        setBundle(true)
        render(<Dashboard />)
        expect(await screen.findByText('Vacation Mode Active')).toBeTruthy()
        expect(screen.getByText('Water Heater Boost Active')).toBeTruthy()
    })

    it('shows the window end on the vacation banner', async () => {
        setBundle(true)
        render(<Dashboard />)
        expect(await screen.findByText(/until 2026-12-30 18:00/)).toBeTruthy()
    })

    it('shows Home Assistant as the source and no end', async () => {
        setBundle(true)
        setVacation({ source: 'ha', start: null, end: null, ha_entity_id: 'input_boolean.vacation', ha_state: 'on' })
        render(<Dashboard />)
        expect(await screen.findByText('Vacation Mode Active')).toBeTruthy()
        expect(screen.getByText(/set from Home Assistant/)).toBeTruthy()
    })

    it('does not show a scheduled window as active', async () => {
        setBundle(true)
        setVacation({ active: false, scheduled: true, source: null })
        render(<Dashboard />)
        await screen.findByText('Water Heater Boost Active')
        expect(screen.queryByText('Vacation Mode Active')).toBeNull()
    })

    it('hides both banners when has_water_heater is false', async () => {
        setBundle(false)
        render(<Dashboard />)
        // Wait until the bundle has been applied, then assert absence.
        await waitFor(() => expect(bundle.current).toBeTruthy())
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(screen.queryByText('Vacation Mode Active')).toBeNull()
        expect(screen.queryByText('Water Heater Boost Active')).toBeNull()
    })
})
