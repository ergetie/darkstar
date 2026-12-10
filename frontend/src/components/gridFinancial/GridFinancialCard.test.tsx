import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import GridFinancialCard from './GridFinancialCard'
import { Api } from '../../lib/api'
import { setCurrency } from '../../lib/currency'
import { getDefaultDatesForPeriod } from '../../lib/gridFinancial'
import * as timezone from '../../lib/timezone'

vi.mock('../../lib/api', () => ({
    Api: {
        energyRange: vi.fn(),
        energyCostSeries: vi.fn(),
        batteryBenchmark: vi.fn(),
    },
}))

beforeEach(() => {
    setCurrency('SEK')
    vi.mocked(Api.energyCostSeries).mockResolvedValue({ period: 'today', bucket: 'hour', points: [] })
})

afterEach(() => setCurrency(null))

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

const renderCard = (props: Partial<React.ComponentProps<typeof GridFinancialCard>> = {}) =>
    render(<GridFinancialCard netCost={null} importKwh={null} exportKwh={null} {...props} />)

const timeframeButton = () => screen.getByRole('button', { name: /^Timeframe/ })
const selectPeriod = (name: string) => {
    fireEvent.click(timeframeButton())
    fireEvent.click(screen.getByRole('button', { name }))
}
const openDetails = () => fireEvent.click(screen.getByRole('button', { name: /DETAILS/ }))
const drawer = () => screen.getByRole('dialog', { name: 'Financial breakdown' })

describe('GridFinancialCard timeframe menu', () => {
    it('lists the five timeframes, marks the active one and closes on selection', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        renderCard()
        expect(timeframeButton()).toHaveTextContent('TODAY')
        expect(timeframeButton()).toHaveAttribute('aria-expanded', 'false')
        fireEvent.click(timeframeButton())
        expect(timeframeButton()).toHaveAttribute('aria-expanded', 'true')
        for (const name of ['Today', 'Yesterday', 'Last 7 Days', 'Last 30 Days', 'Custom Range']) {
            expect(screen.getByRole('button', { name })).toBeInTheDocument()
        }
        expect(screen.getByRole('button', { name: 'Today' })).toHaveAttribute('aria-current', 'true')
        fireEvent.click(screen.getByRole('button', { name: 'Last 30 Days' }))
        await waitFor(() => expect(Api.energyRange).toHaveBeenLastCalledWith('month', '', ''))
        expect(timeframeButton()).toHaveTextContent('30D')
        expect(timeframeButton()).toHaveAttribute('aria-expanded', 'false')
        expect(screen.queryByRole('button', { name: 'Custom Range' })).not.toBeInTheDocument()
    })

    it.each([
        ['Yesterday', 'yesterday', 'YESTERDAY'],
        ['Last 7 Days', 'week', '7D'],
    ])('maps %s to the %s period', async (name, period, label) => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        renderCard()
        selectPeriod(name)
        await waitFor(() => expect(Api.energyRange).toHaveBeenLastCalledWith(period, '', ''))
        expect(timeframeButton()).toHaveTextContent(label)
    })

    it('does not refetch or stay loading when the active timeframe is chosen again', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        renderCard()
        await screen.findByText('-37.00')
        vi.mocked(Api.energyRange).mockClear()
        selectPeriod('Today')
        expect(Api.energyRange).not.toHaveBeenCalled()
        expect(screen.getByText('-37.00').className).not.toContain('opacity-50')
    })

    it('closes on outside pointer and on Escape', () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        renderCard()
        fireEvent.click(timeframeButton())
        fireEvent.pointerDown(document.body)
        expect(screen.queryByRole('button', { name: 'Yesterday' })).not.toBeInTheDocument()
        fireEvent.click(timeframeButton())
        fireEvent.keyDown(document, { key: 'Escape' })
        expect(screen.queryByRole('button', { name: 'Yesterday' })).not.toBeInTheDocument()
        expect(timeframeButton()).toHaveFocus()
    })

    it('is not clipped: only the drawer wrapper hides overflow, never the card or the header', () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        renderCard()
        fireEvent.click(timeframeButton())
        for (
            let node = screen.getByRole('button', { name: 'Yesterday' }).parentElement;
            node;
            node = node.parentElement
        ) {
            if (node === document.body) break
            expect(node.className).not.toContain('overflow-hidden')
        }
    })

    describe('custom range', () => {
        const openCustom = () => {
            fireEvent.click(timeframeButton())
            fireEvent.click(screen.getByRole('button', { name: 'Custom Range' }))
        }

        it('prefills from the current period and fetches nothing until Apply', async () => {
            vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
            renderCard()
            await screen.findByText('-37.00')
            vi.mocked(Api.energyRange).mockClear()
            vi.mocked(Api.energyCostSeries).mockClear()
            openCustom()
            const defaults = getDefaultDatesForPeriod('today')
            expect(screen.getByLabelText('Start Date')).toHaveValue(defaults.start)
            expect(screen.getByLabelText('End Date')).toHaveValue(defaults.end)
            fireEvent.change(screen.getByLabelText('Start Date'), { target: { value: '2026-12-01' } })
            fireEvent.change(screen.getByLabelText('End Date'), { target: { value: '2026-12-07' } })
            expect(Api.energyRange).not.toHaveBeenCalled()
            expect(Api.energyCostSeries).not.toHaveBeenCalled()
            expect(timeframeButton()).toHaveTextContent('TODAY')
        })

        it('applies the range, fetches once and labels the button', async () => {
            vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
            renderCard()
            await screen.findByText('-37.00')
            vi.mocked(Api.energyRange).mockClear()
            openCustom()
            fireEvent.change(screen.getByLabelText('Start Date'), { target: { value: '2026-12-01' } })
            fireEvent.change(screen.getByLabelText('End Date'), { target: { value: '2026-12-07' } })
            fireEvent.click(screen.getByRole('button', { name: 'Apply Range' }))
            await waitFor(() => expect(Api.energyRange).toHaveBeenCalledTimes(1))
            expect(Api.energyRange).toHaveBeenCalledWith('custom', '2026-12-01', '2026-12-07')
            expect(Api.energyCostSeries).toHaveBeenLastCalledWith('custom', '2026-12-01', '2026-12-07')
            expect(timeframeButton()).toHaveTextContent('DEC 01–07')
            expect(screen.queryByLabelText('Start Date')).not.toBeInTheDocument()
        })

        it('shows the error and applies nothing for an end before the start', async () => {
            vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
            renderCard()
            await screen.findByText('-37.00')
            vi.mocked(Api.energyRange).mockClear()
            openCustom()
            fireEvent.change(screen.getByLabelText('Start Date'), { target: { value: '2026-12-07' } })
            fireEvent.change(screen.getByLabelText('End Date'), { target: { value: '2026-12-01' } })
            fireEvent.click(screen.getByRole('button', { name: 'Apply Range' }))
            expect(screen.getByRole('alert')).toHaveTextContent('End date must be on or after start date')
            expect(Api.energyRange).not.toHaveBeenCalled()
            expect(timeframeButton()).toHaveTextContent('TODAY')
        })

        it('prefills with the applied range when reopened', async () => {
            vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
            renderCard()
            openCustom()
            fireEvent.change(screen.getByLabelText('Start Date'), { target: { value: '2026-11-28' } })
            fireEvent.change(screen.getByLabelText('End Date'), { target: { value: '2026-12-04' } })
            fireEvent.click(screen.getByRole('button', { name: 'Apply Range' }))
            await waitFor(() => expect(timeframeButton()).toHaveTextContent('NOV 28–DEC 04'))
            openCustom()
            expect(screen.getByLabelText('Start Date')).toHaveValue('2026-11-28')
            expect(screen.getByLabelText('End Date')).toHaveValue('2026-12-04')
        })
    })
})

describe('GridFinancialCard layout', () => {
    it('shows the chart and the ledger together, without a view toggle', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        vi.mocked(Api.energyCostSeries).mockResolvedValue(seriesWith(gridOnlyComparison()))
        renderCard()
        expect(await screen.findByTestId('cost-chart-header')).toBeInTheDocument()
        expect(screen.getByTestId('gf-ledger')).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'chart' })).not.toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'ledger' })).not.toBeInTheDocument()
    })
})

describe('GridFinancialCard ledger', () => {
    it('lists Grid Import, Fixed fees, Export Rev, Battery Charge and Battery Wear with signs and tones', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(
            rangeResponse({ fixed_fees_sek: 678.26, grid_charge_cost_sek: 4, battery_wear_cost_sek: 2 }),
        )
        renderCard()
        await screen.findByText('-37.00')
        const ledger = screen.getByTestId('gf-ledger')
        const labels = within(ledger)
            .getAllByText(/Grid Import|Fixed fees|Export Rev|Battery Charge|Battery Wear/)
            .map((node) => node.textContent)
        expect(labels).toEqual(['Grid Import', 'Fixed fees', 'Export Rev', 'Battery Charge', 'Battery Wear'])
        expect(within(ledger).getByText('-40.0 SEK')).toHaveClass('text-bad')
        expect(within(ledger).getByText('-678.3 SEK')).toHaveClass('text-bad')
        expect(within(ledger).getByText('+3.0 SEK')).toHaveClass('text-good')
        expect(within(ledger).getByText('-2.0 SEK')).toHaveClass('text-bad')
    })

    it('keeps Battery Charge informational with its tooltip and an "incl. in import" mark', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse({ grid_charge_cost_sek: 4 }))
        renderCard()
        await screen.findByText('-37.00')
        expect(screen.getByText('Battery Charge')).toHaveAttribute(
            'title',
            'Informational only. Battery charging costs are already included in Grid Import above and are not deducted again.',
        )
        expect(screen.getByText('incl. in import')).toBeInTheDocument()
        expect(screen.getByText('-4.0 SEK')).toHaveClass('text-muted')
        expect(screen.queryByText('Self-Use Saved')).not.toBeInTheDocument()
    })

    it('explains Fixed fees in a tooltip and shows zero when the backend omits the field', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        renderCard()
        await screen.findByText('-37.00')
        const label = screen.getByText('Fixed fees')
        expect(label).toHaveAttribute('title', expect.stringMatching(/prorated per day\. Included in Net/))
        expect(label.parentElement?.parentElement).toHaveTextContent('-0.0 SEK')
    })

    it('shows amounts in the configured currency', async () => {
        setCurrency('EUR')
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        renderCard()
        await screen.findByText('-37.00')
        expect(screen.getByText('Fixed fees').parentElement?.parentElement).toHaveTextContent('-0.0 EUR')
        expect(screen.queryByText(/SEK/)).not.toBeInTheDocument()
    })

    it('shows amounts without a unit before the currency is known', async () => {
        setCurrency(null)
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        renderCard()
        await waitFor(() => expect(screen.getByTestId('kpi-net-cost')).toHaveTextContent('-37.00'))
        expect(screen.getByText('Fixed fees').parentElement?.parentElement?.textContent).toBe('Fixed fees-0.0')
    })
})

describe('GridFinancialCard KPI strip', () => {
    it('shows net cost with paying "-" in bad, earning "+" in good and the wear-inclusive figure', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(
            rangeResponse({ net_cost_sek: 37.13, net_cost_incl_wear_sek: 39.5, battery_wear_cost_sek: 2.37 }),
        )
        renderCard()
        expect(await screen.findByText('-37.13')).toHaveClass('text-bad')
        expect(screen.getByTestId('kpi-incl-wear')).toHaveTextContent('-39.50 incl. wear')
    })

    it('shows earning as a good "+" amount', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse({ net_cost_sek: -5.5, net_cost_incl_wear_sek: -4 }))
        renderCard()
        expect(await screen.findByText('+5.50')).toHaveClass('text-good')
        expect(screen.getByTestId('kpi-incl-wear')).toHaveTextContent('+4.00 incl. wear')
    })

    it('falls back to the props only for today', async () => {
        vi.mocked(Api.energyRange).mockRejectedValue(new Error('offline'))
        renderCard({ netCost: 12.5, importKwh: 3, exportKwh: 1 })
        expect(await screen.findByText('Error: offline')).toBeInTheDocument()
        expect(screen.getByTestId('kpi-net-cost')).toHaveTextContent('-12.50')
        expect(screen.getByTestId('kpi-import')).toHaveTextContent('3.0')
        selectPeriod('Last 7 Days')
        expect(await screen.findByText('Error: offline')).toBeInTheDocument()
        expect(screen.getByTestId('kpi-net-cost')).toHaveTextContent('—')
        expect(screen.getByTestId('kpi-import')).toHaveTextContent('—')
    })

    it("never shows another period's figures as the new one while loading", async () => {
        vi.mocked(Api.energyRange).mockResolvedValueOnce(rangeResponse({ net_cost_sek: 37 }))
        renderCard({ netCost: 99, importKwh: 1, exportKwh: 1 })
        await screen.findByText('-37.00')
        vi.mocked(Api.energyRange).mockReturnValueOnce(new Promise(() => undefined))
        selectPeriod('Last 7 Days')
        const net = screen.getByTestId('kpi-net-cost')
        expect(net).toHaveTextContent('—')
        expect(net).toHaveClass('opacity-50')
        expect(screen.queryByText('-37.00')).not.toBeInTheDocument()
        expect(screen.queryByText(/99/)).not.toBeInTheDocument()
    })

    it('shows the import and export kWh with an accessible LED bar', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse({ grid_import_kwh: 47.9, grid_export_kwh: 0.1 }))
        renderCard()
        await screen.findByText('-37.00')
        expect(screen.getByTestId('kpi-import')).toHaveTextContent('47.9')
        expect(screen.getByTestId('kpi-export')).toHaveTextContent('0.1')
        const bar = screen.getByRole('img', { name: /Import 47\.9 kWh, export 0\.1 kWh/ })
        expect(bar.children).toHaveLength(12)
        expect(bar.querySelectorAll('[data-cell="export"]')).toHaveLength(1)
        expect(bar).toHaveAttribute('title', bar.getAttribute('aria-label'))
    })

    describe('DS versus grid-only', () => {
        const show = async (comparison: unknown) => {
            vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
            vi.mocked(Api.energyCostSeries).mockResolvedValue(seriesWith(comparison))
            renderCard()
            await screen.findByTestId('kpi-savings-chip').catch(() => undefined)
            await waitFor(() => expect(screen.getByTestId('kpi-ds-delta')).not.toHaveClass('opacity-50'))
        }

        it('shows a saving as "+" in good with the savings percentage of the grid-only bill', async () => {
            await show(gridOnlyComparison({ saving_sek: 10, grid_only_cost_sek: 36, grid_only_wear_cost_sek: 4 }))
            expect(screen.getByTestId('kpi-ds-delta')).toHaveTextContent('+10.00')
            expect(screen.getByTestId('kpi-ds-delta')).toHaveClass('text-good')
            expect(screen.getByTestId('kpi-savings-chip')).toHaveTextContent('SAVED 25%')
            expect(screen.queryByText(/Estimate|Verified|Darkstar saved you/)).not.toBeInTheDocument()
        })

        it('shows a worse result with "−" in bad and "COST n% MORE"', async () => {
            await show(gridOnlyComparison({ saving_sek: -3, grid_only_cost_sek: 30, grid_only_wear_cost_sek: 0 }))
            expect(screen.getByTestId('kpi-ds-delta')).toHaveTextContent('−3.00')
            expect(screen.getByTestId('kpi-ds-delta')).toHaveClass('text-bad')
            expect(screen.getByTestId('kpi-savings-chip')).toHaveTextContent('COST 10% MORE')
        })

        it('shows zero neutral', async () => {
            await show(gridOnlyComparison({ saving_sek: 0 }))
            expect(screen.getByTestId('kpi-ds-delta')).toHaveTextContent('0.00')
            expect(screen.getByTestId('kpi-ds-delta')).toHaveClass('text-muted')
        })

        it('shows no chip when the grid-only bill is not positive', async () => {
            await show(gridOnlyComparison({ saving_sek: 1, grid_only_cost_sek: 0, grid_only_wear_cost_sek: 0 }))
            expect(screen.getByTestId('kpi-ds-delta')).toHaveTextContent('+1.00')
            expect(screen.queryByTestId('kpi-savings-chip')).not.toBeInTheDocument()
        })

        it('shows the floored coverage compactly in warn for a partial comparison', async () => {
            await show(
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
            )
            expect(screen.getByTestId('kpi-coverage')).toHaveTextContent('93% covered')
            expect(screen.getByTestId('kpi-coverage')).toHaveClass('text-warn')
        })

        it('shows a dash and a short reason when no amount is available', async () => {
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
            renderCard()
            expect(await screen.findByText('NO USABLE DATA')).toHaveAttribute(
                'title',
                'No usable recorded inputs are available for this period.',
            )
            expect(screen.getByTestId('kpi-ds-delta')).toHaveTextContent('—')
            openDetails()
            expect(
                within(drawer()).getByText('No usable recorded inputs are available for this period.'),
            ).toBeInTheDocument()
        })

        it('shows chart request failures distinctly while retaining the actual totals', async () => {
            vi.mocked(Api.energyRange).mockResolvedValue(
                rangeResponse({ net_cost_sek: 37.13, net_cost_incl_wear_sek: 38.23 }),
            )
            vi.mocked(Api.energyCostSeries).mockRejectedValue(new Error('Invalid cost-series response'))
            renderCard()
            expect(await screen.findByTestId('cost-chart-error')).toHaveTextContent(
                'Unable to load chart data for this period',
            )
            expect(screen.getByTestId('kpi-net-cost')).toHaveTextContent('-37.13')
            expect(screen.getByTestId('kpi-incl-wear')).toHaveTextContent('-38.23')
            expect(screen.getByText('CHART FAILED')).toBeInTheDocument()
            expect(screen.queryByText('No recorded slots yet for this period')).not.toBeInTheDocument()
        })
    })
})

describe('GridFinancialCard footer pills', () => {
    it('shows the weighted average spot and all-in prices with explanatory titles', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(
            rangeResponse({ avg_import_spot_sek_kwh: 0.4321, avg_import_price_sek_kwh: 1.2345 }),
        )
        renderCard()
        await screen.findByText('-37.00')
        expect(screen.getByTestId('pill-spot')).toHaveTextContent('0.43')
        expect(screen.getByTestId('pill-allin')).toHaveTextContent('1.23')
        expect(screen.getByText('SPOT').parentElement).toHaveAttribute(
            'title',
            expect.stringMatching(/Average spot price .* not the current price\. No fees, tax or VAT/),
        )
        expect(screen.getByText('ALL-IN').parentElement).toHaveAttribute(
            'title',
            expect.stringMatching(/Average all-in price .* not the current price\..*Fixed fees are not included/),
        )
    })

    it('shows the averages of the newly selected period', async () => {
        vi.mocked(Api.energyRange).mockImplementation(async (period) =>
            period === 'today'
                ? rangeResponse({ avg_import_spot_sek_kwh: 0.4321, avg_import_price_sek_kwh: 1.2345 })
                : rangeResponse({ avg_import_spot_sek_kwh: 0.9876, avg_import_price_sek_kwh: 2.3456 }),
        )
        renderCard()
        await waitFor(() => expect(screen.getByTestId('pill-spot')).toHaveTextContent('0.43'))
        selectPeriod('Last 30 Days')
        await waitFor(() => expect(screen.getByTestId('pill-spot')).toHaveTextContent('0.99'))
        expect(screen.getByTestId('pill-allin')).toHaveTextContent('2.35')
    })

    it.each([
        ['null', { avg_import_spot_sek_kwh: null, avg_import_price_sek_kwh: null }],
        ['absent', {}],
    ])('shows a dash when the averages are %s', async (_name, overrides) => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse(overrides))
        renderCard()
        await screen.findByText('-37.00')
        expect(screen.getByTestId('pill-spot')).toHaveTextContent('—')
        expect(screen.getByTestId('pill-allin')).toHaveTextContent('—')
        expect(screen.queryByText(/NaN|null/)).not.toBeInTheDocument()
    })
})

describe('GridFinancialCard EV', () => {
    const noEvEnergy = { ev_charging_kwh: 0, ev_grid_kwh: 0, ev_solar_kwh: 0, ev_cost_sek: 0, ev_solar_share: null }
    const evPill = () => screen.getByTestId('pill-ev')

    it('lights the pill with the grid cost when EV energy exists, without changing the headline Net', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        renderCard()
        await screen.findByText('-37.00')
        expect(evPill()).toHaveTextContent('⚡')
        expect(evPill()).toHaveTextContent('EV-18.4 SEK')
        expect(evPill().className).toContain('bg-accent/10')
    })

    it('shows a muted 0 SEK pill when a charger is configured but idle', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse(noEvEnergy))
        renderCard({ hasEvCharger: true })
        await screen.findByText('-37.00')
        expect(evPill()).toHaveTextContent('EV0 SEK')
        expect(evPill()).not.toHaveTextContent('⚡')
        expect(evPill().className).toContain('text-muted')
    })

    it('shows n/a, never a fake 0, when EV slots were not measured', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(
            rangeResponse({ ...noEvEnergy, unmeasured_slots_by_component: { ev: 6 } }),
        )
        renderCard({ hasEvCharger: true })
        await screen.findByText('-37.00')
        expect(evPill()).toHaveTextContent('EVn/a')
        expect(evPill()).toHaveAttribute('title', 'EV charging not measured for part of this period')
        expect(evPill()).not.toHaveTextContent('0 SEK')
        fireEvent.click(evPill())
        const section = within(drawer()).getByTestId('audit-ev-section')
        expect(section).toHaveTextContent('n/a')
        expect(section).not.toHaveTextContent('0.0 kWh')
    })

    it('only the ev key counts as unmeasured EV', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(
            rangeResponse({ ...noEvEnergy, unmeasured_slots_by_component: { water: 6 } }),
        )
        renderCard({ hasEvCharger: true })
        await screen.findByText('-37.00')
        expect(evPill()).toHaveTextContent('EV0 SEK')
    })

    it('hides the pill without a charger or EV energy and shows it for historical EV energy', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse(noEvEnergy))
        const { unmount } = renderCard()
        await screen.findByText('-37.00')
        expect(screen.queryByTestId('pill-ev')).not.toBeInTheDocument()
        openDetails()
        expect(within(drawer()).queryByTestId('audit-ev-section')).not.toBeInTheDocument()
        unmount()

        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        renderCard()
        await screen.findByText('-37.00')
        expect(screen.getByTestId('pill-ev')).toBeInTheDocument()
    })

    it('shows energy, average cost, share of import cost and solar share in the drawer', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        renderCard()
        await screen.findByText('-37.00')
        openDetails()
        const section = within(drawer()).getByTestId('audit-ev-section')
        expect(section).toHaveTextContent('12.0 kWh')
        expect(section).toHaveTextContent('1.53 SEK/kWh')
        expect(section).toHaveTextContent('46%')
        expect(within(section).getByText('Share of import cost')).toBeInTheDocument()
        expect(within(section).getByText('40% solar')).toHaveAttribute(
            'title',
            expect.stringMatching(/came from solar.*information only/),
        )
        expect(within(section).getByText(/EV charging breakdown/)).toHaveAttribute(
            'title',
            expect.stringMatching(/Grid import cost of EV charging.*Part of Grid Import/),
        )
        expect(section.textContent).not.toMatch(/export/i)
    })

    it('shows an idle charger as 0 kWh without a solar share', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse(noEvEnergy))
        renderCard({ hasEvCharger: true })
        await screen.findByText('-37.00')
        openDetails()
        const section = within(drawer()).getByTestId('audit-ev-section')
        expect(section).toHaveTextContent('0.0 kWh')
        expect(screen.queryByText(/% solar/)).not.toBeInTheDocument()
    })

    it('opens the drawer on the EV section with a short highlight ring from the pill', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        try {
            vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
            const scrollIntoView = vi.fn()
            window.HTMLElement.prototype.scrollIntoView = scrollIntoView
            renderCard()
            await screen.findByText('-37.00')
            fireEvent.click(screen.getByTestId('pill-ev'))
            const section = within(drawer()).getByTestId('audit-ev-section')
            expect(scrollIntoView).toHaveBeenCalledTimes(1)
            expect(section.className).toContain('ring-accent')
            act(() => {
                vi.advanceTimersByTime(1500)
            })
            expect(section.className).not.toContain('ring-accent')
        } finally {
            Reflect.deleteProperty(window.HTMLElement.prototype, 'scrollIntoView')
            vi.useRealTimers()
        }
    })

    it('does not scroll to the EV section when opened from DETAILS', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        const scrollIntoView = vi.fn()
        window.HTMLElement.prototype.scrollIntoView = scrollIntoView
        try {
            renderCard()
            await screen.findByText('-37.00')
            openDetails()
            expect(scrollIntoView).not.toHaveBeenCalled()
            expect(within(drawer()).getByTestId('audit-ev-section').className).not.toContain('ring-accent')
        } finally {
            Reflect.deleteProperty(window.HTMLElement.prototype, 'scrollIntoView')
        }
    })
})

describe('GridFinancialCard drawer', () => {
    it('is closed, inert and hidden from the accessibility tree until opened', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        const { container } = renderCard()
        await screen.findByText('-37.00')
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        const panel = container.querySelector('[role="dialog"]') as HTMLElement
        expect(panel).toHaveAttribute('inert')
        expect(panel).toHaveAttribute('data-open', 'false')
        openDetails()
        expect(drawer()).not.toHaveAttribute('inert')
        expect(drawer()).toHaveAttribute('data-open', 'true')
    })

    it('moves focus to Close on open, closes with Escape and returns focus to the opener', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        renderCard()
        await screen.findByText('-37.00')
        const details = screen.getByRole('button', { name: /DETAILS/ })
        details.focus()
        fireEvent.click(details)
        expect(within(drawer()).getByRole('button', { name: /CLOSE/ })).toHaveFocus()
        fireEvent.keyDown(document, { key: 'Escape' })
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        expect(details).toHaveFocus()
    })

    it('closes with the Close button and returns focus to the EV pill', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        renderCard()
        await screen.findByText('-37.00')
        const pill = screen.getByTestId('pill-ev')
        pill.focus()
        fireEvent.click(pill)
        fireEvent.click(within(drawer()).getByRole('button', { name: /CLOSE/ }))
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        expect(pill).toHaveFocus()
    })

    it('opens at the top from DETAILS', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        renderCard()
        await screen.findByText('-37.00')
        openDetails()
        const scroller = drawer().querySelector('.overflow-y-auto') as HTMLElement
        scroller.scrollTop = 120
        fireEvent.keyDown(document, { key: 'Escape' })
        openDetails()
        expect(scroller.scrollTop).toBe(0)
    })

    it('shows spot and all-in tiles and the wear-inclusive net in the footer, without shadow-mode wording', async () => {
        vi.mocked(Api.energyRange).mockResolvedValue(
            rangeResponse({
                avg_import_spot_sek_kwh: 0.4321,
                avg_import_price_sek_kwh: 1.2345,
                net_cost_incl_wear_sek: 39,
            }),
        )
        renderCard()
        await screen.findByText('-37.00')
        openDetails()
        expect(drawer()).toHaveTextContent('0.43')
        expect(drawer()).toHaveTextContent('1.23')
        expect(screen.getByTestId('drawer-footer-net')).toHaveTextContent('-39.00 SEK')
        expect(screen.getByTestId('drawer-footer-net')).toHaveClass('text-bad')
        expect(drawer()).toHaveTextContent('NET INCL. WEAR')
        expect(drawer().textContent).not.toMatch(/SHADOW MODE/i)
    })

    describe('tariff and battery', () => {
        const config = {
            pricing: {
                grid_transfer_fee_sek: 0.25,
                energy_tax_sek: 0.36,
                supplier_markup_sek_kwh: 0.05,
                vat_percent: 25,
            },
            battery: { capacity_kwh: 10 },
            battery_economics: { battery_cycle_cost_kwh: 0.2 },
        } as never
        const open = async (range: Record<string, unknown>, props: Record<string, unknown> = { config }) => {
            vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse(range))
            renderCard(props)
            await screen.findByText('-37.00')
            openDetails()
        }

        it('shows the current tariff settings, battery cycles with cost per cycle and the average export price', async () => {
            await open({ battery_charge_kwh: 8, battery_discharge_kwh: 4, grid_export_kwh: 5, export_revenue_sek: 10 })
            const dialog = drawer()
            expect(dialog).toHaveTextContent('Current settings, excl. VAT')
            expect(dialog).toHaveTextContent('Grid transfer fee0.25 SEK/kWh')
            expect(dialog).toHaveTextContent('Energy tax0.36 SEK/kWh')
            expect(dialog).toHaveTextContent('Supplier markup0.05 SEK/kWh')
            expect(dialog).toHaveTextContent('VAT25%')
            // (8 + 4) / 2 / 10 = 0.6 cycles at 0.2 * 10 = 2.0 per cycle
            expect(dialog).toHaveTextContent('Battery wear0.60 cycles · 2.0 SEK/cycle')
            expect(dialog).toHaveTextContent('Avg export price2.00 SEK/kWh')
            expect(dialog).not.toHaveTextContent('Arbitrage')
        })

        it('shows "time of use" with the base fee and omits a zero supplier markup', async () => {
            await open(
                {},
                {
                    config: {
                        pricing: {
                            transfer_fee_mode: 'time_of_use',
                            grid_transfer_fee_sek: 0.2,
                            supplier_markup_sek_kwh: 0,
                        },
                    },
                },
            )
            expect(drawer()).toHaveTextContent('Grid transfer feetime of use')
            expect(drawer()).toHaveTextContent('Base transfer fee0.20 SEK/kWh')
            expect(drawer()).not.toHaveTextContent('Supplier markup')
        })

        it('omits rows whose input is missing and shows a dash for the export price without export', async () => {
            await open({ grid_export_kwh: 0, export_revenue_sek: 0 }, { config: { pricing: { vat_percent: 25 } } })
            expect(drawer()).toHaveTextContent('VAT25%')
            expect(drawer()).not.toHaveTextContent('Grid transfer fee')
            expect(drawer()).not.toHaveTextContent('Energy tax')
            expect(drawer()).not.toHaveTextContent('Battery wear')
            expect(drawer()).toHaveTextContent('Avg export price—')
        })
    })

    describe('DS versus grid-only details', () => {
        const withSeries = async (comparison: unknown, range: Record<string, unknown> = {}) => {
            vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse(range))
            vi.mocked(Api.energyCostSeries).mockResolvedValue(seriesWith(comparison))
            const view = renderCard()
            await waitFor(() => expect(screen.getByTestId('kpi-ds-delta')).not.toHaveTextContent('—'))
            openDetails()
            return view
        }

        it('shows the signed amount, the exact whole-installation wear explanation and all five amounts', async () => {
            await withSeries(
                gridOnlyComparison({
                    saving_sek: -2.1,
                    grid_only_cost_sek: 30,
                    ds_cost_sek: 32.1,
                    ds_electricity_cost_sek: 30.1,
                }),
            )
            const panel = drawer()
            expect(within(panel).getByText('−2.10 SEK')).toHaveClass('text-bad')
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

        it('shows a saving as "+" in good', async () => {
            await withSeries(gridOnlyComparison())
            expect(within(drawer()).getByText('+10.00 SEK')).toHaveClass('text-good')
        })

        it('labels the completed-through time in the browser timezone, not the plan timezone', async () => {
            const zone = vi.spyOn(timezone, 'displayTimeZone').mockReturnValue('Pacific/Auckland')
            try {
                await withSeries(gridOnlyComparison())
                // 12:30+02:00 Stockholm on 2026-10-05 is 23:30 the same day in Auckland (NZDT, UTC+13)
                expect(drawer()).toHaveTextContent('Completed through 2026-10-05 23:30')
            } finally {
                zone.mockRestore()
            }
        })

        it('shows the coverage counts of a partial comparison', async () => {
            await withSeries(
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
            )
            expect(drawer()).toHaveTextContent('90 of 96 slots (6 excluded)')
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

        it('shows the unmeasured-device note', async () => {
            await withSeries(
                gridOnlyComparison({
                    coverage: waterCoverage(8),
                    partial_spans: [partialSpan('water', 8, '2026-10-05T08:00:00+02:00', '2026-10-05T10:00:00+02:00')],
                }),
            )
            expect(screen.getByTestId('partial-notes')).toHaveTextContent(
                'Water heater not measured for 2 h (Oct 5 08:00-Oct 5 10:00)',
            )
        })

        it('names the EV gap for 26 h 15 min and hides the notes without partial spans', async () => {
            const first = await withSeries(gridOnlyComparison())
            expect(screen.queryByTestId('partial-notes')).toBeNull()
            first.unmount()

            await withSeries(
                gridOnlyComparison({
                    status: 'partial',
                    coverage: waterCoverage(0, 6),
                    partial_spans: [partialSpan('ev', 105, '2026-10-05T10:00:00+02:00', '2026-10-06T12:15:00+02:00')],
                }),
            )
            expect(drawer()).toHaveTextContent('90 of 96 slots (6 excluded)')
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

            it('explains a single reason in words under the coverage line', async () => {
                await withSeries(partial([spanOf('unknown_component', 8, 'ev')]))
                const notes = screen.getByTestId('excluded-reason-notes')
                expect(notes).toHaveTextContent('2 h not compared: EV charger not measured')
                expect(notes).toHaveClass('text-warn')
                expect(notes).not.toHaveTextContent('unknown_component')
                expect(drawer().textContent?.indexOf('(8 excluded)')).toBeLessThan(
                    drawer().textContent?.indexOf('2 h not compared') ?? -1,
                )
            })

            it('names the two largest of several reasons and counts the rest', async () => {
                await withSeries(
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
                await withSeries(gridOnlyComparison({ excluded_spans: [] }))
                expect(screen.queryByTestId('excluded-reason-notes')).toBeNull()
            })

            it('keeps the existing coverage text and shows no note for an older backend', async () => {
                await withSeries(partial())
                expect(drawer()).toHaveTextContent('(8 excluded)')
                expect(screen.queryByTestId('excluded-reason-notes')).toBeNull()
            })

            it('wraps the notes in block lines so a narrow card never overflows', async () => {
                await withSeries(partial([spanOf('unknown_component', 8, 'ev'), spanOf('missing_price', 4)]))
                const notes = screen.getByTestId('excluded-reason-notes')
                expect([...notes.children].map((child) => child.tagName)).toEqual(['DIV', 'DIV'])
            })

            it('marks DETAILS with a warning when notes exist and not otherwise', async () => {
                vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
                vi.mocked(Api.energyCostSeries).mockResolvedValue(
                    seriesWith(partial([spanOf('unknown_component', 8, 'ev')])),
                )
                const first = renderCard()
                const mark = await screen.findByRole('img', { name: 'Details have notes' })
                expect(mark).toHaveClass('text-warn')
                expect(mark).toHaveAttribute('title', 'Some figures have notes, see details')
                first.unmount()

                vi.mocked(Api.energyCostSeries).mockResolvedValue(seriesWith(gridOnlyComparison()))
                renderCard()
                await waitFor(() => expect(screen.getByTestId('kpi-ds-delta')).toHaveTextContent('+10.00'))
                expect(screen.queryByRole('img', { name: 'Details have notes' })).not.toBeInTheDocument()
            })
        })
    })
})

describe('GridFinancialCard hindsight', () => {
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
        renderCard()
        selectPeriod('Last 30 Days')
        await waitFor(() => expect(Api.batteryBenchmark).toHaveBeenCalled())
        await waitFor(() => expect(screen.getByTestId('kpi-ds-delta')).toHaveTextContent('+10.00'))
        openDetails()
    }
    const section = async () => within(await screen.findByText('DS vs hindsight').then((n) => n.parentElement!))

    it('shows missed value, score, scored days and excluded reasons in the drawer', async () => {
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
        const hindsight = await section()
        expect(Api.batteryBenchmark).toHaveBeenCalledWith('2026-10-05', '2026-10-07')
        expect(hindsight.getByText('−5.40 SEK')).toHaveClass('text-bad')
        expect(hindsight.getByText('· 81%')).toBeInTheDocument()
        expect(hindsight.getByText('· 2/3 days')).toBeInTheDocument()
        expect(drawer()).toHaveTextContent('2026-10-06 battery capacity does not match recorded flows')
        expect(drawer()).toHaveTextContent('recorded 19.0 kWh, configured 34.2 kWh')
        expect(drawer()).toHaveTextContent('Each finished day is compared with the best battery plan possible')
    })

    it('counts a scored day with a capacity warning and lists the warning separately', async () => {
        vi.mocked(Api.batteryBenchmark).mockResolvedValue(
            benchmark(
                [benchDay('2026-10-05', 'scored', 2), benchDay('2026-10-06', 'scored', 1, null, ['capacity_mismatch'])],
                { missed_sek: 3, score: 0.8, days_scored: 2, days_total: 2, by_warning: { capacity_mismatch: 1 } },
            ),
        )
        await show30d()
        expect(screen.getByText('· 2/2 days')).toBeInTheDocument()
        expect(screen.getByText('−3.00 SEK')).toBeInTheDocument()
        expect(screen.getByLabelText('Hindsight warnings')).toHaveClass('text-warn')
        expect(drawer()).toHaveTextContent('Warnings')
        expect(drawer()).toHaveTextContent(
            '2026-10-06 battery capacity may not match recorded flows (recorded 19.0 kWh, configured 34.2 kWh)',
        )
        expect(drawer()).not.toHaveTextContent('Days not scored')
        // The warning also reaches the card face next to DETAILS.
        expect(screen.getByRole('img', { name: 'Details have notes' })).toBeInTheDocument()
    })

    it('lists the relaxed limits for a scored day and a specific failure reason', async () => {
        vi.mocked(Api.batteryBenchmark).mockResolvedValue(
            benchmark(
                [
                    benchDay('2026-10-05', 'scored', 2, null, ['limits_relaxed'], ['grid_import', 'inverter_ac']),
                    benchDay('2026-10-06', 'failed', null, 'infeasible_with_recorded_limits'),
                ],
                { missed_sek: 2, score: 0.8, days_scored: 1, days_total: 2, by_warning: { limits_relaxed: 1 } },
            ),
        )
        await show30d()
        expect(screen.getByText('· 1/2 days')).toBeInTheDocument()
        expect(drawer()).toHaveTextContent('2026-10-05 hindsight limits raised to recorded grid import, inverter AC')
        expect(drawer()).toHaveTextContent('2026-10-06 hindsight plan not possible even with recorded limits')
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
        expect(screen.getByLabelText('Hindsight warnings')).toHaveClass('text-warn')
        expect(drawer()).toHaveTextContent('2026-10-05 3 of 96 slots not verified')
        expect(drawer()).toHaveTextContent('2026-10-06 stored energy outside battery capacity, clamped')
        expect(drawer()).not.toHaveTextContent('Days not scored')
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
        expect(screen.getByText('−1.50 SEK')).toBeInTheDocument()
        expect(screen.queryByText(/^· -?\d+%$/)).not.toBeInTheDocument()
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
        expect(screen.getByText('· 50%')).toBeInTheDocument()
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
        expect(screen.getByText('−5.00 SEK')).toBeInTheDocument()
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
        const hindsight = await section()
        expect(hindsight.getByText('Not scored: not recorded from power history')).toBeInTheDocument()
        expect(hindsight.queryByText('0.00 SEK')).not.toBeInTheDocument()
    })

    it('is hidden and not fetched for Today', async () => {
        vi.mocked(Api.batteryBenchmark).mockClear()
        vi.mocked(Api.energyRange).mockResolvedValue(rangeResponse())
        vi.mocked(Api.energyCostSeries).mockResolvedValue(seriesWith(gridOnlyComparison()))
        renderCard()
        await waitFor(() => expect(screen.getByTestId('kpi-ds-delta')).toHaveTextContent('+10.00'))
        openDetails()
        expect(screen.queryByText('DS vs hindsight')).not.toBeInTheDocument()
        expect(Api.batteryBenchmark).not.toHaveBeenCalled()
    })
})
