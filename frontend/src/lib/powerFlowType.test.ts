import { describe, expect, it } from 'vitest'
import { MODULE_TYPE, secondaryValueSize, splitValueUnit, statusLineSize } from './powerFlowType'

describe('splitValueUnit', () => {
    it('splits energy values and leaves other texts whole', () => {
        expect(splitValueUnit('24.1 kWh')).toEqual({ value: '24.1', unit: 'kWh' })
        expect(splitValueUnit('69%')).toEqual({ value: '69%', unit: '' })
        expect(splitValueUnit('2 connected')).toEqual({ value: '2 connected', unit: '' })
    })
})

describe('secondaryValueSize', () => {
    it('matches the left value for SoC and energy at the dashboard width', () => {
        expect(secondaryValueSize('wide', 195, '0.0', '69%')).toBe(MODULE_TYPE.wide.kwSize)
        expect(secondaryValueSize('wide', 195, '1.7', '47.4 kWh')).toBe(MODULE_TYPE.wide.kwSize)
        expect(secondaryValueSize('wide', 195, '0.0', '44%', true)).toBe(MODULE_TYPE.wide.kwSize)
    })

    it('shrinks a long text only as far as needed, never below the floor', () => {
        const size = secondaryValueSize('wide', 170, '11.0', '44% → 80%', true)
        expect(size).toBeLessThan(MODULE_TYPE.wide.kwSize)
        expect(size).toBeGreaterThanOrEqual(MODULE_TYPE.wide.secondaryMin)
        expect(secondaryValueSize('compact', 54, '11.0', '44% → 80%', true)).toBe(MODULE_TYPE.compact.secondaryMin)
    })
})

describe('statusLineSize', () => {
    it('matches the title size and shrinks only in narrow modules', () => {
        expect(statusLineSize('wide', 184)).toBe(MODULE_TYPE.wide.titleSize)
        expect(statusLineSize('wide', 400)).toBe(MODULE_TYPE.wide.titleSize)
        expect(statusLineSize('compact', 54)).toBe(MODULE_TYPE.compact.statusMin)
    })
})
