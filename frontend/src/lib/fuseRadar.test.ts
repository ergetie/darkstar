import { describe, expect, it } from 'vitest'
import { PHASE_COLORS, deviceChips, fuseBadge } from './fuseRadar'
import type { LoadBalancerStatusResponse } from './api'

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
