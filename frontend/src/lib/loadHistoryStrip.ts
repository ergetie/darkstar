import type { ProtectionHistoryPoint } from './api'
import { DEFAULT_SAFETY_PERCENT, type RadarTone } from './fuseRadar'
import { bucketMs, heatTone, pointSamples, runs, type PointSample } from './loadBalancerPanel'

/** Layout of the Dashboard load history strip (pixels). */
export const STRIP = { padTop: 4, gutterRight: 46, heatHeight: 12, heatGap: 5, padBottom: 1 } as const

export type StripLine = { phase: number; d: string }

export type StripModel = {
    lines: StripLine[]
    /** y of the rating line, null when the rating is unknown */
    ratingY: number | null
    plotW: number
    heatTop: number
    heatBottom: number
    /** y of the heat action level inside the heat strip */
    actionY: number
    /** Filled area of the hottest phase's heat; empty when there is no heat data */
    heatArea: string
    heatLine: string
    heatTone: RadarTone
    /** Highest current in the window (A) */
    peakA: number
}

/**
 * Geometry of one point's last-hour strip: the average current of each phase against the rating line, and
 * below it the hottest phase's heat against the action level. Returns null without drawable samples.
 */
export function buildStrip(
    history: ProtectionHistoryPoint | undefined,
    phases: number[],
    nowMs: number,
    hours: number,
    width: number,
    height: number,
    rating: number,
    actionPercent: number = history?.safety_percent ?? DEFAULT_SAFETY_PERCENT,
): StripModel | null {
    const spanMs = hours * 3_600_000
    const minMs = nowMs - spanMs
    const bucket = bucketMs(history?.bucket_minutes)
    const samples = pointSamples(history).filter((s) => s.tMs + bucket > minMs && s.tMs <= nowMs + bucket)
    const hasCurrent = samples.some((s) => phases.some((p) => s.avg[p - 1] !== null))
    if (!hasCurrent || width <= 0 || height <= 0) return null

    const plotW = Math.max(40, width - STRIP.gutterRight)
    const heatBottom = height - STRIP.padBottom
    const heatTop = heatBottom - STRIP.heatHeight
    const ampsTop = STRIP.padTop
    const ampsBottom = heatTop - STRIP.heatGap
    const ampsH = Math.max(8, ampsBottom - ampsTop)
    const peakA = Math.max(0, ...samples.flatMap((s) => phases.map((p) => s.avg[p - 1] ?? 0)))
    const ymax = Math.max(rating * 1.15, peakA * 1.05, 1)
    const x = (ms: number) => Math.max(0, Math.min(plotW, ((ms - minMs) / spanMs) * plotW))
    const y = (v: number) => ampsTop + ampsH - (Math.min(Math.max(v, 0), ymax) / ymax) * ampsH
    const path = (pts: { tMs: number; value: number }[], yOf: (v: number) => number) =>
        pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.tMs).toFixed(1)} ${yOf(p.value).toFixed(1)}`).join('')

    const lines = phases.map((phase) => ({
        phase,
        d: runs(samples, bucket, (s) => s.avg[phase - 1])
            .map((run) =>
                run.length === 1 ? path([run[0], { ...run[0], tMs: run[0].tMs + bucket / 2 }], y) : path(run, y),
            )
            .join(''),
    }))

    const heatOf = (s: PointSample): number | null => {
        const values = phases.map((p) => s.heat[p - 1]).filter((v): v is number => v !== null)
        return values.length > 0 ? Math.max(...values) : null
    }
    const heatY = (v: number) => heatBottom - (Math.min(Math.max(v, 0), 100) / 100) * STRIP.heatHeight
    const heatRuns = runs(samples, bucket, heatOf)
    const heatLine = heatRuns.map((run) => path(run, heatY)).join('')
    const heatArea = heatRuns
        .filter((run) => run.length > 1)
        .map(
            (run) =>
                `${path(run, heatY)}L${x(run[run.length - 1].tMs).toFixed(1)} ${heatBottom}L${x(run[0].tMs).toFixed(1)} ${heatBottom}Z`,
        )
        .join('')
    const latest = heatRuns.length > 0 ? heatRuns[heatRuns.length - 1] : []
    const latestHeat = latest.length > 0 ? latest[latest.length - 1].value : 0

    return {
        lines,
        ratingY: rating > 0 ? y(rating) : null,
        plotW,
        heatTop,
        heatBottom,
        actionY: heatY(actionPercent),
        heatArea,
        heatLine,
        heatTone: heatTone(latestHeat, actionPercent),
        peakA,
    }
}
