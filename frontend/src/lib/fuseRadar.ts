import type { GiveWayOrderEntry, LoadBalancerPointStatus, LoadBalancerStatusResponse } from './api'

/** Pure helpers of the fuse protection views: tones, readings, header badge and device chips. */

export type RadarTone = 'mint' | 'gold' | 'coral'
export type BadgeTone = RadarTone | 'muted'
export type RadarLayer = 'core' | 'halo'

/** Heat (%) from which the history chart's heat strip leaves its calm colour. */
export const HEAT_WATCH_PERCENT = 40
export const DEFAULT_SAFETY_PERCENT = 80
export const DEFAULT_TARGET_PERCENT = 85

/** Phase identity colours (design tokens): index 0 = L1. */
export const PHASE_COLORS = [
    'rgb(var(--color-phase-l1))',
    'rgb(var(--color-phase-l2))',
    'rgb(var(--color-phase-l3))',
] as const

/** Tailwind text classes of the radar tone tokens. */
export const TONE_TEXT: Record<RadarTone, string> = {
    mint: 'text-radar-mint',
    gold: 'text-radar-gold',
    coral: 'text-radar-coral',
}
/** Tailwind classes of a header badge (text + tinted fill). */
export const BADGE_CLASS: Record<BadgeTone, string> = {
    mint: 'text-radar-mint bg-radar-mint/10',
    gold: 'text-radar-gold bg-radar-gold/10',
    coral: 'text-radar-coral bg-radar-coral/10',
    muted: 'text-muted bg-surface2',
}

export function toneColor(tone: RadarTone, layer: RadarLayer = 'core'): string {
    return `rgb(var(--color-radar-${tone}${layer === 'halo' ? '-halo' : ''}))`
}

// ---- readings ----
export type RadarReading = { amps: number; heat: number | null }

export function readingsOf(point: LoadBalancerPointStatus): RadarReading[] {
    return [1, 2, 3].map((phase) => {
        const heat = point.phase_heat_percent?.[phase]
        return {
            amps: Number.isFinite(point.phase_current_a[phase]) ? point.phase_current_a[phase] : 0,
            heat: heat != null && Number.isFinite(heat) ? Math.max(0, heat) : null,
        }
    })
}

// ---- header badge ----
export type FuseBadge = { label: string; tone: BadgeTone }

/** Real balancer state as a badge: OFF, STALE, RELIEVING, WATCHING HEAT or NOMINAL. */
export function fuseBadge(
    status: LoadBalancerStatusResponse,
    points: LoadBalancerPointStatus[],
    stale: boolean,
): FuseBadge {
    if (!status.enabled || status.state === 'disabled') return { label: 'OFF', tone: 'muted' }
    if (stale || status.state === 'stale_fallback') return { label: 'STALE', tone: 'muted' }
    if (
        ['throttling', 'shedding', 'paused'].includes(status.state) ||
        points.some((p) => p.relief_active) ||
        status.ev.some((ev) => ev.relief_1p)
    )
        return { label: 'RELIEVING', tone: 'coral' }
    const heatActive = points.some((p) =>
        Object.values(p.phase_heat_state ?? {}).some((s) => s === 'heating' || s === 'holding'),
    )
    if (heatActive) return { label: 'WATCHING HEAT', tone: 'gold' }
    return { label: 'NOMINAL', tone: 'mint' }
}

// ---- controlled device chips ----
export type DeviceChip = {
    key: string
    /** Position in the give-way order (1 = gives way first); null when the order is unknown */
    rank: number | null
    name: string
    state: string
    /** Cut, paused or shed: highlighted */
    cut: boolean
    title?: string
}

const kw = (w: number) => `${+(w / 1000).toFixed(1)}`

/** Chips for every controlled device, ordered by give-way order when it is known. */
export function deviceChips(status: LoadBalancerStatusResponse, order?: GiveWayOrderEntry[] | null): DeviceChip[] {
    const chips: DeviceChip[] = []
    for (const ev of status.ev) {
        const planned = ev.planned_target_a
        let state: string
        let cut = false
        if (ev.setpoint_a === null) {
            state = 'PAUSED'
            cut = true
        } else if (planned !== null && planned > ev.setpoint_a) {
            state = `${planned}→${ev.setpoint_a} A`
            cut = true
        } else state = `${ev.setpoint_a} A`
        if (ev.relief_1p) {
            state += ' · 1-PHASE'
            cut = true
        }
        chips.push({
            key: `charger:${ev.charger_id}`,
            rank: null,
            name: ev.charger_name,
            state,
            cut,
            title: ev.relief_reason || ev.reason || undefined,
        })
    }
    const battery = status.battery
    if (battery && (battery.planned_w > 0 || battery.state !== 'idle')) {
        const paused = battery.state === 'paused'
        const capped = battery.cap_w < battery.planned_w
        chips.push({
            key: 'battery:',
            rank: null,
            name: 'Battery',
            state: paused
                ? 'PAUSED'
                : capped
                  ? `${kw(battery.planned_w)}→${kw(battery.cap_w)} kW`
                  : `${kw(battery.cap_w)} kW`,
            cut: paused || capped,
            title: battery.reason || undefined,
        })
    }
    for (const load of status.shed) {
        const active = load.actively_shedding === true
        chips.push({
            key: `shed:${load.load_id}`,
            rank: null,
            name: load.load_id,
            state: active ? 'SHED' : load.shed ? 'OFF' : 'ON',
            cut: active,
            title: load.reason || undefined,
        })
    }
    if (!order || order.length === 0) return chips
    const index = new Map(order.map((e, i) => [`${e.kind}:${e.kind === 'battery' ? '' : e.id}`, i]))
    return chips
        .map((chip, i) => ({ chip, i, o: index.get(chip.key) }))
        .sort((a, b) => (a.o ?? Infinity) - (b.o ?? Infinity) || a.i - b.i)
        .map(({ chip }, rank) => ({ ...chip, rank: index.has(chip.key) ? rank + 1 : null }))
}
