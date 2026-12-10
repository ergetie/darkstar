import { describe, expect, it } from 'vitest'
import {
    LED_TOTAL,
    chipIsOn,
    heatTrack,
    ledCellStates,
    ledRated,
    litCells,
    pointHeader,
    targetTickPercent,
} from './fuseTelemetry'

describe('litCells', () => {
    it('is 0 for no current and for an invalid rating', () => {
        expect(litCells(0, 16)).toBe(0)
        expect(litCells(-1, 16)).toBe(0)
        expect(litCells(5, 0)).toBe(0)
        expect(litCells(Number.NaN, 16)).toBe(0)
    })

    it('scales 0..100 % of the rating over 14 cells', () => {
        expect(litCells(8, 16)).toBe(7)
        expect(litCells(16, 16)).toBe(14)
    })

    it('lights the threshold cell and at least one more cell just over the rating', () => {
        expect(litCells(16.1, 16)).toBe(15)
    })

    it('grows through the overload zone and caps at 20 from 142 % of the rating', () => {
        expect(litCells(16 * 1.21, 16)).toBe(17)
        expect(litCells(16 * 1.42, 16)).toBe(20)
        expect(litCells(16 * 2, 16)).toBe(20)
    })
})

describe('ledCellStates', () => {
    it('draws the unlit threshold as an outline and the unlit overload zone tinted', () => {
        const s = ledCellStates(3)
        expect(s).toHaveLength(LED_TOTAL)
        expect(s.slice(0, 3)).toEqual(['lit', 'lit', 'lit'])
        expect(s[3]).toBe('off')
        expect(s[14]).toBe('threshold')
        expect(s.slice(15)).toEqual(Array(5).fill('zone'))
    })

    it('colours lit cells from the threshold cell upwards coral', () => {
        const s = ledCellStates(17)
        expect(s[13]).toBe('lit')
        expect(s.slice(14, 17)).toEqual(['lit-over', 'lit-over', 'lit-over'])
        expect(s[17]).toBe('zone')
    })
})

describe('targetTickPercent', () => {
    it('places the target within the rated cells', () => {
        expect(targetTickPercent(100)).toBeCloseTo(70)
        expect(targetTickPercent(85)).toBeCloseTo(59.5)
    })
})

describe('heatTrack', () => {
    it('is empty without heat', () => {
        expect(heatTrack(null, 80)).toEqual({ state: 'none', fill: 0 })
        expect(heatTrack(undefined, 80)).toEqual({ state: 'none', fill: 0 })
    })

    it('is normal below the action level and hot at or above it', () => {
        expect(heatTrack(79.9, 80)).toEqual({ state: 'normal', fill: 79.9 })
        expect(heatTrack(80, 80).state).toBe('hot')
        expect(heatTrack(120, 80)).toEqual({ state: 'hot', fill: 100 })
        expect(heatTrack(0, 80)).toEqual({ state: 'normal', fill: 0 })
    })

    it('follows the configured action level', () => {
        expect(heatTrack(65, 60).state).toBe('hot')
        expect(heatTrack(65, 90).state).toBe('normal')
    })
})

describe('pointHeader', () => {
    const r = (amps: number, heat: number | null) => ({ amps, heat })

    it('is OK when within the rating and below the action level', () => {
        expect(pointHeader(16, [r(5, 10), r(6, 79), r(4, null)], 80, false)).toEqual({ kind: 'ok', label: 'OK' })
    })

    it('shows the hottest phase from the action level', () => {
        expect(pointHeader(16, [r(5, 71), r(6, 80), r(4, 10)], 70, false)).toEqual({
            kind: 'hazard',
            label: 'HEAT 80%',
        })
    })

    it('shows a warn OVER RATING tag while over the rating with heat below the action level', () => {
        expect(pointHeader(16, [r(17, 10)], 80, false)).toEqual({ kind: 'over', label: 'OVER RATING' })
        expect(pointHeader(16, [r(17, 79.9)], 80, false).kind).toBe('over')
        expect(pointHeader(16, [r(17, null)], 80, false).kind).toBe('over')
    })

    it('shows the hazard badge only from the action level, combined with OVERLOAD when over the rating', () => {
        expect(pointHeader(16, [r(15, 71)], 70, false)).toEqual({ kind: 'hazard', label: 'HEAT 71%' })
        expect(pointHeader(16, [r(17, 71)], 70, false)).toEqual({ kind: 'hazard', label: 'HEAT 71% // OVERLOAD' })
        expect(pointHeader(16, [r(16, 10)], 80, false).kind).toBe('ok')
    })

    it('is STALE before anything else', () => {
        expect(pointHeader(16, [r(30, 99)], 80, true)).toEqual({ kind: 'stale', label: 'STALE' })
    })
})

describe('chipIsOn', () => {
    it('is on for a running device only', () => {
        expect(chipIsOn({ cut: false, main: '10 A' })).toBe(true)
        expect(chipIsOn({ cut: false, main: 'ON' })).toBe(true)
        expect(chipIsOn({ cut: false, main: 'OFF' })).toBe(false)
        expect(chipIsOn({ cut: true, main: 'PAUSED' })).toBe(false)
        expect(chipIsOn({ cut: true, main: '16→10 A' })).toBe(false)
    })
})

describe('generalised LED scale', () => {
    it('keeps the 20-cell scale when the total is omitted or 20', () => {
        expect(ledRated()).toBe(14)
        expect(ledRated(20)).toBe(14)
        expect(litCells(8, 16, 20)).toBe(litCells(8, 16))
        expect(litCells(20, 16, 20)).toBe(litCells(20, 16))
        expect(ledCellStates(5, 20)).toEqual(ledCellStates(5))
        expect(targetTickPercent(90, 20)).toBe(targetTickPercent(90))
    })

    it('keeps the 70 % rated zone on a wider bar', () => {
        expect(ledRated(40)).toBe(28)
        expect(litCells(16, 16, 40)).toBe(28)
        expect(litCells(8, 16, 40)).toBe(14)
        expect(litCells(40, 16, 40)).toBe(40)
        const states = ledCellStates(30, 40)
        expect(states).toHaveLength(40)
        expect(states[27]).toBe('lit')
        expect(states[28]).toBe('lit-over')
        expect(ledCellStates(10, 40)[28]).toBe('threshold')
        expect(ledCellStates(10, 40)[39]).toBe('zone')
        expect(targetTickPercent(100, 40)).toBeCloseTo(70)
    })

    it('always lights at least one overload cell on any total', () => {
        for (const total of [20, 27, 40, 61]) {
            expect(litCells(16.01, 16, total)).toBe(ledRated(total) + 1)
        }
    })
})
