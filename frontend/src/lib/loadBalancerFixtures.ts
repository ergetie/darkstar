import type {
    DeviceHistory,
    LoadBalancerPointStatus,
    LoadBalancerStatusResponse,
    ProtectionHistoryPoint,
    ProtectionHistoryResponse,
} from './api'

/** Deterministic synthetic data for the design system showcase of the Executor load balancer panel. */

function rnd(seed: number) {
    let s = seed
    return () => {
        s = (s * 16807) % 2147483647
        return s / 2147483647
    }
}

type PointSpec = {
    id: string
    name: string
    position: 'grid' | 'house' | 'unspecified'
    rating: number
    safety: number
    base: [number, number, number]
    /** [centre minute from start, width, height] bumps per phase */
    bumps?: [number, number, number][][]
    relief?: [number, number, number][]
    /** minute ranges without readings */
    gaps?: [number, number][]
    seed: number
    carries: string[]
    stale?: boolean
}

const MINUTES = 360

function pointHistory(spec: PointSpec, nowMs: number): ProtectionHistoryPoint {
    const r = rnd(spec.seed)
    const heat = [0, 0, 0]
    const samples: ProtectionHistoryPoint['samples'] = []
    for (let i = 0; i < MINUTES; i++) {
        const t = new Date(Math.floor(nowMs / 60_000) * 60_000 - (MINUTES - i) * 60_000).toISOString()
        const gap = (spec.gaps ?? []).some(([a, b]) => i >= a && i < b)
        const relief = (spec.relief ?? []).find(([a, b]) => i >= a && i < b)
        const avg = spec.base.map((base, p) => {
            let v = base + Math.sin(i / 37 + spec.seed + p) * 0.6 + (r() - 0.5) * 0.35
            for (const [c, w, h] of spec.bumps?.[p] ?? []) v += h * Math.exp(-(((i - c) / w) ** 2))
            return Math.max(0.2, v)
        })
        const peak = avg.map((v) => v + 0.25 + r() * 0.6)
        avg.forEach((v, p) => {
            const over = v / spec.rating
            heat[p] = over > 1 ? Math.min(100, heat[p] + (over - 1) * 110) : Math.max(0, heat[p] - 0.25)
        })
        samples.push({
            t,
            relief: Boolean(relief),
            relief_max_a: relief ? relief[2] : null,
            stale: gap,
            current_l1_a: gap ? null : avg[0],
            current_l2_a: gap ? null : avg[1],
            current_l3_a: gap ? null : avg[2],
            peak_l1_a: gap ? null : peak[0],
            peak_l2_a: gap ? null : peak[1],
            peak_l3_a: gap ? null : peak[2],
            heat_l1_pct: heat[0],
            heat_l2_pct: heat[1],
            heat_l3_pct: heat[2],
        })
    }
    return {
        id: spec.id,
        name: spec.name,
        configured: true,
        rating_a: spec.rating,
        safety_percent: spec.safety,
        bucket_minutes: 1,
        samples,
    }
}

function statusPoint(
    spec: PointSpec,
    history: ProtectionHistoryPoint,
    worst: boolean,
    nowMs: number,
): LoadBalancerPointStatus {
    const last = history.samples[history.samples.length - 1]
    const reliefSample = history.samples.slice(-3).find((s) => s.relief)
    const now = [last.current_l1_a ?? 0, last.current_l2_a ?? 0, last.current_l3_a ?? 0]
    const heat = [last.heat_l1_pct ?? 0, last.heat_l2_pct ?? 0, last.heat_l3_pct ?? 0]
    const earlier = history.samples[history.samples.length - 6]
    const before = [earlier.heat_l1_pct ?? 0, earlier.heat_l2_pct ?? 0, earlier.heat_l3_pct ?? 0]
    const trend = (p: number): 'heating' | 'cooling' | 'holding' | 'cold' =>
        heat[p] < 1 ? 'cold' : before[p] > heat[p] + 0.2 ? 'cooling' : before[p] < heat[p] - 0.2 ? 'heating' : 'holding'
    return {
        id: spec.id,
        name: spec.name,
        position: spec.position,
        rating_a: spec.rating,
        phase_current_a: { 1: now[0], 2: now[1], 3: now[2] },
        phase_headroom_a: { 1: spec.rating - now[0], 2: spec.rating - now[1], 3: spec.rating - now[2] },
        phase_heat_percent: { 1: heat[0], 2: heat[1], 3: heat[2] },
        phase_heat_state: { 1: trend(0), 2: trend(1), 3: trend(2) },
        fuse_safety_percent: spec.safety,
        // Fresh points carry no timestamp: the showcase clock is frozen, a real one would age into stale.
        heat_sampled_at: spec.stale ? new Date(nowMs - 90_000).toISOString() : null,
        relief_a: reliefSample?.relief_max_a ?? 0,
        relief_active: Boolean(reliefSample),
        stale: Boolean(spec.stale),
        stale_phases: spec.stale ? [2] : [],
        carries: spec.carries,
        worst,
    }
}

function chargerHistory(
    nowMs: number,
    cut: [number, number, number][],
    oneP: [number, number, number][],
    failsafe: [number, number][],
): DeviceHistory {
    const r = rnd(5)
    const samples: DeviceHistory['samples'] = []
    for (let i = 0; i < MINUTES; i++) {
        const t = new Date(Math.floor(nowMs / 60_000) * 60_000 - (MINUTES - i) * 60_000).toISOString()
        const charging = i > 40
        const c = cut.find(([a, b]) => i >= a && i < b)
        const one = oneP.find(([a, b]) => i >= a && i < b)
        const fs = failsafe.some(([a, b]) => i >= a && i < b)
        const planned = charging ? 16 : 0
        const applied = fs ? 6 : c ? c[2] : planned
        samples.push({
            t,
            state: fs ? 'stale_fallback' : c ? 'throttling' : 'idle',
            planned,
            applied: charging ? applied : null,
            measured: charging ? Math.max(0, applied - 0.4 + r() * 0.5) : null,
            phase_mode: one ? 1 : 3,
            relief_1p: Boolean(one),
            phase_1_line: one ? one[2] : 1,
            failsafe: fs && charging,
            paused: !charging,
            reason: c ? 'Throttled to relieve an overloaded phase.' : null,
        })
    }
    return {
        key: 'charger:tesla',
        type: 'charger',
        name: 'Tesla',
        bucket_minutes: 1,
        samples: samples.filter((s) => s.planned !== 0 || s.paused === false),
    }
}

function waterHistory(nowMs: number): DeviceHistory {
    const samples: DeviceHistory['samples'] = []
    for (let i = 0; i < MINUTES; i++) {
        const t = new Date(Math.floor(nowMs / 60_000) * 60_000 - (MINUTES - i) * 60_000).toISOString()
        const off = i > 120 && i < 160
        const shed = i > 300 && i < 320
        samples.push({
            t,
            state: shed ? 'shed' : off ? 'off' : 'on',
            planned: null,
            applied: off || shed ? 0 : 1,
            measured: 3000,
            phase_mode: null,
            relief_1p: false,
            phase_1_line: null,
            failsafe: false,
            paused: false,
            reason: shed ? 'Shed to relieve an overloaded phase.' : null,
        })
    }
    return { key: 'shed:Water', type: 'shed', name: 'Water', bucket_minutes: 1, samples }
}

function batteryHistory(nowMs: number): DeviceHistory {
    const samples: DeviceHistory['samples'] = []
    for (let i = 60; i < 220; i++) {
        const t = new Date(Math.floor(nowMs / 60_000) * 60_000 - (MINUTES - i) * 60_000).toISOString()
        const capped = i > 150 && i < 190
        samples.push({
            t,
            state: capped ? 'throttling' : 'idle',
            planned: 4000,
            applied: capped ? 2100 : 4000,
            measured: null,
            phase_mode: null,
            relief_1p: false,
            phase_1_line: null,
            failsafe: false,
            paused: false,
            reason: null,
        })
    }
    return { key: 'battery', type: 'battery', name: 'Battery', bucket_minutes: 1, samples }
}

const GRID: PointSpec = {
    id: 'grid',
    name: 'Grid',
    position: 'grid',
    rating: 16,
    safety: 75,
    base: [4.5, 6, 3.5],
    bumps: [
        [],
        [
            [315, 22, 11],
            [352, 14, 6],
        ],
        [],
    ],
    relief: [[322, 361, 6]],
    seed: 3,
    carries: ['charger:tesla', 'shed:Water', 'battery'],
}
const HOUSE: PointSpec = {
    id: 'house',
    name: 'House',
    position: 'house',
    rating: 20,
    safety: 75,
    base: [9, 7, 4],
    bumps: [
        [
            [120, 30, 6],
            [310, 20, 5],
        ],
        [[200, 15, 4]],
        [],
    ],
    seed: 5,
    carries: ['charger:tesla', 'shed:Water'],
}

function ev(
    state: 'idle' | 'throttling' | 'stale_fallback',
    setpoint: number,
    planned: number,
    oneP: boolean,
): LoadBalancerStatusResponse['ev'][number] {
    return {
        charger_id: 'tesla',
        charger_name: 'Tesla',
        setpoint_a: setpoint,
        planned_target_a: planned,
        measured_a: Math.max(0, setpoint - 0.4),
        state,
        reason:
            state === 'throttling'
                ? 'Throttled to relieve Grid L2. Ramps back up when heat falls below the action level.'
                : '',
        phase_mode: oneP ? 1 : 3,
        relief_1p: oneP,
        relief_reason: oneP ? '1-phase on L1 — relieving Grid L2' : null,
        phase_1_line: 1,
    }
}

function base(
    points: LoadBalancerPointStatus[],
    overrides: Partial<LoadBalancerStatusResponse>,
): LoadBalancerStatusResponse {
    return {
        enabled: true,
        state: 'idle',
        reason: '',
        main_fuse_a: points[0]?.rating_a ?? null,
        phase_current_a: points[0]?.phase_current_a ?? {},
        phase_headroom_a: {},
        target_margin_percent: 85,
        tick_interval_s: 5,
        ev: [],
        shed: [],
        battery: null,
        points,
        worst_point: points[0]?.id ?? null,
        ...overrides,
    }
}

export type PanelFixture = {
    key: string
    title: string
    status: LoadBalancerStatusResponse
    history: ProtectionHistoryResponse
}

const SHED_ON = {
    load_id: 'Water',
    device_type: 'water_heater',
    shed: false,
    actively_shedding: false,
    reason: 'Within limits',
    power_w: 3000,
    power_source: 'sensor',
}

/** The four showcase states: relieving, one stale point among four, four points, disabled. */
export function panelFixtures(nowMs: number): PanelFixture[] {
    const gridH = pointHistory(GRID, nowMs)
    const houseH = pointHistory(HOUSE, nowMs)
    const devices = [
        chargerHistory(nowMs, [[322, 361, 10]], [[322, 361, 1]], []),
        waterHistory(nowMs),
        batteryHistory(nowMs),
    ]
    const relieving = base([statusPoint(GRID, gridH, true, nowMs), statusPoint(HOUSE, houseH, false, nowMs)], {
        state: 'throttling',
        reason: 'Tesla throttled to relieve Grid L2',
        ev: [ev('throttling', 10, 16, true)],
        shed: [SHED_ON],
        battery: {
            planned_w: 4000,
            cap_w: 2100,
            state: 'throttling',
            reason: 'Grid charge capped to relieve Grid L2.',
            phases: [1, 2, 3],
        },
    })

    const garage: PointSpec = {
        id: 'garage',
        name: 'Garage',
        position: 'unspecified',
        rating: 16,
        safety: 80,
        base: [3, 2.5, 2],
        gaps: [[330, 361]],
        seed: 21,
        carries: ['charger:tesla'],
        stale: true,
    }
    const shop: PointSpec = {
        id: 'shop',
        name: 'Workshop',
        position: 'unspecified',
        rating: 10,
        safety: 80,
        base: [2, 5.5, 1.5],
        bumps: [[], [[200, 40, 3]], []],
        seed: 31,
        carries: ['shed:Water'],
    }
    const quietGrid = {
        ...GRID,
        relief: [] as [number, number, number][],
        bumps: [[], [[150, 30, 4]], []] as [number, number, number][][],
    }
    const quietHouse = { ...HOUSE, bumps: [[[340, 25, 7]], [], []] as [number, number, number][][] }
    const four = [
        pointHistory(quietGrid, nowMs),
        pointHistory(quietHouse, nowMs),
        pointHistory(garage, nowMs),
        pointHistory(shop, nowMs),
    ]
    const specs = [quietGrid, quietHouse, garage, shop]
    const fourPoints = specs.map((s, i) => statusPoint(s, four[i], i === 1, nowMs))
    const stale = base(fourPoints, {
        state: 'stale_fallback',
        reason: 'Garage readings stale',
        worst_point: 'house',
        ev: [ev('stale_fallback', 6, 16, false)],
        shed: [{ ...SHED_ON, power_source: 'configured' }],
    })
    const calmGarage = { ...garage, stale: false, gaps: [] as [number, number][] }
    const calmSpecs = [quietGrid, quietHouse, calmGarage, shop]
    const calmHistory = calmSpecs.map((spec) => pointHistory(spec, nowMs))
    const fourStatus = base(
        calmSpecs.map((spec, i) => statusPoint(spec, calmHistory[i], i === 1, nowMs)),
        { ev: [ev('idle', 16, 16, false)], shed: [SHED_ON], worst_point: 'house' },
    )
    const fourHistory = calmHistory
    const disabled = base([], {
        enabled: false,
        state: 'disabled',
        reason: 'Load balancing disabled',
        worst_point: null,
    })
    return [
        {
            key: 'relieving',
            title: 'Relieving (Grid L2, Tesla cut, hover and chips)',
            status: relieving,
            history: { hours: 6, points: [gridH, houseH], devices },
        },
        {
            key: 'stale',
            title: 'Four points, one stale (fail-safe, no data gap)',
            status: stale,
            history: {
                hours: 6,
                points: four,
                devices: [chargerHistory(nowMs, [], [], [[330, 361]]), waterHistory(nowMs)],
            },
        },
        {
            key: 'four',
            title: 'Four points, nominal (shorter charts)',
            status: fourStatus,
            history: { hours: 6, points: fourHistory, devices: [] },
        },
        { key: 'disabled', title: 'Disabled', status: disabled, history: { hours: 6, points: [], devices: [] } },
    ]
}
