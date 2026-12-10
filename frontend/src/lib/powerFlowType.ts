import type { LayoutMode } from './powerFlowGeometry'

/** JetBrains Mono advance width (em); every glyph is equally wide, so text widths can be computed exactly. */
export const CHAR_EM = 0.6
/** Tailwind `tracking-tight`, used by both metric values. */
const VALUE_CHAR_EM = CHAR_EM - 0.025
/** Gap (px) between the EV state icon and its text. */
export const VALUE_ICON_GAP_PX = 2
/** EV state icon size relative to the value's font size. */
export const VALUE_ICON_EM = 0.8

interface ModuleTypePreset {
    /** Horizontal module padding (px per side). */
    padX: number
    /** Title size (px); also the cap of the bottom status line, so both read as one pair. */
    titleSize: number
    kwSize: number
    kwUnitSize: number
    /** How far (em of the value) the unit moves into the space before it; saves room on phones. */
    unitPullEm: number
    /** Smallest gap (px) kept between the left and the right value, including slack for glyph rounding. */
    valueGapPx: number
    /** Floor for the right-hand value when a long text has to shrink. */
    secondaryMin: number
    statusMin: number
    statusTrackingEm: number
    /** Separator margins (px, both sides together). */
    statusSepPx: number
    /** Longest status line of this mode, e.g. "DISCHARGING•10.5 KW" (wide). */
    statusMaxChars: number
}

export const MODULE_TYPE: Record<LayoutMode, ModuleTypePreset> = {
    wide: {
        padX: 13,
        titleSize: 10.5,
        kwSize: 18,
        kwUnitSize: 14,
        unitPullEm: 0,
        valueGapPx: 8,
        secondaryMin: 11,
        statusMin: 9,
        statusTrackingEm: 0.06,
        statusSepPx: 8,
        statusMaxChars: 19,
    },
    bento: {
        padX: 8,
        titleSize: 8.5,
        kwSize: 13.5,
        kwUnitSize: 10.5,
        unitPullEm: 0,
        valueGapPx: 8,
        secondaryMin: 7.5,
        statusMin: 7.5,
        statusTrackingEm: 0.04,
        statusSepPx: 4,
        statusMaxChars: 17,
    },
    compact: {
        padX: 6,
        titleSize: 7.5,
        kwSize: 11.5,
        kwUnitSize: 8.5,
        unitPullEm: 0.35,
        valueGapPx: 7,
        secondaryMin: 6,
        statusMin: 7,
        statusTrackingEm: 0.02,
        statusSepPx: 4,
        statusMaxChars: 14,
    },
}

const floorTenth = (value: number) => Math.floor(value * 10) / 10

/** Split "24.1 kWh" into number and unit; texts without an energy unit ("69%", "44% → 80%") stay whole. */
export function splitValueUnit(text: string): { value: string; unit: string } {
    const match = /^(\S+) (kWh)$/.exec(text)
    return match ? { value: match[1], unit: match[2] } : { value: text, unit: '' }
}

/**
 * Font size (px) of the right-hand value: the same as the left kW value, reduced only when the two
 * would not fit side by side in the module.
 */
export function secondaryValueSize(
    mode: LayoutMode,
    moduleWidth: number,
    kwText: string,
    secondaryText: string,
    hasIcon = false,
): number {
    const t = MODULE_TYPE[mode]
    const unitRatio = t.kwUnitSize / t.kwSize
    const leftPx = VALUE_CHAR_EM * ((kwText.length + 1) * t.kwSize + 2 * t.kwUnitSize) - t.unitPullEm * t.kwSize
    const iconGap = hasIcon ? VALUE_ICON_GAP_PX : 0
    const available = moduleWidth - 2 * t.padX - leftPx - t.valueGapPx - iconGap
    const { value, unit } = splitValueUnit(secondaryText)
    const em =
        VALUE_CHAR_EM * (value.length + (unit ? 1 + unit.length * unitRatio : 0)) -
        (unit ? t.unitPullEm : 0) +
        (hasIcon ? VALUE_ICON_EM : 0)
    if (em <= 0) return t.kwSize
    return Math.min(t.kwSize, Math.max(t.secondaryMin, floorTenth(available / em)))
}

/**
 * Font size (px) of the bottom status line: the title size, slightly less only in very narrow modules.
 * It depends on the module width only, never on the current text, so all modules share one size and it does not jump when a state changes.
 */
export function statusLineSize(mode: LayoutMode, moduleWidth: number): number {
    const t = MODULE_TYPE[mode]
    const available = moduleWidth - 2 * t.padX - t.statusSepPx
    const fit = floorTenth(available / (t.statusMaxChars * (CHAR_EM + t.statusTrackingEm)))
    return Math.min(t.titleSize, Math.max(t.statusMin, fit))
}
