import { useState, useCallback } from 'react'
import { ArrowRight, BatteryMedium, ShieldCheck } from 'lucide-react'
import Card from './Card'
import CornerFrame from './gridFinancial/CornerFrame'
import PriceOutlookLeds from './PriceOutlookLeds'
import { type PlannerSIndex, type PriceOutlookDay, type PriceOutlookResponse } from '../lib/api'
import { currencyInfo, formatPrice, priceUnitLabel, useCurrency } from '../lib/currency'
import { uiZoomOf } from '../lib/uiZoom'

type PlannerMeta = {
    planned_at?: string
    planner_version?: string
    s_index?: PlannerSIndex
} | null

interface BatteryStrategyCardProps {
    soc: number | null
    socTarget: number
    batteryCapacity: number
    plannerMeta: PlannerMeta
    batteryCycles: number | null
    priceOutlook: PriceOutlookResponse | undefined
    currentAction?: string
    className?: string
}

interface TooltipState {
    text: string
    x: number
    y: number
}

/** Pure strategy-sentence logic for the SOC context line, decided from the
 * current battery action, SOC-vs-target, and the price outlook. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function computeSocContextMessage(params: {
    currentAction?: string
    soc: number | null
    socTarget: number
    priceOutlook: PriceOutlookResponse | undefined
}): string | null {
    const { currentAction, soc, socTarget, priceOutlook } = params
    if (!currentAction) return null

    const action = currentAction.toLowerCase()
    const isCharging = action.includes('charge')
    const isDischarging = action.includes('discharge') || action.includes('export')

    let message = ''

    if (isCharging && soc !== null && soc < socTarget) {
        // Find cheap windows in the outlook
        if (priceOutlook?.days?.length) {
            const cheapDays = priceOutlook.days
                .slice(0, 7)
                .map((d, i) => ({ ...d, index: i }))
                .filter((d) => d.level === 'cheap')
                .map((d) => d.index + 1)

            if (cheapDays.length > 0) {
                const start = cheapDays[0]
                const end = cheapDays[cheapDays.length - 1]
                message =
                    start === end ? `charging ahead of cheap D${start}` : `charging ahead of cheap D${start}→D${end}`
            } else {
                message = 'charging ahead of cheap window'
            }
        } else {
            message = 'charging'
        }
    } else if (isDischarging && soc !== null && soc > socTarget) {
        if (action.includes('export')) {
            // Find peak price days
            if (priceOutlook?.days?.length) {
                const peakDays = priceOutlook.days
                    .slice(0, 7)
                    .map((d, i) => ({ ...d, index: i }))
                    .filter((d) => d.level === 'expensive')
                    .map((d) => d.index + 1)

                if (peakDays.length > 0) {
                    message = `exporting into peak D${peakDays.join(', ')}`
                } else {
                    message = 'exporting into evening peak'
                }
            } else {
                message = 'exporting into price peak'
            }
        } else {
            // Find next charge window
            if (priceOutlook?.days?.length) {
                const nextCheap = priceOutlook.days.slice(0, 7).findIndex((d) => d.level === 'cheap')
                if (nextCheap >= 0) {
                    message = `discharging — next charge D${nextCheap + 1}`
                } else {
                    message = 'discharging — next charge D2'
                }
            } else {
                message = 'discharging — next charge D2'
            }
        }
    } else if (action.includes('hold')) {
        message = 'holding — price neutral'
    }

    return message || null
}

type SafetyFloor = NonNullable<PlannerSIndex['safety_floor']>

export type FloorZoneKey = 'min' | 'deficit' | 'weather' | 'price' | 'tradable'

export interface FloorZone {
    key: FloorZoneKey
    label: string
    kwh: number
}

export interface FloorBreakdown {
    zones: FloorZone[]
    floorKwh: number
    capacityKwh: number
}

/** Splits the battery into the layers the planner holds back, in stacking order.
 * The deficit and weather layers are the capped values (they sum to the
 * deficit floor), and the price layer is only the part the price reserve adds
 * on top of it: the planner combines the two with max(), never adds them. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function computeFloorBreakdown(floor: SafetyFloor | undefined, capacityKwh: number): FloorBreakdown | null {
    if (!floor || floor.min_soc_kwh == null || floor.calculated_floor_kwh == null || !(capacityKwh > 0)) {
        return null
    }
    const minKwh = floor.min_soc_kwh
    const deficitFloor = floor.calculated_floor_kwh
    const finalFloor = floor.final_floor_kwh ?? deficitFloor

    const buffer = Math.max(0, deficitFloor - minKwh)
    const reserve = floor.effective_reserve_kwh ?? floor.base_reserve_kwh ?? 0
    const deficitKwh = Math.min(Math.max(0, reserve), buffer)
    const weatherKwh = buffer - deficitKwh
    const priceKwh = Math.max(0, finalFloor - deficitFloor)

    return {
        zones: [
            { key: 'min', label: 'Min SoC', kwh: minKwh },
            { key: 'deficit', label: 'Deficit', kwh: deficitKwh },
            { key: 'weather', label: 'Weather', kwh: weatherKwh },
            { key: 'price', label: 'Price', kwh: priceKwh },
            { key: 'tradable', label: 'Tradable', kwh: Math.max(0, capacityKwh - finalFloor) },
        ],
        floorKwh: finalFloor,
        capacityKwh,
    }
}

function weekdayOf(iso: string | null | undefined): string | null {
    if (!iso) return null
    const date = new Date(iso.replace(' ', 'T'))
    if (Number.isNaN(date.getTime())) return null
    return date.toLocaleDateString('en-GB', { weekday: 'long' })
}

function subunitPrice(pricePerKwh: number | null | undefined, currency: string | null): string | null {
    return pricePerKwh == null
        ? null
        : formatPrice(pricePerKwh, { currency, unit: 'sub', digits: currencyInfo(currency)?.subunit ? 0 : 2 })
}

/** Tooltip lines of one day of the price outlook; values are in the configured price unit. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function buildPriceOutlookTooltip(day: PriceOutlookDay, currency: string | null): string {
    const show = (value: number) => formatPrice(value, { currency })
    const lines = [`${day.day_label}: ${show(day.avg_spot_p50 ?? 0)}`]
    if (day.avg_spot_p10 != null) lines.push(`P10: ${show(day.avg_spot_p10)}`)
    if (day.avg_spot_p90 != null) lines.push(`P90: ${show(day.avg_spot_p90)}`)
    if (day.min_hour_p50 != null) lines.push(`Lowest hour: ${show(day.min_hour_p50)}`)
    if (day.max_hour_p50 != null) lines.push(`Highest hour: ${show(day.max_hour_p50)}`)
    return lines.join('\n')
}

/** Plain-words explanation of the price reserve decision. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function describePriceReserve(
    floor: SafetyFloor | undefined,
    currency: string | null = null,
): { title: string; detail: string | null } | null {
    if (!floor?.price_reserve_reason) return null
    const day = weekdayOf(floor.unseen_window_start) ?? 'the next unknown day'
    const now = subunitPrice(floor.known_cost_sek_kwh, currency)
    const later = subunitPrice(floor.own_day_cost_sek_kwh, currency)
    const compare = now && later ? `charging now ~${now} vs ~${later} on ${day}` : null

    switch (floor.price_reserve_reason) {
        case 'active': {
            const applied = floor.price_reserve_applied_kwh ?? 0
            const sized = floor.price_reserve_kwh ?? applied
            const cap =
                floor.price_reserve_capped_by === 'usable_capacity'
                    ? ' (limited by battery size)'
                    : floor.price_reserve_capped_by === 'known_window_charge'
                      ? ' (limited by charging time left)'
                      : ''
            const title =
                applied > 0.05
                    ? `Holding ${applied.toFixed(1)} kWh extra for ${day}`
                    : `${sized.toFixed(1)} kWh wanted for ${day}, already covered by the safety buffer`
            return { title, detail: compare ? `Cheaper to store it: ${compare}${cap}` : cap.trim() || null }
        }
        case 'own_day_cheaper':
            return {
                title: `No extra reserve: ${day} looks cheaper to charge`,
                detail: compare && `Compared ${compare}`,
            }
        case 'below_threshold':
            return {
                title: 'No extra reserve: price gap too small to pay off',
                detail: compare && `Compared ${compare}`,
            }
        case 'no_net_load':
            return { title: `No extra reserve: solar should cover ${day}`, detail: null }
        case 'no_charge_capacity':
            return { title: `No extra reserve: no charging time left before ${day}`, detail: null }
        case 'disabled':
            return { title: 'Price reserve is turned off', detail: null }
        default:
            return { title: 'No extra reserve: price forecast unavailable', detail: null }
    }
}

const ZONE_COLOR: Record<FloorZoneKey, string> = {
    min: 'var(--color-muted)',
    deficit: 'var(--color-warn)',
    weather: 'var(--color-night)',
    price: 'var(--color-ai)',
    tradable: 'var(--color-good)',
}

/** Label style shared by the card's small uppercase captions. */
const CAPTION = 'text-[10px] uppercase tracking-[0.14em] text-muted'

export default function BatteryStrategyCard({
    soc,
    socTarget,
    batteryCapacity,
    plannerMeta,
    batteryCycles,
    priceOutlook,
    currentAction,
    className = '',
}: BatteryStrategyCardProps) {
    const currency = useCurrency()
    const sIndex = plannerMeta?.s_index
    const safetyFloor = sIndex?.safety_floor
    const [tooltip, setTooltip] = useState<TooltipState | null>(null)

    const showTooltip = useCallback((e: React.MouseEvent | React.FocusEvent, text: string) => {
        const rect = e.currentTarget.getBoundingClientRect()
        // The tooltip is `fixed` inside the zoomed page area, so its coordinates are layout pixels (lib/uiZoom.ts).
        const zoom = uiZoomOf(e.currentTarget)
        setTooltip({
            text,
            // Keep the centred tooltip inside the viewport (the first zone sits at the card's left edge)
            x: Math.max(64, Math.min(window.innerWidth - 64, rect.left + rect.width / 2)) / zoom,
            y: rect.top / zoom,
        })
    }, [])

    const hideTooltip = useCallback(() => setTooltip(null), [])

    const breakdown = computeFloorBreakdown(safetyFloor, batteryCapacity)
    const reserve = describePriceReserve(safetyFloor, currency)
    const reservePriceKwh = breakdown?.zones.find((z) => z.key === 'price')?.kwh ?? 0
    const socKwh = soc != null && batteryCapacity ? (soc / 100) * batteryCapacity : null
    const targetPct = socTarget != null ? Math.max(0, Math.min(100, socTarget)) : null
    const zoneStart = (key: FloorZoneKey) => {
        let start = 0
        for (const zone of breakdown?.zones ?? []) {
            if (zone.key === key) break
            start += zone.kwh
        }
        return start
    }

    const socContext = computeSocContextMessage({ currentAction, soc, socTarget, priceOutlook })
    const socTone = (soc ?? 0) > 50 ? 'text-good' : (soc ?? 0) > 20 ? 'text-warn' : 'text-bad'
    const reserveActive = reservePriceKwh > 0.01
    const sIndexValue = sIndex?.effective_load_margin ?? sIndex?.risk_factor
    const outlookUnit = priceUnitLabel(currency)

    return (
        <Card className={`flex flex-col bg-surface ${className}`}>
            <div data-testid="bat-card" className="flex min-h-0 flex-1 flex-col gap-2.5 px-4 pb-3 pt-3 font-mono">
                {/* Header */}
                <div className="flex min-h-6 items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.14em] text-text">
                        <div className="grid h-5 w-5 place-items-center rounded-md bg-good/10 text-good">
                            <BatteryMedium className="h-3 w-3" />
                        </div>
                        <span>Battery &amp; Strategy</span>
                    </div>
                    {batteryCycles != null && (
                        <span
                            data-testid="bat-cycles"
                            className="rounded-sm border border-line px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider tabular-nums text-muted"
                        >
                            {batteryCycles.toFixed(1)} cycles today
                        </span>
                    )}
                </div>

                {/* SoC -> target */}
                <CornerFrame className="px-3 py-2">
                    <div
                        data-testid="bat-soc"
                        className="flex items-baseline gap-2.5 text-3xl font-bold leading-none tabular-nums"
                    >
                        <span className={socTone}>{soc?.toFixed(0) ?? '—'}%</span>
                        <ArrowRight className="h-5 w-5 self-center text-muted" strokeWidth={3} />
                        <span className="text-text">{socTarget?.toFixed(0) ?? '—'}%</span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-[10px] text-muted">
                        <span data-testid="bat-context" className="min-w-0">
                            {socContext}
                        </span>
                        <span className="shrink-0 tabular-nums">
                            {socKwh != null ? socKwh.toFixed(1) : '—'} / {batteryCapacity?.toFixed(1) ?? '—'} kWh
                        </span>
                        {/* Price reserve: a compact secondary line of the status row, wrapping with the text */}
                        {reserve && (
                            <span
                                data-testid="bat-reserve"
                                title={reserve.detail ? `${reserve.title}. ${reserve.detail}` : reserve.title}
                                className={`flex basis-full items-start gap-1 leading-snug ${
                                    reserveActive ? 'text-ai' : 'text-muted'
                                }`}
                            >
                                <ShieldCheck className="mt-px h-3 w-3 shrink-0" />
                                <span className="min-w-0">
                                    <span className={reserveActive ? 'font-medium text-text' : undefined}>
                                        {reserve.title}
                                    </span>
                                    {reserve.detail && <span className="text-muted"> · {reserve.detail}</span>}
                                </span>
                            </span>
                        )}
                    </div>
                </CornerFrame>

                {/* Battery stack */}
                {breakdown ? (
                    <div data-testid="bat-stack">
                        <div className="battery-stack !h-5">
                            <div className="battery-stack-track">
                                {breakdown.zones
                                    .filter((z) => z.kwh > 0.01)
                                    .map((zone) => {
                                        const start = zoneStart(zone.key)
                                        const fillPct =
                                            socKwh == null
                                                ? 0
                                                : Math.max(0, Math.min(1, (socKwh - start) / zone.kwh)) * 100
                                        return (
                                            <div
                                                key={zone.key}
                                                data-testid={`bat-zone-${zone.key}`}
                                                className="battery-stack-zone"
                                                style={
                                                    {
                                                        width: `${(zone.kwh / breakdown.capacityKwh) * 100}%`,
                                                        '--zone-color': ZONE_COLOR[zone.key],
                                                    } as React.CSSProperties
                                                }
                                                onMouseEnter={(e) =>
                                                    showTooltip(e, `${zone.label}: ${zone.kwh.toFixed(1)} kWh`)
                                                }
                                                onMouseLeave={hideTooltip}
                                            >
                                                <div className="battery-stack-fill" style={{ width: `${fillPct}%` }} />
                                            </div>
                                        )
                                    })}
                            </div>
                            {targetPct != null && (
                                <div className="battery-stack-marker bg-accent" style={{ left: `${targetPct}%` }} />
                            )}
                            <div
                                className="battery-stack-marker bg-text"
                                style={{ left: `${(breakdown.floorKwh / breakdown.capacityKwh) * 100}%` }}
                            />
                        </div>

                        <div className="mt-2 flex items-baseline justify-between">
                            <span className={CAPTION}>Held back</span>
                            <span className="text-xs font-bold tabular-nums text-text">
                                {breakdown.floorKwh.toFixed(1)} kWh
                                <span className="font-normal text-muted">
                                    {' '}
                                    · {((breakdown.floorKwh / breakdown.capacityKwh) * 100).toFixed(0)}%
                                </span>
                            </span>
                        </div>
                        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5">
                            {breakdown.zones.map((zone) => (
                                <div
                                    key={zone.key}
                                    className={`flex items-center gap-1.5 text-[10px] ${
                                        zone.kwh > 0.01 ? 'text-text' : 'text-muted/60'
                                    }`}
                                    title={`${zone.label}: ${zone.kwh.toFixed(1)} kWh`}
                                >
                                    <span
                                        className="battery-stack-swatch !h-1.5 !w-1.5 shrink-0"
                                        style={{ '--zone-color': ZONE_COLOR[zone.key] } as React.CSSProperties}
                                    />
                                    <span className="text-muted">{zone.label}</span>
                                    <span className="tabular-nums">
                                        {zone.kwh.toFixed(1)}
                                        {zone.key === 'tradable' ? ' kWh' : ''}
                                    </span>
                                </div>
                            ))}
                        </div>
                    </div>
                ) : (
                    <div className="skeleton h-12 w-full" />
                )}

                {/* Price outlook: dot-matrix chart on the standard LED grid */}
                <PriceOutlookLeds
                    days={priceOutlook?.days?.length ? priceOutlook.days : null}
                    referenceAvg={priceOutlook?.reference_avg}
                    caption="7-day price outlook"
                    unit={outlookUnit}
                    tooltipFor={(day) => buildPriceOutlookTooltip(day, currency)}
                    onShowTooltip={showTooltip}
                    onHideTooltip={hideTooltip}
                />

                {/* S-Index footer, pinned to the bottom */}
                <div
                    data-testid="bat-sindex"
                    className="mt-auto flex min-h-6 shrink-0 items-baseline gap-2 border-t border-line pt-2"
                >
                    <span className={CAPTION}>S-Index</span>
                    <span className="text-xs font-bold tabular-nums text-text">
                        {sIndexValue != null ? `×${sIndexValue.toFixed(2)}` : '—'}
                    </span>
                    {sIndex?.avg_deficit != null && (
                        <span className="ml-auto truncate text-[10px] tabular-nums text-muted">
                            base {sIndex.base_factor?.toFixed(2) ?? '1.00'} · deficit +
                            {sIndex.avg_deficit?.toFixed(2) ?? '0.00'} · cold +
                            {sIndex.temp_adjustment?.toFixed(2) ?? '0.00'}
                        </span>
                    )}
                </div>
            </div>

            {/* React-based Tooltip */}
            {tooltip && (
                <div
                    className="fixed z-[9999] -translate-x-1/2 -translate-y-full whitespace-pre-line rounded-ds-sm bg-text px-2 py-1 text-left text-[10px] text-canvas"
                    style={{ left: tooltip.x, top: tooltip.y }}
                >
                    {tooltip.text}
                </div>
            )}
        </Card>
    )
}
