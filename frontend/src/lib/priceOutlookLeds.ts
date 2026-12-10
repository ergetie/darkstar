/** Rows of the price outlook's dot-matrix chart (8 x 15 px = 120 px on the standard LED grid). */
export const OUTLOOK_ROWS = 8

/**
 * Smallest share of a row that lights the partial top cell (at half brightness). Below it the cell stays dark,
 * unless it would be the bar's only cell: any positive price lights at least one (half) cell.
 */
export const OUTLOOK_HALF_THRESHOLD = 0.25

export interface OutlookLeds {
    maxPrice: number
    /** Fully lit cells per bar, counted from the bottom (0..rows). */
    full: number[]
    /** Whether the cell above the full ones is lit at half brightness. */
    half: boolean[]
    /**
     * Reference line as a grid line counted from the bottom (1..rows: the gap above that row), snapped to the nearest
     * line on the same 0-based scale as the bars. Null without a usable reference.
     */
    refLine: number | null
}

/**
 * Cell counts for the 0-based dot-matrix price outlook: rows = price / dearest price x 8. Full rows light fully, a
 * partial top row of at least OUTLOOK_HALF_THRESHOLD lights half. Zero and negative prices light nothing (their label
 * stays). Equal prices all fill the chart, as they are all the maximum.
 */
export function computeOutlookLeds(
    prices: number[],
    referenceAvg?: number | null,
    rows: number = OUTLOOK_ROWS,
): OutlookLeds {
    const maxPrice = prices.length > 0 ? Math.max(...prices) : 0
    const scale = (price: number) => (maxPrice > 0 && Number.isFinite(price) ? (price / maxPrice) * rows : 0)
    const full: number[] = []
    const half: boolean[] = []
    for (const price of prices) {
        const exact = price > 0 ? scale(price) : 0
        // Guard float noise such as 2.9999999 for a price that is exactly three rows.
        const whole = Math.min(rows, Math.floor(exact + 1e-9))
        const fraction = exact - whole
        full.push(whole)
        half.push(whole < rows && exact > 0 && (fraction >= OUTLOOK_HALF_THRESHOLD || whole === 0))
    }
    const ref =
        referenceAvg != null && Number.isFinite(referenceAvg) && referenceAvg > 0 && maxPrice > 0
            ? Math.min(rows, Math.max(1, Math.round(scale(referenceAvg))))
            : null
    return { maxPrice, full, half, refLine: ref }
}

export interface OutlookGeometry {
    /** Grid columns of the chart (whole LEDs that fit the width, never fewer than 20). */
    cols: number
    /** Cells per bar. */
    barWidth: number
    /** Empty cells between bars. */
    gap: number
    /** Columns from the first bar's left edge to the last bar's right edge. */
    used: number
    /** Empty columns left of the first bar: half of the leftover in whole cells, the rest sits on the right. */
    leftPad: number
}

/** Columns the outlook never gets less than: 7 bars of 2 cells with 1-cell gaps (the original fixed layout). */
export const OUTLOOK_MIN_COLS = 20

/**
 * Bar geometry on a grid of `cols` columns: the widest bar w >= 2 (gap = max(1, floor(w / 2))) with
 * bars * w + (bars - 1) * gap <= cols, centred in whole cells (never a fraction of the LED pitch, so the blueprint
 * lines still run through every gap). With 20 columns: w 2, gap 1, no padding.
 */
export function outlookGeometry(cols: number, bars = 7): OutlookGeometry {
    const total = Math.max(OUTLOOK_MIN_COLS, Math.floor(cols) || 0)
    const span = (w: number) => bars * w + (bars - 1) * Math.max(1, Math.floor(w / 2))
    let barWidth = 2
    while (span(barWidth + 1) <= total) barWidth++
    const gap = Math.max(1, Math.floor(barWidth / 2))
    const used = span(barWidth)
    return { cols: total, barWidth, gap, used, leftPad: Math.floor((total - used) / 2) }
}
