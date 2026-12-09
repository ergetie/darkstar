import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import Card from './Card'
import DeviceLanes from './DeviceLanes'
import { FuseRadar, FuseRadarCallout } from './FuseRadar'
import GiveWayStrip from './GiveWayStrip'
import PointHistoryChart from './PointHistoryChart'
import type { HoverState } from './chartLayout'
import { statusPoints, usePointStale } from './useFuseStatus'
import type {
    DeviceHistory,
    GiveWayOrderEntry,
    LoadBalancerEvStatus,
    LoadBalancerPointStatus,
    LoadBalancerStatusResponse,
    ProtectionHistoryResponse,
} from '../lib/api'
import {
    BADGE_CLASS,
    DEFAULT_SAFETY_PERCENT,
    DEFAULT_TARGET_PERCENT,
    TONE_TEXT,
    fuseBadge,
    readingsOf,
} from '../lib/fuseRadar'
import {
    PANEL_RANGES,
    POSITION_LABEL,
    deviceName,
    pointBadges,
    reasonLine,
    shortAge,
    type PointBadge,
} from '../lib/loadBalancerPanel'

const BADGE_FULL: Record<PointBadge['tone'], string> = {
    ...BADGE_CLASS,
}

export type LoadBalancerPanelProps = {
    status: LoadBalancerStatusResponse
    history: ProtectionHistoryResponse | null
    hours: number
    onHoursChange: (hours: number) => void
    /** Current time (ms): ages of readings */
    nowMs: number
    /** End of the charts' time axis (ms): when the history was fetched */
    axisEndMs: number
    /** Seconds since the last status update (null when unknown) */
    ageSeconds: number | null
    feedStale: boolean
    order?: GiveWayOrderEntry[] | null
    timeZone: string
}

/** One charger in surplus mode, shown while fuse protection itself is off. */
function SurplusEvRow({ ev, measuredSurplusKw }: { ev: LoadBalancerEvStatus; measuredSurplusKw?: number | null }) {
    const surplusText =
        measuredSurplusKw !== null && measuredSurplusKw !== undefined
            ? `${measuredSurplusKw.toFixed(1)} kW available`
            : 'Surplus charging'
    const dispatchText =
        ev.setpoint_a !== null
            ? `charging at ${ev.setpoint_a}A${ev.phase_mode ? ` (${ev.phase_mode}-phase)` : ''}${
                  ev.measured_a != null ? `, drawing ${ev.measured_a.toFixed(1)}A` : ''
              }`
            : 'paused'
    return (
        <div className="flex items-start justify-between gap-2 rounded-lg border border-line/20 bg-surface2/50 px-3 py-2 text-[11px]">
            <div className="min-w-0 break-words">
                <div className="flex items-center gap-2">
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${ev.paused ? 'bg-bad' : 'bg-good'}`} />
                    <span className="break-words font-semibold text-text" title={ev.charger_name}>
                        {ev.charger_name}
                    </span>
                </div>
                <div className="mt-0.5 text-muted">
                    {surplusText} → {dispatchText}
                </div>
                {ev.paused && ev.surplus_reason && (
                    <div className="mt-0.5 text-[10px] text-bad">{ev.surplus_reason}</div>
                )}
            </div>
        </div>
    )
}

function RangeSelector({ hours, onChange }: { hours: number; onChange: (h: number) => void }) {
    return (
        <div role="group" aria-label="History range" className="flex gap-0.5 rounded-md bg-text/5 p-0.5 text-[10px]">
            {PANEL_RANGES.map((range) => (
                <button
                    key={range.hours}
                    type="button"
                    aria-pressed={hours === range.hours}
                    onClick={() => onChange(range.hours)}
                    className={`rounded px-2 py-0.5 font-semibold tracking-wide transition focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${
                        hours === range.hours ? 'bg-text/10 text-text' : 'text-muted hover:text-text'
                    }`}
                >
                    {range.label}
                </button>
            ))}
        </div>
    )
}

/** Disabled: one line pointing to the settings (plus chargers that still charge from surplus). */
function DisabledBody({ status }: { status: LoadBalancerStatusResponse }) {
    const surplusOnlyEv = status.ev.filter((ev) => ev.surplus_mode)
    return (
        <div className="space-y-ds-2 px-4 py-4">
            <p className="text-sm text-muted" data-testid="lb-disabled">
                Load balancing is off. Turn it on in{' '}
                <Link to="/settings?tab=load-balancing" className="font-semibold text-accent hover:underline">
                    Settings → Load Balancing
                </Link>{' '}
                to protect your fuses.
            </p>
            {surplusOnlyEv.length > 0 && (
                <div role="region" aria-label="Controlled loads" className="space-y-1.5">
                    {surplusOnlyEv.map((ev) => (
                        <SurplusEvRow key={ev.charger_id} ev={ev} measuredSurplusKw={status.measured_surplus_kw} />
                    ))}
                </div>
            )}
        </div>
    )
}

function PointRow({
    point,
    first,
    multiple,
    compact,
    stale,
    status,
    history,
    devices,
    hours,
    nowMs,
    axisEndMs,
    timeZone,
    onHoursChange,
    hover,
    onHover,
}: {
    point: LoadBalancerPointStatus
    first: boolean
    multiple: boolean
    compact: boolean
    stale: boolean
    status: LoadBalancerStatusResponse
    history: ProtectionHistoryResponse | null
    devices: DeviceHistory[]
    hours: number
    nowMs: number
    axisEndMs: number
    timeZone: string
    onHoursChange: (h: number) => void
    hover: HoverState | null
    onHover: (h: HoverState | null) => void
}) {
    const rating = point.rating_a ?? 0
    const target = status.target_margin_percent ?? DEFAULT_TARGET_PERCENT
    const safety = point.fuse_safety_percent ?? DEFAULT_SAFETY_PERCENT
    const hasHeat = point.phase_heat_percent != null
    const readings = readingsOf(point).map((r) => (hasHeat ? r : { ...r, heat: null }))
    const name = point.name || point.id
    const badges = pointBadges(point, { stale, multiple, nowMs })
    const carries = point.carries ?? null
    const carriesText =
        carries === null
            ? null
            : carries.length === 0
              ? 'CARRIES NO DEVICES'
              : `CARRIES ${carries.map((k) => deviceName(k, status).toUpperCase()).join(' · ')}`
    return (
        <div
            role="group"
            aria-label={`${name} protection point`}
            data-testid={`lb-point-${point.id}`}
            data-stale={stale ? 'true' : undefined}
            className="grid grid-cols-1 items-center gap-x-10 gap-y-2 border-b border-line/20 px-3 py-3 sm:grid-cols-[200px_minmax(0,1fr)] sm:px-4"
        >
            <div className={`flex min-w-0 flex-col items-center ${stale ? 'opacity-90' : ''}`}>
                <div
                    className={`text-center text-xs font-bold uppercase tracking-wide ${stale ? 'text-muted' : 'text-text'}`}
                >
                    {name}
                    {rating > 0 && <span className="font-medium text-muted"> · {rating} A</span>}
                </div>
                <div className={`w-[186px] max-w-full ${stale ? 'opacity-40 grayscale' : ''}`}>
                    <FuseRadar
                        name={name}
                        ratingA={rating}
                        readings={readings}
                        targetPercent={target}
                        safetyPercent={safety}
                        stale={stale}
                        hideAmps={stale}
                        className="block h-auto w-full"
                    />
                </div>
                <FuseRadarCallout
                    ratingA={rating}
                    readings={readings}
                    targetPercent={target}
                    safetyPercent={safety}
                    stale={stale}
                />
            </div>
            <div className="min-w-0 sm:border-l sm:border-line/20">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 pb-1 text-[10px] tracking-wider text-muted sm:pl-3">
                    {badges.map((b) => (
                        <span
                            key={b.label}
                            data-testid="point-badge"
                            className={`rounded px-1.5 py-0.5 text-[9px] font-extrabold uppercase tracking-wide ${BADGE_FULL[b.tone]}`}
                        >
                            {b.label}
                        </span>
                    ))}
                    <span className="uppercase">
                        {POSITION_LABEL[point.position] ?? POSITION_LABEL.unspecified}
                        {carriesText ? ` · ${carriesText}` : ''}
                    </span>
                    <span className="flex-1" />
                    {first && <RangeSelector hours={hours} onChange={onHoursChange} />}
                </div>
                <PointHistoryChart
                    point={point}
                    history={history?.points.find((p) => p.id === point.id)}
                    devices={devices}
                    hours={hours}
                    nowMs={axisEndMs}
                    timeZone={timeZone}
                    targetPercent={target}
                    safetyPercent={safety}
                    stale={stale}
                    compact={compact}
                    hover={hover}
                    onHover={onHover}
                />
            </div>
        </div>
    )
}

/** Executor page load balancer panel: reason, one radar and history chart per point, device lanes, give-way strip. */
export default function LoadBalancerPanel({
    status,
    history,
    hours,
    onHoursChange,
    nowMs,
    axisEndMs,
    ageSeconds,
    feedStale,
    order,
    timeZone,
}: LoadBalancerPanelProps) {
    const staleById = usePointStale(status, feedStale, false)
    const points = statusPoints(status)
    const multiple = points.length > 1
    const compact = points.length > 2
    const [hover, setHover] = useState<HoverState | null>(null)

    // A tap outside the charts clears a touch crosshair.
    useEffect(() => {
        const onDown = (e: PointerEvent) => {
            const target = e.target as Element | null
            if (!target?.closest('[data-testid^="chart-hit-"], [data-testid="lanes-hit"]')) setHover(null)
        }
        document.addEventListener('pointerdown', onDown)
        return () => document.removeEventListener('pointerdown', onDown)
    }, [])

    const enabled = status.enabled && status.state !== 'disabled'
    const isStale = Object.values(staleById).some(Boolean) || feedStale
    const badge = fuseBadge(status, points, isStale)
    const reason = reasonLine(status, points, staleById, nowMs)
    const devices = history?.devices ?? []
    const tick = status.tick_interval_s
    const lead = reason[0]
    const hasSurplusNotes = status.ev.some((ev) => ev.surplus_mode)

    return (
        <Card className="min-w-0 shrink-0 overflow-visible !p-0">
            <div data-testid="lb-panel">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-t-[inherit] border-b border-line/20 bg-surface2/60 px-4 py-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="text-xs font-bold uppercase tracking-wider text-text">Load balancer</span>
                        <span
                            data-testid="fuse-badge"
                            className={`rounded-md px-2 py-0.5 text-xs font-bold uppercase tracking-wide ${BADGE_CLASS[badge.tone]}`}
                        >
                            {badge.label}
                        </span>
                    </div>
                    {enabled && ageSeconds !== null && (
                        <span
                            data-testid="lb-freshness"
                            className={`rounded-md px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider ${
                                feedStale ? 'bg-bad/10 font-bold text-bad' : 'bg-text/5 text-muted'
                            }`}
                        >
                            {feedStale
                                ? `stale — last update ${shortAge(ageSeconds)} ago`
                                : `updated ${shortAge(ageSeconds)} ago${tick ? ` · tick ${tick} s` : ''}`}
                        </span>
                    )}
                </div>

                {!enabled ? (
                    <DisabledBody status={status} />
                ) : (
                    <>
                        {reason.length > 0 && (
                            <p
                                data-testid="lb-reason"
                                className={`border-b border-line/20 px-4 py-2 text-xs leading-relaxed text-text/80 ${
                                    lead?.tone === 'coral' ? 'bg-radar-coral/5' : ''
                                }`}
                            >
                                {reason.map((seg, i) => (
                                    <span
                                        key={i}
                                        className={`${seg.strong ? 'font-bold' : ''} ${
                                            seg.tone && seg.tone !== 'muted'
                                                ? TONE_TEXT[seg.tone]
                                                : seg.tone === 'muted'
                                                  ? 'text-muted'
                                                  : ''
                                        }`}
                                    >
                                        {seg.text}
                                    </span>
                                ))}
                            </p>
                        )}
                        {points.map((point, i) => (
                            <PointRow
                                key={point.id}
                                point={point}
                                first={i === 0}
                                multiple={multiple}
                                compact={compact}
                                stale={Boolean(staleById[point.id])}
                                status={status}
                                history={history}
                                devices={devices}
                                hours={hours}
                                nowMs={nowMs}
                                axisEndMs={axisEndMs}
                                timeZone={timeZone}
                                onHoursChange={onHoursChange}
                                hover={hover}
                                onHover={setHover}
                            />
                        ))}
                        {devices.length > 0 && (
                            <div className="grid grid-cols-1 gap-x-10 border-b border-line/20 px-3 py-3 sm:grid-cols-[200px_minmax(0,1fr)] sm:px-4">
                                <div className="hidden text-xs font-bold uppercase tracking-wider text-muted sm:block">
                                    Device actions
                                </div>
                                <div className="min-w-0 sm:border-l sm:border-line/20 sm:pl-0">
                                    <DeviceLanes
                                        devices={devices}
                                        hours={hours}
                                        nowMs={axisEndMs}
                                        timeZone={timeZone}
                                        hover={hover}
                                        onHover={setHover}
                                    />
                                </div>
                            </div>
                        )}
                        <div className="px-4 py-2.5">
                            <GiveWayStrip status={status} order={order} />
                        </div>
                        {hasSurplusNotes && (
                            <div className="space-y-1 border-t border-line/20 px-4 py-2 text-[11px] text-muted">
                                {status.ev
                                    .filter((ev) => ev.surplus_mode)
                                    .map((ev) => (
                                        <div key={ev.charger_id} className="min-w-0 break-words">
                                            {ev.charger_name}: surplus charging
                                            {status.measured_surplus_kw !== null &&
                                            status.measured_surplus_kw !== undefined
                                                ? `, ${status.measured_surplus_kw.toFixed(1)} kW available`
                                                : ''}
                                            {ev.phase_mode ? ` (${ev.phase_mode}-phase)` : ''}
                                            {ev.paused && ev.surplus_reason ? ` — ${ev.surplus_reason}` : ''}
                                        </div>
                                    ))}
                            </div>
                        )}
                    </>
                )}
            </div>
        </Card>
    )
}
