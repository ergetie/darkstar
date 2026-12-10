import { describe, expect, it } from 'vitest'
import { OUTLOOK_ROWS, computeOutlookLeds, outlookGeometry } from './priceOutlookLeds'

describe('computeOutlookLeds', () => {
    it('scales from 0: the dearest day fills 8 rows, half the price lights 4', () => {
        const r = computeOutlookLeds([8, 4, 2])
        expect(r.maxPrice).toBe(8)
        expect(r.full).toEqual([8, 4, 2])
        expect(r.half).toEqual([false, false, false])
    })

    it('lights a half cell only for a partial row at or above the threshold', () => {
        const r = computeOutlookLeds([8, 5.5, 5.2])
        expect(r.full).toEqual([8, 5, 5])
        expect(r.half).toEqual([false, true, false])
    })

    it('treats a price of exactly the threshold row as half', () => {
        const r = computeOutlookLeds([8, 5.25])
        expect(r.full[1]).toBe(5)
        expect(r.half[1]).toBe(true)
    })

    it('lights at least one half cell for any positive price', () => {
        const r = computeOutlookLeds([100, 0.5])
        expect(r.full[1]).toBe(0)
        expect(r.half[1]).toBe(true)
    })

    it('lights nothing for zero and negative prices', () => {
        const r = computeOutlookLeds([4, 0, -3])
        expect(r.full).toEqual([OUTLOOK_ROWS, 0, 0])
        expect(r.half).toEqual([false, false, false])
        const allNegative = computeOutlookLeds([-1, -2], 1)
        expect(allNegative.full).toEqual([0, 0])
        expect(allNegative.half).toEqual([false, false])
        expect(allNegative.refLine).toBeNull()
    })

    it('fills every bar when all prices are equal', () => {
        const r = computeOutlookLeds([3, 3, 3])
        expect(r.full).toEqual([8, 8, 8])
        expect(r.half).toEqual([false, false, false])
    })

    it('is not fooled by float noise on exact rows', () => {
        const r = computeOutlookLeds([0.3, 0.1 * 3 * 0.5 * 2, 0.8])
        expect(r.full[0] + (r.half[0] ? 0.5 : 0)).toBeCloseTo(3, 0)
        expect(r.half[1]).toBe(false)
    })

    it('snaps the reference line to the nearest grid line on the same scale, 1..8', () => {
        expect(computeOutlookLeds([8, 4], 4).refLine).toBe(4)
        expect(computeOutlookLeds([8, 4], 4.4).refLine).toBe(4)
        expect(computeOutlookLeds([8, 4], 4.6).refLine).toBe(5)
        expect(computeOutlookLeds([8, 4], 20).refLine).toBe(8)
        expect(computeOutlookLeds([8, 4], 0.1).refLine).toBe(1)
        expect(computeOutlookLeds([8, 4], 0).refLine).toBeNull()
        expect(computeOutlookLeds([8, 4], -5).refLine).toBeNull()
        expect(computeOutlookLeds([8, 4], null).refLine).toBeNull()
        expect(computeOutlookLeds([8, 4], Number.NaN).refLine).toBeNull()
    })

    it('handles an empty series', () => {
        expect(computeOutlookLeds([])).toEqual({ maxPrice: 0, full: [], half: [], refLine: null })
    })
})

describe('outlookGeometry', () => {
    it('keeps the original layout on 20 columns (and below)', () => {
        expect(outlookGeometry(20)).toEqual({ cols: 20, barWidth: 2, gap: 1, used: 20, leftPad: 0 })
        expect(outlookGeometry(0)).toEqual({ cols: 20, barWidth: 2, gap: 1, used: 20, leftPad: 0 })
        expect(outlookGeometry(12).cols).toBe(20)
    })

    it('centres in whole cells with the rest on the right (odd leftover)', () => {
        expect(outlookGeometry(21)).toMatchObject({ barWidth: 2, gap: 1, used: 20, leftPad: 0 })
        expect(outlookGeometry(22)).toMatchObject({ barWidth: 2, gap: 1, used: 20, leftPad: 1 })
        expect(outlookGeometry(23)).toMatchObject({ barWidth: 2, gap: 1, used: 20, leftPad: 1 })
    })

    it('widens the bars with gap floor(w / 2)', () => {
        // w 3 gap 1: 27 columns
        expect(outlookGeometry(27)).toEqual({ cols: 27, barWidth: 3, gap: 1, used: 27, leftPad: 0 })
        expect(outlookGeometry(30)).toEqual({ cols: 30, barWidth: 3, gap: 1, used: 27, leftPad: 1 })
        // w 4 gap 2: 40 columns; 45 -> pad 2
        expect(outlookGeometry(39)).toMatchObject({ barWidth: 3, gap: 1 })
        expect(outlookGeometry(45)).toEqual({ cols: 45, barWidth: 4, gap: 2, used: 40, leftPad: 2 })
        // w 5 gap 2: 47; w 6 gap 3: 60; w 7 gap 3: 67
        expect(outlookGeometry(47)).toMatchObject({ barWidth: 5, gap: 2, used: 47, leftPad: 0 })
        expect(outlookGeometry(66)).toEqual({ cols: 66, barWidth: 6, gap: 3, used: 60, leftPad: 3 })
        expect(outlookGeometry(67)).toMatchObject({ barWidth: 7, gap: 3, used: 67, leftPad: 0 })
    })

    it('always fits and leaves at most one more column on the right than on the left', () => {
        for (let cols = 20; cols <= 120; cols++) {
            const g = outlookGeometry(cols)
            expect(g.used).toBeLessThanOrEqual(cols)
            const right = cols - g.used - g.leftPad
            expect(right - g.leftPad).toBeGreaterThanOrEqual(0)
            expect(right - g.leftPad).toBeLessThanOrEqual(1)
        }
    })
})
