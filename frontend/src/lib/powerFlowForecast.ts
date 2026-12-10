import type { PowerFlowData } from '../components/PowerFlowRegistry'
import { LED_CELLS, type LayoutMode } from './powerFlowGeometry'
import { CHAR_EM, MODULE_TYPE, statusLineSize } from './powerFlowType'

/** The modules that compare today against a reference in the VS FCST view. */
export type ForecastModuleId = 'solar' | 'house'

export interface ForecastView {
    /** Today's total as a share of the reference (1 = 100%); null while either value is missing. */
    share: number | null
    /** The comparison line from the longest to the shortest wording; the first that fits is shown. */
    lines: [full: string, medium: string, short: string]
}

const MISSING = '—'

const fmtKwh = (v: number | null | undefined): string => (v != null && Number.isFinite(v) ? v.toFixed(1) : MISSING)

/** Today's total against the PV forecast (solar) or the daily average (house); missing values show "—", never 0. */
export function deriveForecastView(id: ForecastModuleId, data: PowerFlowData): ForecastView {
    const actual = id === 'solar' ? data.solar.todayKwh : data.house.todayKwh
    const reference = id === 'solar' ? data.solar.forecastKwh : data.house.avgKwh
    const known = actual != null && reference != null && Number.isFinite(actual) && Number.isFinite(reference)
    const share = known && reference > 0 ? actual / reference : null
    const pct = share != null ? `${Math.round(share * 100)}%` : MISSING
    const a = fmtKwh(actual)
    const r = fmtKwh(reference)
    const word = id === 'solar' ? 'fcst' : 'avg'
    return {
        share,
        lines: [`${a} of ${r} kWh ${word} · ${pct}`, `${a}/${r} kWh · ${pct}`, `${a}/${r} · ${pct}`],
    }
}

/** LED bar state of a share (cells lit in full plus a partial one); a missing share lights nothing. */
export function shareLedBar(share: number | null): {
    litCells: number
    fractionalFill: number
    showMarker: false
    dimmed: boolean
} {
    if (share == null || !(share > 0)) return { litCells: 0, fractionalFill: 0, showMarker: false, dimmed: true }
    const exact = Math.min(1, share) * LED_CELLS
    const litCells = Math.floor(exact)
    const rawFrac = exact - litCells
    return {
        litCells,
        fractionalFill: litCells < LED_CELLS && rawFrac >= 0.04 ? rawFrac : 0,
        showMarker: false,
        dimmed: false,
    }
}

/**
 * Rendered width (px) of a monospace text: some platforms round every glyph advance to whole pixels, so the
 * advance is taken as the larger of exact and rounded, plus the letter spacing.
 */
function textWidth(chars: number, size: number, trackingEm: number): number {
    return chars * (Math.max(CHAR_EM * size, Math.round(CHAR_EM * size)) + trackingEm * size)
}

/** Largest size (px, steps of 0.1) up to `max` at which the text fits `available` px; 0 when even 1 px does not. */
function largestFittingSize(chars: number, available: number, trackingEm: number, max: number): number {
    for (let size = Math.floor(max * 10); size >= 10; size--) {
        if (textWidth(chars, size / 10, trackingEm) <= available) return size / 10
    }
    return 0
}

/**
 * The longest wording that fits the module's status line at the standard status size or at least its floor, with
 * the size to draw it at. The shortest wording is the last resort (the line truncates rather than overflows).
 */
export function fitForecastLine(
    mode: LayoutMode,
    moduleWidth: number,
    lines: readonly string[],
): { text: string; size: number } {
    const t = MODULE_TYPE[mode]
    const available = moduleWidth - 2 * t.padX
    const standard = statusLineSize(mode, moduleWidth)
    const fitted = lines.map((text) => ({
        text,
        size: largestFittingSize(text.length, available, t.statusTrackingEm, standard),
    }))
    return fitted.find((f) => f.size >= t.statusMin) ?? { ...fitted[fitted.length - 1], size: t.statusMin }
}

const TITLE_TRACKING_EM: Record<LayoutMode, number> = { wide: 0.08, bento: 0.04, compact: 0.03 }
const TITLE_SEP_MARGIN_PX: Record<LayoutMode, number> = { wide: 8, bento: 4, compact: 4 }
/** Title characters before the source label: "SOLAR" plus the "//" separator. */
const TITLE_LEAD_CHARS = 7

/**
 * Source of the PV forecast for the solar title in the VS FCST view: the full label while the title still fits the
 * module, else "TUNED" / "BASELINE" (all upper case, as every title).
 */
export function forecastSourceTitle(
    mode: LayoutMode,
    moduleWidth: number,
    label: string | null | undefined,
    active: boolean,
): string | null {
    if (!label) return null
    const t = MODULE_TYPE[mode]
    const available = moduleWidth - 2 * t.padX - TITLE_SEP_MARGIN_PX[mode]
    const fits = (text: string) =>
        textWidth(TITLE_LEAD_CHARS + text.length, t.titleSize, TITLE_TRACKING_EM[mode]) <= available
    const full = label.toUpperCase()
    if (fits(full)) return full
    const short = active ? 'TUNED' : 'BASELINE'
    return fits(short) ? short : active ? 'TUNED' : 'BASE'
}
