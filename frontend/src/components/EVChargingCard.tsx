import { useState } from 'react'
import { AlertTriangle, Loader2, PlugZap, Sun, Zap } from 'lucide-react'
import {
    Api,
    EVChargerState,
    type ConfigResponse,
    type LoadBalancerStatusResponse,
    type LoadBalancerEvStatus,
} from '../lib/api'
import { useSocket } from '../lib/hooks'
import { useToast } from '../lib/useToast'
import {
    defaultGoal,
    goalFromCharger,
    parseLocalISODate,
    repeatLabel,
    scheduleBody,
    toLocalISODate,
    withFutureDeadline,
    type EvGoal,
} from '../lib/evGoal'
import { powerFlowPadX } from '../lib/powerFlowGeometry'
import { useElementWidth } from '../lib/useElementWidth'
import { useLedAlignedGrid } from '../lib/useLedAlignedGrid'
import CornerFrame from './gridFinancial/CornerFrame'
import EvGoalMenu from './evCard/EvGoalMenu'
import EvHeader, { EvChip, type ChipTone } from './evCard/EvHeader'
import EvTargetBar from './evCard/EvTargetBar'

// The date helpers live in lib/evGoal; re-exported for their existing importers.
// eslint-disable-next-line react-refresh/only-export-components -- pure helpers, tested directly
export { parseLocalISODate, toLocalISODate, tomorrowLocalISODate } from '../lib/evGoal'

type ExcessPvPriorityEntry = NonNullable<
    NonNullable<NonNullable<ConfigResponse['executor']>['excess_pv']>['priority']
>[number]

const EV_BALANCER_STATE_LABELS: Record<string, string> = {
    throttling: 'Throttling by Load Balancer',
    paused: 'Paused by Load Balancer',
    stale_fallback: 'Load Balancer Fail-Safe',
}

const EV_BALANCER_STATE_COLORS: Record<string, string> = {
    throttling: 'bg-warn/10 text-warn border border-warn/30',
    paused: 'bg-water/10 text-water border border-water/30',
    stale_fallback: 'bg-bad/10 text-bad border border-bad/30',
}

/** Progress towards the charge goal, 0-100, or null when it cannot be known.
 * Chargers with a SoC reading use soc / target SoC (100 once at or above the
 * target). Chargers without a SoC sensor use delivered / (delivered + remaining
 * need), since their required_kwh already excludes what was delivered. A
 * charger whose SoC sensor is unavailable gets no bar rather than a made-up one. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function computeProgressPercent(charger: EVChargerState): number | null {
    const soc = charger.soc_percent
    const target = charger.target_soc_percent
    if (soc != null && target != null && target > 0) {
        return soc >= target ? 100 : Math.max(0, Math.min(100, Math.round((soc / target) * 100)))
    }
    if (charger.status === 'complete') return 100
    if (charger.status === 'soc_unavailable') return null
    if (soc != null || charger.delivered_kwh == null || charger.required_kwh == null) return null
    const total = charger.delivered_kwh + charger.required_kwh
    if (total <= 0) return null
    return Math.max(0, Math.min(100, Math.round((charger.delivered_kwh / total) * 100)))
}

/** Label under the progress bar: SoC text when a SoC is known, else remaining kWh. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function describeProgress(charger: EVChargerState): string | null {
    const soc = charger.soc_percent
    const target = charger.target_soc_percent
    if (soc != null && target != null) {
        return soc >= target
            ? `${Math.round(soc)}% (target ${Math.round(target)}%)`
            : `${Math.round(soc)}% to ${Math.round(target)}%`
    }
    if (charger.required_kwh != null && charger.required_kwh > 0) {
        return `${charger.required_kwh.toFixed(1)} kWh remaining`
    }
    return null
}

/** Plain-language explanation of an at-risk goal, e.g.
 * "0.6 kWh won't be delivered by 18:30 — grid limit (8 kW) leaves no room".
 * Returns null unless the charger is at_risk with a shortfall. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function describeShortfall(charger: EVChargerState): string | null {
    if (charger.status !== 'at_risk' || !charger.shortfall_kwh) return null
    const deadline = charger.deadline ? new Date(charger.deadline) : null
    const byTime =
        deadline && !Number.isNaN(deadline.getTime())
            ? ` by ${deadline.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}`
            : ''
    let reason: string
    if (charger.shortfall_reason === 'grid_limit') {
        reason =
            charger.max_import_kw != null
                ? `grid limit (${charger.max_import_kw} kW) leaves no room`
                : 'grid limit leaves no room'
    } else if (charger.shortfall_reason === 'deadline_too_close') {
        reason = 'ready-by too close'
    } else {
        reason = 'cheaper to miss than to charge'
    }
    return `${charger.shortfall_kwh.toFixed(1)} kWh won't be delivered${byTime} — ${reason}`
}

/** Derives the displayed status text/color for a charger, giving load-balancer
 * fail-safe states (throttling/paused/stale_fallback) priority over the
 * charger's own on_track/behind/complete/idle status. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function deriveChargerStatus(
    charger: EVChargerState,
    balancerEv: LoadBalancerEvStatus | undefined,
): { statusText: string; statusColor: string } {
    const balancerState = balancerEv?.state
    const balancerOverrideLabel = balancerState ? EV_BALANCER_STATE_LABELS[balancerState] : undefined
    const balancerOverrideColor = balancerState ? EV_BALANCER_STATE_COLORS[balancerState] : undefined

    let statusText: string = charger.status || 'idle'
    let statusColor = 'bg-surface2 text-muted'
    if (balancerOverrideLabel && balancerOverrideColor) {
        // A fail-safe pause/throttle must never read as "on track".
        statusText = balancerOverrideLabel
        statusColor = balancerOverrideColor
    } else if (charger.status === 'on_track') {
        statusText = 'On track'
        statusColor = 'bg-good/10 text-good border border-good/30'
    } else if (charger.status === 'at_risk') {
        statusText = 'At risk'
        statusColor = 'bg-warn/10 text-warn border border-warn/20'
    } else if (charger.status === 'behind') {
        statusText = 'Behind'
        statusColor = 'bg-bad/10 text-bad border border-bad/30'
    } else if (charger.status === 'complete') {
        statusText = 'Complete'
        statusColor = 'bg-good/15 text-good border border-good/40'
    } else if (charger.status === 'idle') {
        statusText = 'Idle'
        statusColor = 'bg-surface2 text-muted'
    } else if (charger.status === 'soc_unavailable') {
        statusText = 'SoC unavailable'
        statusColor = 'bg-warn/10 text-warn border border-warn/20'
    }

    return { statusText, statusColor }
}

/** Warning for a stale SoC (ev-soc-staleness), or null unless status is soc_unavailable. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function describeSocUnavailable(charger: EVChargerState): string | null {
    if (charger.status !== 'soc_unavailable') return null
    const age =
        charger.soc_age_minutes != null
            ? `No SoC reading for ${Math.round(charger.soc_age_minutes)} min`
            : 'No SoC reading since startup'
    return `${age} — goal charging paused until the car reports its SoC again`
}

/** "22:00"-style local time of an ISO datetime, or null when absent/invalid. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function formatLocalTime(iso: string | null | undefined): string | null {
    if (!iso) return null
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return null
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })
}

/** Chip tone matching deriveChargerStatus: a load-balancer fail-safe state wins over the charger's own status. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function deriveChargerTone(charger: EVChargerState, balancerEv: LoadBalancerEvStatus | undefined): ChipTone {
    switch (balancerEv?.state) {
        case 'throttling':
            return 'warn'
        case 'paused':
            return 'water'
        case 'stale_fallback':
            return 'bad'
    }
    switch (charger.status) {
        case 'on_track':
        case 'complete':
            return 'good'
        case 'at_risk':
        case 'soc_unavailable':
            return 'warn'
        case 'behind':
            return 'bad'
        default:
            return 'muted'
    }
}

/** State of charge in percent for the LED bar: the SoC, or without a SoC sensor the delivered share of the goal. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function litPercentOf(charger: EVChargerState): number {
    const soc = charger.soc_percent
    if (soc != null) return soc
    const progress = computeProgressPercent(charger)
    const target = charger.target_soc_percent
    if (progress == null || target == null) return 0
    return (progress / 100) * target
}

/** Lit LED cells of a 20-cell bar (5 % each): the SoC, or without a SoC sensor the delivered share of the goal. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function litCellCount(charger: EVChargerState): number {
    const soc = charger.soc_percent
    if (soc != null) return Math.max(0, Math.min(20, Math.round(soc / 5)))
    const progress = computeProgressPercent(charger)
    const target = charger.target_soc_percent
    if (progress == null || target == null) return 0
    return Math.max(0, Math.min(20, Math.floor(((progress / 100) * target) / 5)))
}

const BANNER = 'rounded-lg border px-2 py-1 text-[10px]'

export default function EVChargingCard({
    charger,
    config,
    loadBalancing,
    onRefresh,
    title,
}: {
    charger: EVChargerState
    config: ConfigResponse | null
    loadBalancing: LoadBalancerStatusResponse | null
    onRefresh: () => Promise<void>
    /** Header title; the charger's name when several chargers share the card. */
    title?: string
}) {
    const { toast } = useToast()
    const [measure, width] = useElementWidth<HTMLElement>()
    const padX = powerFlowPadX(width)

    // The goal always comes from the charger prop, so a goal cleared server-side (another client, HA, this
    // card) never leaves a phantom goal behind. Local state only covers the gesture in flight.
    const hasGoal = charger.target_soc_percent !== null
    const goal: EvGoal = goalFromCharger(charger)
    const [saving, setSaving] = useState(false)
    const [saveError, setSaveError] = useState<string | null>(null)
    // Target of the save in flight: stays on the bar until the refetch lands, so it never flashes back.
    const [savingTarget, setSavingTarget] = useState<number | null>(null)
    // Target while the bar is being dragged or stepped (not saved yet).
    const [previewTarget, setPreviewTarget] = useState<number | null>(null)
    const [ledFrameRef, ledFrameStyle] = useLedAlignedGrid<HTMLDivElement>()
    const displayTarget = previewTarget ?? savingTarget ?? charger.target_soc_percent

    // Load balancer check — states mirror LoadBalancerStatusCard's per-EV
    // states exactly: idle (no override), throttling, paused, stale_fallback.
    const balancerEv = loadBalancing?.ev?.find((e: LoadBalancerEvStatus) => e.charger_id === charger.id)

    // Surplus absorption check (null until the config is loaded)
    const surplus: boolean | null = config
        ? (config.executor?.excess_pv?.priority ?? []).some(
              (entry: ExcessPvPriorityEntry) => entry.type === 'ev' && entry.charger_id === charger.id,
          )
        : null

    // Re-plan feedback (ev-dashboard-card): while the server reports
    // plan_pending the previous plan's numbers are hidden. A planner_error
    // during that window marks this goal edit's re-plan as failed; the marker
    // clears by itself once the goal is edited again or a new plan lands.
    const planPending = charger.plan_pending === true
    const [failedReplan, setFailedReplan] = useState<{
        lastUpdated: string | null
        lastPlannedAt: string | null
    } | null>(null)
    useSocket('planner_error', () => {
        if (charger.plan_pending) {
            setFailedReplan({ lastUpdated: charger.last_updated, lastPlannedAt: charger.last_planned_at })
        }
    })
    const replanFailed =
        !planPending &&
        failedReplan !== null &&
        failedReplan.lastUpdated === charger.last_updated &&
        failedReplan.lastPlannedAt === charger.last_planned_at
    const plannedStart = formatLocalTime(charger.planned_start)
    const awaitingPlugIn = charger.assumed_plugged === true && !planPending

    // Every save sends the whole goal (a target needs ready_by and repeat) and triggers a replan.
    const saveGoal = async (next: EvGoal) => {
        setSaving(true)
        setSaveError(null)
        setSavingTarget(next.target)
        try {
            await Api.ev.setSchedule(charger.id, scheduleBody(next))
            toast({ message: `Goal saved for ${charger.name}`, variant: 'success' })
            await onRefresh()
        } catch (err: unknown) {
            console.error(err)
            setSaveError(err instanceof Error ? err.message : 'Failed to save goal')
            toast({ message: 'Failed to save goal', variant: 'error' })
        } finally {
            setSaving(false)
            setSavingTarget(null)
        }
    }

    const [stoppingManual, setStoppingManual] = useState(false)
    const handleStopManualCharge = async () => {
        setStoppingManual(true)
        try {
            await Api.ev.manualCharge.stop(charger.id)
            toast({ message: `Manual charge stopped for ${charger.name}`, variant: 'success' })
            await onRefresh()
        } catch (err: unknown) {
            console.error(err)
            toast({ message: err instanceof Error ? err.message : 'Failed to stop manual charge', variant: 'error' })
        } finally {
            setStoppingManual(false)
        }
    }

    const handleClear = async () => {
        if (!window.confirm(`Are you sure you want to clear the goal for ${charger.name}?`)) return
        setSaving(true)
        setSaveError(null)
        try {
            await Api.ev.setSchedule(charger.id, { target_soc_percent: null })
            toast({ message: `Goal cleared for ${charger.name}`, variant: 'success' })
            await onRefresh()
        } catch (err: unknown) {
            console.error(err)
            setSaveError(err instanceof Error ? err.message : 'Failed to clear goal')
            toast({ message: 'Failed to clear goal', variant: 'error' })
        } finally {
            setSaving(false)
        }
    }

    const progressPercent = computeProgressPercent(charger)
    const progressText = describeProgress(charger)
    const { statusText } = deriveChargerStatus(charger, balancerEv)
    const statusTone = deriveChargerTone(charger, balancerEv)
    const shortfallText = describeShortfall(charger)
    const socUnavailableText = describeSocUnavailable(charger)
    const socDim = charger.soc_status === 'stale' || charger.status === 'soc_unavailable'

    const showSurplusChip = hasGoal && charger.type === 'current' && surplus !== null

    const chips = (
        <>
            {charger.source === 'ha' && <EvChip tone="water" label="HA-Driven" />}
            {saving ? (
                <EvChip tone="accent" label="Saving…" icon={<Loader2 className="h-2.5 w-2.5 animate-spin" />} />
            ) : planPending ? (
                <EvChip
                    tone="accent"
                    label="RE-PLANNING…"
                    testId="ev-replanning"
                    icon={<Loader2 className="h-2.5 w-2.5 animate-spin" />}
                />
            ) : hasGoal ? (
                <EvChip tone={statusTone} label={statusText} />
            ) : (
                <EvChip tone="muted" label="No goal" />
            )}
        </>
    )

    const dayKey = toLocalISODate(new Date())

    return (
        <section
            ref={measure}
            aria-label={`EV charger ${charger.name}`}
            data-testid={`ev-charger-${charger.id}`}
            className={`flex min-h-0 flex-col gap-2.5 pb-3 pt-3 font-mono ${title === undefined ? 'flex-1' : ''}`}
            style={{ paddingLeft: padX, paddingRight: padX }}
        >
            <EvHeader title={title ?? 'EV Charging'}>{chips}</EvHeader>

            <p className="flex items-center gap-1 text-[10px] text-muted" data-testid="ev-charger-info">
                <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        charger.unreachable ? 'bg-warn' : charger.plugged_in ? 'bg-good' : 'bg-muted'
                    }`}
                />
                <span className="min-w-0 truncate">
                    {title === undefined && `${charger.name} · `}
                    {charger.unreachable ? 'Charger unreachable' : charger.plugged_in ? 'Plugged' : 'Away'}
                    {charger.power_kw !== null && charger.power_kw > 0.05 && ` · ${charger.power_kw.toFixed(1)} kW`}
                </span>
            </p>

            <div className="flex flex-col gap-2" data-testid="ev-card-body">
                {charger.manual_charge && (
                    <div
                        className={`${BANNER} flex items-center justify-between border-ai/20 bg-ai/10 text-ai`}
                        data-testid="ev-manual-charge"
                    >
                        <span className="flex items-center gap-1 font-medium">
                            <Zap className="h-3 w-3" />
                            Manual charge → {charger.manual_charge.target_soc}%
                            {charger.manual_charge.current_a != null && ` · ${charger.manual_charge.current_a} A`}
                        </span>
                        <button
                            type="button"
                            onClick={handleStopManualCharge}
                            disabled={stoppingManual}
                            className="font-semibold hover:text-text disabled:opacity-50"
                        >
                            Stop
                        </button>
                    </div>
                )}

                {charger.disabled_reason && (
                    <p
                        className={`${BANNER} border-warn/20 bg-warn/10 text-warn`}
                        data-testid="ev-disabled-reason"
                        role="status"
                    >
                        Planning disabled: {charger.disabled_reason}
                    </p>
                )}

                {replanFailed && (
                    <p
                        className={`${BANNER} flex items-center gap-1 border-warn/20 bg-warn/10 text-warn`}
                        data-testid="ev-replan-failed"
                        role="status"
                    >
                        <AlertTriangle className="h-3 w-3 shrink-0" />
                        Re-plan failed — showing last plan
                    </p>
                )}

                {awaitingPlugIn && (
                    <p
                        className={`${BANNER} flex items-center gap-1 border-accent/20 bg-accent/10 text-accent-ink`}
                        data-testid="ev-awaiting-plug-in"
                    >
                        <PlugZap className="h-3 w-3 shrink-0" />
                        {plannedStart
                            ? `Planned from ${plannedStart} — plug in the car. No effect on the house battery while away.`
                            : 'Charging planned — plug in the car. No effect on the house battery while away.'}
                    </p>
                )}

                {!planPending && socUnavailableText && (
                    <p
                        className={`${BANNER} border-warn/20 bg-warn/10 text-warn`}
                        data-testid="ev-soc-unavailable"
                        role="status"
                    >
                        {socUnavailableText}
                    </p>
                )}

                {!planPending && shortfallText && (
                    <p className={`${BANNER} border-warn/20 bg-warn/10 text-warn`} data-testid="ev-shortfall">
                        {shortfallText}
                    </p>
                )}

                {saveError && (
                    <p
                        className={`${BANNER} border-bad/20 bg-bad/10 text-bad`}
                        data-testid="ev-save-error"
                        role="alert"
                    >
                        {saveError}
                    </p>
                )}

                <CornerFrame className="px-2.5 py-2" grid frameRef={ledFrameRef} style={ledFrameStyle}>
                    <div className="mb-2 flex items-center justify-between gap-2">
                        <span className="flex items-baseline gap-1.5 whitespace-nowrap" data-testid="ev-readout">
                            <span
                                className={`text-lg font-bold leading-none ${socDim ? 'text-muted' : 'text-[rgb(var(--color-pf-ev))]'}`}
                                data-testid="ev-soc"
                            >
                                {charger.soc_percent != null ? `${Math.round(charger.soc_percent)}%` : '—'}
                            </span>
                            <span className="text-xs text-muted" aria-hidden>
                                →
                            </span>
                            <span className="text-lg font-bold leading-none text-text" data-testid="ev-target">
                                {displayTarget != null ? `${displayTarget}%` : '—'}
                            </span>
                            {!planPending && progressPercent !== null && (
                                <span className="text-[9px] font-normal text-muted" data-testid="ev-progress">
                                    {charger.soc_percent != null && charger.target_soc_percent != null
                                        ? `${progressPercent}% of goal`
                                        : `${progressText ?? 'Progress'} · ${progressPercent}% of goal`}
                                </span>
                            )}
                        </span>
                        <EvGoalMenu
                            goal={goal}
                            hasGoal={hasGoal}
                            chargerType={charger.type}
                            surplus={surplus}
                            target={displayTarget}
                            saving={saving}
                            onSave={saveGoal}
                            onClear={handleClear}
                        />
                    </div>

                    <EvTargetBar
                        value={savingTarget ?? charger.target_soc_percent}
                        lit={litCellCount(charger)}
                        litPercent={litPercentOf(charger)}
                        dim={socDim}
                        disabled={saving}
                        label={`Target charge level for ${charger.name}`}
                        onPreview={setPreviewTarget}
                        onCommit={(target) =>
                            saveGoal(hasGoal ? withFutureDeadline({ ...goal, target }) : defaultGoal(target))
                        }
                    />

                    {(planPending || progressPercent === null) && (
                        <p className="mt-1 text-[9px] text-muted">
                            {hasGoal ? 'Drag to change the target' : 'Drag the bar to set a target'}
                        </p>
                    )}
                </CornerFrame>

                {planPending ? (
                    <p className="text-[10px] italic text-muted" data-testid="ev-replanning-note">
                        Updating the plan for this goal…
                    </p>
                ) : (
                    charger.delivered_kwh !== null &&
                    charger.required_kwh !== null && (
                        <div
                            className={`flex items-baseline justify-between gap-2 text-[10px] ${replanFailed ? 'opacity-60' : ''}`}
                            data-testid="ev-plan-values"
                        >
                            <div className="flex items-baseline gap-1.5">
                                <span className="text-[9px] uppercase tracking-wider text-muted">Delivered Today</span>
                                <span className="font-semibold text-text">
                                    {(charger.delivered_kwh ?? 0).toFixed(1)} kWh
                                </span>
                            </div>
                            <div className="flex items-baseline gap-1.5">
                                <span className="text-[9px] uppercase tracking-wider text-muted">Remaining Need</span>
                                <span className="font-semibold text-accent-ink">
                                    {charger.remaining_kwh !== null
                                        ? `${(charger.remaining_kwh ?? 0).toFixed(1)} kWh`
                                        : '—'}
                                </span>
                            </div>
                        </div>
                    )
                )}

                {/* Planned per-day estimate (known vs forecast-based) */}
                {!planPending && charger.planned_by_day && charger.planned_by_day.length > 0 && (
                    <div className={`flex items-center gap-2 ${replanFailed ? 'opacity-60' : ''}`}>
                        <div className="shrink-0 text-[9px] font-medium uppercase tracking-wider text-muted">
                            Planned per day{replanFailed && ' (last plan)'}
                        </div>
                        <div className="custom-scrollbar flex min-w-0 flex-1 justify-end gap-1 overflow-x-auto">
                            {charger.planned_by_day.map((day) => {
                                const d = parseLocalISODate(day.date)
                                const dayName = d.toLocaleDateString([], { weekday: 'short' })
                                const isToday = day.date === dayKey
                                const estimated = day.basis === 'estimated'
                                return (
                                    <div
                                        key={day.date}
                                        data-testid={`planned-day-${day.date}`}
                                        data-basis={day.basis}
                                        title={
                                            estimated
                                                ? 'Estimate based on forecast prices — updates as prices are published'
                                                : 'Planned on published prices'
                                        }
                                        className={`flex shrink-0 items-baseline gap-1 rounded border px-1.5 py-px ${
                                            isToday
                                                ? 'border-accent/30 bg-accent/10 text-accent-ink'
                                                : 'border-line bg-surface2 text-muted'
                                        } ${estimated ? 'border-dashed opacity-60' : ''}`}
                                    >
                                        <span className="text-[8px] font-semibold uppercase">{dayName}</span>
                                        <span className="text-[10px] font-bold">{day.kwh.toFixed(1)}</span>
                                        {estimated && <span className="text-[8px] italic">est.</span>}
                                    </div>
                                )
                            })}
                        </div>
                    </div>
                )}
            </div>

            <div
                className="mt-auto flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[10px] font-bold uppercase tracking-wider"
                data-testid="ev-card-footer"
            >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {hasGoal && charger.keep_on_after_target && (
                        <span className="flex items-center gap-1 text-good" data-testid="ev-keep-on">
                            <span className="h-1 w-1 rounded-full bg-good" />
                            Keep on
                        </span>
                    )}
                    {showSurplusChip && (
                        <span
                            className={`flex items-center gap-1 ${surplus ? 'text-good' : 'text-warn'}`}
                            data-testid="ev-surplus-chip"
                            title={
                                surplus
                                    ? 'Charges from surplus PV when available'
                                    : 'Surplus absorption off: add this charger to Excess PV priority'
                            }
                        >
                            <Sun className="h-3 w-3" aria-hidden />
                            {surplus ? 'Surplus PV' : 'Surplus PV off'}
                        </span>
                    )}
                </div>
                {hasGoal && goal.repeat === 'none' && (
                    <span className="font-medium normal-case tracking-normal text-muted" data-testid="ev-once-date">
                        {repeatLabel(goal)} ({goal.readyByDate})
                    </span>
                )}
            </div>
        </section>
    )
}
