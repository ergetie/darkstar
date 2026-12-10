import { useCallback, useEffect, useRef, useState } from 'react'
import { DollarSign } from 'lucide-react'
import Card from '../Card'
import CostSeriesChart from '../CostSeriesChart'
import { formatPrice } from '../ChartCard.logic'
import type { BatteryBenchmarkResponse, ConfigResponse, CostSeriesResponse } from '../../lib/api'
import { useCurrencyFormat } from '../../lib/currency'
import { buildExclusionNotes, buildPartialNotes } from '../../lib/costExclusion'
import {
    costText,
    evState,
    evVisible,
    hindsightView,
    periodButtonLabel,
    periodLongLabel,
    usableComparison,
    type PeriodSel,
    type RangeData,
} from '../../lib/gridFinancial'
import { formatHour, ymdLocal } from '../../lib/time'
import { displayTimeZone } from '../../lib/timezone'
import AuditDrawer, { type DrawerSection } from './AuditDrawer'
import CornerFrame from './CornerFrame'
import KpiStrip from './KpiStrip'
import LedgerView from './LedgerView'
import TimeframeMenu, { type PresetPeriod } from './TimeframeMenu'

export interface GridFinancialViewProps {
    period: PeriodSel
    startDate: string
    endDate: string
    /** Last preset period; its dates prefill the custom picker. */
    basePeriod: PeriodSel
    loading: boolean
    fetchError: string | null
    rangeData: RangeData | null
    costSeries: CostSeriesResponse | null
    costSeriesError: boolean
    benchmark: BatteryBenchmarkResponse | null
    /** Today's live figures; only used while the period is Today. */
    netCost: number | null
    importKwh: number | null
    exportKwh: number | null
    hasEvCharger: boolean
    config: ConfigResponse | null
    onSelectPreset: (period: PresetPeriod) => void
    onApplyCustom: (start: string, end: string) => void
}

const SPOT_TITLE =
    'Average spot price of the energy imported in this period (weighted by imported kWh), not the current price. No fees, tax or VAT.'
const ALL_IN_TITLE =
    'Average all-in price of the energy imported in this period (weighted by imported kWh), not the current price. Includes grid fees, energy tax, VAT and markups. Fixed fees are not included.'
const PILL = 'inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-medium'

/** Presentational "Grid & Financial" card: everything on screen for one fetched state. */
export default function GridFinancialView({
    period,
    startDate,
    endDate,
    basePeriod,
    loading,
    fetchError,
    rangeData,
    costSeries,
    costSeriesError,
    benchmark,
    netCost,
    importKwh,
    exportKwh,
    hasEvCharger,
    config,
    onSelectPreset,
    onApplyCustom,
}: GridFinancialViewProps) {
    const { money, moneyUnit } = useCurrencyFormat()
    const [drawerOpen, setDrawerOpen] = useState(false)
    const [drawerSection, setDrawerSection] = useState<DrawerSection>(null)
    const opener = useRef<HTMLElement | null>(null)

    // The props describe today only; any other period shows its own figures or nothing.
    const fallback = period === 'today'
    const displayNet = rangeData ? rangeData.net_cost_sek : fallback ? netCost : null
    const displayImport = rangeData ? rangeData.grid_import_kwh : fallback ? importKwh : null
    const displayExport = rangeData ? rangeData.grid_export_kwh : fallback ? exportKwh : null
    const inclWear = rangeData ? rangeData.net_cost_incl_wear_sek : null
    const isPositive = (displayNet ?? 0) <= 0

    const gridOnly = costSeries?.grid_only_comparison
    const comparison = usableComparison(costSeries)
    // Labels use the browser timezone; the comparison buckets stay in `time_axis.timezone`.
    const throughLabel = comparison
        ? `${ymdLocal(new Date(comparison.through))} ${formatHour(comparison.through)}`
        : null
    const exclusionNotes = buildExclusionNotes(comparison?.excluded_spans)
    const partialNotes = buildPartialNotes(comparison?.partial_spans, displayTimeZone())
    const hindsight = hindsightView(period, benchmark)
    const hasNotes =
        exclusionNotes.lines.length > 0 ||
        partialNotes.lines.length > 0 ||
        (hindsight != null && (hindsight.warningDays.length > 0 || hindsight.excludedDays.length > 0))

    const showEv = evVisible(hasEvCharger, rangeData)
    const ev = rangeData && showEv ? evState(rangeData) : null

    const openDrawer = (section: DrawerSection, trigger: HTMLElement) => {
        opener.current = trigger
        setDrawerSection(section)
        setDrawerOpen(true)
    }
    const closeDrawer = useCallback(() => setDrawerOpen(false), [])
    // After the commit: the opener sits in the card content, which is inert (unfocusable) while the drawer is open.
    useEffect(() => {
        if (drawerOpen) return
        opener.current?.focus()
        opener.current = null
    }, [drawerOpen])

    const label = periodButtonLabel(period, startDate, endDate)
    const pillValue = (value: number | null | undefined) => formatPrice(value, '')

    return (
        <Card className="relative flex h-full flex-col p-3.5 font-mono sm:p-4">
            <div className="flex min-h-0 flex-1 flex-col gap-2.5" inert={drawerOpen}>
                <div className="relative flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                            <span
                                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                                    isPositive
                                        ? 'border-good/30 bg-good/15 text-good'
                                        : 'border-bad/30 bg-bad/15 text-bad'
                                }`}
                            >
                                <DollarSign className="h-3 w-3" aria-hidden />
                            </span>
                            <span className="truncate text-[10px] font-semibold uppercase tracking-wide text-text">
                                Grid &amp; Financial
                            </span>
                        </div>
                        <TimeframeMenu
                            period={period}
                            label={label}
                            customStart={startDate}
                            customEnd={endDate}
                            basePeriod={basePeriod}
                            onSelect={onSelectPreset}
                            onApplyCustom={onApplyCustom}
                        />
                    </div>
                </div>

                {fetchError && <div className="-my-1 text-[9px] text-bad">Error: {fetchError}</div>}

                <KpiStrip
                    loading={loading}
                    moneyUnit={moneyUnit}
                    netCost={displayNet}
                    netCostInclWear={inclWear}
                    importKwh={displayImport}
                    exportKwh={displayExport}
                    series={costSeries}
                    seriesError={costSeriesError}
                />

                <CornerFrame className="flex min-h-[140px] flex-[3] flex-col p-2.5" testId="gf-chart">
                    <div className="flex min-h-0 flex-1 flex-col">
                        <CostSeriesChart
                            series={costSeries}
                            benchmark={period === 'today' ? null : benchmark}
                            loading={loading}
                            seriesError={costSeriesError}
                        />
                    </div>
                </CornerFrame>

                <CornerFrame className="flex min-h-[132px] flex-[2] flex-col px-2.5 py-1.5" testId="gf-body">
                    <LedgerView range={rangeData} loading={loading} money={money} />
                </CornerFrame>

                <div className="mt-auto flex min-h-8 shrink-0 items-center justify-between gap-2 border-t border-line pt-2.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`${PILL} border-line bg-surface2 text-text`} title={SPOT_TITLE}>
                            <span className="text-muted">SPOT</span>
                            <span className="font-semibold tabular-nums" data-testid="pill-spot">
                                {pillValue(rangeData?.avg_import_spot_sek_kwh)}
                            </span>
                        </span>
                        <span className={`${PILL} border-line bg-surface2 text-text`} title={ALL_IN_TITLE}>
                            <span className="text-muted">ALL-IN</span>
                            <span className="font-semibold tabular-nums text-night" data-testid="pill-allin">
                                {pillValue(rangeData?.avg_import_price_sek_kwh)}
                            </span>
                        </span>
                        {showEv && (
                            <button
                                type="button"
                                onClick={(e) => openDrawer('ev', e.currentTarget)}
                                title={
                                    ev === 'unmeasured'
                                        ? 'EV charging not measured for part of this period'
                                        : 'EV charging breakdown'
                                }
                                data-testid="pill-ev"
                                className={`${PILL} transition-colors ${
                                    ev === 'active'
                                        ? 'border-accent/40 bg-accent/10 text-text hover:bg-accent/20'
                                        : 'border-line bg-surface2 text-muted hover:border-muted'
                                }`}
                            >
                                {ev === 'active' && (
                                    <span aria-hidden className="text-[9px] text-accent-ink">
                                        ⚡
                                    </span>
                                )}
                                <span>EV</span>
                                <span className="font-semibold tabular-nums">
                                    {!rangeData
                                        ? '—'
                                        : ev === 'active'
                                          ? costText(rangeData.ev_cost_sek, money)
                                          : ev === 'unmeasured'
                                            ? 'n/a'
                                            : money(0, 0)}
                                </span>
                            </button>
                        )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                        {hasNotes && (
                            <span
                                className="text-[11px] text-warn"
                                title="Some figures have notes, see details"
                                aria-label="Details have notes"
                                role="img"
                            >
                                ⚠
                            </span>
                        )}
                        <button
                            type="button"
                            onClick={(e) => openDrawer(null, e.currentTarget)}
                            className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-[11px] font-bold uppercase tracking-wider text-accent-ink hover:underline"
                        >
                            <span>DETAILS</span>
                            <span aria-hidden>→</span>
                        </button>
                    </div>
                </div>
            </div>

            <AuditDrawer
                open={drawerOpen}
                section={drawerSection}
                title={periodLongLabel(period, startDate, endDate)}
                onClose={closeDrawer}
                range={rangeData}
                config={config}
                showEv={showEv}
                gridOnly={gridOnly}
                comparison={comparison}
                throughLabel={throughLabel}
                exclusionNotes={exclusionNotes}
                partialNotes={partialNotes}
                hindsight={hindsight}
                netInclWear={inclWear}
            />
        </Card>
    )
}
