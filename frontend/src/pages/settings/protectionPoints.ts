import type { ProtectionPoint } from '../../lib/api'
import { fuseCurveError } from './fuseCurve'
import { batteryGiveWayAvailable, healOrderForDisplay, type GiveWayEntry } from './components/giveWayOrder'

export const MAX_PROTECTION_POINTS = 4
export const PHASE_KEYS = ['l1', 'l2', 'l3'] as const
export type PhaseKey = (typeof PHASE_KEYS)[number]
export type PointPosition = ProtectionPoint['position']

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/

export const POSITION_OPTIONS: { label: string; value: PointPosition }[] = [
    { label: 'Grid connection', value: 'grid' },
    { label: 'House (behind the battery inverter)', value: 'house' },
    { label: 'Other / unspecified', value: 'unspecified' },
]

/** A device that can be carried by a protection point (a give-way entry). */
export interface CarryDevice {
    /** Key stored in not_carried: charger:<id>, shed:<id> or battery */
    key: string
    label: string
    kind: 'charger' | 'shed' | 'battery'
}

/** Id of the point the boot migration creates from the former single-fuse settings. */
export const MIGRATED_POINT_ID = 'main'

/** The point objects of an already parsed `load_balancing.protection_points` value. */
export function asPoints(value: unknown): ProtectionPoint[] {
    return Array.isArray(value)
        ? (value as unknown[]).filter((p): p is ProtectionPoint => typeof p === 'object' && p !== null)
        : []
}

export function parsePoints(raw: string | undefined): ProtectionPoint[] {
    try {
        const parsed: unknown = JSON.parse(raw || '[]')
        return Array.isArray(parsed)
            ? (parsed as unknown[]).filter((p): p is ProtectionPoint => typeof p === 'object' && p !== null)
            : []
    } catch {
        return []
    }
}

function parseArray<T>(raw: string | undefined): T[] {
    try {
        const parsed: unknown = JSON.parse(raw || '[]')
        return Array.isArray(parsed) ? (parsed as T[]) : []
    } catch {
        return []
    }
}

/** Lowercase slug of a name for use as a point id; '' when nothing usable remains. */
export function slugify(name: string): string {
    return name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40)
}

/** A free id derived from the name (`point` when the name has no usable characters). */
export function uniqueId(name: string, taken: string[]): string {
    const base = slugify(name) || 'point'
    if (!taken.includes(base)) return base
    for (let n = 2; ; n++) {
        const candidate = `${base.slice(0, 36)}-${n}`
        if (!taken.includes(candidate)) return candidate
    }
}

/** Whether a point carries a device, mirroring ProtectionPointConfig.carries on the backend. */
export function carriesDevice(point: ProtectionPoint, key: string): boolean {
    if (point.not_carried === undefined || point.not_carried === null) {
        return !(key === 'battery' && point.position === 'house')
    }
    return !point.not_carried.includes(key)
}

/** Devices of the give-way order (the same list the give-way editor shows). */
export function carryDevices(
    orderValue: string | undefined,
    loadsValue: string | undefined,
    config: Record<string, unknown> | undefined,
): CarryDevice[] {
    const loads = parseArray<{ device_id: string; device_type: string }>(loadsValue)
    const chargers = (
        (config?.ev_chargers as { id: string; name?: string; type?: string; enabled?: boolean }[] | undefined) || []
    ).filter((c) => c.type === 'current' && c.enabled !== false)
    const heaters = (config?.water_heaters as { id: string; name?: string }[] | undefined) || []
    const allChargers = (config?.ev_chargers as { id: string; name?: string }[] | undefined) || []
    const entries: GiveWayEntry[] = healOrderForDisplay(
        parseArray<GiveWayEntry>(orderValue),
        chargers.map((c) => c.id),
        loads.map((l) => l.device_id),
        batteryGiveWayAvailable(config),
    )
    return entries.map((entry): CarryDevice => {
        if (entry.kind === 'battery') {
            return { key: 'battery', label: 'House battery (grid charging)', kind: 'battery' }
        }
        if (entry.kind === 'charger') {
            const charger = chargers.find((c) => c.id === entry.id)
            return { key: `charger:${entry.id}`, label: charger?.name || entry.id, kind: 'charger' }
        }
        const load = loads.find((l) => l.device_id === entry.id)
        const named =
            load?.device_type === 'water_heater'
                ? heaters.find((h) => h.id === entry.id)?.name
                : allChargers.find((c) => c.id === entry.id)?.name
        return { key: `shed:${entry.id}`, label: named || entry.id, kind: 'shed' }
    })
}

/**
 * Devices a point can carry according to the system definition and device lists (the setup
 * wizard has no give-way order yet): enabled EV chargers (current type `charger:<id>`, others
 * `shed:<id>`), water heaters (`shed:<id>`) and battery grid charging.
 */
export function configuredCarryDevices(config: Record<string, unknown> | undefined): CarryDevice[] {
    const system = config?.system as { has_ev_charger?: boolean; has_water_heater?: boolean } | undefined
    const devices: CarryDevice[] = []
    if (system?.has_ev_charger === true) {
        for (const charger of (config?.ev_chargers as
            { id?: string; name?: string; type?: string; enabled?: boolean }[] | undefined) ?? []) {
            if (!charger.id || charger.enabled === false) continue
            devices.push({
                key: `${charger.type === 'current' ? 'charger' : 'shed'}:${charger.id}`,
                label: `${charger.name || charger.id} (EV)`,
                kind: charger.type === 'current' ? 'charger' : 'shed',
            })
        }
    }
    if (system?.has_water_heater === true) {
        for (const heater of (config?.water_heaters as
            { id?: string; name?: string; enabled?: boolean }[] | undefined) ?? []) {
            if (!heater.id || heater.enabled === false) continue
            devices.push({ key: `shed:${heater.id}`, label: `${heater.name || heater.id} (water)`, kind: 'shed' })
        }
    }
    if (batteryGiveWayAvailable(config)) {
        devices.push({ key: 'battery', label: 'Battery grid charging', kind: 'battery' })
    }
    return devices
}

export interface GiveWayLoad {
    device_type: 'water_heater' | 'ev_charger' | 'custom_entity'
    device_id: string
    phases: number[]
    [key: string]: unknown
}

/**
 * The give-way order and shed loads the setup wizard saves: what the user already has, untouched and
 * in place, plus every device configured in the earlier steps and carried by at least one point that is
 * not listed yet. Appended order (configuration order within a group): battery grid charging, water
 * heaters, binary chargers, current-type chargers. Pausing battery grid charging only shifts a cheap-hour
 * charge, while an EV usually has a deadline, so it gives way last. Entries
 * have the shape the give-way editor writes. Devices carried by no point are not added.
 */
export function giveWayPlan(
    config: Record<string, unknown> | undefined,
    points: ProtectionPoint[],
): { order: GiveWayEntry[]; loads: GiveWayLoad[] } {
    const lb = config?.load_balancing as { give_way_order?: unknown; loads?: unknown } | undefined
    const order: GiveWayEntry[] = Array.isArray(lb?.give_way_order) ? [...(lb.give_way_order as GiveWayEntry[])] : []
    const loads: GiveWayLoad[] = Array.isArray(lb?.loads) ? [...(lb.loads as GiveWayLoad[])] : []
    const chargers = (config?.ev_chargers as { id?: string; type?: string; phases?: number[] }[] | undefined) ?? []
    const carried = configuredCarryDevices(config).filter((device) =>
        points.some((point) => carriesDevice(point, device.key)),
    )
    const isBinaryCharger = (device: CarryDevice) =>
        device.kind === 'shed' && chargers.some((c) => `shed:${c.id}` === device.key)
    const rank = (device: CarryDevice) =>
        device.kind === 'battery' ? 0 : device.kind === 'shed' ? (isBinaryCharger(device) ? 2 : 1) : 3
    for (const device of [...carried].sort((a, b) => rank(a) - rank(b))) {
        const id = device.key.includes(':') ? device.key.slice(device.key.indexOf(':') + 1) : 'battery'
        if (order.some((entry) => entry.kind === device.kind && entry.id === id)) continue
        order.push({ kind: device.kind, id })
        if (device.kind !== 'shed' || loads.some((load) => load.device_id === id)) continue
        const charger = chargers.find((c) => c.id === id)
        loads.push(
            charger
                ? {
                      device_type: 'ev_charger',
                      device_id: id,
                      phases: charger.phases && charger.phases.length > 0 ? charger.phases : [1, 2, 3],
                  }
                : { device_type: 'water_heater', device_id: id, phases: [] },
        )
    }
    return { order, loads }
}

/** Display names of the give-way order, first to give way first (stale entries are left out). */
export function giveWayNames(order: GiveWayEntry[], config: Record<string, unknown> | undefined): string[] {
    const chargers = (config?.ev_chargers as { id?: string; name?: string }[] | undefined) ?? []
    const heaters = (config?.water_heaters as { id?: string; name?: string }[] | undefined) ?? []
    const known = new Set(configuredCarryDevices(config).map((d) => d.key))
    return order.flatMap((entry) => {
        if (entry.kind === 'battery') return known.has('battery') ? ['Battery'] : []
        if (!known.has(`${entry.kind}:${entry.id}`)) return []
        const device = [...chargers, ...heaters].find((d) => d.id === entry.id)
        return [device?.name || entry.id]
    })
}

/** Devices carried by no point (the checklist warns about these). */
export function uncarriedDevices(points: ProtectionPoint[], devices: CarryDevice[]): CarryDevice[] {
    if (points.length === 0) return []
    return devices.filter((device) => !points.some((point) => carriesDevice(point, device.key)))
}

/** A fresh point: house points do not carry the battery by default. */
export function newPoint(points: ProtectionPoint[], devices: CarryDevice[]): ProtectionPoint {
    const name = `Point ${points.length + 1}`
    const position: PointPosition = !points.some((p) => p.position === 'grid')
        ? 'grid'
        : !points.some((p) => p.position === 'house')
          ? 'house'
          : 'unspecified'
    return {
        id: uniqueId(
            name,
            points.map((p) => p.id),
        ),
        name,
        position,
        rating_a: position === 'grid' ? null : 16,
        phase_sensors: { l1: '', l2: '', l3: '' },
        phase_sign: 'import_positive',
        fuse_preset: 'typ_c',
        not_carried: position === 'house' && devices.some((d) => d.key === 'battery') ? ['battery'] : [],
    }
}

/**
 * Index of the grid fuse among the points: the point positioned `grid`, else the migrated
 * `main` point (position unspecified, it keeps its own rating), else -1.
 */
export function gridPointIndex(points: ProtectionPoint[]): number {
    const grid = points.findIndex((p) => p.position === 'grid')
    return grid >= 0 ? grid : points.findIndex((p) => p.id === MIGRATED_POINT_ID)
}

/** A fresh grid fuse: id `main`, position grid (its rating comes from system.grid.main_fuse_a). */
export function newGridPoint(points: ProtectionPoint[]): ProtectionPoint {
    return {
        id: uniqueId(
            MIGRATED_POINT_ID,
            points.map((p) => p.id),
        ),
        name: 'Grid',
        position: 'grid',
        rating_a: null,
        phase_sensors: { l1: '', l2: '', l3: '' },
        phase_sign: 'import_positive',
        fuse_preset: 'typ_c',
        not_carried: [],
    }
}

/** A fresh additional fuse: the house point first (without the battery), then unspecified ones. */
export function newExtraPoint(points: ProtectionPoint[], devices: CarryDevice[]): ProtectionPoint {
    const position: PointPosition = points.some((p) => p.position === 'house') ? 'unspecified' : 'house'
    const name = position === 'house' ? 'House fuse' : `Fuse ${points.length + 1}`
    return {
        id: uniqueId(
            name,
            points.map((p) => p.id),
        ),
        name,
        position,
        rating_a: 16,
        phase_sensors: { l1: '', l2: '', l3: '' },
        phase_sign: 'import_positive',
        fuse_preset: 'typ_c',
        not_carried: position === 'house' && devices.some((d) => d.key === 'battery') ? ['battery'] : [],
    }
}

/** The not_carried list after ticking or unticking `device` on `point` (explicit over the given devices). */
export function toggledNotCarried(
    point: ProtectionPoint,
    devices: CarryDevice[],
    device: CarryDevice,
    carried: boolean,
): string[] {
    const explicit = devices.filter((d) => !carriesDevice(point, d.key)).map((d) => d.key)
    return carried ? explicit.filter((k) => k !== device.key) : [...new Set([...explicit, device.key])]
}

/** Phases of a point that have no sensor selected. */
export function missingSensors(point: ProtectionPoint): PhaseKey[] {
    return PHASE_KEYS.filter((phase) => !point.phase_sensors?.[phase]?.trim())
}

function validRating(value: unknown): boolean {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 125
}

/**
 * Problems of one point card, keyed by what is wrong. Mirrors the backend
 * validation (executor/config.py validate_protection_points) so the user sees
 * it before saving.
 */
export function pointProblems(
    point: ProtectionPoint,
    all: ProtectionPoint[],
    mainFuseA: number | null,
): { name?: string; rating?: string; position?: string; curve?: string; safety?: string } {
    const problems: { name?: string; rating?: string; position?: string; curve?: string; safety?: string } = {}
    if (!ID_PATTERN.test(point.id)) problems.name = 'Use a name with letters or digits; it is turned into the point id.'
    else if (all.filter((p) => p.id === point.id).length > 1)
        problems.name = 'Another point has the same name (and id); give every point its own name.'
    if (point.position === 'grid') {
        if (mainFuseA === null || !validRating(mainFuseA))
            problems.rating = 'Set the grid connection fuse (1–125 A) in the System settings first.'
    } else if (!validRating(point.rating_a)) {
        problems.rating = 'Rating must be a whole number of amperes between 1 and 125.'
    }
    if (
        (point.position === 'grid' || point.position === 'house') &&
        all.filter((p) => p.position === point.position).length > 1
    )
        problems.position = `Only one ${point.position} point is allowed; set the others to unspecified.`
    if (point.fuse_preset === 'custom') {
        const curve = fuseCurveError(JSON.stringify(point.fuse_custom_points ?? undefined))
        if (curve) problems.curve = curve
    }
    const safety = point.fuse_safety_percent
    if (safety !== undefined && safety !== null && !(safety >= 50 && safety <= 100))
        problems.safety = 'Intervention level must be between 50 and 100%.'
    return problems
}

/** The first problem of any point, with the point's name, or undefined. */
export function pointsError(points: ProtectionPoint[], mainFuseA: number | null): string | undefined {
    if (points.length > MAX_PROTECTION_POINTS) return `At most ${MAX_PROTECTION_POINTS} protection points.`
    for (const point of points) {
        const first = Object.values(pointProblems(point, points, mainFuseA))[0]
        if (first) return `${point.name || point.id}: ${first}`
    }
    return undefined
}
