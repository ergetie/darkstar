import type { CSSProperties } from 'react'

/**
 * The one LED grid of the app: square cells of 12 px with a 3 px gap (pitch 15 px). Every LED row and every frame's
 * blueprint grid uses it. The same values are the CSS custom properties --led-cell / --led-gap / --led-pitch in
 * index.css (a test keeps the two in sync), so keep them in step.
 */
export const LED_CELL_PX = 12
export const LED_GAP_PX = 3
export const LED_PITCH_PX = LED_CELL_PX + LED_GAP_PX

/** Width of a row of `cells` LEDs at the standard pitch (EV and Load Balancer bars: 20 cells = 297 px). */
export function ledRowWidth(cells: number, pitch = LED_PITCH_PX): number {
    return cells * pitch - LED_GAP_PX
}

/**
 * Pitch for a row of `cells` LEDs in `width` px: the standard pitch when it fits, else the largest whole-pixel
 * pitch that does (fractional cells drift against the grid). 0 when unmeasured or when the cells would vanish.
 * With 20 cells the standard pitch needs 297 px.
 */
export function fitLedPitch(width: number, cells: number): number {
    if (!(width > 0) || cells <= 0) return 0
    const pitch = Math.min(LED_PITCH_PX, Math.floor((width + LED_GAP_PX) / cells))
    return pitch > LED_GAP_PX ? pitch : 0
}

/** Overrides of the custom properties for a row that had to shrink (nothing at the standard pitch). */
export function ledPitchVars(pitch: number): CSSProperties | undefined {
    if (pitch <= 0 || pitch >= LED_PITCH_PX) return undefined
    return { ['--led-pitch' as string]: `${pitch}px`, ['--led-cell' as string]: `${pitch - LED_GAP_PX}px` }
}

/**
 * Whole LEDs of a growing bar at the standard pitch that fit `width` px, never fewer than `min` (20). An unmeasured
 * width (0, as in jsdom) gives `min`.
 */
export function ledTotalForWidth(width: number, min = 20): number {
    if (!(width > 0)) return min
    return Math.max(min, Math.floor((width + LED_GAP_PX) / LED_PITCH_PX))
}
