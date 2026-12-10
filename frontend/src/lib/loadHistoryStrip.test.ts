import { describe, expect, it } from 'vitest'
import type { ProtectionHistoryPoint } from './api'
import { STRIP, buildStrip } from './loadHistoryStrip'

const NOW = Date.parse('2026-12-11T12:00:00Z')

function history(
    n: number,
    over: Partial<ProtectionHistoryPoint['samples'][number]> = {},
    bucket = 1,
): ProtectionHistoryPoint {
    return {
        id: 'main',
        name: 'Main',
        configured: true,
        rating_a: 20,
        safety_percent: 80,
        bucket_minutes: bucket,
        samples: Array.from({ length: n }, (_, i) => ({
            t: new Date(NOW - (n - 1 - i) * bucket * 60_000).toISOString(),
            relief: false,
            stale: false,
            current_l1_a: 10 + i * 0.1,
            current_l2_a: 5,
            current_l3_a: null,
            peak_l1_a: 12,
            peak_l2_a: 6,
            peak_l3_a: null,
            heat_l1_pct: i,
            heat_l2_pct: 2,
            heat_l3_pct: null,
            ...over,
        })),
    }
}

describe('buildStrip', () => {
    it('returns null without samples or without a measured size', () => {
        expect(buildStrip(undefined, [1, 2, 3], NOW, 1, 300, 80, 20)).toBeNull()
        expect(buildStrip(history(0), [1, 2, 3], NOW, 1, 300, 80, 20)).toBeNull()
        expect(buildStrip(history(10), [1, 2, 3], NOW, 1, 0, 80, 20)).toBeNull()
    })

    it('draws a line for each phase with data and a rating line above the currents', () => {
        const m = buildStrip(history(30), [1, 2, 3], NOW, 1, 300, 80, 20)
        expect(m).not.toBeNull()
        expect(m!.lines.map((l) => l.phase)).toEqual([1, 2, 3])
        expect(m!.lines[0].d.startsWith('M')).toBe(true)
        expect(m!.lines[2].d).toBe('')
        expect(m!.plotW).toBe(300 - STRIP.gutterRight)
        // 20 A rating sits above a 10-13 A current
        expect(m!.ratingY!).toBeLessThan(80 / 2)
        expect(m!.peakA).toBeCloseTo(12.9, 1)
    })

    it('scales the axis up when the current exceeds the rating', () => {
        const m = buildStrip(history(10, { current_l1_a: 30 }), [1], NOW, 1, 300, 80, 20)
        const top = m!.ratingY!
        expect(top).toBeGreaterThan(STRIP.padTop)
        expect(m!.lines[0].d).toContain(String(STRIP.padTop))
    })

    it('marks the heat action level inside the heat strip and colours by the latest heat', () => {
        const cool = buildStrip(history(10), [1, 2], NOW, 1, 300, 80, 20)!
        expect(cool.actionY).toBeGreaterThan(cool.heatTop)
        expect(cool.actionY).toBeLessThan(cool.heatBottom)
        expect(cool.heatTone).toBe('mint')
        const hot = buildStrip(history(10, { heat_l1_pct: 85 }), [1], NOW, 1, 300, 80, 20)!
        expect(hot.heatTone).toBe('coral')
        expect(hot.heatArea).not.toBe('')
    })

    it('ignores samples older than the window', () => {
        const old = history(5, {}, 1)
        old.samples = old.samples.map((s) => ({ ...s, t: new Date(NOW - 3 * 3_600_000).toISOString() }))
        expect(buildStrip(old, [1], NOW, 1, 300, 80, 20)).toBeNull()
    })
})
