import { describe, expect, it } from 'vitest'
import { Zap, Plug, Unplug } from 'lucide-react'
import type { ConfigResponse } from './api'
import type { PowerFlowData } from '../components/PowerFlowRegistry'
import {
    LED_CELLS,
    computeConduitGraph,
    computeLedBar,
    computePowerFlowLayout,
    deriveModuleDisplay,
} from './powerFlowGeometry'

const baseData: PowerFlowData = {
    solar: { kw: 0 },
    battery: { kw: 0, soc: 50 },
    grid: { kw: 0 },
    house: { kw: 0 },
    water: { kw: 0 },
    ev: { kw: 0 },
}

describe('computePowerFlowLayout', () => {
    it('selects wide, bento, and compact modes by width with fallback at 0', () => {
        const wide = computePowerFlowLayout(920, ['solar', 'battery', 'grid'], ['house', 'water', 'ev'])
        expect(wide.mode).toBe('wide')
        expect(wide.width).toBe(920)

        const bento = computePowerFlowLayout(460, ['solar', 'battery', 'grid'], ['house', 'water', 'ev'])
        expect(bento.mode).toBe('bento')
        expect(bento.height).toBeLessThan(wide.height)

        const compact = computePowerFlowLayout(340, ['solar', 'battery', 'grid'], ['house', 'water', 'ev'])
        expect(compact.mode).toBe('compact')

        const fallback = computePowerFlowLayout(0, ['solar', 'battery', 'grid'], ['house', 'water', 'ev'])
        expect(fallback.mode).toBe('bento')
        expect(fallback.width).toBe(460)
    })

    it('handles asymmetric 2-top / 3-bottom node counts without overlap or out-of-bounds', () => {
        const layout = computePowerFlowLayout(460, ['solar', 'grid'], ['house', 'water', 'ev'])
        expect(layout.topBoxes).toHaveLength(2)
        expect(layout.botBoxes).toHaveLength(3)

        const [solar, grid] = layout.topBoxes
        expect(solar.x).toBeGreaterThanOrEqual(layout.padX)
        expect(grid.x + grid.width).toBeLessThanOrEqual(layout.width - layout.padX + 0.5)
        expect(solar.x + solar.width).toBeLessThan(grid.x)
    })
})

describe('computeConduitGraph', () => {
    const layout = computePowerFlowLayout(920, ['solar', 'battery', 'grid'], ['house', 'water', 'ev'])

    it('routes Battery -> House as a left-flowing emerald run with a rounded FlowRoute', () => {
        const graph = computeConduitGraph(
            [{ src: { id: 'battery', kw: 2.9 }, load: { id: 'house', kw: 2.9 }, kw: 2.9 }],
            ['solar', 'battery', 'grid'],
            ['house', 'water', 'ev'],
            layout,
        )

        expect(graph.dominantSourceId).toBe('battery')
        expect(graph.busRuns).toHaveLength(1)
        expect(graph.busRuns[0].dir).toBe('left')
        expect(graph.busRuns[0].tone).toBe('battery')
        expect(graph.conduitsByTone.battery).toBeTruthy()
        expect(graph.conduitsByTone.solar).toBeUndefined()
        expect(graph.conduitsByTone.grid).toBeUndefined()
        expect(graph.flowRoutes).toHaveLength(1)
        expect(graph.flowRoutes[0]).toMatchObject({
            srcId: 'battery',
            loadId: 'house',
            tone: 'battery',
            isVertical: false,
        })
        expect(graph.flowRoutes[0].pathD).not.toContain('Q ')
        // 45 degree chamfers: every diagonal segment moves equally in x and y
        const pts = [...graph.flowRoutes[0].pathD.matchAll(/[ML] ([\d.]+) ([\d.]+)/g)].map((m) => [+m[1], +m[2]])
        const diagonals = pts.slice(1).filter(([x, y], i) => x !== pts[i][0] && y !== pts[i][1])
        expect(diagonals.length).toBeGreaterThan(0)
        diagonals.forEach(([x, y]) => {
            const [px, py] = pts[pts.indexOf(pts.find((q, j) => j > 0 && q[0] === x && q[1] === y)!) - 1]
            expect(Math.abs(x - px)).toBeCloseTo(Math.abs(y - py))
        })
        expect(graph.flowRoutes[0].pathD).toContain(`M ${layout.byId['battery'].cx} ${layout.row1Bottom}`)
        expect(graph.flowRoutes[0].pathD).toContain(`L ${layout.byId['house'].cx} ${layout.row2Top}`)
        expect(Array.from(graph.activeNodeIds)).toEqual(['battery', 'house'])
    })

    it('routes Solar -> Battery charging + Grid export rightwards with top-to-top rounded FlowRoutes', () => {
        const graph = computeConduitGraph(
            [
                { src: { id: 'solar', kw: 4.5 }, load: { id: 'battery', kw: 2.2 }, kw: 2.2 },
                { src: { id: 'solar', kw: 4.5 }, load: { id: 'grid', kw: 1.8 }, kw: 1.8 },
            ],
            ['solar', 'battery', 'grid'],
            ['house', 'water', 'ev'],
            layout,
        )

        expect(graph.dominantSourceId).toBe('solar')
        expect(graph.busRuns).toHaveLength(1)
        expect(graph.busRuns[0].dir).toBe('right')
        expect(graph.busRuns[0].tone).toBe('solar')
        expect(graph.conduitsByTone.solar).toBeTruthy()
        expect(graph.flowRoutes).toHaveLength(2)
        expect(graph.flowRoutes.every((r) => !r.isVertical && r.tone === 'solar')).toBe(true)
        expect(graph.flowRoutes[0].pathD).toContain(`L ${layout.byId['battery'].cx} ${layout.row1Bottom}`)
        expect(graph.flowRoutes[1].pathD).toContain(`L ${layout.byId['grid'].cx} ${layout.row1Bottom}`)
        // Verify segments inside the path string are unique (no duplicated subpaths)
        const subpaths = graph.conduitsByTone.solar!.split(/(?=M )/)
        expect(new Set(subpaths).size).toBe(subpaths.length)
    })

    it('emits a direct vertical FlowRoute when a top source feeds a bottom load in the same column', () => {
        const graph = computeConduitGraph(
            [{ src: { id: 'solar', kw: 2.0 }, load: { id: 'house', kw: 2.0 }, kw: 2.0 }],
            ['solar', 'battery', 'grid'],
            ['house', 'water', 'ev'],
            layout,
        )

        expect(graph.busRuns).toHaveLength(0)
        expect(graph.flowRoutes).toHaveLength(1)
        expect(graph.flowRoutes[0]).toMatchObject({
            srcId: 'solar',
            loadId: 'house',
            tone: 'solar',
            isVertical: true,
            pathD: `M ${layout.byId['solar'].cx} ${layout.row1Bottom} L ${layout.byId['solar'].cx} ${layout.row2Top}`,
        })
        const sx = layout.byId['solar'].cx
        expect(graph.conduitsByTone.solar).toContain(`M ${sx} ${layout.row1Bottom} L ${sx} ${layout.busY}`)
        expect(graph.conduitsByTone.solar).toContain(`M ${sx} ${layout.busY} L ${sx} ${layout.row2Top}`)
    })

    it('cancels equal opposing horizontal flows via Kirchhoff net flow and preserves direct vertical FlowRoutes', () => {
        const graph = computeConduitGraph(
            [
                { src: { id: 'solar', kw: 2.0 }, load: { id: 'ev', kw: 2.0 }, kw: 2.0 },
                { src: { id: 'grid', kw: 2.0 }, load: { id: 'house', kw: 2.0 }, kw: 2.0 },
            ],
            ['solar', 'battery', 'grid'],
            ['house', 'water', 'ev'],
            layout,
        )

        expect(graph.busRuns).toHaveLength(0)
        expect(graph.flowRoutes).toHaveLength(2)
        expect(graph.flowRoutes.every((r) => r.isVertical)).toBe(true)
        expect(graph.conduitsByTone.solar).toBeTruthy()
        expect(graph.conduitsByTone.grid).toBeTruthy()
    })

    it('returns an empty idle graph when there are no active pairs', () => {
        const graph = computeConduitGraph([], ['solar', 'battery', 'grid'], ['house', 'water', 'ev'], layout)
        expect(graph.busRuns).toHaveLength(0)
        expect(graph.conduitsByTone).toEqual({})
        expect(graph.flowRoutes).toHaveLength(0)
        expect(graph.activeNodeIds.size).toBe(0)
        expect(graph.dominantSourceId).toBeNull()
    })
})

describe('computeLedBar', () => {
    it('maps battery SoC to 16 cells with fractional fill and threshold marker', () => {
        const active52 = computeLedBar('battery', { ...baseData, battery: { kw: 2.9, soc: 52 } })
        expect(active52.litCells).toBe(8)
        expect(active52.fractionalFill).toBeCloseTo(0.32, 2)
        expect(active52.showMarker).toBe(true)
        expect(active52.dimmed).toBe(false)

        const idle52 = computeLedBar('battery', { ...baseData, battery: { kw: 0, soc: 52 } })
        expect(idle52.litCells).toBe(8)
        expect(idle52.dimmed).toBe(false)

        const empty = computeLedBar('battery', { ...baseData, battery: { kw: 0, soc: 0 } })
        expect(empty.litCells).toBe(0)
        expect(empty.fractionalFill).toBe(0)
        expect(empty.showMarker).toBe(false)

        const full = computeLedBar('battery', { ...baseData, battery: { kw: -1.5, soc: 100 } })
        expect(full.litCells).toBe(LED_CELLS)
        expect(full.fractionalFill).toBe(0)
        expect(full.showMarker).toBe(false)
    })

    it('scales power nodes against systemConfig ratings and uses safe fallbacks', () => {
        const cfg = {
            system: {
                solar_arrays: [
                    { name: 'East', kwp: 4 },
                    { name: 'West', kwp: 6 },
                ],
                grid: { main_fuse_a: 25, nominal_voltage_v: 230 },
            },
            water_heaters: [{ id: 'w1', name: 'Tank', enabled: true, power_kw: 3 }],
            ev_chargers: [
                {
                    id: 'ev1',
                    name: 'Charger',
                    enabled: true,
                    type: 'current',
                    max_current_a: 16,
                    phases: [1, 2, 3],
                },
            ],
        } as unknown as ConfigResponse

        const solarHalf = computeLedBar('solar', { ...baseData, solar: { kw: 5.0 } }, cfg)
        expect(solarHalf.litCells).toBe(8)
        expect(solarHalf.dimmed).toBe(false)

        const solarFloor = computeLedBar('solar', { ...baseData, solar: { kw: 0.1 } }, cfg)
        expect(solarFloor.litCells).toBe(1)

        const idleWater = computeLedBar('water', { ...baseData, water: { kw: 0.04 } }, cfg)
        expect(idleWater.litCells).toBe(0)
        expect(idleWater.dimmed).toBe(true)

        const fallbackEv = computeLedBar('ev', { ...baseData, ev: { kw: 5.5 } }, null)
        expect(fallbackEv.litCells).toBe(8)
    })
})

describe('deriveModuleDisplay', () => {
    it('formats active and idle states truthfully for all 6 modules', () => {
        const activeData: PowerFlowData = {
            solar: { kw: 0.1, todayKwh: 0.1 },
            battery: { kw: 2.9, soc: 52 },
            grid: { kw: 0.0, importKwh: 42.1 },
            house: { kw: 2.9, todayKwh: 22.9 },
            water: { kw: 2.1, todayKwh: 3.4 },
            ev: { kw: 7.2 },
        }

        const solar = deriveModuleDisplay('solar', activeData, null, 'wide')
        expect(solar).toMatchObject({
            titleLeft: 'SOLAR',
            titleRight: 'PV_01',
            kwText: '0.1',
            secondaryValue: '0.1 kWh',
            statusLeft: 'ACTIVE',
            statusRight: 'PV_GEN',
            isActive: true,
        })

        const battDischg = deriveModuleDisplay('battery', activeData, null, 'wide')
        expect(battDischg).toMatchObject({
            titleLeft: 'DISCHG',
            titleRight: 'BATTERY',
            secondaryValue: '52%',
            statusLeft: 'DISCHARGING',
            statusRight: '2.9 kW',
        })

        const battCharge = deriveModuleDisplay(
            'battery',
            { ...activeData, battery: { kw: -3.2, soc: 64 } },
            null,
            'compact',
        )
        expect(battCharge).toMatchObject({
            titleLeft: 'CHARGE',
            titleRight: 'BATT',
            statusLeft: 'CHARGE',
            statusRight: '3.2 kW',
        })

        const gridStandby = deriveModuleDisplay('grid', activeData, null, 'bento')
        expect(gridStandby.isGridStandby).toBe(true)
        expect(gridStandby.secondaryValue).toBe('42.1 kWh')

        const gridExport = deriveModuleDisplay(
            'grid',
            { ...activeData, grid: { kw: -1.8, exportKwh: 5.2 } },
            null,
            'bento',
        )
        expect(gridExport).toMatchObject({
            titleLeft: 'EXPORT',
            titleRight: 'GRID',
            secondaryValue: '5.2 kWh',
            statusLeft: 'EXPORTING',
            isGridStandby: false,
        })

        const house = deriveModuleDisplay('house', activeData, null, 'bento')
        expect(house).toMatchObject({ statusLeft: 'ACTIVE', statusRight: 'BASE LOAD', isActive: true })

        const water = deriveModuleDisplay('water', activeData, null, 'compact')
        expect(water).toMatchObject({ statusLeft: 'HEAT', statusRight: '2.1 kW', isActive: true })

        const evPlugged = deriveModuleDisplay(
            'ev',
            { ...activeData, ev: { kw: 0 } },
            { state: 'plugged', icon: Plug, text: '69%', muted: false },
            'bento',
        )
        expect(evPlugged).toMatchObject({
            statusLeft: 'STANDBY',
            statusRight: 'CONNECTED',
            isActive: false,
            dimmed: false,
        })

        const evCharging = deriveModuleDisplay(
            'ev',
            activeData,
            { state: 'charging', icon: Zap, text: '49% → 80%', muted: false },
            'bento',
        )
        expect(evCharging).toMatchObject({
            statusLeft: 'CHARGING',
            statusRight: '7.2 kW',
            isActive: true,
            dimmed: false,
        })

        const evAway = deriveModuleDisplay(
            'ev',
            { ...activeData, ev: { kw: 0 } },
            { state: 'unplugged', icon: Unplug, text: 'away', muted: true },
            'compact',
        )
        expect(evAway).toMatchObject({
            statusLeft: 'IDLE',
            statusRight: 'AWAY',
            isActive: false,
            dimmed: true,
        })
    })
})

for (const width of [920, 460, 320]) {
    describe(`conduit junctions at ${width} px`, () => {
        const layout = computePowerFlowLayout(width, ['solar', 'battery', 'grid'], ['house', 'water', 'ev'])
        const top = ['solar', 'battery', 'grid']
        const bot = ['house', 'water', 'ev']
        type Pair = { src: string; load: string; kw: number }
        const graphOf = (pairs: Pair[]) =>
            computeConduitGraph(
                pairs.map((p) => ({ src: { id: p.src, kw: p.kw }, load: { id: p.load, kw: p.kw }, kw: p.kw })),
                top,
                bot,
                layout,
            )

        type Pt = [number, number]
        const subpaths = (g: ReturnType<typeof graphOf>): Pt[][] =>
            Object.values(g.conduitsByTone).flatMap((d) =>
                d!
                    .split(/(?=M )/)
                    .filter(Boolean)
                    .map((sub) => [...sub.matchAll(/[ML] (-?[\d.]+) (-?[\d.]+)/g)].map((m) => [+m[1], +m[2]] as Pt)),
            )
        const same = (a: Pt, b: Pt) => Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6

        /** Every subpath end that is not at a module edge must coincide with an end of another subpath. */
        const expectNoGaps = (g: ReturnType<typeof graphOf>) => {
            const paths = subpaths(g)
            const ends: { pt: Pt; owner: number }[] = []
            paths.forEach((pts, owner) => {
                ends.push({ pt: pts[0], owner }, { pt: pts[pts.length - 1], owner })
            })
            for (const e of ends) {
                if (e.pt[1] === layout.row1Bottom || e.pt[1] === layout.row2Top) continue
                const mates = ends.filter((o) => o.owner !== e.owner && same(o.pt, e.pt))
                expect(mates.length, `dangling end at ${e.pt.join(',')}`).toBeGreaterThan(0)
            }
        }

        const hasDiagonal = (g: ReturnType<typeof graphOf>) =>
            subpaths(g).some((pts) => pts.slice(1).some((p, i) => p[0] !== pts[i][0] && p[1] !== pts[i][1]))

        const scenarios: Record<string, Pair[]> = {
            'battery and grid both feed the house (left)': [
                { src: 'battery', load: 'house', kw: 1.5 },
                { src: 'grid', load: 'house', kw: 2.5 },
            ],
            'battery (centre) feeds the house (left) and exports to grid (right)': [
                { src: 'battery', load: 'house', kw: 1.5 },
                { src: 'battery', load: 'grid', kw: 2 },
            ],
            'solar (left) feeds battery (centre) and grid (right)': [
                { src: 'solar', load: 'battery', kw: 2.2 },
                { src: 'solar', load: 'grid', kw: 1.8 },
            ],
            'grid (right) feeds house (left) and ev (right)': [
                { src: 'grid', load: 'house', kw: 2 },
                { src: 'grid', load: 'ev', kw: 3 },
            ],
            'several sources feed several loads': [
                { src: 'solar', load: 'water', kw: 1 },
                { src: 'battery', load: 'house', kw: 2 },
                { src: 'grid', load: 'ev', kw: 3 },
                { src: 'grid', load: 'house', kw: 1 },
            ],
            'centre source feeds a centre load': [{ src: 'battery', load: 'water', kw: 2 }],
            'right source feeds a left load': [{ src: 'grid', load: 'house', kw: 2 }],
            'left source feeds a right load': [{ src: 'solar', load: 'ev', kw: 2 }],
        }

        for (const [name, pairs] of Object.entries(scenarios)) {
            it(`joins every conduit at the exact junction: ${name}`, () => {
                expectNoGaps(graphOf(pairs))
            })
        }

        it('draws a plain T, with no chamfer, where a stem feeds both directions', () => {
            const g = graphOf(scenarios['battery (centre) feeds the house (left) and exports to grid (right)'])
            const bx = layout.byId['battery'].cx
            const stem = subpaths(g).filter((pts) => pts.some(([x, y]) => x === bx && y === layout.row1Bottom))
            expect(stem).toHaveLength(1)
            expect(stem[0][stem[0].length - 1]).toEqual([bx, layout.busY])
            // the only corners left are the single-turn ones at the house and grid stems
            const diagonalsAtBattery = subpaths(g).filter((pts) =>
                pts.some(
                    ([x, y], i) =>
                        i > 0 &&
                        Math.abs(x - bx) <= layout.cornerR &&
                        x !== pts[i - 1][0] &&
                        y !== pts[i - 1][1] &&
                        Math.abs(pts[i - 1][0] - bx) <= layout.cornerR,
                ),
            )
            expect(diagonalsAtBattery).toHaveLength(0)
        })

        it('keeps the route markers square at a T-junction and chamfered at a single corner', () => {
            const t = graphOf(scenarios['battery (centre) feeds the house (left) and exports to grid (right)'])
            const bx = layout.byId['battery'].cx
            const toHouse = t.flowRoutes.find((r) => r.loadId === 'house')!
            expect(toHouse.pathD).toContain(`L ${bx} ${layout.busY} L `)

            const single = graphOf([{ src: 'battery', load: 'house', kw: 2 }])
            const route = single.flowRoutes[0].pathD
            expect(route).not.toContain(`L ${bx} ${layout.busY} L `)
        })

        it('reports active stems and chamfered corners so the idle rail can step aside', () => {
            const single = graphOf([{ src: 'battery', load: 'house', kw: 2 }])
            const bx = layout.byId['battery'].cx
            const hx = layout.byId['house'].cx
            expect(single.activeStems).toEqual(new Set([`top:${bx}`, `bot:${hx}`]))
            expect(single.cornerXs).toEqual(new Set([bx, hx]))
            expect(single.chamfer).toBeGreaterThan(0)
            const t = graphOf(scenarios['battery (centre) feeds the house (left) and exports to grid (right)'])
            expect(t.cornerXs.has(bx)).toBe(false)
        })

        it('chamfers a lone corner at 45 degrees', () => {
            expect(hasDiagonal(graphOf([{ src: 'battery', load: 'house', kw: 2 }]))).toBe(true)
            expect(hasDiagonal(graphOf([{ src: 'battery', load: 'water', kw: 2 }]))).toBe(false)
        })
    })
}
