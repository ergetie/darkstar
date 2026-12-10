import { describe, expect, it } from 'vitest'
import type { DeviceHistory, LoadBalancerPointStatus, LoadBalancerStatusResponse, ProtectionHistoryPoint } from './api'
import {
    cutSpans,
    hatchedSpans,
    heatCells,
    heatTone,
    laneSteps,
    mergeSpans,
    nearestIndex,
    noDataSpans,
    oneToneSpans,
    pointSamples,
    reasonLine,
    reliefPeriods,
    richChips,
    shedKind,
    shortAge,
    timeTicks,
    deviceValueText,
} from './loadBalancerPanel'

const MIN = 60_000
const NOW = Date.parse('2026-12-09T12:00:00Z')

const point = (over: Partial<LoadBalancerPointStatus> = {}): LoadBalancerPointStatus => ({
    id: 'grid',
    name: 'Grid',
    position: 'grid',
    rating_a: 16,
    phase_current_a: { 1: 4.6, 2: 17.8, 3: 4.2 },
    phase_headroom_a: {},
    phase_heat_percent: { 1: 0, 2: 65, 3: 0 },
    phase_heat_state: { 1: 'cold', 2: 'cooling', 3: 'cold' },
    fuse_safety_percent: 75,
    ...over,
})
const status = (over: Partial<LoadBalancerStatusResponse> = {}): LoadBalancerStatusResponse => ({
    enabled: true,
    state: 'idle',
    reason: '',
    main_fuse_a: 16,
    phase_current_a: {},
    phase_headroom_a: {},
    ev: [],
    shed: [],
    ...over,
})
const tesla = (over: Partial<LoadBalancerStatusResponse['ev'][number]> = {}) => ({
    charger_id: 'tesla',
    charger_name: 'Tesla',
    setpoint_a: 10,
    planned_target_a: 16,
    state: 'throttling',
    reason: '',
    ...over,
})

describe('shortAge', () => {
    it('uses seconds, minutes and hours', () => {
        expect(shortAge(6)).toBe('6 s')
        expect(shortAge(90)).toBe('90 s')
        expect(shortAge(300)).toBe('5 min')
        expect(shortAge(7300)).toBe('2 h')
    })
})

describe('reasonLine', () => {
    const text = (segs: { text: string }[]) => segs.map((s) => s.text).join('')
    it('summarises a relief with the cut device, heat, trend and action level', () => {
        const s = status({ state: 'throttling', ev: [tesla({ relief_1p: true })], worst_point: 'grid' })
        const out = text(reasonLine(s, [point({ worst: true, relief_active: true })], {}, NOW))
        expect(out).toContain('Relieving Grid L2')
        expect(out).toContain('17.8 A over 16 A')
        expect(out).toContain('Tesla throttled 16→10 A on 1 phase')
        expect(out).toContain('Heat 65% ↓ cooling (acts at 75%)')
    })
    it('says within limits with free amps when nothing is limited', () => {
        const out = text(
            reasonLine(
                status(),
                [point({ phase_current_a: { 1: 4, 2: 5.6, 3: 4 }, phase_heat_percent: { 1: 0, 2: 0, 3: 0 } })],
                {},
                NOW,
            ),
        )
        expect(out).toContain('Within limits')
        expect(out).toContain('Grid L2 has 10.4 A free')
    })
    it('reads a negative headroom as over the rating, not as negative free amps', () => {
        const out = text(
            reasonLine(
                status(),
                [point({ phase_current_a: { 1: 4, 2: 16.9, 3: 4 }, phase_heat_percent: { 1: 0, 2: 0, 3: 0 } })],
                {},
                NOW,
            ),
        )
        expect(out).toBe('Grid L2 0.9 A over rating — no heat building yet.')
        expect(out).not.toMatch(/free|Within limits/)
    })
    it('shows the heat of a point over its rating when heat is building', () => {
        const out = text(
            reasonLine(
                status(),
                [point({ phase_current_a: { 1: 4, 2: 16.9, 3: 4 }, phase_heat_percent: { 1: 0, 2: 30, 3: 0 } })],
                {},
                NOW,
            ),
        )
        expect(out).toContain('Grid L2 0.9 A over rating')
        expect(out).toContain('Heat 30%')
    })
    it('reports a stale point and the chargers at fail-safe, nothing invented', () => {
        const stale = point({ stale: true, stale_phases: [2], heat_sampled_at: new Date(NOW - 90_000).toISOString() })
        // Ages are server-side (server_now - heat_sampled_at), whatever the browser clock says.
        const s = status({
            state: 'stale_fallback',
            ev: [tesla({ state: 'stale_fallback', setpoint_a: 6 })],
            server_now: new Date(NOW).toISOString(),
        })
        const out = text(reasonLine(s, [stale], { grid: true }, NOW))
        expect(out).toBe(
            'Grid readings stale — L2 sensor no update for 90 s. Devices it carries (Tesla) held at fail-safe 6 A.',
        )
    })
    it('is empty when disabled', () => {
        expect(reasonLine(status({ enabled: false, state: 'disabled' }), [], {}, NOW)).toEqual([])
    })
})

describe('chart series', () => {
    const history = (samples: Partial<ProtectionHistoryPoint['samples'][number]>[]): ProtectionHistoryPoint => ({
        id: 'grid',
        name: 'Grid',
        configured: true,
        rating_a: 16,
        safety_percent: 75,
        bucket_minutes: 1,
        samples: samples.map((s, i) => ({
            t: new Date(NOW - (10 - i) * MIN).toISOString(),
            relief: false,
            stale: false,
            current_l1_a: 4,
            current_l2_a: 5,
            current_l3_a: 6,
            peak_l1_a: 5,
            peak_l2_a: 6,
            peak_l3_a: 7,
            heat_l1_pct: 0,
            heat_l2_pct: 50,
            heat_l3_pct: 90,
            ...s,
        })),
    })
    it('marks holes, empty buckets and a silent tail as no data, not zero', () => {
        const h = history([
            {},
            {},
            { current_l1_a: null, current_l2_a: null, current_l3_a: null },
            {},
            { t: new Date(NOW - 5 * MIN).toISOString() },
        ])
        const spans = noDataSpans(pointSamples(h), MIN, NOW)
        expect(spans.length).toBeGreaterThanOrEqual(2)
        // the trailing stretch up to now is a gap once recording stopped for over two buckets
        expect(spans[spans.length - 1].endMs).toBe(NOW)
    })
    it('does not treat time before the first sample or the latest minute as a gap', () => {
        const h = history([{}, {}])
        const lastT = Date.parse(h.samples[1].t)
        expect(noDataSpans(pointSamples(h), MIN, lastT + 90_000)).toEqual([])
    })
    it('merges relief buckets and keeps the largest amount', () => {
        const h = history([
            { relief: true, relief_max_a: 2 },
            { relief: true, relief_max_a: 6 },
            {},
            { relief: true, relief_max_a: 1 },
        ])
        const periods = reliefPeriods(pointSamples(h), MIN)
        expect(periods).toHaveLength(2)
        expect(periods[0].amps).toBe(6)
    })
    it('colours heat by the point safety percent and merges equal runs', () => {
        expect(heatTone(30, 75)).toBe('mint')
        expect(heatTone(50, 75)).toBe('gold')
        expect(heatTone(75, 75)).toBe('coral')
        expect(heatTone(70, 60)).toBe('coral')
        const h = history([{ heat_l3_pct: 90 }, { heat_l3_pct: 90 }, { heat_l3_pct: 0.5 }])
        const cells = heatCells(pointSamples(h), 2, MIN, 75)
        expect(cells).toHaveLength(1)
        expect(cells[0].tone).toBe('coral')
        expect(cells[0].endMs - cells[0].startMs).toBe(2 * MIN)
    })
    it('merges spans and finds the sample under a time', () => {
        expect(
            mergeSpans([
                { startMs: 0, endMs: 5 },
                { startMs: 5, endMs: 9 },
                { startMs: 20, endMs: 30 },
            ]),
        ).toHaveLength(2)
        const times = [0, MIN, 2 * MIN]
        expect(nearestIndex(times, MIN, MIN + 10)).toBe(1)
        expect(nearestIndex(times, MIN, 10 * MIN)).toBeNull()
    })
    it('labels the time axis relative to now', () => {
        expect(timeTicks(6).map((t) => t.label)).toEqual(['-6h', '-5h', '-4h', '-3h', '-2h', '-1h', 'now'])
        expect(timeTicks(1)[1].label).toBe('-50m')
        expect(timeTicks(24)[1].label).toBe('-20h')
    })
})

describe('device lanes', () => {
    const device = (type: string, samples: Partial<DeviceHistory['samples'][number]>[]): DeviceHistory => ({
        key: `${type}:x`,
        type,
        name: 'Tesla',
        bucket_minutes: 1,
        samples: samples.map((s, i) => ({
            t: new Date(NOW - (10 - i) * MIN).toISOString(),
            state: 'idle',
            planned: 16,
            applied: 16,
            measured: null,
            phase_mode: 3,
            relief_1p: false,
            phase_1_line: null,
            failsafe: false,
            paused: false,
            reason: null,
            ...s,
        })),
    })
    it('highlights where the setpoint is below the plan, including a pause', () => {
        const steps = laneSteps(
            device('charger', [{}, { applied: 10 }, { applied: 10 }, {}, { applied: null, paused: true }]),
            NOW,
        )
        expect(cutSpans(steps)).toHaveLength(2)
    })
    it('tags 1-phase relief with its line and hatches fail-safe and pause', () => {
        const steps = laneSteps(
            device('charger', [
                {},
                { relief_1p: true, phase_1_line: 1 },
                { relief_1p: true, phase_1_line: 1 },
                { failsafe: true },
            ]),
            NOW,
        )
        expect(oneToneSpans(steps)).toEqual([expect.objectContaining({ line: 1 })])
        expect(hatchedSpans(steps)).toHaveLength(1)
    })
    it('classifies shed loads as on, off or shed', () => {
        const steps = laneSteps(
            device('shed', [
                { applied: 1, state: 'on' },
                { applied: 0, state: 'off' },
                { applied: 0, state: 'shed' },
            ]),
            NOW,
        )
        expect(steps.map(shedKind)).toEqual(['on', 'off', 'shed'])
    })
    it('describes values for the tooltip', () => {
        const d = device('charger', [])
        expect(
            deviceValueText(d, {
                ...device('charger', [{ applied: 10, relief_1p: true, phase_1_line: 2 }]).samples[0],
            }),
        ).toBe('10 / 16 A · 1P L2')
        const b = device('battery', [{ planned: 4000, applied: 2100 }]).samples[0]
        expect(deviceValueText({ ...d, type: 'battery' }, b)).toBe('2.1 / 4 kW')
    })
})

describe('richChips', () => {
    it('builds the rich text of battery, shed load and charger in give-way order', () => {
        const s = status({
            ev: [
                tesla({
                    relief_1p: true,
                    phase_1_line: 1,
                    measured_a: 9.6,
                    relief_reason: 'Throttled to relieve Grid L2',
                }),
            ],
            shed: [
                {
                    load_id: 'Water',
                    device_type: 'water_heater',
                    shed: true,
                    reason: '',
                    power_w: 3000,
                    power_source: 'sensor',
                },
            ],
            battery: { planned_w: 4000, cap_w: 2100, state: 'throttling', reason: '', phases: [1, 2, 3] },
        })
        const chips = richChips(s, [
            { kind: 'battery', id: '' },
            { kind: 'shed', id: 'Water' },
            { kind: 'charger', id: 'tesla' },
        ])
        expect(chips.map((c) => c.rank)).toEqual([1, 2, 3])
        expect(chips[0]).toMatchObject({ name: 'Battery', main: 'grid charge', detail: '2.1 / 4 kW', cut: true })
        expect(chips[1]).toMatchObject({ main: 'OFF', detail: '3 kW (sensor)', cut: false })
        expect(chips[2]).toMatchObject({
            main: '16→10 A',
            detail: 'draws 9.6 A',
            tag: '1P L1',
            cut: true,
            reason: 'Throttled to relieve Grid L2',
        })
    })
    it('shows the fail-safe', () => {
        const [chip] = richChips(status({ ev: [tesla({ state: 'stale_fallback', setpoint_a: 6 })] }))
        expect(chip.main).toBe('FAIL-SAFE 6 A')
        expect(chip.cut).toBe(true)
    })
})
