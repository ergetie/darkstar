import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import PowerFlowGrid, {
    GRID_LINE_OPACITY,
    GRID_MARK_OPACITY,
    GRID_MARK_SIZE,
    GRID_TARGET_CELL,
    gridLinePositions,
    gridMetrics,
    gridOffset,
    gridTileSvg,
} from './PowerFlowGrid'
import { computePowerFlowLayout } from '../lib/powerFlowGeometry'

const TOP = ['solar', 'battery', 'grid']
const BOT = ['house', 'water', 'ev']

describe('gridMetrics', () => {
    it('uses half the (whole pixel) column spacing as mark pitch and the divisor closest to the target cell', () => {
        for (const spacing of [104, 148, 298, 420]) {
            const m = gridMetrics(spacing)
            expect(m.pitch).toBe(spacing / 2)
            expect(Number.isInteger(m.centre)).toBe(true)
            expect(m.cell * m.divisor).toBeCloseTo(m.pitch)
            for (let d = 1; d <= 16; d++) {
                expect(Math.abs(m.cell - GRID_TARGET_CELL)).toBeLessThanOrEqual(
                    Math.abs(m.pitch / d - GRID_TARGET_CELL) + 1e-9,
                )
            }
        }
    })
})

describe('gridTileSvg', () => {
    it('is one whole-pixel pitch square with equally bright lines and a plus at the marked crossing', () => {
        const m = gridMetrics(298)
        const svg = gridTileSvg(m)
        expect(svg).toContain(`width="${m.pitch}" height="${m.pitch}"`)
        const opacities = [...svg.matchAll(/stroke-opacity="([\d.]+)"/g)].map((x) => Number(x[1]))
        expect(opacities).toEqual([GRID_LINE_OPACITY, GRID_MARK_OPACITY])
        expect(GRID_MARK_OPACITY).toBeGreaterThan(GRID_LINE_OPACITY)
        const h = GRID_MARK_SIZE / 2
        expect(svg).toContain(`M${m.centre - h} ${m.centre}H${m.centre + h}`)
        expect(gridLinePositions(m)).toContain(m.centre)
        gridLinePositions(m).forEach((p) => expect(Number.isInteger(p)).toBe(true))
    })
})

describe('grid vs the schematic layout', () => {
    for (const width of [1100, 920, 640, 560, 520, 460, 380, 360, 320, 240]) {
        it(`puts the bus, every column stem and a mark at each crossing on grid lines at ${width} px`, () => {
            const layout = computePowerFlowLayout(width, TOP, BOT)
            const spacing = layout.modW + layout.colGap
            expect(Number.isInteger(spacing) && spacing % 2 === 0).toBe(true)
            const m = gridMetrics(spacing)
            const centres = [...layout.topBoxes, ...layout.botBoxes].map((b) => b.cx)
            centres.forEach((cx) => expect(Number.isInteger(cx)).toBe(true))
            expect(Number.isInteger(layout.busY)).toBe(true)

            const anchorX = (Math.min(...centres) + Math.max(...centres)) / 2
            const lines = (anchor: number) => {
                const off = gridOffset(anchor, m)
                const set = new Set<number>()
                for (let n = -1; n < 40; n++) for (const p of gridLinePositions(m)) set.add(off + p + n * m.pitch)
                return set
            }
            const marks = (anchor: number) => {
                const off = gridOffset(anchor, m)
                return new Set(Array.from({ length: 41 }, (_, n) => off + m.centre + (n - 1) * m.pitch))
            }
            const vertical = lines(anchorX)
            const markCols = marks(anchorX)
            for (const cx of centres) {
                expect(vertical.has(cx), `stem x=${cx}`).toBe(true)
                expect(markCols.has(cx), `mark column x=${cx}`).toBe(true)
            }
            expect(lines(layout.busY).has(layout.busY)).toBe(true)
            expect(marks(layout.busY).has(layout.busY)).toBe(true)
        })
    }
})

describe('gridOffset', () => {
    it('stays within one pitch and puts the marked line on the anchor', () => {
        const m = gridMetrics(298)
        for (const anchor of [0, 37, 123, 400, 951]) {
            const off = gridOffset(anchor, m)
            expect(off).toBeGreaterThanOrEqual(0)
            expect(off).toBeLessThan(m.pitch)
            expect(Math.abs((off + m.centre - anchor) % m.pitch)).toBe(0)
        }
    })
})

describe('PowerFlowGrid', () => {
    it('renders a decorative, non-interactive backdrop shifted to the anchor', () => {
        render(<PowerFlowGrid anchor={{ x: 300, y: 150 }} columnSpacing={298} />)
        const grid = screen.getByTestId('pf-grid')
        expect(grid).toHaveAttribute('aria-hidden', 'true')
        expect(grid).toHaveClass('pointer-events-none', 'absolute', 'inset-0')
        const m = gridMetrics(298)
        expect((grid.firstElementChild as HTMLElement).style.maskPosition).toBe(
            `${gridOffset(300, m)}px ${gridOffset(150, m)}px`,
        )
    })
})
