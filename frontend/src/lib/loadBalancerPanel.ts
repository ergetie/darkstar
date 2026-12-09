import type {
    DeviceHistory,
    DeviceHistorySample,
    GiveWayOrderEntry,
    LoadBalancerEvStatus,
    LoadBalancerPointStatus,
    LoadBalancerStatusResponse,
    ProtectionHistoryPoint,
    ProtectionHistorySample,
} from './api'
import { HEAT_WATCH_PERCENT, type BadgeTone, type RadarTone } from './fuseRadar'

/** Pure helpers of the Executor load balancer panel: text, badges, chart series, lanes and chips. */

export const PANEL_RANGES: { label: string; hours: number }[] = [
    { label: '1H', hours: 1 },
    { label: '6H', hours: 6 },
    { label: '24H', hours: 24 },
]
export const DEFAULT_PANEL_HOURS = 6

export type Span = { startMs: number; endMs: number }
export type Phase = 1 | 2 | 3
export const PHASES: Phase[] = [1, 2, 3]

// ---- small formatting ----
const num = (value: number, digits = 1) => `${+value.toFixed(digits)}`
const kw = (w: number) => num(w / 1000, 1)

/** "6 s", "3 min", "2 h" age for badges and the freshness chip. */
export function shortAge(seconds: number): string {
    const s = Math.max(0, Math.round(seconds))
    if (s < 120) return `${s} s`
    if (s < 7200) return `${Math.round(s / 60)} min`
    return `${Math.round(s / 3600)} h`
}

export const POSITION_LABEL: Record<string, string> = {
    grid: 'GRID FUSE',
    house: 'HOUSE FUSE',
    unspecified: 'UNSPECIFIED',
}

// ---- names of carried devices ----
/** Display name of a device key (`charger:<id>`, `shed:<id>`, `battery`) from the status. */
export function deviceName(key: string, status: LoadBalancerStatusResponse): string {
    if (key === 'battery' || key === 'battery:') return 'Battery'
    const [kind, ...rest] = key.split(':')
    const id = rest.join(':')
    if (kind === 'charger') return status.ev.find((e) => e.charger_id === id)?.charger_name ?? id
    return id
}

// ---- badges ----
export type PointBadge = { label: string; tone: BadgeTone }

/** Age (s) of the point's last heat sample, or null when unknown. */
export function pointSampleAge(point: LoadBalancerPointStatus, nowMs: number): number | null {
    const at = point.heat_sampled_at ? Date.parse(point.heat_sampled_at) : NaN
    return Number.isFinite(at) ? Math.max(0, (nowMs - at) / 1000) : null
}

/**
 * Badges of a point: RELIEVING with the relief amps, WORST (only with several points),
 * STALE with the silent phases and age; OK when there is nothing else to say.
 */
export function pointBadges(
    point: LoadBalancerPointStatus,
    opts: { stale: boolean; multiple: boolean; nowMs: number },
): PointBadge[] {
    const badges: PointBadge[] = []
    if (point.relief_active) {
        const amps = point.relief_a && point.relief_a > 0 ? ` −${num(point.relief_a)} A` : ''
        badges.push({ label: `RELIEVING${amps}`, tone: 'coral' })
    }
    if (opts.multiple && point.worst) badges.push({ label: 'WORST', tone: 'gold' })
    if (opts.stale) {
        const phases = (point.stale_phases ?? []).map((p) => `L${p}`).join(' ')
        const age = pointSampleAge(point, opts.nowMs)
        badges.push({
            label: `STALE${phases ? ` · ${phases} NO UPDATE` : ''}${age !== null ? ` ${shortAge(age).toUpperCase()}` : ''}`,
            tone: 'muted',
        })
    }
    if (badges.length === 0) badges.push({ label: 'OK', tone: 'mint' })
    return badges
}

// ---- reason line ----
export type ReasonSegment = { text: string; tone?: RadarTone | 'muted'; strong?: boolean }

const TREND_WORD: Record<string, string> = { heating: '↑ heating', cooling: '↓ cooling', holding: '→ holding' }
export const TREND_ARROW: Record<string, string> = { heating: '↑', cooling: '↓', holding: '→' }

/** Phase of a point with the highest load or heat relative to its limits. */
export function worstPhase(point: LoadBalancerPointStatus, safetyPercent: number): Phase {
    const rating = point.rating_a ?? 0
    let best: Phase = 1
    let score = -1
    for (const phase of PHASES) {
        const load = rating > 0 ? (point.phase_current_a[phase] ?? 0) / rating : 0
        const heat = (point.phase_heat_percent?.[phase] ?? 0) / Math.max(1, safetyPercent)
        const s = Math.max(load, heat)
        if (s > score) {
            score = s
            best = phase
        }
    }
    return best
}

function deviceClauses(status: LoadBalancerStatusResponse): string[] {
    const clauses: string[] = []
    for (const ev of status.ev) {
        if (ev.state === 'stale_fallback') {
            clauses.push(`${ev.charger_name} held at fail-safe${ev.setpoint_a !== null ? ` ${ev.setpoint_a} A` : ''}`)
        } else if (ev.setpoint_a === null && ev.state === 'paused') {
            clauses.push(`${ev.charger_name} paused`)
        } else if (ev.setpoint_a !== null && ev.planned_target_a != null && ev.planned_target_a > ev.setpoint_a) {
            clauses.push(
                `${ev.charger_name} throttled ${num(ev.planned_target_a)}→${num(ev.setpoint_a)} A${ev.relief_1p ? ' on 1 phase' : ''}`,
            )
        } else if (ev.relief_1p) {
            clauses.push(`${ev.charger_name} held to 1 phase`)
        }
    }
    for (const load of status.shed) {
        if (load.actively_shedding) clauses.push(`${load.load_id} shed`)
    }
    const battery = status.battery
    if (battery) {
        if (battery.state === 'paused') clauses.push(`battery grid charge paused (planned ${kw(battery.planned_w)} kW)`)
        else if (battery.cap_w < battery.planned_w)
            clauses.push(`battery grid charge capped ${kw(battery.planned_w)}→${kw(battery.cap_w)} kW`)
    }
    return clauses
}

/**
 * Plain-language summary of what the balancer does and why, from the real status only: the
 * worst point and phase, the devices it limits, the heat and its trend. Empty when disabled.
 */
export function reasonLine(
    status: LoadBalancerStatusResponse,
    points: LoadBalancerPointStatus[],
    staleById: Record<string, boolean>,
    nowMs: number,
): ReasonSegment[] {
    if (!status.enabled || status.state === 'disabled') return []
    const name = (p: LoadBalancerPointStatus) => p.name || p.id
    const stalePoints = points.filter((p) => staleById[p.id])
    if (stalePoints.length > 0) {
        const p = stalePoints[0]
        const phases = (p.stale_phases ?? []).map((n) => `L${n}`).join(' and ')
        const age = pointSampleAge(p, nowMs)
        const failsafe = status.ev.filter((e) => e.state === 'stale_fallback')
        const tail =
            failsafe.length > 0
                ? ` Devices it carries (${failsafe.map((e) => e.charger_name).join(', ')}) held at fail-safe${
                      failsafe[0].setpoint_a !== null ? ` ${failsafe[0].setpoint_a} A` : ''
                  }.`
                : ''
        return [
            { text: `${name(p)} readings stale`, tone: 'muted', strong: true },
            {
                text: ` — ${phases ? `${phases} sensor ` : ''}no update${age !== null ? ` for ${shortAge(age)}` : ''}.${tail}`,
            },
        ]
    }
    const worst = points.find((p) => p.id === status.worst_point) ?? points.find((p) => p.worst) ?? points[0]
    if (!worst) return [{ text: status.reason.replace(/(?:^|;\s*)Fuse heat:.*$/, '').trim() }]
    const safety = worst.fuse_safety_percent ?? 80
    const phase = worstPhase(worst, safety)
    const rating = worst.rating_a ?? 0
    const amps = worst.phase_current_a[phase] ?? 0
    const heat = Math.round(worst.phase_heat_percent?.[phase] ?? 0)
    const state = worst.phase_heat_state?.[phase]
    const clauses = deviceClauses(status)
    const relieving = status.state !== 'idle' || worst.relief_active || clauses.length > 0
    const heatText =
        heat >= 1
            ? ` Heat ${heat}%${state && TREND_WORD[state] ? ` ${TREND_WORD[state]}` : ''} (acts at ${num(safety, 0)}%).`
            : ''
    const lead = `${name(worst)} L${phase}`
    if (relieving) {
        const over = rating > 0 && amps > rating ? `${num(amps)} A over ${num(rating)} A` : null
        const base = [over, ...clauses].filter(Boolean).join('; ')
        const fallback = status.reason.replace(/(?:^|;\s*)Fuse heat:.*$/, '').trim()
        return [
            { text: `Relieving ${lead}`, tone: 'coral', strong: true },
            { text: ` — ${base || fallback || 'limiting loads'}.${heatText}` },
        ]
    }
    const free = rating > 0 ? `${num(rating - amps)} A free` : 'no rating set'
    return [
        { text: 'Within limits', tone: 'mint', strong: true },
        { text: ` — ${lead} has ${free}.${heatText || ' No heat building.'}` },
    ]
}

// ---- time axis ----
export function bucketMs(minutes: number | undefined): number {
    return Math.max(1, minutes ?? 1) * 60_000
}

/** Relative tick labels ("-5h", "-50m", "now") at six even steps of the range. */
export function timeTicks(hours: number): { frac: number; label: string }[] {
    const totalMin = hours * 60
    return Array.from({ length: 7 }, (_, k) => {
        if (k === 6) return { frac: 1, label: 'now' }
        const back = (totalMin * (6 - k)) / 6
        const label =
            back >= 60 && back % 60 === 0 ? `-${back / 60}h` : back >= 60 ? `-${+(back / 60).toFixed(1)}h` : `-${back}m`
        return { frac: k / 6, label }
    })
}

// ---- point series ----
export type PointSample = {
    tMs: number
    avg: (number | null)[]
    peak: (number | null)[]
    heat: (number | null)[]
    relief: boolean
    reliefA: number | null
    stale: boolean
}

export function pointSamples(point: ProtectionHistoryPoint | undefined): PointSample[] {
    if (!point) return []
    const out: PointSample[] = []
    for (const s of point.samples) {
        const tMs = Date.parse(s.t)
        if (!Number.isFinite(tMs)) continue
        const get = (kind: 'current' | 'peak' | 'heat') =>
            PHASES.map((p) => {
                const key =
                    kind === 'current'
                        ? (`current_l${p}_a` as const)
                        : kind === 'peak'
                          ? (`peak_l${p}_a` as const)
                          : (`heat_l${p}_pct` as const)
                return (s as ProtectionHistorySample)[key]
            })
        out.push({
            tMs,
            avg: get('current'),
            peak: get('peak'),
            heat: get('heat'),
            relief: s.relief,
            reliefA: s.relief_max_a ?? null,
            stale: s.stale,
        })
    }
    return out
}

/** Merge spans that touch or overlap (within `slack` ms). */
export function mergeSpans(spans: Span[], slack = 1): Span[] {
    const sorted = [...spans].sort((a, b) => a.startMs - b.startMs)
    const out: Span[] = []
    for (const span of sorted) {
        const last = out[out.length - 1]
        if (last && span.startMs <= last.endMs + slack) last.endMs = Math.max(last.endMs, span.endMs)
        else out.push({ ...span })
    }
    return out
}

/**
 * Periods without data: holes between recorded buckets, buckets with no fresh reading on any
 * phase, and the stretch up to `nowMs` when recording stopped. Time before the first sample is
 * not a gap (nothing was recorded yet).
 */
export function noDataSpans(samples: PointSample[], bucket: number, nowMs: number): Span[] {
    const spans: Span[] = []
    let previousEnd: number | null = null
    for (const s of samples) {
        if (previousEnd !== null && s.tMs - previousEnd > bucket * 0.5)
            spans.push({ startMs: previousEnd, endMs: s.tMs })
        if (s.avg.every((v) => v === null)) spans.push({ startMs: s.tMs, endMs: s.tMs + bucket })
        previousEnd = s.tMs + bucket
    }
    // Recorded minutes lag the clock by up to a bucket; a longer silence is a gap.
    if (previousEnd !== null && nowMs - previousEnd > bucket * 2) spans.push({ startMs: previousEnd, endMs: nowMs })
    return mergeSpans(spans, bucket * 0.5)
}

/** Relief periods with their largest relief amount. */
export function reliefPeriods(samples: PointSample[], bucket: number): (Span & { amps: number | null })[] {
    const out: (Span & { amps: number | null })[] = []
    for (const s of samples) {
        if (!s.relief) continue
        const last = out[out.length - 1]
        if (last && s.tMs - last.endMs <= bucket * 0.5) {
            last.endMs = s.tMs + bucket
            if (s.reliefA !== null) last.amps = Math.max(last.amps ?? 0, s.reliefA)
        } else out.push({ startMs: s.tMs, endMs: s.tMs + bucket, amps: s.reliefA })
    }
    return out
}

/** Contiguous runs of samples with a value for `pick` (null breaks the run). */
export function runs<T>(
    samples: PointSample[],
    bucket: number,
    pick: (s: PointSample) => T | null,
): { tMs: number; value: T }[][] {
    const out: { tMs: number; value: T }[][] = []
    let current: { tMs: number; value: T }[] = []
    let previous: number | null = null
    for (const s of samples) {
        const value = pick(s)
        const hole = previous !== null && s.tMs - previous > bucket * 1.5
        if (value === null || hole) {
            if (current.length > 0) out.push(current)
            current = []
        }
        if (value !== null) current.push({ tMs: s.tMs, value })
        previous = s.tMs
    }
    if (current.length > 0) out.push(current)
    return out
}

// ---- heat strip ----
export type HeatCell = { startMs: number; endMs: number; tone: RadarTone; opacity: number }

/** Heat colour tone: mint, gold from the watch level, coral at the point's action level. */
export function heatTone(heat: number, safetyPercent: number): RadarTone {
    if (heat >= safetyPercent) return 'coral'
    return heat >= HEAT_WATCH_PERCENT ? 'gold' : 'mint'
}

/** Heat strip of one phase as runs of equal tone and (coarse) strength; heat under 1 % is not drawn. */
export function heatCells(
    samples: PointSample[],
    phaseIndex: number,
    bucket: number,
    safetyPercent: number,
): HeatCell[] {
    const cells: HeatCell[] = []
    for (const s of samples) {
        const h = s.heat[phaseIndex]
        if (h === null || h === undefined || h < 1) continue
        const tone = heatTone(h, safetyPercent)
        const opacity = Math.round((0.35 + 0.65 * Math.min(1, h / Math.max(1, safetyPercent))) * 10) / 10
        const last = cells[cells.length - 1]
        if (last && last.tone === tone && last.opacity === opacity && s.tMs - last.endMs <= bucket * 0.5) {
            last.endMs = s.tMs + bucket
        } else cells.push({ startMs: s.tMs, endMs: s.tMs + bucket, tone, opacity })
    }
    return cells
}

/** Sample whose bucket holds `ms`, else the nearest within a bucket and a half. */
export function nearestIndex(times: number[], bucket: number, ms: number): number | null {
    let best: number | null = null
    let bestDist = Infinity
    times.forEach((t, i) => {
        const dist = ms >= t && ms < t + bucket ? 0 : Math.min(Math.abs(ms - t), Math.abs(ms - (t + bucket)))
        if (dist < bestDist) {
            bestDist = dist
            best = i
        }
    })
    return bestDist <= bucket * 1.5 ? best : null
}

// ---- device lanes ----
export type LaneStep = {
    t0: number
    t1: number
    applied: number | null
    planned: number | null
    measured: number | null
    state: string | null
    relief1p: boolean
    line: number | null
    failsafe: boolean
    paused: boolean
    reason: string | null
}

export function laneSteps(device: DeviceHistory, nowMs: number): LaneStep[] {
    const bucket = bucketMs(device.bucket_minutes)
    return device.samples
        .map((s: DeviceHistorySample) => ({ s, t: Date.parse(s.t) }))
        .filter(({ t }) => Number.isFinite(t))
        .map(({ s, t }) => ({
            t0: t,
            t1: Math.min(nowMs, t + bucket),
            applied: s.applied,
            planned: s.planned,
            measured: s.measured,
            state: s.state,
            relief1p: s.relief_1p,
            line: s.phase_1_line,
            failsafe: s.failsafe,
            paused: s.paused,
            reason: s.reason,
        }))
        .filter((step) => step.t1 > step.t0)
}

/** True while the limit is below the plan: setpoint under the target, or paused with a plan. */
export function isCut(step: LaneStep): boolean {
    if (step.planned === null || step.planned <= 0) return false
    if (step.applied === null) return step.paused
    return step.applied < step.planned
}

function spansWhere(steps: LaneStep[], test: (s: LaneStep) => boolean): Span[] {
    return mergeSpans(
        steps.filter(test).map((s) => ({ startMs: s.t0, endMs: s.t1 })),
        1,
    )
}
export const cutSpans = (steps: LaneStep[]) => spansWhere(steps, isCut)
export const hatchedSpans = (steps: LaneStep[]) => spansWhere(steps, (s) => s.failsafe || s.paused)

export function oneToneSpans(steps: LaneStep[]): (Span & { line: number | null })[] {
    const out: (Span & { line: number | null })[] = []
    for (const s of steps) {
        if (!s.relief1p) continue
        const last = out[out.length - 1]
        if (last && s.t0 <= last.endMs + 1 && last.line === s.line) last.endMs = s.t1
        else out.push({ startMs: s.t0, endMs: s.t1, line: s.line })
    }
    return out
}

export function laneMax(steps: LaneStep[]): number {
    return Math.max(0, ...steps.flatMap((s) => [s.applied ?? 0, s.planned ?? 0, s.measured ?? 0]))
}

export type ShedKind = 'on' | 'off' | 'shed'
export function shedKind(step: LaneStep): ShedKind {
    if (step.state === 'shed') return 'shed'
    return step.applied === 0 || step.state === 'off' ? 'off' : 'on'
}

/** Value of a device at a bucket as text for the tooltip, e.g. "10 / 16 A", "ON", "2.1 / 4 kW". */
export function deviceValueText(device: DeviceHistory, sample: DeviceHistorySample): string {
    if (device.type === 'shed') return sample.state === 'shed' ? 'SHED' : sample.applied === 0 ? 'OFF' : 'ON'
    if (device.type === 'battery') {
        const planned = sample.planned ?? 0
        if (sample.paused) return `PAUSED (planned ${kw(planned)} kW)`
        const cap = sample.applied ?? 0
        return cap < planned ? `${kw(cap)} / ${kw(planned)} kW` : `${kw(cap)} kW`
    }
    const tag = sample.relief_1p ? ` · 1P${sample.phase_1_line ? ` L${sample.phase_1_line}` : ''}` : ''
    if (sample.failsafe) return `FAIL-SAFE ${sample.applied !== null ? `${num(sample.applied)} A` : ''}${tag}`.trim()
    if (sample.applied === null) return `PAUSED${tag}`
    if (sample.planned !== null && sample.planned > sample.applied)
        return `${num(sample.applied)} / ${num(sample.planned)} A${tag}`
    return `${num(sample.applied)} A${tag}`
}

// ---- rich chips (give-way strip) ----
export type RichChip = {
    key: string
    rank: number | null
    name: string
    main: string
    detail?: string
    /** "1P L1" */
    tag?: string
    tagPhase?: number
    cut: boolean
    reason: string
}

const POWER_SOURCE: Record<string, string> = { sensor: 'sensor', configured: 'configured', worst_case: 'worst case' }

function evChip(ev: LoadBalancerEvStatus): RichChip {
    const planned = ev.planned_target_a
    const failsafe = ev.state === 'stale_fallback'
    let main: string
    let cut = false
    if (failsafe) {
        main = `FAIL-SAFE${ev.setpoint_a !== null ? ` ${num(ev.setpoint_a)} A` : ''}`
        cut = true
    } else if (ev.setpoint_a === null) {
        main = 'PAUSED'
        cut = true
    } else if (planned != null && planned > ev.setpoint_a) {
        main = `${num(planned)}→${num(ev.setpoint_a)} A`
        cut = true
    } else main = `${num(ev.setpoint_a)} A`
    if (ev.relief_1p) cut = true
    const detail = ev.measured_a != null ? `draws ${num(ev.measured_a)} A` : undefined
    const line = ev.phase_1_line ?? 1
    const reason = [...new Set([ev.reason, ev.relief_reason].filter((r): r is string => Boolean(r)))].join(' ')
    return {
        key: `charger:${ev.charger_id}`,
        rank: null,
        name: ev.charger_name,
        main,
        detail,
        tag: ev.relief_1p ? `1P L${line}` : undefined,
        tagPhase: ev.relief_1p ? line : undefined,
        cut,
        reason: reason || (cut ? 'Limited by the load balancer.' : 'Following its plan.'),
    }
}

/** Chips of every controlled device in give-way order (when known), with their reasons. */
export function richChips(status: LoadBalancerStatusResponse, order?: GiveWayOrderEntry[] | null): RichChip[] {
    const chips: RichChip[] = status.ev.map(evChip)
    const battery = status.battery
    if (battery && (battery.planned_w > 0 || battery.state !== 'idle')) {
        const paused = battery.state === 'paused'
        const capped = battery.cap_w < battery.planned_w
        chips.push({
            key: 'battery:',
            rank: null,
            name: 'Battery',
            main: paused ? 'PAUSED' : 'grid charge',
            detail: paused
                ? `planned ${kw(battery.planned_w)} kW`
                : `${kw(battery.cap_w)} / ${kw(battery.planned_w)} kW`,
            cut: paused || capped,
            reason: battery.reason || (paused || capped ? 'Limited by the load balancer.' : 'Following its plan.'),
        })
    }
    for (const load of status.shed) {
        const active = load.actively_shedding === true
        const power = load.power_w != null ? `${kw(load.power_w)} kW` : '— kW'
        const source = POWER_SOURCE[load.power_source ?? ''] ?? load.power_source ?? ''
        chips.push({
            key: `shed:${load.load_id}`,
            rank: null,
            name: load.load_id,
            main: active ? 'SHED' : load.shed ? 'OFF' : 'ON',
            detail: `${power}${source ? ` (${source})` : ''}`,
            cut: active,
            reason: load.reason || (active ? 'Shed by the load balancer.' : load.shed ? 'Off.' : 'Following its plan.'),
        })
    }
    if (!order || order.length === 0) return chips
    const index = new Map(order.map((e, i) => [`${e.kind}:${e.kind === 'battery' ? '' : e.id}`, i]))
    return chips
        .map((chip, i) => ({ chip, i, o: index.get(chip.key) }))
        .sort((a, b) => (a.o ?? Infinity) - (b.o ?? Infinity) || a.i - b.i)
        .map(({ chip }, rank) => ({ ...chip, rank: index.has(chip.key) ? rank + 1 : null }))
}

/**
 * Short form of the chips for the Dashboard card: planned→setpoint amps with the "1P Ln" tag for chargers,
 * ON / OFF / SHED for shed loads, the cap for the battery and FAIL-SAFE when active. No measured draw,
 * power or give-way rank; the reason stays in the popover.
 */
export function compactChips(status: LoadBalancerStatusResponse, order?: GiveWayOrderEntry[] | null): RichChip[] {
    return richChips(status, order).map((chip) => {
        const short: RichChip = { ...chip, rank: null, detail: undefined }
        if (chip.key === 'battery:') {
            const battery = status.battery
            if (battery && battery.state !== 'paused') {
                short.main =
                    battery.cap_w < battery.planned_w
                        ? `${kw(battery.planned_w)}→${kw(battery.cap_w)} kW`
                        : `${kw(battery.cap_w)} kW`
            }
        }
        return short
    })
}
