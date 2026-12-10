import React, { useState, useEffect, useCallback } from 'react'
import {
    ArrowDownToLine,
    ArrowUpFromLine,
    Sun,
    Zap,
    Activity,
    DollarSign,
    Droplets,
    BatteryCharging,
    Loader2,
} from 'lucide-react'
import Card from './Card'
import {
    Api,
    type ConfigResponse,
    type LoadBalancerStatusResponse,
    type CostSeriesResponse,
    type BatteryBenchmarkDay,
    type BatteryBenchmarkResponse,
} from '../lib/api'
import { useSocket } from '../lib/hooks'
import { useCurrencyFormat } from '../lib/currency'
import { useEvChargers } from '../lib/useEvChargers'
import EVChargerCard from './EVChargingCard'
import CostSeriesChart from './CostSeriesChart'
import { formatPrice } from './ChartCard.logic'
import { buildExclusionNotes, buildPartialNotes } from '../lib/costExclusion'
import { formatHour, shiftedYmdLocal, ymdLocal } from '../lib/time'
import { displayTimeZone } from '../lib/timezone'

// --- Types ---
interface GridCardProps {
    netCost: number | null
    importKwh: number | null
    exportKwh: number | null
    hasEvCharger?: boolean
}

interface ResourcesCardProps {
    pvActual: number | null
    pvForecast: number | null
    pvSourceLabel?: string | null
    pvSourceActive?: boolean
    loadActual: number | null
    loadAvg: number | null
    waterKwh: number | null
    evChargingKwh?: number | null
    hasSolar?: boolean
    hasBattery?: boolean
    hasWaterHeater?: boolean
    hasEvCharger?: boolean
    batteryCapacity?: number | null
    config?: ConfigResponse | null
}

// --- Helper Components ---
const ProgressBar = ({ value, total, colorClass }: { value: number; total: number; colorClass: string }) => {
    const pct = total > 0 ? Math.min(100, (value / total) * 100) : 0
    return (
        <div className="h-1.5 w-full bg-surface2 rounded-full overflow-hidden flex">
            <div
                className={`h-full rounded-full transition-all duration-1000 ${colorClass}`}
                style={{ width: `${pct}%` }}
            />
        </div>
    )
}

type PeriodSel = 'today' | 'yesterday' | 'week' | 'month' | 'custom'

/** Computes the default {start, end} date-picker values for a given period, relative to `now`. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function getDefaultDatesForPeriod(
    prevPeriod: PeriodSel,
    now: Date = new Date(),
): { start: string; end: string } {
    // Local calendar dates, not the UTC date: at 00:30 local the UTC date is still yesterday.
    const todayStr = shiftedYmdLocal(now, 0)

    switch (prevPeriod) {
        case 'today':
            // Use yesterday to today
            return { start: shiftedYmdLocal(now, -1), end: todayStr }
        case 'yesterday':
            // Single day - yesterday
            return { start: shiftedYmdLocal(now, -1), end: shiftedYmdLocal(now, -1) }
        case 'week':
            // 7 days ago to today
            return { start: shiftedYmdLocal(now, -7), end: todayStr }
        case 'month':
            // 30 days ago to today
            return { start: shiftedYmdLocal(now, -30), end: todayStr }
        default:
            // Default to 7 days
            return { start: shiftedYmdLocal(now, -7), end: todayStr }
    }
}

const BENCHMARK_REASONS: Record<string, string> = {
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

function benchmarkWarningText(day: BatteryBenchmarkDay, warning: string): string {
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

function useDismissOnOutside(open: boolean, close: () => void, ref: React.RefObject<HTMLDivElement | null>) {
    useEffect(() => {
        if (!open) return
        const onPointer = (e: PointerEvent) => {
            if (!ref.current?.contains(e.target as Node)) close()
        }
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') close()
        }
        document.addEventListener('pointerdown', onPointer)
        document.addEventListener('keydown', onKey)
        return () => {
            document.removeEventListener('pointerdown', onPointer)
            document.removeEventListener('keydown', onKey)
        }
    }, [open, close, ref])
}

/** Pure predicate for a custom date range: both dates present and end >= start. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function isValidDateRange(start: string, end: string): boolean {
    if (!start || !end) return false
    return new Date(end) >= new Date(start)
}

// --- Domain Cards ---

export function GridDomain({ netCost, importKwh, exportKwh, hasEvCharger = false }: GridCardProps) {
    const { money, moneyUnit, priceUnit } = useCurrencyFormat()
    const [period, setPeriod] = useState<'today' | 'yesterday' | 'week' | 'month' | 'custom'>('today')
    const [previousPeriod, setPreviousPeriod] = useState<'today' | 'yesterday' | 'week' | 'month'>('today')
    const [startDate, setStartDate] = useState<string>('')
    const [endDate, setEndDate] = useState<string>('')
    const [dateError, setDateError] = useState<string | null>(null)
    const [fetchError, setFetchError] = useState<string | null>(null)
    const [rangeData, setRangeData] = useState<{
        import_cost_sek: number
        avg_import_spot_sek_kwh: number | null
        avg_import_price_sek_kwh: number | null
        export_revenue_sek: number
        grid_charge_cost_sek: number
        self_consumption_savings_sek: number
        fixed_fees_sek: number
        net_cost_sek: number
        battery_wear_cost_sek: number
        net_cost_incl_wear_sek: number
        grid_import_kwh: number
        grid_export_kwh: number
        ev_charging_kwh: number
        ev_cost_sek: number
        ev_solar_share: number | null
        slot_count: number
    } | null>(null)
    const [loading, setLoading] = useState(true)
    const [costSeries, setCostSeries] = useState<CostSeriesResponse | null>(null)
    const [costSeriesError, setCostSeriesError] = useState(false)
    const [comparisonInfoOpen, setComparisonInfoOpen] = useState(false)
    const comparisonInfoRef = React.useRef<HTMLDivElement>(null)
    const closeComparisonInfo = useCallback(() => setComparisonInfoOpen(false), [])
    useDismissOnOutside(comparisonInfoOpen, closeComparisonInfo, comparisonInfoRef)
    const [benchmark, setBenchmark] = useState<BatteryBenchmarkResponse | null>(null)
    const [benchmarkInfoOpen, setBenchmarkInfoOpen] = useState(false)
    const benchmarkInfoRef = React.useRef<HTMLDivElement>(null)
    const closeBenchmarkInfo = useCallback(() => setBenchmarkInfoOpen(false), [])
    useDismissOnOutside(benchmarkInfoOpen, closeBenchmarkInfo, benchmarkInfoRef)

    // Validation helper for custom date range: pure predicate lives in isValidDateRange,
    // this wrapper only adds the setDateError side effect.
    const validateDateRange = (start: string, end: string): boolean => {
        if (!start || !end) return false
        const valid = isValidDateRange(start, end)
        setDateError(valid ? null : 'End date must be after start date')
        return valid
    }

    // Fetch data when period changes
    useEffect(() => {
        let cancelled = false

        const fetchData = async () => {
            if (period === 'custom' && (!startDate || !endDate)) {
                // Wait for both dates to be set
                setLoading(false)
                return
            }

            if (period === 'custom' && !validateDateRange(startDate, endDate)) {
                setLoading(false)
                return
            }

            setCostSeries(null)
            setCostSeriesError(false)
            setBenchmark(null)
            try {
                setFetchError(null)
                const [seriesResult, rangeResult] = await Promise.allSettled([
                    Api.energyCostSeries(period, startDate, endDate),
                    Api.energyRange(period, startDate, endDate),
                ])
                if (cancelled) return
                setCostSeries(seriesResult.status === 'fulfilled' ? seriesResult.value : null)
                setCostSeriesError(seriesResult.status === 'rejected')
                const seriesValue = seriesResult.status === 'fulfilled' ? seriesResult.value : null
                // Hindsight scores finished days only; Today has none.
                if (period !== 'today' && seriesValue?.start_date && seriesValue.end_date) {
                    Api.batteryBenchmark(seriesValue.start_date, seriesValue.end_date)
                        .then((value) => {
                            if (!cancelled) setBenchmark(value)
                        })
                        .catch(() => {
                            if (!cancelled) setBenchmark(null)
                        })
                }
                if (rangeResult.status === 'rejected') throw rangeResult.reason
                const data = rangeResult.value
                if (!cancelled) {
                    setRangeData({
                        import_cost_sek: data.import_cost_sek,
                        avg_import_spot_sek_kwh: data.avg_import_spot_sek_kwh ?? null,
                        avg_import_price_sek_kwh: data.avg_import_price_sek_kwh ?? null,
                        export_revenue_sek: data.export_revenue_sek,
                        grid_charge_cost_sek: data.grid_charge_cost_sek,
                        self_consumption_savings_sek: data.self_consumption_savings_sek,
                        fixed_fees_sek: data.fixed_fees_sek ?? 0,
                        net_cost_sek: data.net_cost_sek,
                        battery_wear_cost_sek: data.battery_wear_cost_sek,
                        net_cost_incl_wear_sek: data.net_cost_incl_wear_sek,
                        grid_import_kwh: data.grid_import_kwh,
                        grid_export_kwh: data.grid_export_kwh,
                        ev_charging_kwh: data.ev_charging_kwh ?? 0,
                        ev_cost_sek: data.ev_cost_sek ?? 0,
                        ev_solar_share: data.ev_solar_share ?? null,
                        slot_count: data.slot_count,
                    })
                }
            } catch (err) {
                if (!cancelled) {
                    setRangeData(null)
                    setFetchError(err instanceof Error ? err.message : 'Failed to fetch energy data')
                }
            } finally {
                if (!cancelled) setLoading(false)
            }
        }

        fetchData()

        return () => {
            cancelled = true
        }
    }, [period, startDate, endDate])

    // Use range data for display, fallback to props for "today"
    const displayNetCost = rangeData?.net_cost_sek ?? netCost
    const displayImport = rangeData?.grid_import_kwh ?? importKwh
    const displayExport = rangeData?.grid_export_kwh ?? exportKwh
    const isPositive = (displayNetCost ?? 0) <= 0

    const gridOnly = costSeries?.grid_only_comparison
    const comparison = gridOnly && (gridOnly.status === 'available' || gridOnly.status === 'partial') ? gridOnly : null
    const coverage = comparison?.coverage
    const partialCoverage =
        comparison?.status === 'partial' && coverage && coverage.total_slots > 0
            ? {
                  ...coverage,
                  percent: Math.min(99, Math.floor((coverage.covered_slots / coverage.total_slots) * 100)),
              }
            : null
    const comparisonTone = comparison
        ? comparison.saving_sek > 0
            ? 'text-good'
            : comparison.saving_sek < 0
              ? 'text-bad'
              : 'text-muted'
        : 'text-muted'
    const comparisonSign = comparison ? (comparison.saving_sek > 0 ? '+' : comparison.saving_sek < 0 ? '−' : '') : ''
    // Labels use the browser timezone; the comparison buckets stay in `time_axis.timezone`.
    const throughLabel = comparison
        ? `${ymdLocal(new Date(comparison.through))} ${formatHour(comparison.through)}`
        : null
    const exclusionNotes = buildExclusionNotes(comparison?.excluded_spans)
    const partialNotes = buildPartialNotes(comparison?.partial_spans, displayTimeZone())

    const hindsight = period !== 'today' && benchmark && benchmark.totals.days_total > 0 ? benchmark.totals : null
    const excludedDays = benchmark?.days.filter((day) => day.status !== 'scored') ?? []
    const warningDays = benchmark?.days.filter((day) => day.status === 'scored' && day.warnings.length > 0) ?? []
    const fullerKwh =
        hindsight && hindsight.days_scored > 0 && hindsight.score == null && hindsight.stored_change_kwh >= 0.05
            ? hindsight.stored_change_kwh
            : null
    const hindsightEmptyReason =
        hindsight && hindsight.days_scored === 0
            ? (BENCHMARK_REASONS[excludedDays[0]?.reason ?? ''] ?? 'no scored days yet')
            : null

    const periods = [
        { key: 'today', label: 'Today' },
        { key: 'yesterday', label: 'Yesterday' },
        { key: 'week', label: '7d' },
        { key: 'month', label: '30d' },
        { key: 'custom', label: 'Custom' },
    ] as const

    return (
        <Card className="p-4 flex flex-col h-full relative overflow-hidden group">
            <div className={`absolute inset-0 opacity-[0.03] ${isPositive ? 'bg-good' : 'bg-bad'}`} />

            {/* Header */}
            <div className="flex items-center gap-2 mb-2 relative z-10">
                <div className={`p-1.5 rounded-lg ${isPositive ? 'bg-good/10 text-good' : 'bg-bad/10 text-bad'}`}>
                    <DollarSign className="h-4 w-4" />
                </div>
                <span className="text-sm font-medium text-text">Grid & Financial</span>
            </div>

            {/* Period Toggle */}
            <div className="flex w-full mb-2 relative z-10 rounded-ds-sm border border-line/30 bg-surface2/50 p-0.5 gap-0.5">
                {periods.map((p) => (
                    <button
                        key={p.key}
                        onClick={() => {
                            // Store previous period before switching (for Custom default dates)
                            if (p.key === 'custom') {
                                setPreviousPeriod(period === 'custom' ? previousPeriod : period)
                                const defaults = getDefaultDatesForPeriod(period === 'custom' ? previousPeriod : period)
                                setStartDate(defaults.start)
                                setEndDate(defaults.end)
                                setDateError(null)
                                setFetchError(null)
                            } else {
                                setStartDate('')
                                setEndDate('')
                                setDateError(null)
                                setFetchError(null)
                            }
                            setPeriod(p.key)
                            setLoading(true)
                        }}
                        className={`flex-auto whitespace-nowrap px-2 py-1 text-[10px] font-medium rounded-ds-sm transition ${
                            period === p.key
                                ? 'bg-accent/20 text-accent'
                                : 'text-muted hover:text-text hover:bg-surface2'
                        }`}
                    >
                        {p.label}
                    </button>
                ))}
            </div>

            {/* Custom Date Range Inputs */}
            {period === 'custom' && (
                <div className="flex items-center gap-2 mb-2 relative z-10">
                    <input
                        type="date"
                        value={startDate}
                        onChange={(e) => {
                            setStartDate(e.target.value)
                            if (endDate) validateDateRange(e.target.value, endDate)
                        }}
                        className="bg-surface2/50 border border-line/30 rounded px-2 py-0.5 text-[9px] text-text focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                    <span className="text-muted text-[9px]">to</span>
                    <input
                        type="date"
                        value={endDate}
                        onChange={(e) => {
                            setEndDate(e.target.value)
                            if (startDate) validateDateRange(startDate, e.target.value)
                        }}
                        className="bg-surface2/50 border border-line/30 rounded px-2 py-0.5 text-[9px] text-text focus:outline-none focus:ring-1 focus:ring-accent"
                    />
                </div>
            )}
            {dateError && <div className="text-[9px] text-bad mb-2 relative z-10">{dateError}</div>}
            {fetchError && <div className="text-[9px] text-bad mb-2 relative z-10">Error: {fetchError}</div>}

            {/* Big Metric: Net Cost */}
            <div className={`mb-3 relative ${comparisonInfoOpen || benchmarkInfoOpen ? 'z-30' : 'z-10'}`}>
                <div className="text-[10px] text-muted uppercase tracking-wider mb-0.5">
                    {period === 'custom'
                        ? 'Actual electricity cost · Custom Period'
                        : `Actual electricity cost · ${
                              period === 'today'
                                  ? 'Today'
                                  : period === 'yesterday'
                                    ? 'Yesterday'
                                    : period === 'week'
                                      ? '7 Days'
                                      : '30 Days'
                          }`}
                </div>
                <div className="flex items-baseline gap-1">
                    <span
                        className={`text-2xl font-bold ${loading ? 'opacity-50' : ''} ${isPositive ? 'text-good' : 'text-bad'}`}
                    >
                        {displayNetCost != null
                            ? `${displayNetCost > 0 ? '-' : '+'}${Math.abs(displayNetCost).toFixed(2)}`
                            : '—'}
                    </span>
                    {moneyUnit && <span className="text-xs text-muted">{moneyUnit}</span>}
                </div>
                {rangeData != null && (
                    <div className="flex items-baseline gap-1 mt-0.5">
                        <span
                            className={`text-sm font-medium ${rangeData.net_cost_incl_wear_sek <= 0 ? 'text-good' : 'text-bad'} opacity-70`}
                        >
                            {rangeData.net_cost_incl_wear_sek > 0 ? '-' : '+'}
                            {Math.abs(rangeData.net_cost_incl_wear_sek).toFixed(2)}
                        </span>
                        <span className="text-[9px] text-muted">
                            {moneyUnit ? `${moneyUnit} ` : ''}incl. battery wear
                        </span>
                    </div>
                )}
                {comparison && (
                    <div ref={comparisonInfoRef} className="mt-2 relative z-30 text-[10px]">
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                            <span className="text-muted">DS vs grid-only</span>
                            <span className={`text-sm font-semibold tabular-nums ${comparisonTone}`}>
                                {comparisonSign}
                                {money(Math.abs(comparison.saving_sek), 2)}
                            </span>
                            {partialCoverage && (
                                <span className="text-muted tabular-nums">
                                    · {partialCoverage.percent}% of the period
                                </span>
                            )}
                            <button
                                type="button"
                                aria-expanded={comparisonInfoOpen}
                                aria-controls="grid-only-bill-details"
                                aria-label="Grid-only bill details"
                                onClick={() => setComparisonInfoOpen((open) => !open)}
                                className="px-1.5 py-0.5 rounded-ds-sm border border-line/30 text-muted hover:bg-surface2"
                            >
                                ⓘ
                            </button>
                        </div>
                        {comparisonInfoOpen && (
                            <div
                                id="grid-only-bill-details"
                                role="dialog"
                                aria-label="DS versus grid-only bill details"
                                className="absolute left-0 top-full z-30 mt-1 w-full max-w-full rounded-ds-sm border border-line bg-surface p-2 shadow-float text-muted"
                            >
                                <div>
                                    Same recorded consumption bought entirely from the grid at each slot's price,
                                    compared with actual import costs minus export income, including estimated battery
                                    wear.
                                </div>
                                <div className="mt-1">Whole-installation comparison, including solar and exports.</div>
                                <div className="mt-1">
                                    Grid-only electricity{' '}
                                    <span className="text-text tabular-nums">
                                        {money(comparison.grid_only_cost_sek, 2)}
                                    </span>
                                </div>
                                <div>
                                    Grid-only battery wear{' '}
                                    <span className="text-text tabular-nums">
                                        {money(comparison.grid_only_wear_cost_sek, 2)}
                                    </span>
                                </div>
                                <div className="mt-1">
                                    DS electricity{' '}
                                    <span className="text-text tabular-nums">
                                        {money(comparison.ds_electricity_cost_sek, 2)}
                                    </span>
                                </div>
                                <div>
                                    DS battery wear{' '}
                                    <span className="text-text tabular-nums">
                                        {money(comparison.ds_wear_cost_sek, 2)}
                                    </span>
                                </div>
                                <div>
                                    DS incl. battery wear{' '}
                                    <span className="text-text tabular-nums">{money(comparison.ds_cost_sek, 2)}</span>
                                </div>
                                <div className="mt-1">
                                    Completed through {throughLabel} · {comparison.coverage.covered_slots} of{' '}
                                    {comparison.coverage.total_slots} slots
                                    {comparison.coverage.excluded_slots > 0
                                        ? ` (${comparison.coverage.excluded_slots} excluded)`
                                        : ''}
                                </div>
                                {exclusionNotes.lines.length > 0 && (
                                    <div className="mt-1 text-warn" data-testid="excluded-reason-notes">
                                        {exclusionNotes.lines.map((line) => (
                                            <div key={line}>{line}</div>
                                        ))}
                                        {exclusionNotes.more && <div>{exclusionNotes.more}</div>}
                                    </div>
                                )}
                                {partialNotes.lines.length > 0 && (
                                    <div className="mt-1 text-warn" data-testid="partial-notes">
                                        {partialNotes.lines.map((line) => (
                                            <div key={line}>{line}</div>
                                        ))}
                                        {partialNotes.more && <div>{partialNotes.more}</div>}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                )}
                {hindsight && (
                    <div ref={benchmarkInfoRef} className="mt-1 relative z-30 text-[10px]">
                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                            <span className="text-muted">DS vs hindsight</span>
                            {hindsightEmptyReason ? (
                                <span className="text-muted" role="status">
                                    Not scored: {hindsightEmptyReason}
                                </span>
                            ) : (
                                <>
                                    <span
                                        className={`text-sm font-semibold tabular-nums ${hindsight.missed_sek > 0.005 ? 'text-bad' : 'text-muted'}`}
                                    >
                                        {hindsight.missed_sek > 0.005 ? '−' : ''}
                                        {money(Math.abs(hindsight.missed_sek), 2)}
                                    </span>
                                    {hindsight.score != null && (
                                        <span className="text-muted tabular-nums">
                                            · {Math.round(hindsight.score * 100)}%
                                        </span>
                                    )}
                                </>
                            )}
                            <span className="text-muted tabular-nums">
                                · {hindsight.days_scored}/{hindsight.days_total} days
                            </span>
                            {warningDays.length > 0 && (
                                <span
                                    className="text-warn"
                                    title="Some days have warnings, see details"
                                    aria-label="Hindsight warnings"
                                >
                                    ⚠
                                </span>
                            )}
                            <button
                                type="button"
                                aria-expanded={benchmarkInfoOpen}
                                aria-controls="hindsight-details"
                                aria-label="Hindsight benchmark details"
                                onClick={() => setBenchmarkInfoOpen((open) => !open)}
                                className="px-1.5 py-0.5 rounded-ds-sm border border-line/30 text-muted hover:bg-surface2"
                            >
                                ⓘ
                            </button>
                        </div>
                        {fullerKwh != null && !hindsightEmptyReason && (
                            <div className="text-muted" role="note">
                                Battery ended {fullerKwh.toFixed(1)} kWh fuller than it started; that value shows up the
                                next day
                            </div>
                        )}
                        {benchmarkInfoOpen && (
                            <div
                                id="hindsight-details"
                                role="dialog"
                                aria-label="DS versus hindsight details"
                                className="absolute left-0 top-full z-30 mt-1 w-full max-w-full rounded-ds-sm border border-line bg-surface p-2 shadow-float text-muted"
                            >
                                <div>
                                    Each finished day is compared with the best battery plan possible in hindsight: the
                                    same recorded consumption, solar and prices, ending with the same stored energy. The
                                    amount is what that plan would have saved over Darkstar&apos;s actual battery use,
                                    including battery wear. The percentage is the share of the best possible battery
                                    value that Darkstar achieved. Perfect knowledge of the day means 100% is not
                                    reachable.
                                </div>
                                {excludedDays.length > 0 && (
                                    <div className="mt-1">
                                        <div>Days not scored</div>
                                        {excludedDays.map((day) => (
                                            <div key={day.date} className="tabular-nums">
                                                {day.date}{' '}
                                                <span className="text-text">
                                                    {BENCHMARK_REASONS[day.reason ?? ''] ?? day.reason}
                                                </span>
                                                {day.reason === 'capacity_mismatch' &&
                                                    day.implied_capacity_kwh != null &&
                                                    ` (recorded ${day.implied_capacity_kwh.toFixed(1)} kWh, configured ${day.capacity_kwh.toFixed(1)} kWh)`}
                                            </div>
                                        ))}
                                    </div>
                                )}
                                {warningDays.length > 0 && (
                                    <div className="mt-1">
                                        <div className="text-warn">Warnings</div>
                                        {warningDays.flatMap((day) =>
                                            day.warnings.map((warning) => (
                                                <div key={`${day.date}-${warning}`} className="tabular-nums">
                                                    {day.date}{' '}
                                                    <span className="text-text">
                                                        {benchmarkWarningText(day, warning)}
                                                    </span>
                                                    {warning === 'capacity_mismatch' &&
                                                        day.implied_capacity_kwh != null &&
                                                        ` (recorded ${day.implied_capacity_kwh.toFixed(1)} kWh, configured ${day.capacity_kwh.toFixed(1)} kWh)`}
                                                </div>
                                            )),
                                        )}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                )}
                {gridOnly && (gridOnly.status === 'no_data' || gridOnly.status === 'unavailable') && (
                    <div className="mt-2 text-[10px] text-muted" role="status">
                        {gridOnly.reason === 'no_completed_observations'
                            ? 'No completed slots are available yet.'
                            : 'No usable recorded inputs are available for this period.'}
                    </div>
                )}
            </div>

            {/* Financial Breakdown: one row per figure, label left, amount right */}
            {rangeData && (
                <div className="flex flex-col gap-1 mb-2 relative z-10 text-[11px]">
                    <div className="p-1.5 rounded bg-surface2/30">
                        <div className="flex items-baseline justify-between gap-2">
                            <span className="text-muted">Grid Import</span>
                            <span className="text-bad font-medium tabular-nums whitespace-nowrap">
                                {`-${money(rangeData.import_cost_sek, 1)}`}
                            </span>
                        </div>
                        {/* EV sub-row: the EV's share of Grid Import. Shown whenever an EV charger is
                            configured (a zero cost and 0 kWh on idle ranges); also kept when historical EV
                            energy exists after the charger was removed. */}
                        {(hasEvCharger || rangeData.ev_charging_kwh > 0) && (
                            <div
                                className="flex items-baseline justify-between gap-2 mt-1 pl-3"
                                title="Grid import cost of EV charging in this period. Part of Grid Import above, not added to Net. Solar energy used by the EV is not given a price."
                            >
                                <span className="text-muted whitespace-nowrap">↳ of which EV</span>
                                <span className="flex items-baseline justify-end gap-1.5 min-w-0 flex-wrap">
                                    {rangeData.ev_charging_kwh > 0 ? (
                                        <>
                                            <span className="text-bad font-medium tabular-nums whitespace-nowrap">
                                                {`-${money(rangeData.ev_cost_sek, 1)}`}
                                            </span>
                                            <span className="text-muted tabular-nums whitespace-nowrap">
                                                {`${rangeData.ev_charging_kwh.toFixed(1)} kWh`}
                                            </span>
                                        </>
                                    ) : (
                                        <>
                                            <span className="text-muted font-medium tabular-nums whitespace-nowrap">
                                                {money(0, 0)}
                                            </span>
                                            <span className="text-muted tabular-nums whitespace-nowrap">0 kWh</span>
                                        </>
                                    )}
                                    {rangeData.ev_charging_kwh > 0 && rangeData.ev_solar_share != null && (
                                        <span
                                            className="text-good cursor-help whitespace-nowrap"
                                            title="Share of EV energy that came from solar. For information only; solar energy has no cost in the EV figure."
                                        >
                                            {`${Math.round(rangeData.ev_solar_share * 100)}% solar`}
                                        </span>
                                    )}
                                </span>
                            </div>
                        )}
                    </div>
                    {/* Import-kWh-weighted average prices: informational, not added to Net. */}
                    {(
                        [
                            {
                                label: 'Avg spot price (imported)',
                                title: 'Raw Nordpool spot price, weighted by imported kWh. No fees, tax or VAT.',
                                value: rangeData.avg_import_spot_sek_kwh,
                            },
                            {
                                label: 'Avg import price (all-in)',
                                title: 'Includes grid fees, energy tax, VAT and markups, weighted by imported kWh. Fixed fees are not included.',
                                value: rangeData.avg_import_price_sek_kwh,
                            },
                        ] as const
                    ).map((row) => (
                        <div
                            key={row.label}
                            className="flex items-baseline justify-between gap-2 p-1.5 rounded bg-surface2/30"
                        >
                            <span className="text-muted cursor-help" title={row.title}>
                                {row.label}
                            </span>
                            <span
                                className={`${row.value == null ? 'text-muted' : 'text-text'} font-medium tabular-nums whitespace-nowrap`}
                            >
                                {formatPrice(row.value, priceUnit())}
                            </span>
                        </div>
                    ))}
                    <div className="flex items-baseline justify-between gap-2 p-1.5 rounded bg-surface2/30">
                        <span
                            className="text-muted cursor-help"
                            title="Grid subscription and supplier yearly fee incl. VAT, prorated per day. Included in Net."
                        >
                            Fixed fees
                        </span>
                        <span className="text-bad font-medium tabular-nums whitespace-nowrap">
                            {`-${money(rangeData.fixed_fees_sek, 1)}`}
                        </span>
                    </div>
                    <div className="flex items-baseline justify-between gap-2 p-1.5 rounded bg-surface2/30">
                        <span className="text-muted">Export Rev</span>
                        <span className="text-good font-medium tabular-nums whitespace-nowrap">
                            {`+${money(rangeData.export_revenue_sek, 1)}`}
                        </span>
                    </div>
                    <div className="flex items-baseline justify-between gap-2 p-1.5 rounded bg-surface2/30">
                        <span
                            className="text-muted cursor-help"
                            title="Informational only. Battery charging costs are already included in Grid Import above and are not deducted again."
                        >
                            Battery Charge
                        </span>
                        <span className="text-bad font-medium tabular-nums whitespace-nowrap">
                            {`-${money(rangeData.grid_charge_cost_sek, 1)}`}
                        </span>
                    </div>
                    <div className="flex items-baseline justify-between gap-2 p-1.5 rounded bg-surface2/30">
                        <span className="text-muted">Battery Wear</span>
                        <span className="text-bad font-medium tabular-nums whitespace-nowrap">
                            {`-${money(rangeData.battery_wear_cost_sek, 1)}`}
                        </span>
                    </div>
                </div>
            )}

            {/* Cost chart: fills the remaining card height */}
            <div className="flex-1 flex flex-col relative z-10 mb-2">
                <CostSeriesChart
                    series={costSeries}
                    benchmark={period === 'today' ? null : benchmark}
                    loading={loading}
                    seriesError={costSeriesError}
                />
            </div>

            {/* Grid Flow Stats */}
            <div className="grid grid-cols-2 gap-2 relative z-10">
                <div className="p-2 rounded-lg bg-surface2/40 border border-line/30">
                    <div className="flex items-center gap-1.5 text-bad mb-1">
                        <ArrowDownToLine className="h-3 w-3" />
                        <span className="text-[10px]">Import</span>
                    </div>
                    <div className={`text-lg font-semibold text-text ${loading ? 'opacity-50' : ''}`}>
                        {displayImport?.toFixed(1) ?? '—'}{' '}
                        <span className="text-[10px] text-muted font-normal">kWh</span>
                    </div>
                </div>
                <div className="p-2 rounded-lg bg-surface2/40 border border-line/30">
                    <div className="flex items-center gap-1.5 text-good mb-1">
                        <ArrowUpFromLine className="h-3 w-3" />
                        <span className="text-[10px]">Export</span>
                    </div>
                    <div className={`text-lg font-semibold text-text ${loading ? 'opacity-50' : ''}`}>
                        {displayExport?.toFixed(1) ?? '—'}{' '}
                        <span className="text-[10px] text-muted font-normal">kWh</span>
                    </div>
                </div>
            </div>
        </Card>
    )
}

export function ResourcesDomain({
    pvActual,
    pvForecast,
    pvSourceLabel,
    pvSourceActive = false,
    loadActual,
    loadAvg,
    waterKwh,
    evChargingKwh,
    hasSolar = true,
    hasWaterHeater = true,
    hasEvCharger = false,
    config,
}: ResourcesCardProps) {
    const [activeTab, setActiveTab] = useState<'metrics' | 'ev'>(() => {
        try {
            const val = localStorage.getItem('darkstar-resources-tab')
            if (val === 'ev' || val === 'metrics') return val
        } catch (e) {
            console.error('Failed to read active tab from localStorage', e)
        }
        return 'metrics'
    })

    const handleTabChange = (tab: 'metrics' | 'ev') => {
        setActiveTab(tab)
        try {
            localStorage.setItem('darkstar-resources-tab', tab)
        } catch (e) {
            console.error('Failed to save active tab to localStorage', e)
        }
    }

    // A persisted 'ev' tab must never render when there's no EV charger to
    // show — guard at render time, not just by hiding the toggle button.
    const effectiveTab = hasEvCharger ? activeTab : 'metrics'

    return (
        <Card className="p-4 flex flex-col h-full relative overflow-hidden">
            <div className="absolute inset-0 bg-amber-500/[0.01]" />

            {/* Header */}
            <div className="flex items-center justify-between mb-4 relative z-10">
                <div className="flex items-center gap-2">
                    <div className="p-1.5 rounded-lg bg-accent/10 text-accent">
                        <Zap className="h-4 w-4" />
                    </div>
                    <span className="text-sm font-medium text-text">Energy Resources</span>
                </div>
                {hasEvCharger && (
                    <div className="flex items-center bg-surface-elevated rounded-lg p-0.5 text-[10px] font-medium border border-line/20">
                        <button
                            onClick={() => handleTabChange('metrics')}
                            className={`px-2 py-1 rounded-md transition-all ${
                                activeTab === 'metrics'
                                    ? 'bg-accent text-on-accent font-semibold'
                                    : 'text-muted hover:text-text'
                            }`}
                        >
                            Metrics
                        </button>
                        <button
                            onClick={() => handleTabChange('ev')}
                            className={`px-2 py-1 rounded-md transition-all ${
                                activeTab === 'ev'
                                    ? 'bg-accent text-on-accent font-semibold'
                                    : 'text-muted hover:text-text'
                            }`}
                        >
                            EV
                        </button>
                    </div>
                )}
            </div>

            {effectiveTab === 'metrics' ? (
                <div className="space-y-4 relative z-10">
                    {/* PV Section - conditional on hasSolar */}
                    {hasSolar && (
                        <div>
                            <div className="flex items-center justify-between mb-1">
                                <div className="flex items-center gap-1.5 text-[11px] text-accent">
                                    <Sun className="h-3 w-3" />
                                    <span>Solar Production</span>
                                </div>
                                <div className="text-[10px] text-muted">
                                    <span className="text-text font-medium">{pvActual?.toFixed(1) ?? '—'}</span>
                                    <span className="mx-1">/</span>
                                    {pvForecast?.toFixed(1) ?? '—'} kWh
                                </div>
                            </div>
                            {pvSourceLabel && (
                                <div className="mb-1 flex justify-end">
                                    <span
                                        className={`rounded-full border px-2 py-0.5 text-[9px] ${
                                            pvSourceActive
                                                ? 'border-emerald-400/30 bg-emerald-400/10 text-emerald-300'
                                                : 'border-sky-400/30 bg-sky-400/10 text-sky-300'
                                        }`}
                                    >
                                        {pvSourceLabel}
                                    </span>
                                </div>
                            )}
                            <ProgressBar value={pvActual ?? 0} total={pvForecast ?? 1} colorClass="bg-accent" />
                        </div>
                    )}

                    {/* Load Section - always displayed */}
                    <div>
                        <div className="flex items-center justify-between mb-1">
                            <div className="flex items-center gap-1.5 text-[11px] text-house">
                                <Activity className="h-3 w-3" />
                                <span>House Load</span>
                            </div>
                            <div className="text-[10px] text-muted">
                                <span className="text-text font-medium">{loadActual?.toFixed(1) ?? '—'}</span>
                                <span className="mx-1">/</span>
                                {loadAvg?.toFixed(1) ?? '—'} kWh
                            </div>
                        </div>
                        <ProgressBar value={loadActual ?? 0} total={loadAvg ?? 1} colorClass="bg-house" />
                    </div>

                    {/* EV Charging Section - conditional on hasEvCharger */}
                    {hasEvCharger && (
                        <div className="flex items-center justify-between pt-2 border-t border-line/30">
                            <div className="flex items-center gap-1.5 text-[11px] text-ev">
                                <BatteryCharging className="h-3 w-3" />
                                <span>EV Charging</span>
                            </div>
                            <div className="text-sm font-medium text-text">
                                {evChargingKwh?.toFixed(1) ?? '0.0'}{' '}
                                <span className="text-[10px] text-muted font-normal">kWh</span>
                            </div>
                        </div>
                    )}

                    {/* Water Section - conditional on hasWaterHeater */}
                    {hasWaterHeater && (
                        <div
                            className={`flex items-center justify-between pt-2${hasEvCharger ? '' : ' border-t border-line/30'}`}
                        >
                            <div className="flex items-center gap-1.5 text-[11px] text-water">
                                <Droplets className="h-3 w-3" />
                                <span>Water Heating</span>
                            </div>
                            <div className="text-sm font-medium text-text">
                                {waterKwh?.toFixed(1) ?? '—'}{' '}
                                <span className="text-[10px] text-muted font-normal">kWh</span>
                            </div>
                        </div>
                    )}
                </div>
            ) : (
                <div className="relative z-10 flex-1 flex flex-col min-h-0 lg:min-h-[320px]">
                    <EVTabContent config={config ?? null} enabled={hasEvCharger} />
                </div>
            )}
        </Card>
    )
}

function EVTabContent({ config, enabled }: { config: ConfigResponse | null; enabled: boolean }) {
    // Own hook instance (the Dashboard has another): the extra GET per event is cheap and
    // keeps this card self-contained. Reconnect refetch lives in the hook.
    const { chargers, loading, error, refresh: fetchChargers } = useEvChargers(enabled)

    const [loadBalancing, setLoadBalancing] = useState<LoadBalancerStatusResponse | null>(null)

    useEffect(() => {
        let active = true
        const run = async () => {
            await Promise.resolve()
            if (!active) return
            try {
                const s = await Api.executor.loadBalancerStatus()
                if (active) setLoadBalancing(s)
            } catch (err) {
                console.error('Failed to fetch load balancer status', err)
            }
        }
        run()
        return () => {
            active = false
        }
    }, [])

    useSocket('live_metrics', (data: unknown) => {
        const payload = data as { load_balancing?: LoadBalancerStatusResponse }
        // Deltas without the key (power flow values, ...) leave the status alone.
        if (payload.load_balancing) setLoadBalancing(payload.load_balancing)
    })

    if (loading && chargers.length === 0) {
        return (
            <div className="flex flex-col items-center justify-center py-12 text-muted text-xs relative z-10">
                <Loader2 className="h-6 w-6 animate-spin mb-2 text-accent" />
                <span>Loading chargers…</span>
            </div>
        )
    }

    const visibleChargers = chargers.filter((c) => !c.externally_controlled)

    if (error && visibleChargers.length === 0) {
        return <div className="text-center py-12 text-bad text-xs relative z-10">{error}</div>
    }

    if (visibleChargers.length === 0) {
        return (
            <div className="text-center py-12 text-muted text-xs relative z-10">
                No EV chargers enabled or configured.
            </div>
        )
    }

    return (
        // On desktop the list fills the grid cell without driving its height,
        // and scrolls when several chargers do not fit.
        <div className="flex flex-col gap-4 pr-1 custom-scrollbar max-h-[360px] overflow-y-auto lg:max-h-none lg:absolute lg:inset-0">
            {visibleChargers.map((charger) => (
                <EVChargerCard
                    key={charger.id}
                    fill={visibleChargers.length === 1}
                    charger={charger}
                    config={config}
                    loadBalancing={loadBalancing}
                    onRefresh={fetchChargers}
                />
            ))}
        </div>
    )
}
