import { useCallback, useRef, useState, type CSSProperties } from 'react'
import { fitLedPitch } from './ledGrid'
import { layoutSize, uiZoomOf } from './uiZoom'

/**
 * Blueprint-grid background aligned to an LED row inside the same frame: the tile is the LED pitch (cell + gap) and
 * the grid lines run through the gaps, so every LED sits centred in its own square. The LED row is the element marked
 * `data-led-grid`; its first two children give the pitch. Re-measured whenever the frame resizes.
 */
export function ledGridStyle(
    frame: { left: number; top: number },
    first: { left: number; top: number; width: number },
    second: { left: number },
    borderPx = 1,
    zoom = 1,
): CSSProperties | undefined {
    // Measured rects are in screen pixels, the background is positioned in layout pixels (see lib/uiZoom.ts).
    const pitch = (second.left - first.left) / zoom
    const gap = pitch - first.width / zoom
    if (!(pitch > 0) || gap < 0) return undefined
    // A 1px line sits at the start of each tile: put it in the middle of the gap before the first cell.
    const x = (first.left - frame.left) / zoom - borderPx - gap / 2 - 0.5
    const y = (first.top - frame.top) / zoom - borderPx - gap / 2 - 0.5
    const r = (n: number) => Math.round(n * 1000) / 1000 // float noise from dividing by the zoom
    return { backgroundSize: `${r(pitch)}px ${r(pitch)}px`, backgroundPosition: `${r(x)}px ${r(y)}px` }
}

export function useLedAlignedGrid<T extends HTMLElement>(): [(node: T | null) => void, CSSProperties | undefined] {
    const [style, setStyle] = useState<CSSProperties | undefined>(undefined)
    const observer = useRef<ResizeObserver | null>(null)
    const ref = useCallback((node: T | null) => {
        observer.current?.disconnect()
        observer.current = null
        if (!node) return
        const measure = () => {
            const row = node.querySelector<HTMLElement>('[data-led-grid]')
            const [a, b] = row ? Array.from(row.children) : []
            if (!a || !b) return setStyle(undefined)
            const next = ledGridStyle(
                node.getBoundingClientRect(),
                a.getBoundingClientRect(),
                b.getBoundingClientRect(),
                1,
                uiZoomOf(node),
            )
            setStyle((prev) =>
                prev?.backgroundSize === next?.backgroundSize && prev?.backgroundPosition === next?.backgroundPosition
                    ? prev
                    : next,
            )
        }
        measure()
        if (typeof ResizeObserver === 'undefined') return
        observer.current = new ResizeObserver(measure)
        observer.current.observe(node)
        // The LED row changes size on its own (whole-pixel pitch), after the frame was measured.
        node.querySelectorAll('[data-led-grid]').forEach((row) => observer.current?.observe(row))
    }, [])
    return [ref, style]
}

/**
 * Fit of `cells` LEDs into the width of the returned ref's element: the standard pitch, or the largest whole-pixel
 * one that fits on a narrow element (0 until measured / when it cannot fit). `width` is that element's width.
 */
export function useLedFit<T extends HTMLElement>(
    cells: number,
): [(node: T | null) => void, { pitch: number; width: number }] {
    const [width, setWidth] = useState(0)
    const observer = useRef<ResizeObserver | null>(null)
    const ref = useCallback((node: T | null) => {
        observer.current?.disconnect()
        observer.current = null
        if (!node) return
        setWidth(layoutSize(node).width)
        if (typeof ResizeObserver === 'undefined') return
        observer.current = new ResizeObserver((entries) => {
            const entry = entries[entries.length - 1]
            if (entry) setWidth(entry.contentRect.width)
        })
        observer.current.observe(node)
    }, [])
    return [ref, { pitch: fitLedPitch(width, cells), width }]
}
