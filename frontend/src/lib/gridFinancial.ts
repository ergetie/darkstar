import type {
    BatteryBenchmarkDay,
    BatteryBenchmarkResponse,
    ConfigResponse,
    CostSeriesResponse,
    EnergyRangeResponse,
    GridOnlyComparison,
} from './api'
import { shiftedYmdLocal } from './time'

/** Pure helpers of the Grid & Financial card: period handling, figures, LED split, audit rows. */

export type PeriodSel = 'today' | 'yesterday' | 'week' | 'month' | 'custom'

/** Number of cells of the import/export LED bar. */
export const LED_CELLS = 12

// ---- periods and dates ----

/** Computes the default {start, end} date-picker values for a given period, relative to `now`. */
export function getDefaultDatesForPeriod(
    prevPeriod: PeriodSel,
    now: Date = new Date(),
): { start: string; end: string } {
    // Local calendar dates, not the UTC date: at 00:30 local the UTC date is still yesterday.
    const todayStr = shiftedYmdLocal(now, 0)

    switch (prevPeriod) {
        case 'today':
            return { start: shiftedYmdLocal(now, -1), end: todayStr }
        case 'yesterday':
            return { start: shiftedYmdLocal(now, -1), end: shiftedYmdLocal(now, -1) }
        case 'week':
            return { start: shiftedYmdLocal(now, -7), end: todayStr }
        case 'month':
            return { start: shiftedYmdLocal(now, -30), end: todayStr }
        default:
            return { start: shiftedYmdLocal(now, -7), end: todayStr }
    }
}

/** Pure predicate for a custom date range: both dates present and end >= start. */
export function isValidDateRange(start: string, end: string): boolean {
    if (!start || !end) return false
    return new Date(end) >= new Date(start)
}

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']

/** Year, month (1-12) and day of a YYYY-MM-DD string, read by parts so no timezone shift can happen. */
function parseYmd(value: string): { year: number; month: number; day: number } | null {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
    if (!match) return null
    const month = Number(match[2])
    const day = Number(match[3])
    if (month < 1 || month > 12 || day < 1 || day > 31) return null
    return { year: Number(match[1]), month, day }
}

/** "DEC 01–07", "NOV 28–DEC 04" or, for a single day, "DEC 01". Falls back to "CUSTOM" for unreadable dates. */
export function formatCustomRangeLabel(start: string, end: string): string {
    const from = parseYmd(start)
    const to = parseYmd(end)
    if (!from || !to) return 'CUSTOM'
    const pad = (n: number) => String(n).padStart(2, '0')
    const head = `${MONTHS[from.month - 1]} ${pad(from.day)}`
    if (from.year === to.year && from.month === to.month && from.day === to.day) return head
    if (from.year === to.year && from.month === to.month) return `${head}–${pad(to.day)}`
    return `${head}–${MONTHS[to.month - 1]} ${pad(to.day)}`
}

/** Text of the timeframe button for the applied period. */
export function periodButtonLabel(period: PeriodSel, start: string, end: string): string {
    switch (period) {
        case 'today':
            return 'TODAY'
        case 'yesterday':
            return 'YESTERDAY'
        case 'week':
            return '7D'
        case 'month':
            return '30D'
        default:
            return formatCustomRangeLabel(start, end)
    }
}

/** Long name of a period for the drawer title. */
export function periodLongLabel(period: PeriodSel, start: string, end: string): string {
    return period === 'custom' ? formatCustomRangeLabel(start, end) : periodButtonLabel(period, start, end)
}

// ---- range figures ----

/** The energy-range figures the card uses, with absent optional fields defaulted. */
export type RangeData = {
    import_cost_sek: number
    avg_import_spot_sek_kwh: number | null
    avg_import_price_sek_kwh: number | null
    export_revenue_sek: number
    grid_charge_cost_sek: number
    fixed_fees_sek: number
    net_cost_sek: number
    battery_wear_cost_sek: number
    net_cost_incl_wear_sek: number
    grid_import_kwh: number
    grid_export_kwh: number
    battery_charge_kwh: number
    battery_discharge_kwh: number
    ev_charging_kwh: number
    ev_cost_sek: number
    ev_solar_share: number | null
    /** Slots in which the EV charger energy was not measured (0 placeholder in ev_charging_kwh). */
    ev_unmeasured_slots: number
}

export function normalizeRange(data: EnergyRangeResponse): RangeData {
    return {
        import_cost_sek: data.import_cost_sek,
        avg_import_spot_sek_kwh: data.avg_import_spot_sek_kwh ?? null,
        avg_import_price_sek_kwh: data.avg_import_price_sek_kwh ?? null,
        export_revenue_sek: data.export_revenue_sek,
        grid_charge_cost_sek: data.grid_charge_cost_sek,
        fixed_fees_sek: data.fixed_fees_sek ?? 0,
        net_cost_sek: data.net_cost_sek,
        battery_wear_cost_sek: data.battery_wear_cost_sek,
        net_cost_incl_wear_sek: data.net_cost_incl_wear_sek,
        grid_import_kwh: data.grid_import_kwh,
        grid_export_kwh: data.grid_export_kwh,
        battery_charge_kwh: data.battery_charge_kwh ?? 0,
        battery_discharge_kwh: data.battery_discharge_kwh ?? 0,
        ev_charging_kwh: data.ev_charging_kwh ?? 0,
        ev_cost_sek: data.ev_cost_sek ?? 0,
        ev_solar_share: data.ev_solar_share ?? null,
        // The backend keys unmeasured slots by component; the EV charger is `ev`.
        ev_unmeasured_slots: data.unmeasured_slots_by_component?.ev ?? 0,
    }
}

/** A cost with the paying sign, e.g. "-28.4" plus unit; an amount that rounds to zero has no sign. */
export function costText(cost: number, money: (value: number, digits?: number) => string): string {
    return `${cost >= 0.05 ? '-' : ''}${money(Math.max(0, cost), 1)}`
}

export type Tone = 'good' | 'bad' | 'muted'

/** Net cost shown as the app does everywhere: paying is "-" in bad, earning "+" in good. */
export function signedNet(value: number): { sign: '-' | '+'; text: string; tone: 'good' | 'bad' } {
    const paying = value > 0
    return { sign: paying ? '-' : '+', text: Math.abs(value).toFixed(2), tone: paying ? 'bad' : 'good' }
}

/** DS versus grid-only saving: a saving is "+" good, a worse result "−" bad, zero neutral. */
export function signedSaving(value: number): { sign: '+' | '−' | ''; tone: Tone } {
    if (value > 0) return { sign: '+', tone: 'good' }
    if (value < 0) return { sign: '−', tone: 'bad' }
    return { sign: '', tone: 'muted' }
}

// ---- grid-only comparison ----

export type AvailableComparison = Extract<GridOnlyComparison, { status: 'available' | 'partial' }>

/** The comparison when it has amounts (available or partial), otherwise null. */
export function usableComparison(series: CostSeriesResponse | null): AvailableComparison | null {
    const gridOnly = series?.grid_only_comparison
    return gridOnly && (gridOnly.status === 'available' || gridOnly.status === 'partial') ? gridOnly : null
}

/** Saving as a share of the grid-only bill (energy plus wear); null when that bill is not positive. */
export function savingsPercent(comparison: AvailableComparison): number | null {
    const base = comparison.grid_only_cost_sek + comparison.grid_only_wear_cost_sek
    if (!(base > 0)) return null
    return Math.round((comparison.saving_sek / base) * 100)
}

/** "SAVED 22%" or "COST 5% MORE"; null when there is no percentage. */
export function savingsChipText(comparison: AvailableComparison): string | null {
    const pct = savingsPercent(comparison)
    if (pct == null) return null
    return comparison.saving_sek < 0 ? `COST ${Math.abs(pct)}% MORE` : `SAVED ${pct}%`
}

/** Share of the period's slots a partial comparison covers, floored and never 100%; null when complete. */
export function partialCoveragePercent(comparison: AvailableComparison | null): number | null {
    const coverage = comparison?.coverage
    if (comparison?.status !== 'partial' || !coverage || coverage.total_slots <= 0) return null
    return Math.min(99, Math.floor((coverage.covered_slots / coverage.total_slots) * 100))
}

/** Short reason shown in the KPI when there is no comparison amount; the long text lives in the drawer. */
export function comparisonUnavailableText(gridOnly: GridOnlyComparison | undefined, error: boolean): string | null {
    if (gridOnly?.status === 'no_data' || gridOnly?.status === 'unavailable') {
        return gridOnly.reason === 'no_completed_observations' ? 'NO SLOTS YET' : 'NO USABLE DATA'
    }
    if (error) return 'CHART FAILED'
    if (!gridOnly) return 'NOT AVAILABLE'
    return null
}

/** Full sentence for a comparison without amounts. */
export function comparisonUnavailableSentence(gridOnly: GridOnlyComparison): string {
    return gridOnly.reason === 'no_completed_observations'
        ? 'No completed slots are available yet.'
        : 'No usable recorded inputs are available for this period.'
}

// ---- LED bar ----

export type LedCell = 'import' | 'export' | 'off'

/**
 * Cells of the import/export bar: import fills from the left, export from the right, in proportion to
 * import share of (import + export). Any non-zero flow gets at least one cell; no flow lights nothing.
 */
export function ledCells(importKwh: number | null, exportKwh: number | null, count = LED_CELLS): LedCell[] {
    const imp = Math.max(0, importKwh ?? 0)
    const exp = Math.max(0, exportKwh ?? 0)
    const total = imp + exp
    if (!(total > 0)) return Array.from({ length: count }, () => 'off')
    let importCells = Math.round((imp / total) * count)
    if (imp > 0 && exp > 0) importCells = Math.min(count - 1, Math.max(1, importCells))
    else importCells = imp > 0 ? count : 0
    return Array.from({ length: count }, (_, i) => (i < importCells ? 'import' : 'export'))
}

// ---- EV ----

export type EvState = 'active' | 'idle' | 'unmeasured'

/** The EV pill and drawer section are shown with a charger configured or when EV energy exists. */
export function evVisible(hasEvCharger: boolean, range: RangeData | null): boolean {
    return hasEvCharger || (range?.ev_charging_kwh ?? 0) > 0
}

/** Energy flowing, nothing flowing, or nothing measured (never a fake 0 for unmeasured slots). */
export function evState(range: RangeData): EvState {
    if (range.ev_charging_kwh > 0) return 'active'
    return range.ev_unmeasured_slots > 0 ? 'unmeasured' : 'idle'
}

// ---- tariff and battery audit ----

export type PricingSetting = { key: string; label: string; kind: 'price' | 'text'; value: number | string }

/** Current tariff settings (excl. VAT). Rows whose input is missing are left out. */
export function tariffRows(pricing: ConfigResponse['pricing'] | undefined): PricingSetting[] {
    if (!pricing) return []
    const rows: PricingSetting[] = []
    const fee = pricing.grid_transfer_fee_sek
    if (pricing.transfer_fee_mode === 'time_of_use') {
        rows.push({ key: 'transfer', label: 'Grid transfer fee', kind: 'text', value: 'time of use' })
        if (typeof fee === 'number')
            rows.push({ key: 'transfer-base', label: 'Base transfer fee', kind: 'price', value: fee })
    } else if (typeof fee === 'number') {
        rows.push({ key: 'transfer', label: 'Grid transfer fee', kind: 'price', value: fee })
    }
    if (typeof pricing.energy_tax_sek === 'number') {
        rows.push({ key: 'tax', label: 'Energy tax', kind: 'price', value: pricing.energy_tax_sek })
    }
    if (typeof pricing.supplier_markup_sek_kwh === 'number' && pricing.supplier_markup_sek_kwh !== 0) {
        rows.push({ key: 'markup', label: 'Supplier markup', kind: 'price', value: pricing.supplier_markup_sek_kwh })
    }
    if (typeof pricing.vat_percent === 'number') {
        rows.push({ key: 'vat', label: 'VAT', kind: 'text', value: `${pricing.vat_percent}%` })
    }
    return rows
}

/** Installed battery capacity from the config, null when unset or not positive. */
export function batteryCapacityKwh(config: ConfigResponse | null | undefined): number | null {
    const capacity = config?.battery?.capacity_kwh ?? config?.system?.battery?.capacity_kwh
    return typeof capacity === 'number' && capacity > 0 ? capacity : null
}

/** Full cycles = (charged + discharged) / 2 / capacity. */
export function batteryCycles(chargeKwh: number, dischargeKwh: number, capacityKwh: number): number {
    return (chargeKwh + dischargeKwh) / 2 / capacityKwh
}

/** Cost of one full cycle; cycles times this equals the period's battery wear cost. */
export function costPerCycle(cycleCostPerKwh: number, capacityKwh: number): number {
    return cycleCostPerKwh * capacityKwh
}

/** Average export price; null when nothing was exported. */
export function avgExportPrice(exportRevenue: number, exportKwh: number): number | null {
    return exportKwh > 0 ? exportRevenue / exportKwh : null
}

/** Average EV cost per kWh; null without EV energy. */
export function evAvgCost(evCost: number, evKwh: number): number | null {
    return evKwh > 0 ? evCost / evKwh : null
}

/** EV grid cost as a share of the grid import cost, in percent; null without import cost. */
export function evShareOfImportCost(evCost: number, importCost: number): number | null {
    return importCost > 0 ? Math.round((evCost / importCost) * 100) : null
}

// ---- hindsight benchmark ----

export const BENCHMARK_REASONS: Record<string, string> = {
    not_finished: 'day not finished',
    incomplete_day: 'missing recorded slots',
    not_clean_recording: 'not recorded from power history',
    missing_values: 'missing recorded values',
    capacity_mismatch: 'battery capacity does not match recorded flows',
    stock_out_of_range: 'stored energy outside battery capacity',
    solver_not_optimal: 'hindsight solve did not finish',
    infeasible_with_recorded_limits: 'hindsight plan not possible even with recorded limits',
    solver_time_limit: 'hindsight solve ran out of time',
    error: 'benchmark error',
}

const BENCHMARK_RELAXED_LIMITS: Record<string, string> = {
    grid_import: 'grid import',
    grid_export: 'grid export',
    inverter_ac: 'inverter AC',
    export_floor: 'export floor',
}

export function benchmarkWarningText(day: BatteryBenchmarkDay, warning: string): string {
    switch (warning) {
        case 'capacity_mismatch':
            return 'battery capacity may not match recorded flows'
        case 'unverified_slots':
            return `${day.unverified_slots} of ${day.day_slots} slots not verified`
        case 'partial_slots':
            return `${day.partial_slots} of ${day.day_slots} slots with a device not measured`
        case 'stock_clamped':
            return 'stored energy outside battery capacity, clamped'
        case 'limits_relaxed': {
            const limits = (day.relaxed_limits ?? []).map((limit) => BENCHMARK_RELAXED_LIMITS[limit] ?? limit)
            return limits.length > 0
                ? `hindsight limits raised to recorded ${limits.join(', ')}`
                : 'hindsight limits raised to recorded values'
        }
        default:
            return warning
    }
}

export type HindsightView = {
    totals: BatteryBenchmarkResponse['totals']
    excludedDays: BatteryBenchmarkDay[]
    warningDays: BatteryBenchmarkDay[]
    /** kWh the battery ended fuller than it started, when that is why the score is missing. */
    fullerKwh: number | null
    /** Why nothing was scored; null when at least one day was. */
    emptyReason: string | null
}

/** Hindsight figures for a finished period; null for Today or when nothing was benchmarked. */
export function hindsightView(period: PeriodSel, benchmark: BatteryBenchmarkResponse | null): HindsightView | null {
    if (period === 'today' || !benchmark || benchmark.totals.days_total <= 0) return null
    const totals = benchmark.totals
    const excludedDays = benchmark.days.filter((day) => day.status !== 'scored')
    const warningDays = benchmark.days.filter((day) => day.status === 'scored' && day.warnings.length > 0)
    const fullerKwh =
        totals.days_scored > 0 && totals.score == null && totals.stored_change_kwh >= 0.05
            ? totals.stored_change_kwh
            : null
    const emptyReason =
        totals.days_scored === 0 ? (BENCHMARK_REASONS[excludedDays[0]?.reason ?? ''] ?? 'no scored days yet') : null
    return { totals, excludedDays, warningDays, fullerKwh, emptyReason }
}

// ---- chart readout ----

/** Compact signed amount for the scrub readout: "−171", "+8.4"; a positive cost is paying ("−"). */
export function readoutAmount(cost: number): string {
    const sign = cost > 0 ? '−' : cost < 0 ? '+' : ''
    const abs = Math.abs(cost)
    return `${sign}${abs >= 100 ? abs.toFixed(0) : abs.toFixed(1)}`
}
