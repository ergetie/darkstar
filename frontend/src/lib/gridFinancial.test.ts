import { describe, expect, it } from 'vitest'
import {
    costText,
    avgExportPrice,
    batteryCapacityKwh,
    batteryCycles,
    comparisonUnavailableText,
    costPerCycle,
    evAvgCost,
    evShareOfImportCost,
    evState,
    evVisible,
    formatCustomRangeLabel,
    hindsightView,
    ledCells,
    normalizeRange,
    partialCoveragePercent,
    periodButtonLabel,
    readoutAmount,
    savingsChipText,
    savingsPercent,
    signedNet,
    signedSaving,
    tariffRows,
    type AvailableComparison,
    type RangeData,
} from './gridFinancial'

const comparison = (overrides: Partial<AvailableComparison> = {}): AvailableComparison =>
    ({
        status: 'available',
        saving_sek: 10,
        grid_only_cost_sek: 36,
        grid_only_wear_cost_sek: 4,
        coverage: { covered_slots: 96, total_slots: 96, excluded_slots: 0 },
        ...overrides,
    }) as AvailableComparison

const range = (overrides: Partial<RangeData> = {}): RangeData => ({
    import_cost_sek: 40,
    avg_import_spot_sek_kwh: null,
    avg_import_price_sek_kwh: null,
    export_revenue_sek: 3,
    grid_charge_cost_sek: 0,
    fixed_fees_sek: 0,
    net_cost_sek: 37,
    battery_wear_cost_sek: 0,
    net_cost_incl_wear_sek: 37,
    grid_import_kwh: 20,
    grid_export_kwh: 5,
    battery_charge_kwh: 0,
    battery_discharge_kwh: 0,
    ev_charging_kwh: 0,
    ev_cost_sek: 0,
    ev_solar_share: null,
    ev_unmeasured_slots: 0,
    ...overrides,
})

describe('timeframe labels', () => {
    it.each([
        ['today', 'TODAY'],
        ['yesterday', 'YESTERDAY'],
        ['week', '7D'],
        ['month', '30D'],
    ] as const)('labels %s as %s', (period, label) => {
        expect(periodButtonLabel(period, '', '')).toBe(label)
    })

    it('formats a custom range within a month, across months, and a single day', () => {
        expect(formatCustomRangeLabel('2026-12-01', '2026-12-07')).toBe('DEC 01–07')
        expect(formatCustomRangeLabel('2026-11-28', '2026-12-04')).toBe('NOV 28–DEC 04')
        expect(formatCustomRangeLabel('2026-12-01', '2026-12-01')).toBe('DEC 01')
        expect(periodButtonLabel('custom', '2026-12-01', '2026-12-07')).toBe('DEC 01–07')
    })

    it('does not treat the same month of another year as one month', () => {
        expect(formatCustomRangeLabel('2025-12-28', '2026-12-04')).toBe('DEC 28–DEC 04')
    })

    it('falls back for unreadable dates', () => {
        expect(formatCustomRangeLabel('', '')).toBe('CUSTOM')
        expect(formatCustomRangeLabel('2026-13-01', '2026-12-01')).toBe('CUSTOM')
    })
})

describe('sign rules', () => {
    it('shows paying as "-" in bad and earning as "+" in good', () => {
        expect(signedNet(170.834)).toEqual({ sign: '-', text: '170.83', tone: 'bad' })
        expect(signedNet(-5.5)).toEqual({ sign: '+', text: '5.50', tone: 'good' })
        expect(signedNet(0)).toEqual({ sign: '+', text: '0.00', tone: 'good' })
    })

    it('shows a saving as "+" good, worse as "−" bad and zero neutral', () => {
        expect(signedSaving(48.43)).toEqual({ sign: '+', tone: 'good' })
        expect(signedSaving(-1)).toEqual({ sign: '−', tone: 'bad' })
        expect(signedSaving(0)).toEqual({ sign: '', tone: 'muted' })
    })

    it('shows a scrub amount with the cost sign', () => {
        expect(readoutAmount(171.4)).toBe('−171')
        expect(readoutAmount(8.44)).toBe('−8.4')
        expect(readoutAmount(-3)).toBe('+3.0')
        expect(readoutAmount(0)).toBe('0.0')
    })
})

describe('savings percentage', () => {
    it('is the saving over the grid-only bill including wear', () => {
        expect(savingsPercent(comparison())).toBe(25)
        expect(savingsChipText(comparison())).toBe('SAVED 25%')
    })

    it('reads a negative saving as costing more', () => {
        expect(savingsChipText(comparison({ saving_sek: -4 }))).toBe('COST 10% MORE')
    })

    it('has no chip when the grid-only bill is not positive', () => {
        expect(savingsPercent(comparison({ grid_only_cost_sek: 0, grid_only_wear_cost_sek: 0 }))).toBeNull()
        expect(savingsChipText(comparison({ grid_only_cost_sek: -2, grid_only_wear_cost_sek: 1 }))).toBeNull()
    })

    it('floors partial coverage and never reaches 100', () => {
        const partial = (covered: number, total: number) =>
            comparison({ status: 'partial', coverage: { covered_slots: covered, total_slots: total } as never })
        expect(partialCoveragePercent(partial(90, 96))).toBe(93)
        expect(partialCoveragePercent(partial(87, 100))).toBe(87)
        expect(partialCoveragePercent(partial(99999, 100000))).toBe(99)
        expect(partialCoveragePercent(comparison())).toBeNull()
        expect(partialCoveragePercent(null)).toBeNull()
    })

    it('gives a short reason when no comparison amount exists', () => {
        const none = (reason: string) => ({ status: 'no_data', reason }) as never
        expect(comparisonUnavailableText(none('no_completed_observations'), false)).toBe('NO SLOTS YET')
        expect(comparisonUnavailableText(none('no_usable_observations'), false)).toBe('NO USABLE DATA')
        expect(comparisonUnavailableText(undefined, true)).toBe('CHART FAILED')
        expect(comparisonUnavailableText(undefined, false)).toBe('NOT AVAILABLE')
        expect(comparisonUnavailableText(comparison(), false)).toBeNull()
    })
})

describe('LED bar split', () => {
    const count = (cells: string[], kind: string) => cells.filter((cell) => cell === kind).length

    it('lights nothing when both flows are zero', () => {
        expect(ledCells(0, 0)).toEqual(Array(12).fill('off'))
        expect(ledCells(null, null)).toEqual(Array(12).fill('off'))
    })

    it('splits by import share, import from the left and export from the right', () => {
        const cells = ledCells(30, 10)
        expect(count(cells, 'import')).toBe(9)
        expect(count(cells, 'export')).toBe(3)
        expect(cells.slice(0, 9).every((cell) => cell === 'import')).toBe(true)
        expect(cells[11]).toBe('export')
    })

    it('gives any non-zero flow at least one cell', () => {
        const tinyExport = ledCells(47.9, 0.1)
        expect(count(tinyExport, 'import')).toBe(11)
        expect(count(tinyExport, 'export')).toBe(1)
        const tinyImport = ledCells(0.1, 47.9)
        expect(count(tinyImport, 'import')).toBe(1)
        expect(count(tinyImport, 'export')).toBe(11)
    })

    it('fills the bar for a single flow', () => {
        expect(ledCells(5, 0)).toEqual(Array(12).fill('import'))
        expect(ledCells(0, 5)).toEqual(Array(12).fill('export'))
    })
})

describe('EV state', () => {
    it('is active with EV energy, idle without, unmeasured when slots were not measured', () => {
        expect(evState(range({ ev_charging_kwh: 12 }))).toBe('active')
        expect(evState(range())).toBe('idle')
        expect(evState(range({ ev_unmeasured_slots: 3 }))).toBe('unmeasured')
        expect(evState(range({ ev_charging_kwh: 2, ev_unmeasured_slots: 3 }))).toBe('active')
    })

    it('is visible with a charger or with EV energy', () => {
        expect(evVisible(false, range())).toBe(false)
        expect(evVisible(true, range())).toBe(true)
        expect(evVisible(false, range({ ev_charging_kwh: 1 }))).toBe(true)
        expect(evVisible(false, null)).toBe(false)
    })

    it('reads the unmeasured count from the ev key only', () => {
        const base = {
            import_cost_sek: 0,
            export_revenue_sek: 0,
            grid_charge_cost_sek: 0,
            net_cost_sek: 0,
            battery_wear_cost_sek: 0,
            net_cost_incl_wear_sek: 0,
            grid_import_kwh: 0,
            grid_export_kwh: 0,
        } as never
        expect(
            normalizeRange({ ...(base as object), unmeasured_slots_by_component: { ev: 4, water: 9 } } as never)
                .ev_unmeasured_slots,
        ).toBe(4)
        expect(
            normalizeRange({ ...(base as object), unmeasured_slots_by_component: { water: 9 } } as never)
                .ev_unmeasured_slots,
        ).toBe(0)
        expect(normalizeRange(base).ev_unmeasured_slots).toBe(0)
    })

    it('derives the average cost and the share of import cost', () => {
        expect(evAvgCost(18.4, 12)).toBeCloseTo(1.5333)
        expect(evAvgCost(5, 0)).toBeNull()
        expect(evShareOfImportCost(18.4, 40)).toBe(46)
        expect(evShareOfImportCost(5, 0)).toBeNull()
    })
})

describe('tariff and battery audit', () => {
    it('lists the settings in order, skipping a zero markup and missing inputs', () => {
        expect(
            tariffRows({
                grid_transfer_fee_sek: 0.62,
                energy_tax_sek: 0.43,
                supplier_markup_sek_kwh: 0,
                vat_percent: 25,
            }).map((row) => row.key),
        ).toEqual(['transfer', 'tax', 'vat'])
        expect(tariffRows({ vat_percent: 25 }).map((row) => row.key)).toEqual(['vat'])
        expect(tariffRows(undefined)).toEqual([])
    })

    it('shows time-of-use as text with the base fee beside it', () => {
        const rows = tariffRows({ transfer_fee_mode: 'time_of_use', grid_transfer_fee_sek: 0.2 })
        expect(rows).toEqual([
            { key: 'transfer', label: 'Grid transfer fee', kind: 'text', value: 'time of use' },
            { key: 'transfer-base', label: 'Base transfer fee', kind: 'price', value: 0.2 },
        ])
        expect(tariffRows({ transfer_fee_mode: 'time_of_use' }).map((row) => row.key)).toEqual(['transfer'])
    })

    it('cycles times cost per cycle equals the wear cost', () => {
        const cycles = batteryCycles(8, 4, 10)
        expect(cycles).toBeCloseTo(0.6)
        const perCycle = costPerCycle(0.2, 10)
        expect(perCycle).toBeCloseTo(2)
        expect(cycles * perCycle).toBeCloseTo((8 + 4) * 0.2 * 0.5)
    })

    it('reads the capacity from either config location and rejects non-positive values', () => {
        expect(batteryCapacityKwh({ battery: { capacity_kwh: 10 } })).toBe(10)
        expect(batteryCapacityKwh({ system: { battery: { capacity_kwh: 12 } } })).toBe(12)
        expect(batteryCapacityKwh({ battery: { capacity_kwh: 0 } })).toBeNull()
        expect(batteryCapacityKwh(null)).toBeNull()
    })

    it('averages the export price and gives null without export', () => {
        expect(avgExportPrice(10, 5)).toBe(2)
        expect(avgExportPrice(0, 0)).toBeNull()
    })
})

describe('hindsightView', () => {
    const bench = (days: unknown[], totals: Record<string, unknown>) =>
        ({ start_date: '', end_date: '', days, totals: { stored_change_kwh: 0, ...totals } }) as never

    it('is null for Today, without a benchmark or with no days', () => {
        const value = bench([], { days_total: 1, days_scored: 1, score: 0.5 })
        expect(hindsightView('today', value)).toBeNull()
        expect(hindsightView('week', null)).toBeNull()
        expect(hindsightView('week', bench([], { days_total: 0, days_scored: 0, score: null }))).toBeNull()
    })

    it('explains why nothing was scored and the fuller battery when the score is missing', () => {
        const none = hindsightView(
            'week',
            bench([{ date: 'd', status: 'excluded', reason: 'not_finished', warnings: [] }], {
                days_total: 1,
                days_scored: 0,
                score: null,
            }),
        )
        expect(none?.emptyReason).toBe('day not finished')
        const fuller = hindsightView(
            'week',
            bench([{ date: 'd', status: 'scored', reason: null, warnings: [] }], {
                days_total: 1,
                days_scored: 1,
                score: null,
                stored_change_kwh: 4.8,
            }),
        )
        expect(fuller?.fullerKwh).toBe(4.8)
        expect(fuller?.emptyReason).toBeNull()
    })
})

describe('costText', () => {
    const money = (value: number, digits = 2) => `${value.toFixed(digits)} X`

    it('signs a cost and drops the sign when it rounds to zero', () => {
        expect(costText(28.4, money)).toBe('-28.4 X')
        expect(costText(0, money)).toBe('0.0 X')
        expect(costText(0.04, money)).toBe('0.0 X')
    })
})
