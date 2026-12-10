import { describe, expect, it } from 'vitest'
import {
    LED_CELL_PX,
    LED_GAP_PX,
    LED_PITCH_PX,
    fitLedPitch,
    ledPitchVars,
    ledRowWidth,
    ledTotalForWidth,
} from './ledGrid'

describe('standard LED grid', () => {
    it('is 12 px cells with a 3 px gap, 15 px pitch, and 297 px for 20 LEDs', () => {
        expect([LED_CELL_PX, LED_GAP_PX, LED_PITCH_PX]).toEqual([12, 3, 15])
        expect(ledRowWidth(20)).toBe(297)
    })

    it('matches the custom properties in index.css', async () => {
        // Node's fs through a variable specifier: the frontend tsconfig has no node types and CSS imports are stubbed in tests.
        const specifier = 'node:fs'
        const fs: { readFileSync: (path: string, enc: string) => string } = await import(/* @vite-ignore */ specifier)
        const css = fs.readFileSync('src/index.css', 'utf8')
        expect(css).toContain(`--led-cell: ${LED_CELL_PX}px;`)
        expect(css).toContain(`--led-gap: ${LED_GAP_PX}px;`)
        expect(css).toContain(`--led-pitch: ${LED_PITCH_PX}px;`)
    })
})

describe('fitLedPitch', () => {
    it('keeps the standard pitch from 297 px up', () => {
        expect(fitLedPitch(297, 20)).toBe(15)
        expect(fitLedPitch(600, 20)).toBe(15)
    })

    it('falls back to the largest whole-pixel pitch that fits a narrower row', () => {
        expect(fitLedPitch(296, 20)).toBe(14)
        expect(fitLedPitch(157, 20)).toBe(8)
    })

    it('is 0 when unmeasured or when the cells would vanish', () => {
        expect(fitLedPitch(0, 20)).toBe(0)
        expect(fitLedPitch(60, 20)).toBe(0)
    })
})

describe('ledPitchVars', () => {
    it('overrides nothing at the standard pitch and sets pitch and cell for a smaller one', () => {
        expect(ledPitchVars(15)).toBeUndefined()
        expect(ledPitchVars(0)).toBeUndefined()
        expect(ledPitchVars(13)).toEqual({ '--led-pitch': '13px', '--led-cell': '10px' })
    })
})

describe('ledTotalForWidth', () => {
    it('counts whole LEDs at the standard pitch, never fewer than 20', () => {
        expect(ledTotalForWidth(297)).toBe(20)
        expect(ledTotalForWidth(311)).toBe(20)
        expect(ledTotalForWidth(312)).toBe(21)
        expect(ledTotalForWidth(597)).toBe(40)
        expect(ledTotalForWidth(100)).toBe(20)
    })

    it('uses 20 when unmeasured', () => {
        expect(ledTotalForWidth(0)).toBe(20)
        expect(ledTotalForWidth(-5)).toBe(20)
    })
})
