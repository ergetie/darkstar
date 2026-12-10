import { afterEach, describe, expect, it } from 'vitest'
import { UI_ZOOM, UI_ZOOM_MIN_VIEWPORT, layoutSize, uiZoomOf } from './uiZoom'
import { ledGridStyle } from './useLedAlignedGrid'

afterEach(() => {
    document.body.innerHTML = ''
    document.documentElement.style.removeProperty('--ui-zoom')
})

describe('uiZoom', () => {
    it('is 1 outside the zoomed page area and the var inside it', () => {
        document.documentElement.style.setProperty('--ui-zoom', '1.2')
        document.body.innerHTML = '<div class="app-zoom"><span id="in"></span></div><span id="out"></span>'
        expect(uiZoomOf(document.getElementById('in'))).toBe(1.2)
        expect(uiZoomOf(document.getElementById('out'))).toBe(1)
        expect(uiZoomOf(null)).toBe(1)
    })

    it('is 1 inside the page area while the zoom is off', () => {
        document.body.innerHTML = '<div class="app-zoom"><span id="in"></span></div>'
        expect(uiZoomOf(document.getElementById('in'))).toBe(1)
    })

    it('turns a zoomed rect back into layout pixels', () => {
        document.documentElement.style.setProperty('--ui-zoom', '1.2')
        document.body.innerHTML = '<div class="app-zoom"><span id="in"></span></div>'
        const el = document.getElementById('in')!
        el.getBoundingClientRect = () => ({ width: 360, height: 120 }) as DOMRect
        expect(layoutSize(el)).toEqual({ width: 300, height: 100 })
    })

    it('measures the blueprint grid in layout pixels', () => {
        const frame = { left: 100, top: 50 }
        const first = { left: 118 + 1.2, top: 68 + 1.2, width: 14.4 }
        const second = { left: 118 + 1.2 + 18 }
        const style = ledGridStyle(frame, first, second, 1, 1.2)!
        expect(style.backgroundSize).toBe('15px 15px')
    })

    it('mirrors the stylesheet (zoom factor and breakpoint)', async () => {
        // Same Node fs trick as ledGrid.test.ts: no node types, CSS imports are stubbed in tests.
        const specifier = 'node:fs'
        const fs: { readFileSync: (path: string, enc: string) => string } = await import(/* @vite-ignore */ specifier)
        const css = fs.readFileSync('src/index.css', 'utf8')
        expect(css).toContain(`@media (min-width: ${UI_ZOOM_MIN_VIEWPORT}px)`)
        expect(css).toContain(`--ui-zoom: ${UI_ZOOM};`)
    })
})
