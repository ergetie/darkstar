import { Chart as ChartJS, type Plugin } from 'chart.js'
import { uiZoomOf } from './uiZoom'

/**
 * Chart.js (and chartjs-plugin-zoom / Hammer) turn a pointer position into chart pixels from the event's
 * `offsetX`/`clientX` minus the canvas rect, then divide by the chart's layout width. Inside the CSS-zoomed page area
 * (lib/uiZoom.ts) those are screen pixels while the chart is laid out in unzoomed pixels, so hover, tooltips, drag
 * and wheel zoom would all land `zoom` times too far from the canvas origin.
 *
 * This plugin shrinks pointer coordinates towards the canvas origin by the zoom factor before any chart code sees
 * them (a capture listener on the canvas's parent, so it runs first). Only mouse, pointer and wheel events: the
 * zoom is only active on wide desktop viewports.
 */
const EVENTS = ['pointerdown', 'pointermove', 'pointerup', 'mousedown', 'mousemove', 'mouseup', 'click', 'wheel']

export function normalizeZoomedPointer(event: MouseEvent, canvas: HTMLCanvasElement): void {
    const zoom = uiZoomOf(canvas)
    if (zoom === 1) return
    const rect = canvas.getBoundingClientRect()
    const define = (key: string, value: number) => Object.defineProperty(event, key, { value, configurable: true })
    define('clientX', rect.left + (event.clientX - rect.left) / zoom)
    define('clientY', rect.top + (event.clientY - rect.top) / zoom)
    define('offsetX', event.offsetX / zoom)
    define('offsetY', event.offsetY / zoom)
}

type Cleanup = { cleanup?: () => void }

export const uiZoomPointerPlugin: Plugin = {
    id: 'uiZoomPointer',
    beforeInit(chart) {
        const canvas = chart.canvas
        const host = canvas.parentElement
        if (!host) return
        const handler = (event: Event) => normalizeZoomedPointer(event as MouseEvent, canvas)
        for (const type of EVENTS) host.addEventListener(type, handler, true)
        ;(chart as unknown as Cleanup).cleanup = () => {
            for (const type of EVENTS) host.removeEventListener(type, handler, true)
        }
    },
    afterDestroy(chart) {
        ;(chart as unknown as Cleanup).cleanup?.()
    },
}

ChartJS.register(uiZoomPointerPlugin)
