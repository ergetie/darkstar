import type { GiveWayOrderEntry, LoadBalancerPointStatus, LoadBalancerStatusResponse } from './api'

/** Pure helpers for the fuse radar: geometry, colour thresholds, callouts, badge and device chips. */

export type RadarTone = 'mint' | 'gold' | 'coral'
export type BadgeTone = RadarTone | 'muted'
export type RadarLayer = 'core' | 'halo'
/** A colour between two tones: `t` = 0 is `from`, 1 is `to`. */
export type RadarBlend = { from: RadarTone; to: RadarTone; t: number }

/** Heat (%) from which the arc leaves mint. */
export const HEAT_WATCH_PERCENT = 40
export const DEFAULT_SAFETY_PERCENT = 80
export const DEFAULT_TARGET_PERCENT = 85

/** Phase identity colours (design tokens): index 0 = L1. */
export const PHASE_COLORS = [
    'rgb(var(--color-phase-l1))',
    'rgb(var(--color-phase-l2))',
    'rgb(var(--color-phase-l3))',
] as const

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x))

/** mint below `lo`, gold from `lo` to `hi`, coral from `hi`; `w` is the blend width before each edge. */
export function bandBlend(x: number, lo: number, hi: number, w: number): RadarBlend {
    if (x < lo - w) return { from: 'mint', to: 'mint', t: 0 }
    if (x < lo) return { from: 'mint', to: 'gold', t: (x - lo + w) / w }
    if (x < hi - w) return { from: 'gold', to: 'gold', t: 0 }
    if (x < hi) return { from: 'gold', to: 'coral', t: clamp((x - hi + w) / w, 0, 1) }
    return { from: 'coral', to: 'coral', t: 0 }
}

/** Load ratio (amps / rating): mint below the ramp-up target, gold up to the rating, coral above it. */
export function loadBlend(ratio: number, targetPercent: number = DEFAULT_TARGET_PERCENT): RadarBlend {
    return bandBlend(ratio, targetPercent / 100, 1, 0.06)
}

/** Heat (%): mint below 40, gold from 40, coral at/above the point's intervention percent. */
export function heatBlend(heatPercent: number, safetyPercent: number = DEFAULT_SAFETY_PERCENT): RadarBlend {
    const hi = Math.max(safetyPercent, HEAT_WATCH_PERCENT + 1)
    return bandBlend(heatPercent, HEAT_WATCH_PERCENT, hi, Math.min(8, hi - HEAT_WATCH_PERCENT))
}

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

export function blendTone(blend: RadarBlend): RadarTone {
    return blend.t >= 0.5 ? blend.to : blend.from
}

export function toneColor(tone: RadarTone, layer: RadarLayer = 'core'): string {
    return `rgb(var(--color-radar-${tone}${layer === 'halo' ? '-halo' : ''}))`
}

/** CSS colour for a blend (design token variables, mixed with color-mix between tones). */
export function blendColor(blend: RadarBlend, layer: RadarLayer = 'core'): string {
    if (blend.from === blend.to || blend.t <= 0) return toneColor(blend.from, layer)
    if (blend.t >= 1) return toneColor(blend.to, layer)
    return `color-mix(in srgb, ${toneColor(blend.to, layer)} ${Math.round(blend.t * 100)}%, ${toneColor(blend.from, layer)})`
}

// ---- geometry (viewBox 0 0 186 196) ----
export const RADAR = {
    width: 186,
    /** Visible height: the drawing ends near y=165, so there is no empty band below it */
    height: 170,
    top: 3,
    cx: 93,
    cy: 100,
    r50: 26,
    r85: 44.2,
    r100: 52,
    rHeat: 63,
    /** Spoke angles of L1, L2, L3 in degrees */
    angles: [-90, 150, 30] as const,
    /** Total sweep of a phase's heat arc at 100 % */
    span: 88,
}

export function polar(r: number, deg: number): [number, number] {
    const a = (deg * Math.PI) / 180
    return [RADAR.cx + r * Math.cos(a), RADAR.cy + r * Math.sin(a)]
}

export function arcPath(r: number, from: number, to: number): string {
    const [x1, y1] = polar(r, from)
    const [x2, y2] = polar(r, to)
    return `M${x1} ${y1} A${r} ${r} 0 ${Math.abs(to - from) > 180 ? 1 : 0} 1 ${x2} ${y2}`
}

/** Vertex distance from the centre: amps / rating of R100, clamped to 0.08..1.16. */
export function vertexRadius(amps: number, rating: number): number {
    const ratio = rating > 0 && Number.isFinite(amps) ? amps / rating : 0
    return clamp(ratio, 0.08, 1.16) * RADAR.r100
}

/** Half sweep (degrees) of a heat arc; 0 (nothing drawn) for no heat, at least 4 % otherwise. */
export function heatHalfSpan(heatPercent: number | null | undefined): number {
    if (heatPercent == null || !Number.isFinite(heatPercent) || heatPercent <= 0) return 0
    return ((RADAR.span / 2) * clamp(heatPercent, 4, 100)) / 100
}

// ---- readings and callout ----
export type RadarReading = { amps: number; heat: number | null }
export type RadarSummary = { phase: number; text: string; tone: RadarTone; free: number; heat: number }

export function readingsOf(point: LoadBalancerPointStatus): RadarReading[] {
    return [1, 2, 3].map((phase) => {
        const heat = point.phase_heat_percent?.[phase]
        return {
            amps: Number.isFinite(point.phase_current_a[phase]) ? point.phase_current_a[phase] : 0,
            heat: heat != null && Number.isFinite(heat) ? Math.max(0, heat) : null,
        }
    })
}

/** Worst phase (closest to rating or to the intervention heat) and its one-line callout. */
export function radarSummary(
    rating: number,
    readings: RadarReading[],
    targetPercent: number = DEFAULT_TARGET_PERCENT,
    safetyPercent: number = DEFAULT_SAFETY_PERCENT,
): RadarSummary {
    let worst = 0
    let score = -1
    readings.forEach((r, i) => {
        const s = Math.max(rating > 0 ? r.amps / rating : 0, (r.heat ?? 0) / safetyPercent)
        if (s > score) {
            score = s
            worst = i
        }
    })
    const r = readings[worst] ?? { amps: 0, heat: null }
    const heat = Math.round(r.heat ?? 0)
    const free = rating - r.amps
    const label = `L${worst + 1}`
    const ratio = rating > 0 ? r.amps / rating : 0
    const heatTone = blendTone(heatBlend(heat, safetyPercent))
    let text: string
    if (!(rating > 0)) text = `${label} · NO RATING`
    else if (free < 0) text = `${label} · +${(-free).toFixed(1)} A OVER${heat > 0 ? ` · HEAT ${heat}%` : ''}`
    else if (heat >= HEAT_WATCH_PERCENT) text = `${label} · HEAT ${heat}%`
    else text = `${label} · ${free.toFixed(1)} A FREE`
    const loadTone: RadarTone = ratio > 1 ? 'coral' : ratio >= targetPercent / 100 ? 'gold' : 'mint'
    const rank: Record<RadarTone, number> = { mint: 0, gold: 1, coral: 2 }
    const tone = rank[loadTone] >= rank[heatTone] ? loadTone : heatTone
    return { phase: worst + 1, text, tone, free, heat }
}

/** Screen-reader description of one radar. */
export function radarLabel(name: string, rating: number, readings: RadarReading[]): string {
    const phases = readings
        .map((r, i) => `L${i + 1} ${r.amps.toFixed(1)} A${r.heat != null ? `, heat ${Math.round(r.heat)}%` : ''}`)
        .join('; ')
    return `${name}${rating > 0 ? ` (${rating} A)` : ''}: ${phases}`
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
