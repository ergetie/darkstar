import { describe, expect, it } from 'vitest'
import { defaultFusePoints, fuseCurveError } from '../fuseCurve'
import { buildFormState, buildPatch } from '../utils'
import { loadBalancingFieldList } from '../types'

describe('fuse curve settings', () => {
    it('validates ranges, shape and ordering', () => {
        expect(fuseCurveError(JSON.stringify(defaultFusePoints))).toBeUndefined()
        expect(fuseCurveError(JSON.stringify([...defaultFusePoints].reverse()))).toBeUndefined()
        for (const value of [
            'bad',
            '[]',
            '[null,null]',
            '[{"overload_percent":100,"time_s":1},{"overload_percent":300,"time_s":2}]',
            '[{"overload_percent":130,"time_s":1},{"overload_percent":300,"time_s":2}]',
        ]) {
            expect(fuseCurveError(value)).toBeTruthy()
        }
    })
    it('keeps the points of a protection point list unchanged when nothing is edited', () => {
        const points = [
            {
                id: 'main',
                name: 'Main',
                position: 'grid',
                fuse_preset: 'custom',
                fuse_custom_points: defaultFusePoints,
            },
        ]
        const config = { load_balancing: { protection_points: points } }
        const form = buildFormState(config, loadBalancingFieldList)
        expect(JSON.parse(form['load_balancing.protection_points'])).toEqual(points)
        expect(buildPatch(config, form, loadBalancingFieldList)).toEqual({})
    })
    it('patches the whole protection point list when a curve point is edited', () => {
        const point = { id: 'main', name: 'Main', position: 'grid', fuse_preset: 'typ_c' }
        const config = { load_balancing: { protection_points: [point] } }
        const form = buildFormState(config, loadBalancingFieldList)
        const editedPoints = [{ ...defaultFusePoints[0], time_s: 600 }, defaultFusePoints[1]]
        const edited = { ...point, fuse_preset: 'custom', fuse_custom_points: editedPoints }
        form['load_balancing.protection_points'] = JSON.stringify([edited])
        const patch = buildPatch(config, form, loadBalancingFieldList) as { load_balancing: Record<string, unknown> }
        expect(patch.load_balancing.protection_points).toEqual([edited])
    })
    it('treats a missing list like an empty one', () => {
        const config = { load_balancing: {} }
        const form = buildFormState(config, loadBalancingFieldList)
        expect(form['load_balancing.protection_points']).toBe('[]')
        expect(buildPatch(config, form, loadBalancingFieldList)).toEqual({})
    })
})
