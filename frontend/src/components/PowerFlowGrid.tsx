import type { Ref } from 'react'

/**
 * PowerFlowGrid.tsx
 *
 * Blueprint backdrop of the Dashboard power-flow card (Flow tab only): ONE grid, every line equally
 * bright, a small "+" at every mark crossing. The grid is derived from the schematic's layout:
 * the marks sit on the central bus line at every column centre and midway between (mark pitch =
 * column spacing / 2), and the minor cells divide that pitch evenly (cell as close to GRID_TARGET_CELL
 * as possible). Drawn as an SVG mask over the gridline token colour, faded towards the edges.
 * Anchor it as the first child of the (relative) Card.
 */

/** Preferred size (px) of one minor cell; the real size is the closest even division of the mark pitch. */
export const GRID_TARGET_CELL = 40
/** Opacity of every line and of the "+" marks (the colour comes from --color-pf-gridline). */
export const GRID_LINE_OPACITY = 0.05
export const GRID_MARK_OPACITY = 0.2
/** Length (px) of the "+" marks. */
export const GRID_MARK_SIZE = 7
/** Overall strength per theme (light is subtler). */
const GRID_STRENGTH_CLASS = 'opacity-50 dark:opacity-100'

/** Fallback column spacing before the layout is measured. */
const DEFAULT_COLUMN_SPACING = 150

export interface GridMetrics {
    /** Distance between two marks (half the column spacing), whole pixels. */
    pitch: number
    /** Minor cell size: pitch / divisor (lines are snapped to whole pixels). */
    cell: number
    /** Minor cells per mark pitch. */
    divisor: number
    /** Position of the marked crossing inside the tile (whole pixels). */
    centre: number
}

/**
 * Mark pitch is half the column spacing (rounded to whole pixels, the layout keeps the spacing even); the
 * divisor brings the minor cell closest to GRID_TARGET_CELL.
 */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function gridMetrics(columnSpacing: number): GridMetrics {
    const pitch = Math.max(8, Math.round(columnSpacing / 2))
    let divisor = 1
    for (let d = 2; d <= 16; d++) {
        if (Math.abs(pitch / d - GRID_TARGET_CELL) < Math.abs(pitch / divisor - GRID_TARGET_CELL)) divisor = d
    }
    return { pitch, cell: pitch / divisor, divisor, centre: Math.round(pitch / 2) }
}

/** Where (px from the grid element's top-left) the marked crossing must be: a bus-line point at a column centre. */
export interface GridAnchor {
    x: number
    y: number
}

/** Whole-pixel line positions inside one tile, running through the marked crossing every (rounded) cell. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function gridLinePositions(metrics: GridMetrics): number[] {
    const { pitch, cell, centre } = metrics
    const positions: number[] = []
    for (let k = -Math.ceil(centre / cell); ; k++) {
        const p = centre + Math.round(k * cell)
        if (p > pitch) break
        if (p >= 0) positions.push(p)
    }
    return positions
}

/** Tile of one mark pitch: the marked crossing at `centre`, lines on whole pixels (same convention as the schematic's strokes). */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function gridTileSvg(metrics: GridMetrics): string {
    const { pitch, centre } = metrics
    const half = GRID_MARK_SIZE / 2
    const lines = gridLinePositions(metrics)
        .map((p) => `M${p} 0V${pitch}M0 ${p}H${pitch}`)
        .join('')
    return (
        `<svg xmlns="http://www.w3.org/2000/svg" width="${pitch}" height="${pitch}">` +
        `<path d="${lines}" stroke="black" stroke-opacity="${GRID_LINE_OPACITY}" fill="none"/>` +
        `<path d="M${centre - half} ${centre}H${centre + half}M${centre} ${centre - half}V${centre + half}" stroke="black" stroke-opacity="${GRID_MARK_OPACITY}" fill="none"/>` +
        `</svg>`
    )
}

/** Mask offset (px, 0..pitch) that puts the tile's marked line on `anchor`. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function gridOffset(anchor: number, metrics: GridMetrics): number {
    const { pitch, centre } = metrics
    return (((anchor - centre) % pitch) + pitch) % pitch
}

const FADE = 'radial-gradient(ellipse at center, black 55%, transparent 100%)'

export default function PowerFlowGrid({
    anchor,
    columnSpacing = DEFAULT_COLUMN_SPACING,
    rootRef,
}: {
    anchor?: GridAnchor | null
    columnSpacing?: number
    /** The grid element itself: the anchor is measured relative to it, so Card borders cannot offset it. */
    rootRef?: Ref<HTMLDivElement>
}) {
    const metrics = gridMetrics(columnSpacing)
    const mask = `url("data:image/svg+xml,${encodeURIComponent(gridTileSvg(metrics))}")`
    const position = `${gridOffset(anchor?.x ?? 0, metrics)}px ${gridOffset(anchor?.y ?? 0, metrics)}px`
    const size = `${metrics.pitch}px ${metrics.pitch}px`
    return (
        <div
            ref={rootRef}
            aria-hidden="true"
            data-testid="pf-grid"
            className={`pointer-events-none absolute inset-0 z-0 ${GRID_STRENGTH_CLASS}`}
            style={{ WebkitMaskImage: FADE, maskImage: FADE }}
        >
            <div
                className="h-full w-full"
                style={{
                    backgroundColor: 'rgb(var(--color-pf-gridline))',
                    WebkitMaskImage: mask,
                    maskImage: mask,
                    WebkitMaskSize: size,
                    maskSize: size,
                    WebkitMaskPosition: position,
                    maskPosition: position,
                    WebkitMaskRepeat: 'repeat',
                    maskRepeat: 'repeat',
                }}
            />
        </div>
    )
}
