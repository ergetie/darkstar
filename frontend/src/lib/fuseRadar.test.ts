import { describe, expect, it } from 'vitest'
import {
    PHASE_COLORS,
    RADAR,
    arcPath,
    blendColor,
    blendTone,
    deviceChips,
    fuseBadge,
    heatBlend,
    heatHalfSpan,
    loadBlend,
    polar,
    radarSummary,
    vertexRadius,
} from './fuseRadar'
import type { LoadBalancerStatusResponse } from './api'

describe('load colour thresholds', () => {
    it('is mint below the target, gold up to the rating and coral above it', () => {
        expect(blendTone(loadBlend(0.5, 85))).toBe('mint')
        expect(blendTone(loadBlend(0.9, 85))).toBe('gold')
        expect(blendTone(loadBlend(1.0, 85))).toBe('coral')
        expect(blendTone(loadBlend(1.1, 85))).toBe('coral')
    })
    it('follows the configured target margin', () => {
        expect(blendTone(loadBlend(0.8, 70))).toBe('gold')
        expect(blendTone(loadBlend(0.8, 90))).toBe('mint')
    })
    it('blends briefly before each edge', () => {
        const b = loadBlend(0.82, 85)
        expect(b.from).toBe('mint')
        expect(b.to).toBe('gold')
        expect(b.t).toBeGreaterThan(0)
        expect(b.t).toBeLessThan(1)
    })
})

describe('heat colour thresholds', () => {
    it('is mint below 40, gold from 40 and coral at the safety percent', () => {
        expect(blendTone(heatBlend(10, 80))).toBe('mint')
        expect(blendTone(heatBlend(50, 80))).toBe('gold')
        expect(blendTone(heatBlend(80, 80))).toBe('coral')
        expect(blendTone(heatBlend(120, 80))).toBe('coral')
    })
    it('uses the real safety percent of the point', () => {
        expect(blendTone(heatBlend(65, 60))).toBe('coral')
        expect(blendTone(heatBlend(65, 90))).toBe('gold')
    })
    it('builds token based CSS colours and mixes between tones', () => {
        expect(blendColor({ from: 'mint', to: 'mint', t: 0 })).toBe('rgb(var(--color-radar-mint))')
        expect(blendColor({ from: 'gold', to: 'gold', t: 0 }, 'halo')).toBe('rgb(var(--color-radar-gold-halo))')
        expect(blendColor({ from: 'gold', to: 'coral', t: 0.5 })).toBe(
            'color-mix(in srgb, rgb(var(--color-radar-coral)) 50%, rgb(var(--color-radar-gold)))',
        )
    })
})

describe('radar geometry', () => {
    it('places spokes L1 top, L2 150 and L3 30 degrees', () => {
        const [x1, y1] = polar(10, RADAR.angles[0])
        expect(x1).toBeCloseTo(RADAR.cx)
        expect(y1).toBeCloseTo(RADAR.cy - 10)
        const [x2, y2] = polar(10, RADAR.angles[1])
        expect(x2).toBeCloseTo(RADAR.cx - 8.66, 1)
        expect(y2).toBeCloseTo(RADAR.cy + 5, 1)
        const [x3] = polar(10, RADAR.angles[2])
        expect(x3).toBeCloseTo(RADAR.cx + 8.66, 1)
    })
    it('scales vertices by amps over rating and clamps to 0.08..1.16', () => {
        expect(vertexRadius(8, 16)).toBeCloseTo(0.5 * RADAR.r100)
        expect(vertexRadius(16, 16)).toBeCloseTo(RADAR.r100)
        expect(vertexRadius(0, 16)).toBeCloseTo(0.08 * RADAR.r100)
        expect(vertexRadius(40, 16)).toBeCloseTo(1.16 * RADAR.r100)
        expect(vertexRadius(5, 0)).toBeCloseTo(0.08 * RADAR.r100)
    })
    it('sweeps the heat arc by heat, with no arc at zero', () => {
        expect(heatHalfSpan(0)).toBe(0)
        expect(heatHalfSpan(null)).toBe(0)
        expect(heatHalfSpan(50)).toBeCloseTo(22)
        expect(heatHalfSpan(100)).toBeCloseTo(44)
        expect(heatHalfSpan(250)).toBeCloseTo(44)
        expect(heatHalfSpan(1)).toBeCloseTo(44 * 0.04)
    })
    it('builds an arc path with the large-arc flag only over 180 degrees', () => {
        expect(arcPath(63, -90, -46)).toMatch(/ 0 0 1 /)
        expect(arcPath(63, 0, 200)).toMatch(/ 0 1 1 /)
    })
})

describe('radar callout', () => {
    const r = (amps: number, heat: number | null = 0) => ({ amps, heat })
    it('shows free amps of the worst phase', () => {
        const s = radarSummary(16, [r(4.6), r(9.5), r(4.3)])
        expect(s.text).toBe('L2 · 6.5 A FREE')
        expect(s.tone).toBe('mint') // 9.5 / 16 is below the 85 % target
    })
    it('shows the overload with heat', () => {
        const s = radarSummary(16, [r(4), r(17.5, 50), r(2)])
        expect(s.text).toBe('L2 · +1.5 A OVER · HEAT 50%')
        expect(s.tone).toBe('coral')
    })
    it('shows heat once it is at least 40 %', () => {
        const s = radarSummary(16, [r(4), r(8, 45), r(2)])
        expect(s.text).toBe('L2 · HEAT 45%')
        expect(s.tone).toBe('gold')
    })
})

function status(over: Partial<LoadBalancerStatusResponse> = {}): LoadBalancerStatusResponse {
    return {
        enabled: true,
        state: 'idle',
        reason: '',
        main_fuse_a: 16,
        phase_current_a: {},
        phase_headroom_a: {},
        ev: [],
        shed: [],
        ...over,
    }
}

describe('fuseBadge', () => {
    it('maps the real balancer state', () => {
        expect(fuseBadge(status({ enabled: false }), [], false).label).toBe('OFF')
        expect(fuseBadge(status(), [], true).label).toBe('STALE')
        expect(fuseBadge(status({ state: 'stale_fallback' }), [], false).label).toBe('STALE')
        expect(fuseBadge(status({ state: 'throttling' }), [], false).label).toBe('RELIEVING')
        expect(fuseBadge(status(), [], false).label).toBe('NOMINAL')
    })
    it('watches heat for heating or holding phases but never alarms on a short overload alone', () => {
        const point = (state: 'heating' | 'cold') =>
            [
                {
                    id: 'g',
                    name: 'G',
                    position: 'grid',
                    rating_a: 16,
                    phase_current_a: { 1: 20 },
                    phase_headroom_a: {},
                    phase_heat_state: { 1: state },
                },
            ] as never
        expect(fuseBadge(status(), point('heating'), false)).toEqual({ label: 'WATCHING HEAT', tone: 'gold' })
        expect(fuseBadge(status(), point('cold'), false).label).toBe('NOMINAL')
    })
})

describe('deviceChips', () => {
    const base = status({
        ev: [
            {
                charger_id: 't',
                charger_name: 'Tesla',
                setpoint_a: 10,
                planned_target_a: 16,
                state: 'throttling',
                reason: '',
            },
        ],
        shed: [{ load_id: 'water', device_type: 'x', shed: true, actively_shedding: false, reason: '' }],
        battery: { planned_w: 3000, cap_w: 3000, state: 'idle', reason: '', phases: [1] },
    })
    it('marks cut devices and keeps the status order without a give-way order', () => {
        const chips = deviceChips(base)
        expect(chips.map((c) => c.name)).toEqual(['Tesla', 'Battery', 'water'])
        expect(chips[0]).toMatchObject({ state: '16→10 A', cut: true, rank: null })
        expect(chips[1]).toMatchObject({ state: '3 kW', cut: false })
        expect(chips[2]).toMatchObject({ state: 'OFF', cut: false })
    })
    it('orders by give-way order and ranks the ordered devices', () => {
        const chips = deviceChips(base, [
            { kind: 'shed', id: 'water' },
            { kind: 'battery', id: '' },
        ])
        expect(chips.map((c) => [c.name, c.rank])).toEqual([
            ['water', 1],
            ['Battery', 2],
            ['Tesla', null],
        ])
    })
})

describe('phase identity colours', () => {
    it('are token based and ordered L1, L2, L3', () => {
        expect(PHASE_COLORS).toEqual([
            'rgb(var(--color-phase-l1))',
            'rgb(var(--color-phase-l2))',
            'rgb(var(--color-phase-l3))',
        ])
    })
})
