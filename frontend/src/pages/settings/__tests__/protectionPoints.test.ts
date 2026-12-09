import { describe, expect, it } from 'vitest'
import {
    MIGRATED_POINT_ID,
    configuredCarryDevices,
    giveWayNames,
    giveWayPlan,
    gridPointIndex,
    missingSensors,
    newExtraPoint,
    newGridPoint,
    toggledNotCarried,
    carriesDevice,
    carryDevices,
    newPoint,
    pointProblems,
    pointsError,
    slugify,
    uncarriedDevices,
    uniqueId,
} from '../protectionPoints'
import type { ProtectionPoint } from '../../../lib/api'

const sensors = { l1: 'a', l2: 'b', l3: 'c' }
const point = (over: Partial<ProtectionPoint> = {}): ProtectionPoint => ({
    id: 'main',
    name: 'Main',
    position: 'unspecified',
    rating_a: 16,
    phase_sensors: sensors,
    ...over,
})

describe('ids', () => {
    it('slugifies names', () => {
        expect(slugify('House fuse #2')).toBe('house-fuse-2')
        expect(slugify('  ')).toBe('')
    })
    it('keeps ids unique', () => {
        expect(uniqueId('Main', [])).toBe('main')
        expect(uniqueId('Main', ['main'])).toBe('main-2')
        expect(uniqueId('!!', [])).toBe('point')
    })
})

describe('carries', () => {
    it('defaults to everything except the battery on a house point', () => {
        expect(carriesDevice(point(), 'battery')).toBe(true)
        expect(carriesDevice(point({ position: 'house' }), 'battery')).toBe(false)
        expect(carriesDevice(point({ position: 'house' }), 'charger:goe')).toBe(true)
    })
    it('uses the explicit list when present', () => {
        expect(carriesDevice(point({ not_carried: ['shed:tank'] }), 'shed:tank')).toBe(false)
        expect(carriesDevice(point({ position: 'house', not_carried: [] }), 'battery')).toBe(true)
    })
    it('builds the device list from the give-way order', () => {
        const config = {
            system: { has_battery: true },
            ev_chargers: [{ id: 'goe', name: 'Go-e', type: 'current' }],
            water_heaters: [{ id: 'tank', name: 'Tank' }],
        }
        const devices = carryDevices(
            JSON.stringify([
                { kind: 'charger', id: 'goe' },
                { kind: 'shed', id: 'tank' },
                { kind: 'battery', id: 'battery' },
            ]),
            JSON.stringify([{ device_type: 'water_heater', device_id: 'tank', phases: [1] }]),
            config,
        )
        expect(devices.map((d) => [d.key, d.label])).toEqual([
            ['charger:goe', 'Go-e'],
            ['shed:tank', 'Tank'],
            ['battery', 'House battery (grid charging)'],
        ])
    })
    it('finds devices ticked on no point', () => {
        const devices = [
            { key: 'charger:goe', label: 'Go-e', kind: 'charger' as const },
            { key: 'shed:tank', label: 'Tank', kind: 'shed' as const },
        ]
        const points = [point({ not_carried: ['shed:tank'] }), point({ id: 'b', not_carried: ['shed:tank'] })]
        expect(uncarriedDevices(points, devices).map((d) => d.key)).toEqual(['shed:tank'])
        expect(uncarriedDevices([], devices)).toEqual([])
    })
    it('starts a house point without the battery', () => {
        const devices = [{ key: 'battery', label: 'B', kind: 'battery' as const }]
        const grid = newPoint([], devices)
        expect(grid.position).toBe('grid')
        const house = newPoint([grid], devices)
        expect(house.position).toBe('house')
        expect(house.not_carried).toEqual(['battery'])
        expect(house.id).not.toBe(grid.id)
    })
})

describe('validation', () => {
    it('accepts a valid point', () => {
        expect(pointProblems(point(), [point()], 25)).toEqual({})
        expect(pointsError([point()], null)).toBeUndefined()
    })
    it('flags a rating outside 1-125 and a missing grid fuse', () => {
        expect(pointProblems(point({ rating_a: 0 }), [point()], 25).rating).toBeTruthy()
        expect(pointProblems(point({ rating_a: 130 }), [point()], 25).rating).toBeTruthy()
        expect(pointProblems(point({ position: 'grid' }), [point()], null).rating).toMatch(/System settings/)
    })
    it('flags duplicate ids and a second house or grid point', () => {
        const a = point({ position: 'house' })
        const b = point({ position: 'house' })
        expect(pointProblems(a, [a, b], 25).name).toMatch(/same name/)
        const c = point({ id: 'c', position: 'house' })
        expect(pointProblems(c, [a, c], 25).position).toMatch(/Only one house/)
    })
    it('flags an invalid custom curve and safety level', () => {
        expect(
            pointProblems(point({ fuse_preset: 'custom', fuse_custom_points: [] }), [point()], 25).curve,
        ).toBeTruthy()
        expect(pointProblems(point({ fuse_safety_percent: 20 }), [point()], 25).safety).toBeTruthy()
    })
    it('names the point in the first error', () => {
        expect(pointsError([point({ name: 'House', rating_a: 0 })], 25)).toMatch(/^House:/)
    })
})

describe('setup wizard helpers', () => {
    const point = (patch: Partial<ProtectionPoint>): ProtectionPoint => ({
        id: 'p',
        name: 'P',
        position: 'unspecified',
        phase_sensors: { l1: 'a', l2: 'b', l3: 'c' },
        ...patch,
    })

    it('finds the grid fuse: position grid first, else the migrated main point', () => {
        expect(gridPointIndex([])).toBe(-1)
        expect(gridPointIndex([point({ id: 'x' })])).toBe(-1)
        expect(gridPointIndex([point({ id: MIGRATED_POINT_ID }), point({ id: 'g', position: 'grid' })])).toBe(1)
        expect(gridPointIndex([point({ id: 'x' }), point({ id: MIGRATED_POINT_ID })])).toBe(1)
    })

    it('creates the grid fuse as main with position grid and a free id', () => {
        expect(newGridPoint([])).toMatchObject({ id: 'main', position: 'grid', rating_a: null })
        expect(newGridPoint([point({ id: 'main' })]).id).toBe('main-2')
    })

    it('creates the house fuse first, without the battery, then unspecified fuses', () => {
        const devices = [{ key: 'battery', label: 'Battery', kind: 'battery' as const }]
        const grid = newGridPoint([])
        const house = newExtraPoint([grid], devices)
        expect(house).toMatchObject({ id: 'house-fuse', position: 'house', not_carried: ['battery'] })
        expect(newExtraPoint([grid, house], devices)).toMatchObject({ position: 'unspecified', not_carried: [] })
    })

    it('writes the not_carried list over the given devices', () => {
        const devices = [
            { key: 'charger:a', label: 'A', kind: 'charger' as const },
            { key: 'shed:w', label: 'W', kind: 'shed' as const },
        ]
        const p = point({ not_carried: ['shed:w'] })
        expect(toggledNotCarried(p, devices, devices[0], false)).toEqual(['shed:w', 'charger:a'])
        expect(toggledNotCarried(p, devices, devices[1], true)).toEqual([])
    })

    it('lists the devices of the earlier steps with their give-way keys', () => {
        const devices = configuredCarryDevices({
            system: { has_ev_charger: true, has_water_heater: true, has_battery: true },
            ev_chargers: [
                { id: 'tesla', name: 'Tesla', type: 'current', enabled: true },
                { id: 'old', name: 'Old', type: 'binary', enabled: true },
                { id: 'off', name: 'Off', type: 'current', enabled: false },
            ],
            water_heaters: [{ id: 'tank', name: 'Tank' }],
        })
        expect(devices.map((d) => [d.key, d.label])).toEqual([
            ['charger:tesla', 'Tesla (EV)'],
            ['shed:old', 'Old (EV)'],
            ['shed:tank', 'Tank (water)'],
            ['battery', 'Battery grid charging'],
        ])
        expect(configuredCarryDevices({ system: { has_battery: false } })).toEqual([])
    })

    it('reports phases without a sensor', () => {
        expect(missingSensors(point({ phase_sensors: { l1: 'a', l2: ' ', l3: '' } }))).toEqual(['l2', 'l3'])
    })
})

describe('giveWayPlan (setup wizard)', () => {
    const pt = (over: Partial<ProtectionPoint> = {}): ProtectionPoint => ({
        id: 'main',
        name: 'Main',
        position: 'grid',
        rating_a: 16,
        phase_sensors: sensors,
        ...over,
    })
    const base = (lb: Record<string, unknown> = {}) => ({
        system: { has_ev_charger: true, has_water_heater: true, has_battery: true },
        ev_chargers: [
            { id: 'old', name: 'Old', type: 'binary', enabled: true, phases: [2] },
            { id: 'tesla', name: 'Tesla', type: 'current', enabled: true },
        ],
        water_heaters: [{ id: 'tank', name: 'Main tank' }],
        load_balancing: lb,
    })

    it('appends carried devices in the documented order with the shapes Settings writes', () => {
        const plan = giveWayPlan(base(), [pt()])
        expect(plan.order).toEqual([
            { kind: 'battery', id: 'battery' },
            { kind: 'shed', id: 'tank' },
            { kind: 'shed', id: 'old' },
            { kind: 'charger', id: 'tesla' },
        ])
        expect(plan.loads).toEqual([
            { device_type: 'water_heater', device_id: 'tank', phases: [] },
            { device_type: 'ev_charger', device_id: 'old', phases: [2] },
        ])
        expect(giveWayNames(plan.order, base())).toEqual(['Battery', 'Main tank', 'Old', 'Tesla'])
    })

    it('keeps an existing order and loads, only appending what is missing', () => {
        const existing = [
            { kind: 'battery', id: 'battery' },
            { kind: 'shed', id: 'tank' },
            { kind: 'shed', id: 'gone' },
        ]
        const loads = [{ device_type: 'water_heater', device_id: 'tank', phases: [], min_on_s: 60 }]
        const plan = giveWayPlan(base({ give_way_order: existing, loads }), [pt()])
        expect(plan.order.slice(0, 3)).toEqual(existing)
        expect(plan.order.slice(3)).toEqual([
            { kind: 'shed', id: 'old' },
            { kind: 'charger', id: 'tesla' },
        ])
        expect(plan.loads[0]).toEqual(loads[0])
        expect(plan.loads).toHaveLength(2)
        expect(giveWayNames(plan.order, base())).toEqual(['Battery', 'Main tank', 'Old', 'Tesla'])
    })

    it('does not add a device that is untoggled on every fuse and is idempotent', () => {
        // the tank and the battery are unticked on both fuses
        const both = [
            pt({ not_carried: ['shed:tank', 'battery'] }),
            pt({ id: 'h', position: 'house', not_carried: ['shed:tank', 'battery'] }),
        ]
        const plan = giveWayPlan(base(), both)
        expect(plan.order.map((e) => e.id)).toEqual(['old', 'tesla'])
        expect(plan.loads.map((l) => l.device_id)).toEqual(['old'])
        expect(giveWayPlan(base({ give_way_order: plan.order, loads: plan.loads }), both)).toEqual(plan)
    })
})
