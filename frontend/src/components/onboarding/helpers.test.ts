import { describe, expect, it } from 'vitest'
import type { InverterProfile } from '../../pages/settings/types'
import { applicableSteps, steps } from './steps'
import {
    activeControlUnit,
    configDiff,
    fuseStepProblems,
    hasFiniteNumber,
    prefillHighConfidence,
    setPath,
    settingLabel,
    type WizardConfig,
} from './helpers'

const profile: InverterProfile = {
    name: 'test-profile',
    description: 'Test inverter',
    supported_brands: [],
    version: '1',
    schema_version: 2,
    entities: {},
    modes: {},
    behavior: { control_unit: 'W' },
}

const config = (overrides: Record<string, unknown> = {}) =>
    ({
        system: {
            has_solar: false,
            has_battery: false,
            has_water_heater: false,
            has_ev_charger: false,
            grid_meter_type: 'net',
            grid: { max_power_kw: 5 },
            ...((overrides.system as Record<string, unknown> | undefined) ?? {}),
        },
        battery: {},
        input_sensors: {},
        ...overrides,
    }) as WizardConfig

describe('onboarding step rules', () => {
    it('only includes hardware steps selected in the system definition', () => {
        const baseline = applicableSteps(config()).map((step) => step.id)
        const withFeatures = applicableSteps(
            config({
                system: { has_solar: true, has_battery: true, has_water_heater: true, has_ev_charger: true },
            }),
        ).map((step) => step.id)

        expect(baseline).not.toContain('solar')
        expect(baseline).not.toContain('battery')
        expect(baseline).not.toContain('water')
        expect(baseline).not.toContain('ev')
        expect(withFeatures).toEqual(expect.arrayContaining(['solar', 'battery', 'water', 'ev']))
    })

    it('places the always-applicable Fuse protection step between EV and review', () => {
        const ids = applicableSteps(
            config({ system: { has_solar: true, has_battery: true, has_water_heater: true, has_ev_charger: true } }),
        ).map((step) => step.id)
        expect(ids.slice(-3)).toEqual(['ev', 'fuse', 'review'])
        expect(ids).toHaveLength(11)
        expect(applicableSteps(config()).map((step) => step.id)).toContain('fuse')
    })

    it('completes the fuse step per its problems and saves the load balancing keys', () => {
        const fuse = steps.find((step) => step.id === 'fuse')!
        const sensors = { l1: 'sensor.a', l2: 'sensor.b', l3: 'sensor.c' }
        const grid = { id: 'main', name: 'Grid', position: 'grid', rating_a: null, phase_sensors: sensors }
        const base = config({ system: { grid: { main_fuse_a: 25 } } })

        expect(fuse.isComplete(setPath(base, 'load_balancing.enabled', false), [])).toBe(true)
        const on = setPath(base, 'load_balancing.enabled', true)
        expect(fuseStepProblems(on)).toEqual(['Grid fuse: select the L1, L2 and L3 sensors.'])
        expect(fuse.isComplete(on, [])).toBe(false)

        const complete = setPath(on, 'load_balancing.protection_points', [grid])
        expect(fuse.isComplete(complete, [])).toBe(true)
        expect(fuse.buildPatch(complete, [])).toEqual({
            load_balancing: {
                enabled: true,
                protection_points: [grid],
                // the battery (no has_battery flag set) is carried and appended to the empty order
                give_way_order: [{ kind: 'battery', id: 'battery' }],
                loads: [],
            },
        })
        // with load balancing off the order and loads are not part of the patch
        expect(fuse.buildPatch(setPath(complete, 'load_balancing.enabled', false), [])).toEqual({
            load_balancing: { enabled: false, protection_points: [grid] },
        })

        const noRating = setPath(complete, 'system.grid.main_fuse_a', '')
        expect(fuseStepProblems(noRating)[0]).toMatch(/^Grid: Set the grid connection fuse/)
        const house = {
            id: 'house',
            name: 'House fuse',
            position: 'house',
            rating_a: 0,
            phase_sensors: { l1: 'sensor.h', l2: '', l3: '' },
        }
        expect(fuseStepProblems(setPath(complete, 'load_balancing.protection_points', [grid, house]))).toEqual([
            'House fuse: Rating must be a whole number of amperes between 1 and 125.',
            'House fuse: select the L2, L3 sensor.',
        ])
    })

    it('labels fuse settings in the review', () => {
        expect(settingLabel('load_balancing.enabled')).toBe('Fuse protection (load balancing)')
        expect(settingLabel('load_balancing.give_way_order.1.id')).toBe('Give-way order 2 · Device')
        expect(settingLabel('load_balancing.protection_points.1.phase_sensors.l2')).toBe('Fuse 2 · Phase sensors · L2')
    })

    it('requires charge and discharge power before completing battery setup', () => {
        const batteryStep = steps.find((step) => step.id === 'battery')!
        const values = config({
            system: { has_battery: true, inverter_profile: profile.name },
            battery: { capacity_kwh: 8, min_soc_percent: 10, max_soc_percent: 90 },
        })

        expect(batteryStep.isComplete(values, [profile])).toBe(false)
        const complete = setPath(setPath(values, 'battery.max_charge_w', 4000), 'battery.max_discharge_w', 4000)
        expect(batteryStep.isComplete(complete, [profile])).toBe(true)
    })

    it('requires current and voltage, not watts, for an amp-controlled profile', () => {
        const batteryStep = steps.find((step) => step.id === 'battery')!
        const ampProfile: InverterProfile = { ...profile, name: 'amp-profile', behavior: { control_unit: 'A' } }
        const values = config({
            system: { has_battery: true, inverter_profile: ampProfile.name },
            battery: { capacity_kwh: 8, min_soc_percent: 10, max_soc_percent: 90, nominal_voltage_v: 48 },
        })

        expect(batteryStep.isComplete(values, [ampProfile])).toBe(false)
        const complete = setPath(setPath(values, 'battery.max_charge_a', 100), 'battery.max_discharge_a', 100)
        expect(batteryStep.isComplete(complete, [ampProfile])).toBe(true)
        expect(batteryStep.isComplete(setPath(complete, 'battery.nominal_voltage_v', ''), [ampProfile])).toBe(false)
        expect(batteryStep.buildPatch(setPath(complete, 'battery.max_charge_w', 0), [ampProfile])).toEqual({
            battery: {
                capacity_kwh: 8,
                min_soc_percent: 10,
                max_soc_percent: 90,
                max_charge_a: 100,
                max_discharge_a: 100,
                nominal_voltage_v: 48,
            },
        })
    })

    it('resolves the active control unit from profile, then config, then amps', () => {
        const ampProfile: InverterProfile = { ...profile, name: 'amp-profile', behavior: { control_unit: 'A' } }
        const unitless: InverterProfile = { ...profile, name: 'unitless', behavior: { control_unit: null } }
        const withUnit = (name: string, unit?: string) =>
            config({
                system: { inverter_profile: name },
                ...(unit ? { executor: { inverter: { control_unit: unit } } } : {}),
            })

        expect(activeControlUnit(withUnit(ampProfile.name, 'W'), [ampProfile, profile])).toBe('A')
        expect(activeControlUnit(withUnit(profile.name, 'A'), [ampProfile, profile])).toBe('W')
        expect(activeControlUnit(withUnit(unitless.name, 'W'), [unitless])).toBe('W')
        expect(activeControlUnit(withUnit(unitless.name), [unitless])).toBe('A')
        expect(activeControlUnit(withUnit('missing'), [])).toBe('A')
    })

    it('accepts a zero minimum state of charge but blocks missing and out-of-range values', () => {
        const batteryStep = steps.find((step) => step.id === 'battery')!
        const values = config({
            system: { has_battery: true, inverter_profile: profile.name },
            battery: {
                capacity_kwh: 8,
                min_soc_percent: 0,
                max_soc_percent: 90,
                max_charge_w: 4000,
                max_discharge_w: 4000,
            },
        })

        expect(batteryStep.isComplete(values, [profile])).toBe(true)
        expect(batteryStep.isComplete(setPath(values, 'battery.min_soc_percent', ''), [profile])).toBe(false)
        expect(batteryStep.isComplete(setPath(values, 'battery.min_soc_percent', 101), [profile])).toBe(false)
    })

    it('preserves every configured water heater and EV entry when building their save patches', () => {
        const waterHeaters = [
            { id: 'main', name: 'Main tank', power_kw: 3, advanced_limit_c: 70 },
            { id: 'annex', name: 'Annex tank', power_kw: 2, advanced_limit_c: 65 },
        ]
        const evChargers = [
            { id: 'garage', name: 'Garage charger', type: 'current', phases: [1, 2, 3], advanced_control: 'eco' },
            { id: 'driveway', name: 'Driveway charger', type: 'binary', rated_power_kw: 7.2 },
        ]
        const current = config({ water_heaters: waterHeaters, ev_chargers: evChargers })

        expect(steps.find((step) => step.id === 'water')!.buildPatch(current, [])).toEqual({
            water_heaters: waterHeaters,
        })
        expect(steps.find((step) => step.id === 'ev')!.buildPatch(current, [])).toEqual({ ev_chargers: evChargers })
    })

    it('treats zero coordinates as present and rejects empty coordinates', () => {
        const pricing = steps.find((step) => step.id === 'pricing')!
        const values = config({
            system: { location: { latitude: 0, longitude: 0 } },
            nordpool: { price_area: 'SE3', currency: 'SEK' },
            timezone: 'Europe/Stockholm',
        })

        expect(pricing.isComplete(values, [])).toBe(true)
        expect(pricing.isComplete(setPath(values, 'system.location.latitude', ''), [])).toBe(false)
        expect(hasFiniteNumber(0)).toBe(true)
        expect(hasFiniteNumber('')).toBe(false)
    })

    it('includes removed configuration paths in the review diff with friendly labels', () => {
        const changes = configDiff(
            { water_heaters: [{ name: 'Main tank', power_kw: 3 }], input_sensors: { load_power: 'sensor.old' } },
            { water_heaters: [{ name: 'Main tank' }], input_sensors: { load_power: 'sensor.new' } },
        )

        expect(changes).toContainEqual({ path: 'water_heaters.0.power_kw', before: 3, after: undefined })
        expect(changes).toContainEqual({
            path: 'input_sensors.load_power',
            before: 'sensor.old',
            after: 'sensor.new',
        })
        expect(settingLabel('water_heaters.0.power_kw')).toBe('Water heater 1 · Rated power')
        expect(settingLabel('input_sensors.load_power')).toBe('House load power sensor')
    })

    it('prefills only high-confidence values into empty fields and preserves configured values', () => {
        const initial = config({ input_sensors: { load_power: 'sensor.existing' } })
        const result = prefillHighConfidence(
            initial,
            {
                input_sensors: {
                    load_power: 'sensor.overwrite',
                    grid_power: 'sensor.grid',
                    battery_soc: 'sensor.soc',
                },
            },
            {
                'input_sensors.load_power': [{ confidence: 'high' }],
                'input_sensors.grid_power': [{ confidence: 'medium' }],
                'input_sensors.battery_soc': [{ confidence: 'high' }],
            },
        )

        const sensors = result.input_sensors as Record<string, unknown>
        expect(sensors.load_power).toBe('sensor.existing')
        expect(sensors.grid_power).toBeUndefined()
        expect(sensors.battery_soc).toBe('sensor.soc')
    })
})
