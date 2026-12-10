import { afterEach, describe, expect, it } from 'vitest'
import { normalizeZoomedPointer } from './chartUiZoom'

afterEach(() => {
    document.body.innerHTML = ''
    document.documentElement.style.removeProperty('--ui-zoom')
})

function pointer(init: { clientX: number; clientY: number; offsetX: number; offsetY: number }): MouseEvent {
    const event = new MouseEvent('mousemove', { clientX: init.clientX, clientY: init.clientY })
    Object.defineProperty(event, 'offsetX', { value: init.offsetX, configurable: true })
    Object.defineProperty(event, 'offsetY', { value: init.offsetY, configurable: true })
    return event
}

describe('normalizeZoomedPointer', () => {
    const setup = (zoomed: boolean) => {
        document.documentElement.style.setProperty('--ui-zoom', '1.2')
        document.body.innerHTML = `<div class="${zoomed ? 'app-zoom' : ''}"><canvas id="c"></canvas></div>`
        const canvas = document.getElementById('c') as HTMLCanvasElement
        canvas.getBoundingClientRect = () => ({ left: 100, top: 50 }) as DOMRect
        return canvas
    }

    it('shrinks pointer coordinates towards the canvas origin inside the zoomed area', () => {
        const canvas = setup(true)
        const event = pointer({ clientX: 340, clientY: 170, offsetX: 240, offsetY: 120 })
        normalizeZoomedPointer(event, canvas)
        expect(event.clientX).toBeCloseTo(300)
        expect(event.clientY).toBeCloseTo(150)
        expect(event.offsetX).toBeCloseTo(200)
        expect(event.offsetY).toBeCloseTo(100)
    })

    it('leaves events outside the zoomed area alone', () => {
        const canvas = setup(false)
        const event = pointer({ clientX: 340, clientY: 170, offsetX: 240, offsetY: 120 })
        normalizeZoomedPointer(event, canvas)
        expect([event.clientX, event.offsetX]).toEqual([340, 240])
    })
})
