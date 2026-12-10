import { describe, expect, it } from 'vitest'
import { allocatePairs, partitionFlow } from './PowerFlowCard'
import { FLOW_ACTIVE_KW, computeConduitGraph, computePowerFlowLayout } from '../lib/powerFlowGeometry'
import type { PowerFlowData } from './PowerFlowRegistry'

const data = (over: Partial<PowerFlowData>): PowerFlowData => ({
    solar: { kw: 0 },
    battery: { kw: 0, soc: 50 },
    grid: { kw: 0 },
    house: { kw: 0 },
    water: { kw: 0 },
    ev: { kw: 0 },
    ...over,
})
const ALL = new Set(['solar', 'battery', 'grid', 'house', 'water', 'ev'])

describe('allocatePairs', () => {
    it('keeps the grid import shown as 0.1 kW (really 0.07) next to battery 2.6 kW feeding a 2.7 kW house', () => {
        const { sources, loads } = partitionFlow(
            data({ battery: { kw: 2.63, soc: 60 }, grid: { kw: 0.07 }, house: { kw: 2.7 } }),
            ALL,
        )
        const pairs = allocatePairs(sources, loads)
        expect(pairs.map((p) => `${p.src.id}->${p.load.id}`).sort()).toEqual(['battery->house', 'grid->house'])

        const layout = computePowerFlowLayout(540, ['solar', 'battery', 'grid'], ['house', 'water', 'ev'])
        const graph = computeConduitGraph(pairs, ['solar', 'battery', 'grid'], ['house', 'water', 'ev'], layout)
        expect(graph.activeNodeIds.has('grid')).toBe(true)
        expect(graph.conduitsByTone.grid).toBeTruthy()
        expect(graph.flowRoutes.some((r) => r.srcId === 'grid')).toBe(true)
    })

    it('draws every node that is shown as active, even with tiny shares', () => {
        const d = data({
            solar: { kw: 0.06 },
            battery: { kw: 4, soc: 50 },
            grid: { kw: 0.06 },
            house: { kw: 1.5 },
            water: { kw: 1.5 },
            ev: { kw: 1.1 },
        })
        const { sources, loads } = partitionFlow(d, ALL)
        const pairs = allocatePairs(sources, loads)
        for (const e of [...sources, ...loads]) {
            expect(
                pairs.some((p) => p.src === e || p.load === e),
                e.id,
            ).toBe(true)
        }
        const layout = computePowerFlowLayout(540, ['solar', 'battery', 'grid'], ['house', 'water', 'ev'])
        const graph = computeConduitGraph(pairs, ['solar', 'battery', 'grid'], ['house', 'water', 'ev'], layout)
        for (const e of [...sources, ...loads]) expect(graph.activeNodeIds.has(e.id), e.id).toBe(true)
    })

    it('shares one activity threshold with the node display', () => {
        expect(FLOW_ACTIVE_KW).toBe(0.05)
        const { sources } = partitionFlow(data({ grid: { kw: 0.05 }, house: { kw: 1 } }), ALL)
        expect(sources).toHaveLength(0)
    })
})
