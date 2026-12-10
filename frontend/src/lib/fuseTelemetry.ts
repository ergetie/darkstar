import type { LoadBalancerPointStatus } from './api'
import { DEFAULT_SAFETY_PERCENT, type RadarReading } from './fuseRadar'
import type { RichChip } from './loadBalancerPanel'

/** Pure helpers of the fuse telemetry view (LED bars, heat track, header badge, device chips). */

/** Cells of one LED bar. */
export const LED_TOTAL = 20
/** Cells 0..13 cover 0..100 % of the fuse rating; cell 14 is the threshold cell, 15..19 the overload zone. */
export const LED_RATED = 14
export const LED_THRESHOLD = LED_RATED
/** The bar ends at about 142 % of the rating (the six cells above the rated range). */
export const LED_OVERLOAD_SPAN = 0.42
const LED_OVERLOAD_CELLS = LED_TOTAL - LED_RATED

/** Number of lit cells for the current against the rating (0 for an unknown or invalid rating). */
export function litCells(amps: number, rating: number): number {
    if (!(rating > 0) || !Number.isFinite(amps) || amps <= 0) return 0
    if (amps <= rating) return Math.round((amps / rating) * LED_RATED)
    const over = Math.min(1, (amps - rating) / (LED_OVERLOAD_SPAN * rating))
    return Math.min(LED_TOTAL, LED_RATED + Math.max(1, Math.round(over * LED_OVERLOAD_CELLS)))
}

export type LedCellState = 'lit' | 'lit-over' | 'off' | 'threshold' | 'zone'

/** State of every cell: lit (green), lit past the rating (coral), or one of the three unlit looks. */
export function ledCellStates(lit: number): LedCellState[] {
    return Array.from({ length: LED_TOTAL }, (_, i) => {
        if (i < lit) return i >= LED_THRESHOLD ? 'lit-over' : 'lit'
        if (i === LED_THRESHOLD) return 'threshold'
        return i > LED_THRESHOLD ? 'zone' : 'off'
    })
}

/** Horizontal position (0..100 %) of the ramp-up target margin on the bar. */
export function targetTickPercent(targetPercent: number): number {
    const t = Math.max(0, Math.min(100, targetPercent))
    return ((t / 100) * LED_RATED * 100) / LED_TOTAL
}

export type HeatTrack = {
    /** none: no heat available; normal: below the action level; hot: at or above it */
    state: 'none' | 'normal' | 'hot'
    /** Filled width of the track, 0..100 */
    fill: number
}

/** The underline track of a phase: its heat, hazard styled from the heat action level (the point's fuse safety percent). */
export function heatTrack(heat: number | null | undefined, actionPercent: number = DEFAULT_SAFETY_PERCENT): HeatTrack {
    if (heat == null || !Number.isFinite(heat)) return { state: 'none', fill: 0 }
    const fill = Math.max(0, Math.min(100, heat))
    return { state: heat >= actionPercent ? 'hot' : 'normal', fill }
}

export type PointHeader = { kind: 'ok' | 'stale' | 'over' | 'hazard'; label: string }

/**
 * Header badge of a point: STALE; the hazard badge only from the heat action level (with OVERLOAD when also over
 * the rating); a warn-toned OVER RATING while above the rating with heat still below the action level; else OK.
 */
export function pointHeader(
    rating: number,
    readings: RadarReading[],
    actionPercent: number,
    stale: boolean,
): PointHeader {
    if (stale) return { kind: 'stale', label: 'STALE' }
    const maxHeat = readings.reduce((m, r) => Math.max(m, r.heat ?? 0), 0)
    const hot = readings.some((r) => r.heat != null && r.heat >= actionPercent)
    const over = rating > 0 && readings.some((r) => r.amps > rating)
    if (hot) return { kind: 'hazard', label: `HEAT ${Math.round(maxHeat)}%${over ? ' // OVERLOAD' : ''}` }
    if (over) return { kind: 'over', label: 'OVER RATING' }
    return { kind: 'ok', label: 'OK' }
}

/** A controlled device that is running as planned (green dot): not cut, not off or paused. */
export function chipIsOn(chip: Pick<RichChip, 'cut' | 'main'>): boolean {
    return !chip.cut && !/^(OFF|PAUSED)/.test(chip.main)
}

/** Phases of a point that exist (a phase without a reading is dropped when the point is single-phase). */
export function pointPhases(point: LoadBalancerPointStatus): number[] {
    const phases = [1, 2, 3].filter((p) => point.phase_current_a[p] !== undefined)
    return phases.length > 0 ? phases : [1, 2, 3]
}

/** The registration marks of a point section sit this many px outside the section box. */
export const FUSE_CORNER_OUTSET = 3
