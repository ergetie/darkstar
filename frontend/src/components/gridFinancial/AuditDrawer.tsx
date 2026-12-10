import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ConfigResponse, GridOnlyComparison } from '../../lib/api'
import { useCurrencyFormat } from '../../lib/currency'
import type { ExclusionNotes } from '../../lib/costExclusion'
import {
    BENCHMARK_REASONS,
    avgExportPrice,
    batteryCapacityKwh,
    batteryCycles,
    benchmarkWarningText,
    comparisonUnavailableSentence,
    costPerCycle,
    costText,
    evAvgCost,
    evShareOfImportCost,
    evState,
    signedNet,
    signedSaving,
    tariffRows,
    type AvailableComparison,
    type HindsightView,
    type RangeData,
} from '../../lib/gridFinancial'
import { formatPrice } from '../ChartCard.logic'

export type DrawerSection = 'ev' | null

interface Props {
    open: boolean
    section: DrawerSection
    title: string
    onClose: () => void
    range: RangeData | null
    config: ConfigResponse | null
    showEv: boolean
    gridOnly: GridOnlyComparison | undefined
    comparison: AvailableComparison | null
    throughLabel: string | null
    exclusionNotes: ExclusionNotes
    partialNotes: ExclusionNotes
    hindsight: HindsightView | null
    netInclWear: number | null
}

const EV_TITLE =
    'Grid import cost of EV charging in this period. Part of Grid Import above, not added to Net. Solar energy used by the EV is not given a price.'
const EV_UNMEASURED_TITLE = 'EV charging not measured for part of this period'
const TONE = { good: 'text-good', bad: 'text-bad', muted: 'text-muted' } as const

function Section({
    title,
    children,
    sectionRef,
    highlight = false,
    testId,
}: {
    title: ReactNode
    children: ReactNode
    sectionRef?: React.Ref<HTMLDivElement>
    highlight?: boolean
    testId?: string
}) {
    return (
        <div
            ref={sectionRef}
            data-testid={testId}
            className={`space-y-1.5 rounded border bg-canvas/40 p-2.5 transition-shadow ${
                highlight ? 'border-accent ring-1 ring-accent' : 'border-line/60'
            }`}
        >
            <div className="text-[9px] font-semibold uppercase tracking-wider text-muted">{title}</div>
            {children}
        </div>
    )
}

function Row({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
    return (
        <div className="flex items-baseline justify-between gap-2">
            <span className={`text-muted ${title ? 'cursor-help' : ''}`} title={title}>
                {label}
            </span>
            <span className="text-right tabular-nums text-text">{children}</span>
        </div>
    )
}

function Tile({ label, children, title }: { label: string; children: ReactNode; title?: string }) {
    return (
        <div className="min-w-0 rounded border border-line/60 bg-surface p-1.5" title={title}>
            <div className="text-[8.5px] uppercase text-muted">{label}</div>
            <div className="mt-0.5 font-semibold tabular-nums text-text">{children}</div>
        </div>
    )
}

function Notes({ notes, testId }: { notes: ExclusionNotes; testId: string }) {
    if (notes.lines.length === 0) return null
    return (
        <div className="mt-1 text-warn" data-testid={testId}>
            {notes.lines.map((line) => (
                <div key={line}>{line}</div>
            ))}
            {notes.more && <div>{notes.more}</div>}
        </div>
    )
}

/** Slide-up breakdown inside the Grid & Financial card (the card clips it, the timeframe menu is not clipped). */
export default function AuditDrawer({
    open,
    section,
    title,
    onClose,
    range,
    config,
    showEv,
    gridOnly,
    comparison,
    throughLabel,
    exclusionNotes,
    partialNotes,
    hindsight,
    netInclWear,
}: Props) {
    const { money, price, priceUnit, moneyUnit } = useCurrencyFormat()
    const closeRef = useRef<HTMLButtonElement>(null)
    const scrollRef = useRef<HTMLDivElement>(null)
    const evRef = useRef<HTMLDivElement>(null)
    const [highlightEv, setHighlightEv] = useState(false)

    useEffect(() => {
        if (!open) return
        closeRef.current?.focus()
        const scroller = scrollRef.current
        if (section === 'ev' && evRef.current) {
            const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
            evRef.current.scrollIntoView?.({ behavior: calm ? 'auto' : 'smooth', block: 'center' })
            setHighlightEv(true)
            const timer = window.setTimeout(() => setHighlightEv(false), 1400)
            return () => {
                window.clearTimeout(timer)
                setHighlightEv(false)
            }
        }
        if (scroller) scroller.scrollTop = 0
    }, [open, section])

    useEffect(() => {
        if (!open) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose()
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
    }, [open, onClose])

    const spot = range?.avg_import_spot_sek_kwh ?? null
    const allIn = range?.avg_import_price_sek_kwh ?? null
    const ev = range && showEv ? evState(range) : null
    const evAvg = range ? evAvgCost(range.ev_cost_sek, range.ev_charging_kwh) : null
    const evShare = range ? evShareOfImportCost(range.ev_cost_sek, range.import_cost_sek) : null
    const tariff = tariffRows(config?.pricing)
    const capacity = batteryCapacityKwh(config)
    const cycleCost = config?.battery_economics?.battery_cycle_cost_kwh
    const cycles =
        range && capacity ? batteryCycles(range.battery_charge_kwh, range.battery_discharge_kwh, capacity) : null
    const perCycle = capacity && typeof cycleCost === 'number' ? costPerCycle(cycleCost, capacity) : null
    const exportAvg = range ? avgExportPrice(range.export_revenue_sek, range.grid_export_kwh) : null
    const net = netInclWear != null ? signedNet(netInclWear) : null
    const saving = comparison ? signedSaving(comparison.saving_sek) : null

    return (
        <div className="pointer-events-none absolute inset-0 z-40 overflow-hidden rounded-[inherit]">
            <div
                role="dialog"
                aria-label="Financial breakdown"
                aria-hidden={!open}
                inert={!open}
                data-open={open}
                className="gf-drawer pointer-events-auto absolute inset-0 flex flex-col bg-surface p-3.5 sm:p-4"
            >
                <div className="flex items-center justify-between gap-2 border-b border-line pb-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                        <span className="rounded border border-accent/40 bg-accent/15 px-1.5 py-0.5 text-[9px] font-bold tracking-widest text-accent-ink">
                            AUDIT
                        </span>
                        <span className="truncate text-xs font-semibold tracking-wide text-text">
                            BREAKDOWN // {title}
                        </span>
                    </div>
                    <button
                        ref={closeRef}
                        type="button"
                        onClick={onClose}
                        className="shrink-0 rounded-md border border-line bg-surface2 px-2 py-1 text-[10px] text-text hover:border-muted"
                    >
                        ESC / CLOSE ✕
                    </button>
                </div>

                <div ref={scrollRef} className="min-h-0 flex-1 space-y-2.5 overflow-y-auto py-2.5 text-[11px]">
                    <div className="grid grid-cols-2 gap-2">
                        <Tile
                            label="Avg spot (imp)"
                            title="Raw Nordpool spot price, weighted by imported kWh. No fees, tax or VAT."
                        >
                            <span className="text-sm">{formatPrice(spot, '')}</span>{' '}
                            <span className="text-[9px] font-normal text-muted">{spot != null ? priceUnit() : ''}</span>
                        </Tile>
                        <Tile
                            label="Avg all-in (imp)"
                            title="Includes grid fees, energy tax, VAT and markups, weighted by imported kWh. Fixed fees are not included."
                        >
                            <span className="text-sm text-night">{formatPrice(allIn, '')}</span>{' '}
                            <span className="text-[9px] font-normal text-muted">
                                {allIn != null ? priceUnit() : ''}
                            </span>
                        </Tile>
                    </div>

                    {range && ev && (
                        <Section
                            sectionRef={evRef}
                            highlight={highlightEv}
                            testId="audit-ev-section"
                            title={
                                <span className="flex items-center justify-between gap-2">
                                    <span className="cursor-help text-accent-ink" title={EV_TITLE}>
                                        ⚡ EV charging breakdown
                                    </span>
                                    <span
                                        className={`text-[10px] ${ev === 'active' ? 'text-bad' : 'text-muted'}`}
                                        title={ev === 'unmeasured' ? EV_UNMEASURED_TITLE : undefined}
                                    >
                                        {ev === 'active'
                                            ? costText(range.ev_cost_sek, money)
                                            : ev === 'unmeasured'
                                              ? 'n/a'
                                              : money(0, 0)}
                                    </span>
                                </span>
                            }
                        >
                            <div className="grid grid-cols-3 gap-1.5 text-[10px]">
                                <Tile label="Energy" title={ev === 'unmeasured' ? EV_UNMEASURED_TITLE : undefined}>
                                    {ev === 'unmeasured' ? 'n/a' : `${range.ev_charging_kwh.toFixed(1)} kWh`}
                                </Tile>
                                <Tile label="Avg cost">{evAvg != null ? price(evAvg) : '—'}</Tile>
                                <Tile label="Share of import cost">
                                    {evShare != null && ev === 'active' ? `${evShare}%` : '—'}
                                </Tile>
                            </div>
                            {ev === 'active' && range.ev_solar_share != null && (
                                <div
                                    className="cursor-help text-[10px] text-good"
                                    title="Share of EV energy that came from solar. For information only; solar energy has no cost in the EV figure."
                                >
                                    {`${Math.round(range.ev_solar_share * 100)}% solar`}
                                </div>
                            )}
                        </Section>
                    )}

                    {(tariff.length > 0 || range != null) && (
                        <Section title="Tariff & battery">
                            {tariff.length > 0 && (
                                <>
                                    <div className="text-[9px] text-muted/80">Current settings, excl. VAT</div>
                                    {tariff.map((row) => (
                                        <Row key={row.key} label={row.label}>
                                            {row.kind === 'price' ? price(Number(row.value)) : row.value}
                                        </Row>
                                    ))}
                                </>
                            )}
                            {range && cycles != null && perCycle != null && (
                                <Row label="Battery wear">
                                    <span className="text-bad">{`${cycles.toFixed(2)} cycles · ${money(perCycle, 1)}/cycle`}</span>
                                </Row>
                            )}
                            {range && (
                                <Row label="Avg export price">
                                    <span className={exportAvg != null ? 'text-good' : 'text-muted'}>
                                        {exportAvg != null ? price(exportAvg) : '—'}
                                    </span>
                                </Row>
                            )}
                        </Section>
                    )}

                    {gridOnly && (
                        <Section title="DS vs grid-only">
                            {comparison ? (
                                <div className="text-muted">
                                    <div className="flex items-baseline gap-2">
                                        <span
                                            className={`text-sm font-semibold tabular-nums ${saving ? TONE[saving.tone] : ''}`}
                                        >
                                            {saving?.sign}
                                            {money(Math.abs(comparison.saving_sek), 2)}
                                        </span>
                                    </div>
                                    <div className="mt-1">
                                        Same recorded consumption bought entirely from the grid at each slot's price,
                                        compared with actual import costs minus export income, including estimated
                                        battery wear.
                                    </div>
                                    <div className="mt-1">
                                        Whole-installation comparison, including solar and exports.
                                    </div>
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
                                        <span className="text-text tabular-nums">
                                            {money(comparison.ds_cost_sek, 2)}
                                        </span>
                                    </div>
                                    <div className="mt-1">
                                        Completed through {throughLabel} · {comparison.coverage.covered_slots} of{' '}
                                        {comparison.coverage.total_slots} slots
                                        {comparison.coverage.excluded_slots > 0
                                            ? ` (${comparison.coverage.excluded_slots} excluded)`
                                            : ''}
                                    </div>
                                    <Notes notes={exclusionNotes} testId="excluded-reason-notes" />
                                    <Notes notes={partialNotes} testId="partial-notes" />
                                </div>
                            ) : (
                                <div className="text-muted" role="status">
                                    {comparisonUnavailableSentence(gridOnly)}
                                </div>
                            )}
                        </Section>
                    )}

                    {hindsight && (
                        <Section title="DS vs hindsight">
                            <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-muted">
                                {hindsight.emptyReason ? (
                                    <span role="status">Not scored: {hindsight.emptyReason}</span>
                                ) : (
                                    <>
                                        <span
                                            className={`text-sm font-semibold tabular-nums ${
                                                hindsight.totals.missed_sek > 0.005 ? 'text-bad' : 'text-muted'
                                            }`}
                                        >
                                            {hindsight.totals.missed_sek > 0.005 ? '−' : ''}
                                            {money(Math.abs(hindsight.totals.missed_sek), 2)}
                                        </span>
                                        {hindsight.totals.score != null && (
                                            <span className="tabular-nums">
                                                · {Math.round(hindsight.totals.score * 100)}%
                                            </span>
                                        )}
                                    </>
                                )}
                                <span className="tabular-nums">
                                    · {hindsight.totals.days_scored}/{hindsight.totals.days_total} days
                                </span>
                                {hindsight.warningDays.length > 0 && (
                                    <span
                                        className="text-warn"
                                        title="Some days have warnings, see below"
                                        aria-label="Hindsight warnings"
                                    >
                                        ⚠
                                    </span>
                                )}
                            </div>
                            {hindsight.fullerKwh != null && !hindsight.emptyReason && (
                                <div className="text-muted" role="note">
                                    Battery ended {hindsight.fullerKwh.toFixed(1)} kWh fuller than it started; that
                                    value shows up the next day
                                </div>
                            )}
                            <div className="text-muted">
                                Each finished day is compared with the best battery plan possible in hindsight: the same
                                recorded consumption, solar and prices, ending with the same stored energy. The amount
                                is what that plan would have saved over Darkstar&apos;s actual battery use, including
                                battery wear. The percentage is the share of the best possible battery value that
                                Darkstar achieved. Perfect knowledge of the day means 100% is not reachable.
                            </div>
                            {hindsight.excludedDays.length > 0 && (
                                <div className="text-muted">
                                    <div>Days not scored</div>
                                    {hindsight.excludedDays.map((day) => (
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
                            {hindsight.warningDays.length > 0 && (
                                <div className="text-muted">
                                    <div className="text-warn">Warnings</div>
                                    {hindsight.warningDays.flatMap((day) =>
                                        day.warnings.map((warning) => (
                                            <div key={`${day.date}-${warning}`} className="tabular-nums">
                                                {day.date}{' '}
                                                <span className="text-text">{benchmarkWarningText(day, warning)}</span>
                                                {warning === 'capacity_mismatch' &&
                                                    day.implied_capacity_kwh != null &&
                                                    ` (recorded ${day.implied_capacity_kwh.toFixed(1)} kWh, configured ${day.capacity_kwh.toFixed(1)} kWh)`}
                                            </div>
                                        )),
                                    )}
                                </div>
                            )}
                        </Section>
                    )}
                </div>

                <div className="flex items-center justify-between border-t border-line pt-2 text-[9.5px] text-muted">
                    <span>NET INCL. WEAR</span>
                    <span
                        className={`font-semibold tabular-nums ${net ? TONE[net.tone] : ''}`}
                        data-testid="drawer-footer-net"
                    >
                        {net ? `${net.sign}${net.text}${moneyUnit ? ` ${moneyUnit}` : ''}` : '—'}
                    </span>
                </div>
            </div>
        </div>
    )
}
