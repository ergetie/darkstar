import type { PointerEvent as ReactPointerEvent } from 'react'

/** Chart geometry shared by the point charts and the device lanes so their time axes line up. */
export const CHART = {
    gutterLeft: 34,
    gutterRight: 112,
    fallbackWidth: 960,
    minPlot: 120,
    top: 6,
    heatRow: 11,
    axis: 20,
} as const

export type HoverState = { ms: number; source: string }

/** Plot width in pixels from the measured column width (fallback where no layout exists). */
export function plotWidth(columnWidth: number): number {
    const total = columnWidth > 0 ? columnWidth : CHART.fallbackWidth
    return Math.max(CHART.minPlot, total - CHART.gutterLeft - CHART.gutterRight)
}

/** Pointer handlers mapping a pointer position over the plot area to a time. */
export function usePlotPointer(
    minMs: number,
    spanMs: number,
    plotW: number,
    source: string,
    onHover: (h: HoverState | null) => void,
) {
    const update = (e: ReactPointerEvent<SVGRectElement>) => {
        const rect = e.currentTarget.getBoundingClientRect()
        const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / (rect.width || plotW)))
        onHover({ ms: minMs + frac * spanMs, source })
    }
    return {
        onPointerMove: update,
        onPointerDown: update,
        onPointerLeave: (e: ReactPointerEvent<SVGRectElement>) => {
            if (e.pointerType === 'mouse') onHover(null)
        },
    }
}

export const LANES_SOURCE = 'lanes'
