import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { GridDomain, ResourcesDomain } from './CommandDomains'
import { Api } from '../lib/api'
import { useSocket } from '../lib/hooks'
import { setCurrency } from '../lib/currency'
import * as timezone from '../lib/timezone'

vi.mock('../lib/api', () => ({
    Api: {
        energyRange: vi.fn(),
        energyCostSeries: vi.fn().mockResolvedValue({ period: 'today', bucket: 'hour', points: [] }),
        batteryBenchmark: vi.fn(),
        ev: {
            chargers: vi.fn(),
        },
        executor: {
            loadBalancerStatus: vi.fn(),
        },
    },
}))

vi.mock('./EVChargingCard', () => ({
    default: ({ charger, loadBalancing }: { charger: { name: string }; loadBalancing?: { state: string } | null }) => (
        <div>
            <div>{`charger-${charger.name}`}</div>
            <span data-testid="lb-state">{loadBalancing?.state ?? 'none'}</span>
        </div>
    ),
}))

const socketStatus = vi.hoisted(() => ({ value: 'connected' }))
vi.mock('../lib/hooks', () => ({
    useSocket: vi.fn(),
    useSocketStatus: () => socketStatus.value,
}))

const baseProps = {
    pvActual: 1,
    pvForecast: 2,
    loadActual: 1,
    loadAvg: 2,
    waterKwh: 0,
}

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

beforeEach(() => {
    setCurrency('SEK')
    vi.stubGlobal('localStorage', makeMemoryStorage())
    socketStatus.value = 'connected'
    vi.mocked(Api.ev.chargers).mockResolvedValue([])
    vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue({
        enabled: false,
        state: 'disabled',
        reason: '',
        main_fuse_a: null,
        phase_current_a: {},
        phase_headroom_a: {},
        ev: [],
        shed: [],
    } as never)
})

describe('ResourcesDomain EV-tab lockout (7.1)', () => {
    it('shows Metrics even when localStorage persisted "ev" and there is no EV charger', () => {
        localStorage.setItem('darkstar-resources-tab', 'ev')

        render(<ResourcesDomain {...baseProps} hasEvCharger={false} />)

        // Metrics content (House Load) is visible; the EV toggle/tab content is not.
        expect(screen.getByText('House Load')).toBeInTheDocument()
        expect(screen.queryByText(/Loading chargers/)).not.toBeInTheDocument()
    })

    it('respects the persisted "ev" tab when a charger is configured', async () => {
        localStorage.setItem('darkstar-resources-tab', 'ev')
        vi.mocked(Api.ev.chargers).mockResolvedValue([])

        render(<ResourcesDomain {...baseProps} hasEvCharger={true} />)

        expect(await screen.findByText(/No EV chargers enabled or configured/)).toBeInTheDocument()
    })

    it('refetches chargers once when the socket reconnects, and not on the initial connect', async () => {
        localStorage.setItem('darkstar-resources-tab', 'ev')
        vi.mocked(Api.ev.chargers).mockClear()

        const { rerender } = render(<ResourcesDomain {...baseProps} hasEvCharger={true} />)
        await screen.findByText(/No EV chargers enabled or configured/)
        expect(Api.ev.chargers).toHaveBeenCalledTimes(1)

        socketStatus.value = 'offline'
        rerender(<ResourcesDomain {...baseProps} hasEvCharger={true} />)
        expect(Api.ev.chargers).toHaveBeenCalledTimes(1)

        vi.mocked(Api.ev.chargers).mockResolvedValue([
            { id: 'tesla', name: 'Tesla', externally_controlled: false } as never,
        ])
        socketStatus.value = 'connected'
        rerender(<ResourcesDomain {...baseProps} hasEvCharger={true} />)
        await waitFor(() => expect(Api.ev.chargers).toHaveBeenCalledTimes(2))
        expect(await screen.findByText('charger-Tesla')).toBeInTheDocument()
    })
})

describe('ResourcesDomain EV tab live load-balancer status', () => {
    it('keeps the status across live_metrics deltas that do not carry it', async () => {
        localStorage.setItem('darkstar-resources-tab', 'ev')
        vi.mocked(Api.ev.chargers).mockResolvedValue([
            { id: 'tesla', name: 'Tesla', externally_controlled: false } as never,
        ])
        render(<ResourcesDomain {...baseProps} hasEvCharger={true} />)
        await screen.findByText('charger-Tesla')

        const calls = vi.mocked(useSocket).mock.calls.filter((c) => c[0] === 'live_metrics')
        const emit = (payload: unknown) => act(() => calls[calls.length - 1][1](payload))

        emit({ load_balancing: { enabled: true, state: 'throttling' } })
        expect(screen.getByTestId('lb-state')).toHaveTextContent('throttling')

        emit({ pv_kw: 1.2 })
        emit({ fuse_phases: null })
        expect(screen.getByTestId('lb-state')).toHaveTextContent('throttling')

        emit({ load_balancing: { enabled: true, state: 'idle' } })
        expect(screen.getByTestId('lb-state')).toHaveTextContent('idle')
    })
})

function rangeResponse(overrides: Record<string, unknown> = {}) {
    return {
        period: 'today',
        start_date: '2026-09-26',
        end_date: '2026-09-26',
        grid_import_kwh: 20,
        grid_export_kwh: 5,
        battery_charge_kwh: 0,
        battery_discharge_kwh: 0,
        water_heating_kwh: 0,
        pv_production_kwh: 10,
        load_consumption_kwh: 25,
        ev_charging_kwh: 12,
        ev_grid_kwh: 7.2,
        ev_solar_kwh: 4.8,
        ev_cost_sek: 18.4,
        ev_solar_share: 0.4,
        import_cost_sek: 40,
        export_revenue_sek: 3,
        grid_charge_cost_sek: 0,
        self_consumption_savings_sek: 0,
        net_cost_sek: 37,
        battery_wear_cost_sek: 0,
        net_cost_incl_wear_sek: 37,
        slot_count: 96,
        ...overrides,
    } as never
}

describe('GridDomain EV sub-row under Grid Import', () => {
    it('shows EV cost, kWh and solar share without changing the headline Net', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())

        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)

        expect(await screen.findByText('-18.4 SEK')).toBeInTheDocument()
        expect(screen.getByText('12.0 kWh')).toBeInTheDocument()
        expect(screen.getByText('40% solar')).toBeInTheDocument()
        expect(screen.getAllByText('-37.00').length).toBeGreaterThan(0)
        expect(screen.getByText('-40.0 SEK')).toBeInTheDocument()
    })

    const noEvEnergy = {
        ev_charging_kwh: 0,
        ev_grid_kwh: 0,
        ev_solar_kwh: 0,
        ev_cost_sek: 0,
        ev_solar_share: null,
    }

    it('shows 0 SEK and 0 kWh without a solar share when a charger is configured but idle', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse(noEvEnergy))

        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} hasEvCharger />)

        expect(await screen.findByText(/of which EV/)).toBeInTheDocument()
        expect(screen.getByText('0 SEK')).toBeInTheDocument()
        expect(screen.getByText('0 kWh')).toBeInTheDocument()
        expect(screen.queryByText(/% solar/)).not.toBeInTheDocument()
    })

    it('explains that the EV figure is grid import cost only', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())

        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} hasEvCharger />)

        const label = await screen.findByText('↳ of which EV')
        const row = label.parentElement as HTMLElement
        expect(row).toHaveAttribute(
            'title',
            expect.stringMatching(/Grid import cost of EV charging.*Part of Grid Import/),
        )
        expect(row.getAttribute('title')).not.toMatch(/export/i)
        expect(screen.queryByText(/incl\. above/)).not.toBeInTheDocument()
    })

    it('explains the solar share in a tooltip', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())

        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} hasEvCharger />)

        const solar = await screen.findByText('40% solar')
        expect(solar).toHaveAttribute('title', expect.stringMatching(/came from solar.*information only/))
    })

    it('hides the EV row when no charger is configured and there is no EV energy', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse(noEvEnergy))

        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)

        expect(await screen.findByText('Grid Import')).toBeInTheDocument()
        expect(screen.queryByText(/of which EV/)).not.toBeInTheDocument()
    })
})

describe('GridDomain fixed fees row', () => {
    it('shows Fixed fees between Grid Import and Export Rev with the range amount', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse({ fixed_fees_sek: 678.26 }))

        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)

        const fees = await screen.findByText('Fixed fees')
        const gridImport = screen.getByText('Grid Import')
        const exportRev = screen.getByText('Export Rev')
        expect(gridImport.compareDocumentPosition(fees) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        expect(fees.compareDocumentPosition(exportRev) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        expect(fees.parentElement).toHaveTextContent('-678.3 SEK')
    })

    it('shows amounts in the configured currency', async () => {
        setCurrency('EUR')
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())

        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)

        expect((await screen.findByText('Fixed fees')).parentElement).toHaveTextContent('-0.0 EUR')
        expect(screen.queryByText(/SEK/)).not.toBeInTheDocument()
    })

    it('shows amounts without a unit before the currency is known', async () => {
        setCurrency(null)
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())

        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)

        expect((await screen.findByText('Fixed fees')).parentElement?.textContent).toBe('Fixed fees-0.0')
    })

    it('shows zero fixed fees when the backend omits the field', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())

        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)

        expect((await screen.findByText('Fixed fees')).parentElement).toHaveTextContent('-0.0 SEK')
    })
})

describe('GridDomain average import price rows', () => {
    it('shows both weighted averages per kWh below Grid Import, not in Net', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(
            rangeResponse({ avg_import_spot_sek_kwh: 0.4321, avg_import_price_sek_kwh: 1.2345 }),
        )

        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)

        const spot = await screen.findByText('Avg spot price (imported)')
        const allIn = screen.getByText('Avg import price (all-in)')
        const gridImport = screen.getByText('Grid Import')
        const fees = screen.getByText('Fixed fees')
        expect(spot.parentElement).toHaveTextContent('0.43 SEK/kWh')
        expect(allIn.parentElement).toHaveTextContent('1.23 SEK/kWh')
        expect(gridImport.compareDocumentPosition(spot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        expect(spot.compareDocumentPosition(allIn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        expect(allIn.compareDocumentPosition(fees) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        expect(screen.getAllByText('-37.00').length).toBeGreaterThan(0)
    })

    it('explains both averages in tooltips', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())

        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)

        expect(await screen.findByText('Avg spot price (imported)')).toHaveAttribute(
            'title',
            'Raw Nordpool spot price, weighted by imported kWh. No fees, tax or VAT.',
        )
        expect(screen.getByText('Avg import price (all-in)')).toHaveAttribute(
            'title',
            'Includes grid fees, energy tax, VAT and markups, weighted by imported kWh. Fixed fees are not included.',
        )
    })

    it('shows the averages for the newly selected period', async () => {
        vi.mocked(Api.energyRange).mockImplementation(async (period) =>
            period === 'today'
                ? rangeResponse({ avg_import_spot_sek_kwh: 0.4321, avg_import_price_sek_kwh: 1.2345 })
                : rangeResponse({ avg_import_spot_sek_kwh: 0.9876, avg_import_price_sek_kwh: 2.3456 }),
        )

        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)

        const spot = await screen.findByText('Avg spot price (imported)')
        expect(spot.parentElement).toHaveTextContent('0.43 SEK/kWh')
        fireEvent.click(screen.getByRole('button', { name: '30d' }))
        await waitFor(() =>
            expect(screen.getByText('Avg spot price (imported)').parentElement).toHaveTextContent('0.99 SEK/kWh'),
        )
        expect(screen.getByText('Avg import price (all-in)').parentElement).toHaveTextContent('2.35 SEK/kWh')
    })

    it.each([
        ['null', { avg_import_spot_sek_kwh: null, avg_import_price_sek_kwh: null }],
        ['absent', {}],
    ])('shows a dash when the averages are %s', async (_name, overrides) => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse(overrides))

        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)

        for (const label of ['Avg spot price (imported)', 'Avg import price (all-in)']) {
            const row = (await screen.findByText(label)).parentElement
            expect(row?.textContent).toBe(`${label}—`)
            expect(row?.lastElementChild).toHaveClass('text-muted')
        }
        expect(screen.queryByText(/NaN|null/)).not.toBeInTheDocument()
    })
})

const gridOnlyAxis = {
    timezone: 'Europe/Stockholm',
    start: '2026-10-05T00:00:00+02:00',
    end: '2026-10-06T00:00:00+02:00',
}

function gridOnlyComparison(overrides: Record<string, unknown> = {}) {
    return {
        status: 'available',
        reason: 'complete_coverage',
        method_version: 'grid-only-bill-v1',
        coverage: {
            covered_slots: 96,
            total_slots: 96,
            excluded_slots: 0,
            water_unmeasured_slots: 0,
            water_unmeasured_hours: 0,
        },
        time_axis: gridOnlyAxis,
        through: '2026-10-05T12:30:00+02:00',
        grid_only_cost_sek: 40,
        grid_only_wear_cost_sek: 0,
        ds_electricity_cost_sek: 28,
        ds_wear_cost_sek: 2,
        ds_cost_sek: 30,
        saving_sek: 10,
        points: [
            {
                start: '2026-10-05T12:00:00+02:00',
                end: '2026-10-05T13:00:00+02:00',
                import_cost_sek: 30,
                export_revenue_sek: 2,
                ds_electricity_cost_sek: 28,
                ds_wear_cost_sek: 2,
                grid_only_wear_cost_sek: 0,
                ds_cost_sek: 30,
                grid_only_cost_sek: 40,
                cumulative_ds_cost_sek: 30,
                cumulative_grid_only_cost_sek: 40,
            },
        ],
        segments: [
            {
                start: '2026-10-05T12:00:00+02:00',
                end: '2026-10-05T12:15:00+02:00',
                points: [
                    { at: '2026-10-05T12:00:00+02:00', cumulative_ds_cost_sek: 29, cumulative_grid_only_cost_sek: 39 },
                    { at: '2026-10-05T12:15:00+02:00', cumulative_ds_cost_sek: 30, cumulative_grid_only_cost_sek: 40 },
                ],
            },
        ],
        ...overrides,
    }
}

function seriesWith(comparison: unknown) {
    return {
        period: 'today',
        bucket: 'hour',
        points: [
            {
                start: '2026-10-05T12:00:00+02:00',
                import_cost_sek: 30,
                export_revenue_sek: 2,
                net_cost_sek: 28,
                cumulative_net_cost_sek: 28,
            },
        ],
        grid_only_comparison: comparison,
    } as never
}

describe('GridDomain grid-only comparison', () => {
    const openPanel = () => fireEvent.click(screen.getByRole('button', { name: 'Grid-only bill details' }))

    it('shows the signed savings including configured wear, with neutral zero styling', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        vi.mocked(Api.energyCostSeries).mockResolvedValue(seriesWith(gridOnlyComparison()))
        const { rerender } = render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)

        expect(await screen.findByText('DS vs grid-only')).toBeInTheDocument()
        expect(screen.getByText('+10.00 SEK')).toHaveClass('text-good')
        expect(screen.queryByText(/Estimate|Verified|Darkstar saved you/)).not.toBeInTheDocument()
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

        vi.mocked(Api.energyCostSeries).mockResolvedValue(
            seriesWith(
                gridOnlyComparison({
                    saving_sek: 0,
                    grid_only_cost_sek: 40,
                    ds_cost_sek: 40,
                    ds_electricity_cost_sek: 38,
                    ds_wear_cost_sek: 2,
                }),
            ),
        )
        rerender(<GridDomain key="zero" netCost={null} importKwh={null} exportKwh={null} />)
        expect(await screen.findByText('0.00 SEK')).toHaveClass('text-muted')
    })

    it('shows a negative signed amount and exact whole-installation wear explanation', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        vi.mocked(Api.energyCostSeries).mockResolvedValue(
            seriesWith(
                gridOnlyComparison({
                    saving_sek: -2.1,
                    grid_only_cost_sek: 30,
                    ds_cost_sek: 32.1,
                    ds_electricity_cost_sek: 30.1,
                }),
            ),
        )
        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)
        expect(await screen.findByText('−2.10 SEK')).toHaveClass('text-bad')
        openPanel()
        const panel = screen.getByRole('dialog')
        expect(panel).toHaveTextContent(
            "Same recorded consumption bought entirely from the grid at each slot's price, compared with actual import costs minus export income, including estimated battery wear.",
        )
        expect(panel).toHaveTextContent('Whole-installation comparison, including solar and exports.')
        expect(panel).toHaveTextContent('Grid-only electricity 30.00 SEK')
        expect(panel).toHaveTextContent('Grid-only battery wear 0.00 SEK')
        expect(panel).toHaveTextContent('DS electricity 30.10 SEK')
        expect(panel).toHaveTextContent('DS battery wear 2.00 SEK')
        expect(panel).toHaveTextContent('DS incl. battery wear 32.10 SEK')
        expect(panel).toHaveTextContent('Completed through 2026-10-05 12:30')
    })

    it('labels the completed-through time in the browser timezone, not the plan timezone', async () => {
        const zone = vi.spyOn(timezone, 'displayTimeZone').mockReturnValue('Pacific/Auckland')
        try {
            vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
            vi.mocked(Api.energyCostSeries).mockResolvedValue(seriesWith(gridOnlyComparison()))
            render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)
            expect(await screen.findByText('DS vs grid-only')).toBeInTheDocument()
            openPanel()
            // 12:30+02:00 Stockholm on 2026-10-05 is 23:30 the same day in Auckland (NZDT, UTC+13)
            expect(screen.getByRole('dialog')).toHaveTextContent('Completed through 2026-10-05 23:30')
        } finally {
            zone.mockRestore()
        }
    })

    it('closes the details panel on outside pointer and Escape', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        vi.mocked(Api.energyCostSeries).mockResolvedValue(seriesWith(gridOnlyComparison()))
        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)
        await screen.findByText('+10.00 SEK')
        const button = screen.getByRole('button', { name: 'Grid-only bill details' })
        fireEvent.click(button)
        expect(screen.getByRole('dialog')).toBeInTheDocument()
        fireEvent.pointerDown(document.body)
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        fireEvent.click(button)
        expect(screen.getByRole('dialog')).toBeInTheDocument()
        fireEvent.keyDown(document, { key: 'Escape' })
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('shows the floored partial coverage share', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        vi.mocked(Api.energyCostSeries).mockResolvedValue(
            seriesWith(
                gridOnlyComparison({
                    status: 'partial',
                    reason: 'partial_coverage',
                    coverage: {
                        covered_slots: 90,
                        total_slots: 96,
                        excluded_slots: 6,
                        water_unmeasured_slots: 0,
                        water_unmeasured_hours: 0,
                    },
                }),
            ),
        )
        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)
        expect(await screen.findByText('· 93% of the period')).toHaveClass('text-muted')
        openPanel()
        expect(screen.getByRole('dialog')).toHaveTextContent('90 of 96 slots (6 excluded)')
    })

    const waterCoverage = (slots: number, excluded = 0) => ({
        covered_slots: 96 - excluded,
        total_slots: 96,
        excluded_slots: excluded,
        water_unmeasured_slots: slots,
        water_unmeasured_hours: slots * 0.25,
    })

    const partialSpan = (component: string, slots: number, start: string, end: string) => ({
        start,
        end,
        slots,
        reason: 'unmeasured_component',
        component,
    })

    it.each(['today', '30d'])('shows the unmeasured-device note for the %s payload', async (period) => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        vi.mocked(Api.energyCostSeries).mockResolvedValue(
            seriesWith(
                gridOnlyComparison({
                    coverage: waterCoverage(8),
                    partial_spans: [partialSpan('water', 8, '2026-10-05T08:00:00+02:00', '2026-10-05T10:00:00+02:00')],
                }),
            ),
        )
        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)
        if (period === '30d') fireEvent.click(screen.getByRole('button', { name: '30d' }))
        await screen.findByText('+10.00 SEK')
        openPanel()
        expect(screen.getByTestId('partial-notes')).toHaveTextContent(
            'Water heater not measured for 2 h (Oct 5 08:00-Oct 5 10:00)',
        )
    })

    it('names the EV gap for 26 h 15 min and hides the notes without partial spans', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        vi.mocked(Api.energyCostSeries).mockResolvedValue(seriesWith(gridOnlyComparison()))
        const { unmount } = render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)
        await screen.findByText('+10.00 SEK')
        openPanel()
        expect(screen.queryByTestId('partial-notes')).toBeNull()
        unmount()

        vi.mocked(Api.energyCostSeries).mockResolvedValue(
            seriesWith(
                gridOnlyComparison({
                    status: 'partial',
                    coverage: waterCoverage(0, 6),
                    partial_spans: [partialSpan('ev', 105, '2026-10-05T10:00:00+02:00', '2026-10-06T12:15:00+02:00')],
                }),
            ),
        )
        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)
        await screen.findByText('· 93% of the period')
        openPanel()
        expect(screen.getByRole('dialog')).toHaveTextContent('90 of 96 slots (6 excluded)')
        expect(screen.getByTestId('partial-notes')).toHaveTextContent(
            'EV not measured for 26 h 15 min (Oct 5 10:00-Oct 6 12:15)',
        )
    })

    describe('excluded reason notes', () => {
        const spanOf = (reason: string, slots: number, component: string | null = null) => ({
            start: '2026-10-05T08:00:00+02:00',
            end: '2026-10-05T09:00:00+02:00',
            slots,
            reason,
            component,
        })
        const partial = (spans?: ReturnType<typeof spanOf>[]) => {
            const excluded = spans ? spans.reduce((sum, span) => sum + span.slots, 0) : 8
            return gridOnlyComparison({
                status: 'partial',
                reason: 'partial_coverage',
                coverage: { ...waterCoverage(0, excluded) },
                ...(spans ? { excluded_spans: spans } : {}),
            })
        }
        const open = async (comparison: ReturnType<typeof partial>) => {
            vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
            vi.mocked(Api.energyCostSeries).mockResolvedValue(seriesWith(comparison))
            render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)
            await screen.findByText(/of the period/)
            openPanel()
        }

        it('explains a single reason in words under the coverage line', async () => {
            await open(partial([spanOf('unknown_component', 8, 'ev')]))
            const notes = screen.getByTestId('excluded-reason-notes')
            expect(notes).toHaveTextContent('2 h not compared: EV charger not measured')
            expect(notes).toHaveClass('text-warn')
            expect(notes).not.toHaveTextContent('unknown_component')
            const dialog = screen.getByRole('dialog')
            expect(dialog.textContent?.indexOf('(8 excluded)')).toBeLessThan(
                dialog.textContent?.indexOf('2 h not compared') ?? -1,
            )
        })

        it('names the two largest of several reasons and counts the rest', async () => {
            await open(
                partial([
                    spanOf('missing_slot', 2),
                    spanOf('unknown_component', 8, 'ev'),
                    spanOf('missing_price', 4),
                    spanOf('user_excluded', 1),
                ]),
            )
            const notes = screen.getByTestId('excluded-reason-notes')
            expect(notes).toHaveTextContent('2 h not compared: EV charger not measured')
            expect(notes).toHaveTextContent('1 h not compared: price missing')
            expect(notes).toHaveTextContent('and 2 more reasons')
            expect(notes).not.toHaveTextContent('not recorded')
        })

        it('shows no reason note when nothing is excluded', async () => {
            vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
            vi.mocked(Api.energyCostSeries).mockResolvedValue(seriesWith(gridOnlyComparison({ excluded_spans: [] })))
            render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)
            await screen.findByText('+10.00 SEK')
            openPanel()
            expect(screen.queryByTestId('excluded-reason-notes')).toBeNull()
        })

        it('keeps the existing coverage text and shows no note for an older backend', async () => {
            await open(partial())
            expect(screen.getByRole('dialog')).toHaveTextContent('(8 excluded)')
            expect(screen.queryByTestId('excluded-reason-notes')).toBeNull()
        })

        it('wraps the notes in block lines so a narrow card never overflows', async () => {
            await open(partial([spanOf('unknown_component', 8, 'ev'), spanOf('missing_price', 4)]))
            const notes = screen.getByTestId('excluded-reason-notes')
            expect([...notes.children].map((child) => child.tagName)).toEqual(['DIV', 'DIV'])
            expect(screen.getByRole('dialog')).toHaveClass('max-w-full')
        })
    })

    it('shows a plain unavailable reason without an amount or details panel', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        vi.mocked(Api.energyCostSeries).mockResolvedValue(
            seriesWith({
                status: 'unavailable',
                reason: 'no_usable_observations',
                method_version: 'grid-only-bill-v1',
                coverage: {
                    covered_slots: 0,
                    total_slots: 96,
                    excluded_slots: 96,
                    water_unmeasured_slots: 0,
                    water_unmeasured_hours: 0,
                },
                time_axis: gridOnlyAxis,
            }),
        )
        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)
        expect(await screen.findByText('No usable recorded inputs are available for this period.')).toBeInTheDocument()
        expect(screen.queryByText(/DS vs grid-only/)).not.toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Grid-only bill details' })).not.toBeInTheDocument()
    })

    it('keeps Battery Charge informational and removes the Self-Use Saved row and tooltip', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse({ grid_charge_cost_sek: 4 }))
        vi.mocked(Api.energyCostSeries).mockResolvedValue(seriesWith(gridOnlyComparison()))
        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)
        const batteryCharge = await screen.findByText('Battery Charge')
        expect(batteryCharge).toHaveAttribute(
            'title',
            'Informational only. Battery charging costs are already included in Grid Import above and are not deducted again.',
        )
        expect(screen.queryByText('Self-Use Saved')).not.toBeInTheDocument()
        expect(screen.queryByText(/House use covered by solar\/battery/)).not.toBeInTheDocument()
        expect(screen.getByText('-4.0 SEK')).toBeInTheDocument()
    })

    it('keeps actual electricity and its separate wear-inclusive figure visible', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(
            rangeResponse({ battery_wear_cost_sek: 2, net_cost_incl_wear_sek: 39 }),
        )
        vi.mocked(Api.energyCostSeries).mockResolvedValue(seriesWith(gridOnlyComparison()))
        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)
        await screen.findByText('DS vs grid-only')
        expect(screen.getAllByText('-37.00').length).toBeGreaterThan(0)
        expect(screen.getAllByText('-39.00').length).toBeGreaterThan(0)
    })

    it('shows chart request failures distinctly while retaining the actual totals', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(
            rangeResponse({ net_cost_sek: 37.13, net_cost_incl_wear_sek: 38.23 }),
        )
        vi.mocked(Api.energyCostSeries).mockRejectedValue(new Error('Invalid cost-series response'))
        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)

        expect(await screen.findByText('Actual electricity cost · Today')).toBeInTheDocument()
        expect(screen.getAllByText('-37.13').length).toBeGreaterThan(0)
        expect(screen.getAllByText('-38.23').length).toBeGreaterThan(0)
        expect(screen.getByTestId('cost-chart-error')).toHaveTextContent('Unable to load chart data for this period')
        expect(screen.queryByText('No recorded slots yet for this period')).not.toBeInTheDocument()
    })
})

describe('GridDomain hindsight row', () => {
    const benchDay = (
        date: string,
        status: string,
        missed: number | null,
        reason: string | null = null,
        warnings: string[] = [],
        relaxedLimits: string[] = [],
    ) => ({
        date,
        status,
        reason,
        warnings,
        relaxed_limits: relaxedLimits,
        missed_sek: missed,
        capacity_kwh: 34.2,
        implied_capacity_kwh: reason === 'capacity_mismatch' || warnings.length > 0 ? 19 : 31,
        unverified_slots: warnings.includes('unverified_slots') ? 3 : 0,
        day_slots: 96,
    })
    const benchmark = (days: ReturnType<typeof benchDay>[], totals: Record<string, unknown>) =>
        ({ start_date: '2026-10-05', end_date: '2026-10-07', days, totals }) as never
    const show30d = async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        vi.mocked(Api.energyCostSeries).mockResolvedValue({
            ...(seriesWith(gridOnlyComparison()) as object),
            start_date: '2026-10-05',
            end_date: '2026-10-07',
        } as never)
        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)
        fireEvent.click(screen.getByRole('button', { name: '30d' }))
    }

    it('shows missed value, score, scored days and excluded reasons', async () => {
        vi.mocked(Api.batteryBenchmark).mockResolvedValue(
            benchmark(
                [
                    benchDay('2026-10-05', 'scored', 2),
                    benchDay('2026-10-06', 'excluded', null, 'capacity_mismatch'),
                    benchDay('2026-10-07', 'scored', 3.4),
                ],
                { missed_sek: 5.4, score: 0.81, days_scored: 2, days_total: 3 },
            ),
        )
        await show30d()
        expect(await screen.findByText('DS vs hindsight')).toBeInTheDocument()
        expect(Api.batteryBenchmark).toHaveBeenCalledWith('2026-10-05', '2026-10-07')
        expect(screen.getByText('−5.40 SEK')).toHaveClass('text-bad')
        expect(screen.getByText('· 81%')).toBeInTheDocument()
        expect(screen.getByText('· 2/3 days')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Hindsight benchmark details' }))
        const panel = screen.getByRole('dialog', { name: 'DS versus hindsight details' })
        expect(panel).toHaveTextContent('2026-10-06 battery capacity does not match recorded flows')
        expect(panel).toHaveTextContent('recorded 19.0 kWh, configured 34.2 kWh')
    })

    it('counts a scored day with a capacity warning and lists the warning separately', async () => {
        vi.mocked(Api.batteryBenchmark).mockResolvedValue(
            benchmark(
                [benchDay('2026-10-05', 'scored', 2), benchDay('2026-10-06', 'scored', 1, null, ['capacity_mismatch'])],
                {
                    missed_sek: 3,
                    score: 0.8,
                    days_scored: 2,
                    days_total: 2,
                    by_warning: { capacity_mismatch: 1 },
                },
            ),
        )
        await show30d()
        expect(await screen.findByText('· 2/2 days')).toBeInTheDocument()
        expect(screen.getByText('−3.00 SEK')).toBeInTheDocument()
        expect(screen.getByLabelText('Hindsight warnings')).toHaveClass('text-warn')
        fireEvent.click(screen.getByRole('button', { name: 'Hindsight benchmark details' }))
        const panel = screen.getByRole('dialog', { name: 'DS versus hindsight details' })
        expect(panel).toHaveTextContent('Warnings')
        expect(panel).toHaveTextContent(
            '2026-10-06 battery capacity may not match recorded flows (recorded 19.0 kWh, configured 34.2 kWh)',
        )
        expect(panel).not.toHaveTextContent('Days not scored')
    })

    it('lists the relaxed limits for a scored day and a specific failure reason', async () => {
        vi.mocked(Api.batteryBenchmark).mockResolvedValue(
            benchmark(
                [
                    benchDay('2026-10-05', 'scored', 2, null, ['limits_relaxed'], ['grid_import', 'inverter_ac']),
                    benchDay('2026-10-06', 'failed', null, 'infeasible_with_recorded_limits'),
                ],
                {
                    missed_sek: 2,
                    score: 0.8,
                    days_scored: 1,
                    days_total: 2,
                    by_warning: { limits_relaxed: 1 },
                },
            ),
        )
        await show30d()
        expect(await screen.findByText('· 1/2 days')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Hindsight benchmark details' }))
        const panel = screen.getByRole('dialog', { name: 'DS versus hindsight details' })
        expect(panel).toHaveTextContent('2026-10-05 hindsight limits raised to recorded grid import, inverter AC')
        expect(panel).toHaveTextContent('2026-10-06 hindsight plan not possible even with recorded limits')
    })

    it('lists unverified-slot and clamped-stock warnings for scored days', async () => {
        vi.mocked(Api.batteryBenchmark).mockResolvedValue(
            benchmark(
                [
                    benchDay('2026-10-05', 'scored', 2, null, ['unverified_slots']),
                    benchDay('2026-10-06', 'scored', 1, null, ['stock_clamped']),
                ],
                {
                    missed_sek: 3,
                    score: 0.8,
                    days_scored: 2,
                    days_total: 2,
                    by_warning: { unverified_slots: 1, stock_clamped: 1 },
                    stored_change_kwh: 0,
                },
            ),
        )
        await show30d()
        expect(await screen.findByText('· 2/2 days')).toBeInTheDocument()
        expect(screen.getByLabelText('Hindsight warnings')).toHaveClass('text-warn')
        fireEvent.click(screen.getByRole('button', { name: 'Hindsight benchmark details' }))
        const panel = screen.getByRole('dialog', { name: 'DS versus hindsight details' })
        expect(panel).toHaveTextContent('2026-10-05 3 of 96 slots not verified')
        expect(panel).toHaveTextContent('2026-10-06 stored energy outside battery capacity, clamped')
        expect(panel).not.toHaveTextContent('Days not scored')
    })

    it('explains a missing score when the battery ended fuller', async () => {
        vi.mocked(Api.batteryBenchmark).mockResolvedValue(
            benchmark([benchDay('2026-10-05', 'scored', 1.5)], {
                missed_sek: 1.5,
                score: null,
                days_scored: 1,
                days_total: 1,
                by_warning: {},
                stored_change_kwh: 4.8,
            }),
        )
        await show30d()
        expect(await screen.findByText('−1.50 SEK')).toBeInTheDocument()
        expect(screen.queryByText(/%$/)).not.toBeInTheDocument()
        const note = screen.getByRole('note')
        expect(note).toHaveTextContent('Battery ended 4.8 kWh fuller than it started; that value shows up the next day')
        expect(note).toHaveClass('text-muted')
    })

    it('shows no fuller note when the score is available', async () => {
        vi.mocked(Api.batteryBenchmark).mockResolvedValue(
            benchmark([benchDay('2026-10-05', 'scored', 1.5)], {
                missed_sek: 1.5,
                score: 0.5,
                days_scored: 1,
                days_total: 1,
                by_warning: {},
                stored_change_kwh: 4.8,
            }),
        )
        await show30d()
        expect(await screen.findByText('· 50%')).toBeInTheDocument()
        expect(screen.queryByRole('note')).not.toBeInTheDocument()
    })

    it('shows a negative score as-is next to the missed amount', async () => {
        vi.mocked(Api.batteryBenchmark).mockResolvedValue(
            benchmark([benchDay('2026-10-05', 'scored', 5)], {
                missed_sek: 5,
                score: -0.25,
                days_scored: 1,
                days_total: 1,
            }),
        )
        await show30d()
        expect(await screen.findByText('−5.00 SEK')).toBeInTheDocument()
        expect(screen.getByText('· -25%')).toBeInTheDocument()
    })

    it('shows the reason instead of an amount when nothing is scored', async () => {
        vi.mocked(Api.batteryBenchmark).mockResolvedValue(
            benchmark([benchDay('2026-10-05', 'excluded', null, 'not_clean_recording')], {
                missed_sek: 0,
                score: null,
                days_scored: 0,
                days_total: 1,
            }),
        )
        await show30d()
        expect(await screen.findByText('Not scored: not recorded from power history')).toBeInTheDocument()
        expect(screen.queryByText('0.00 SEK')).not.toBeInTheDocument()
    })

    it('is hidden and not fetched for Today', async () => {
        vi.mocked(Api.batteryBenchmark).mockClear()
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        vi.mocked(Api.energyCostSeries).mockResolvedValue(seriesWith(gridOnlyComparison()))
        render(<GridDomain netCost={null} importKwh={null} exportKwh={null} />)
        await screen.findByText('DS vs grid-only')
        expect(screen.queryByText('DS vs hindsight')).not.toBeInTheDocument()
        expect(Api.batteryBenchmark).not.toHaveBeenCalled()
    })
})
