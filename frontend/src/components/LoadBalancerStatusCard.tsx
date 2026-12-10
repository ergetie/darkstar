import { useEffect, useState } from 'react'
import Card from './Card'
import LoadBalancerPanel from './LoadBalancerPanel'
import {
    Api,
    type GiveWayOrderEntry,
    type LoadBalancerStatusResponse,
    type ProtectionHistoryResponse,
} from '../lib/api'
import { useLiveFusePhases } from '../lib/fuseLivePhases'
import { useSocket } from '../lib/hooks'
import { markReceived, staleAfterSeconds, statusAgeSeconds } from '../lib/statusAge'
import { useStaleSelfHeal } from '../lib/useStaleSelfHeal'
import { displayTimeZone } from '../lib/timezone'
import { DEFAULT_PANEL_HOURS } from '../lib/loadBalancerPanel'

// eslint-disable-next-line react-refresh/only-export-components -- pure data, reused by the Dashboard cards
export const STATE_LABELS: Record<string, string> = {
    disabled: 'Disabled',
    idle: 'Within Limits',
    throttling: 'Throttling',
    shedding: 'Shedding Loads',
    paused: 'Paused',
    stale_fallback: 'Sensor Stale',
}

// eslint-disable-next-line react-refresh/only-export-components -- pure data, reused by the Dashboard cards
export const EV_STATE_LABELS: Record<string, string> = {
    idle: 'Idle',
    throttling: 'Throttling',
    paused: 'Paused',
    stale_fallback: 'Sensor Stale',
}

// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function phaseColor(currentA: number, fuseA: number, marginPercent: number): string {
    if (currentA > fuseA) return 'bg-bad'
    if (currentA >= (fuseA * marginPercent) / 100) return 'bg-accent'
    return 'bg-good'
}

// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function chargerSetpointText(ev: LoadBalancerStatusResponse['ev'][number]): string {
    if (ev.setpoint_a === null) return 'Paused'
    const drawing = measuredDrawText(ev)
    if (ev.planned_target_a !== null && ev.planned_target_a !== ev.setpoint_a) {
        return `${ev.setpoint_a}A (planned ${ev.planned_target_a}A)${drawing}`
    }
    return `${ev.setpoint_a}A${drawing}`
}

/** battery-load-balancing: "7.0 kW (planned 10.0 kW)" for capped grid charging. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function batteryCapText(battery: NonNullable<LoadBalancerStatusResponse['battery']>): string {
    if (battery.state === 'paused') return `Paused (planned ${(battery.planned_w / 1000).toFixed(1)} kW)`
    const cap = `${(battery.cap_w / 1000).toFixed(1)} kW`
    if (battery.cap_w < battery.planned_w) return `${cap} (planned ${(battery.planned_w / 1000).toFixed(1)} kW)`
    return cap
}

/** Whether the battery row should show: grid charging is planned or capped. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function batteryRowVisible(battery: LoadBalancerStatusResponse['battery']): boolean {
    return !!battery && (battery.planned_w > 0 || battery.state !== 'idle')
}

/** load-balancer-graceful-degradation 6.4: "1-phase on L1 — relieving L3". */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function reliefText(ev: LoadBalancerStatusResponse['ev'][number]): string {
    if (ev.relief_reason) return ev.relief_reason
    return `1-phase on L${ev.phase_1_line ?? 1} — relieving an overloaded phase`
}

/** ev-measured-draw: ", drawing X A" when the car's measured draw is known. */
function measuredDrawText(ev: LoadBalancerStatusResponse['ev'][number]): string {
    if (ev.measured_a === null || ev.measured_a === undefined) return ''
    return `, drawing ${ev.measured_a.toFixed(1)}A`
}

// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function formatAge(ageSeconds: number): string {
    if (ageSeconds < 60) return `${Math.max(0, Math.round(ageSeconds))}s ago`
    if (ageSeconds < 3600) return `${Math.floor(ageSeconds / 60)}m ago`
    return `${Math.floor(ageSeconds / 3600)}h ago`
}

const HISTORY_REFRESH_MS = 60_000

export default function LoadBalancerStatusCard() {
    const [status, setStatus] = useState<LoadBalancerStatusResponse | null>(null)
    // Timestamp (ms epoch) of the latest received payload, for "updated Xs ago"
    const [nowMs, setNowMs] = useState<number>(() => Date.now())
    const [giveWayOrder, setGiveWayOrder] = useState<GiveWayOrderEntry[] | null>(null)
    const [timeZone, setTimeZone] = useState(displayTimeZone())
    const [hours, setHours] = useState(DEFAULT_PANEL_HOURS)
    const [history, setHistory] = useState<ProtectionHistoryResponse | null>(null)
    const [historyAt, setHistoryAt] = useState(() => Date.now())
    const liveStatus = useLiveFusePhases(status)
    const healedStale = useStaleSelfHeal(status, () => {
        Api.executor
            .loadBalancerStatus()
            .then((s) => setStatus(markReceived(s)))
            .catch((err) => console.error('Failed to refresh load balancer status', err))
    })
    const enabled = status?.enabled === true

    useEffect(() => {
        // Give-way order lives in the config; without it the strip keeps the status order.
        Promise.resolve()
            .then(() => Api.config())
            .then((cfg) => {
                const lb = (cfg as { load_balancing?: { give_way_order?: GiveWayOrderEntry[] } }).load_balancing
                setGiveWayOrder(lb?.give_way_order ?? null)
                const tz = (cfg as { timezone?: string }).timezone
                if (tz) setTimeZone(tz)
            })
            .catch(() => undefined)
        Api.executor
            .loadBalancerStatus()
            .then((s) => setStatus(markReceived(s)))
            .catch((err) => console.error('Failed to load load-balancer status', err))
    }, [])

    useSocket('live_metrics', (data: unknown) => {
        const payload = data as { load_balancing?: LoadBalancerStatusResponse }
        if (payload.load_balancing) setStatus(markReceived(payload.load_balancing))
    })

    // History: refetched on range change and every minute while balancing is on.
    useEffect(() => {
        if (!enabled) return
        let alive = true
        const load = () =>
            Api.executor
                .loadBalancerHistory(hours)
                .then((res) => {
                    if (!alive) return
                    setHistory(res)
                    setHistoryAt(Date.now())
                })
                .catch(() => undefined)
        void load()
        const timer = setInterval(() => void load(), HISTORY_REFRESH_MS)
        return () => {
            alive = false
            clearInterval(timer)
        }
    }, [enabled, hours])

    // Keep the freshness indicator ticking continuously.
    useEffect(() => {
        const timer = setInterval(() => setNowMs(Date.now()), 1000)
        return () => clearInterval(timer)
    }, [])

    if (!status) {
        return (
            <Card className="min-w-0 p-3 md:p-4">
                <div className="animate-pulse text-sm text-muted">Loading load balancer status…</div>
            </Card>
        )
    }

    // Age on the backend's clock (sample time vs the send time), plus local time since arrival.
    const ageSeconds = statusAgeSeconds(status, nowMs)
    const feedStale = healedStale || ageSeconds > staleAfterSeconds(status.tick_interval_s)

    return (
        <LoadBalancerPanel
            status={liveStatus ?? status}
            history={history}
            hours={hours}
            onHoursChange={setHours}
            nowMs={nowMs}
            axisEndMs={historyAt}
            ageSeconds={ageSeconds}
            feedStale={feedStale}
            order={giveWayOrder}
            timeZone={timeZone}
        />
    )
}
