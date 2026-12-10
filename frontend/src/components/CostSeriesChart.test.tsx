import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CostSeriesChart from './CostSeriesChart'
import { setCurrency } from '../lib/currency'
import type { CostSeriesResponse, GridOnlyComparison } from '../lib/api'

const axis = {
    timezone: 'Europe/Stockholm',
    start: '2026-10-05T00:00:00+02:00',
    end: '2026-10-06T00:00:00+02:00',
}

const actualPoint = {
    start: '2026-10-05T12:00:00+02:00',
    import_cost_sek: 3,
    export_revenue_sek: 1,
    net_cost_sek: 2,
    cumulative_net_cost_sek: 2,
}

function comparison(status: 'available' | 'partial' | 'unavailable' = 'available'): GridOnlyComparison {
    if (status === 'unavailable') {
        return {
            status,
            reason: 'no_usable_observations',
            method_version: 'grid-only-bill-v1',
            coverage: {
                covered_slots: 0,
                total_slots: 96,
                excluded_slots: 96,
                water_unmeasured_slots: 0,
                water_unmeasured_hours: 0,
            },
            time_axis: axis,
        }
    }
    const partial = status === 'partial'
    return {
        status,
        reason: partial ? 'partial_coverage' : 'complete_coverage',
        method_version: 'grid-only-bill-v1',
        coverage: partial
            ? {
                  covered_slots: 3,
                  total_slots: 4,
                  excluded_slots: 1,
                  water_unmeasured_slots: 0,
                  water_unmeasured_hours: 0,
              }
            : {
                  covered_slots: 4,
                  total_slots: 4,
                  excluded_slots: 0,
                  water_unmeasured_slots: 0,
                  water_unmeasured_hours: 0,
              },
        time_axis: axis,
        through: '2026-10-05T13:00:00+02:00',
        grid_only_cost_sek: 10,
        grid_only_wear_cost_sek: 0,
        ds_electricity_cost_sek: 7,
        ds_wear_cost_sek: 1,
        ds_cost_sek: 8,
        saving_sek: 2,
        points: [
            {
                start: '2026-10-05T12:00:00+02:00',
                end: '2026-10-05T13:00:00+02:00',
                import_cost_sek: 3,
                export_revenue_sek: 1,
                ds_electricity_cost_sek: 7,
                ds_wear_cost_sek: 1,
                grid_only_wear_cost_sek: 0,
                ds_cost_sek: 8,
                grid_only_cost_sek: 10,
                cumulative_ds_cost_sek: 8,
                cumulative_grid_only_cost_sek: 10,
            },
        ],
        segments: [
            {
                start: '2026-10-05T12:00:00+02:00',
                end: '2026-10-05T12:15:00+02:00',
                points: [
                    { at: '2026-10-05T12:00:00+02:00', cumulative_ds_cost_sek: 0, cumulative_grid_only_cost_sek: 0 },
                    { at: '2026-10-05T12:15:00+02:00', cumulative_ds_cost_sek: 2, cumulative_grid_only_cost_sek: 2.5 },
                ],
            },
            {
                start: '2026-10-05T12:30:00+02:00',
                end: '2026-10-05T13:00:00+02:00',
                points: [
                    { at: '2026-10-05T12:30:00+02:00', cumulative_ds_cost_sek: 2, cumulative_grid_only_cost_sek: 2.5 },
                    { at: '2026-10-05T12:45:00+02:00', cumulative_ds_cost_sek: 5, cumulative_grid_only_cost_sek: 6.25 },
                    { at: '2026-10-05T13:00:00+02:00', cumulative_ds_cost_sek: 8, cumulative_grid_only_cost_sek: 10 },
                ],
            },
        ],
    }
}

const series = (gridOnly?: GridOnlyComparison): CostSeriesResponse => ({
    period: 'today',
    bucket: 'hour',
    points: [actualPoint],
    grid_only_comparison: gridOnly,
})

const dashedGridPath = (container: HTMLElement) => container.querySelector('path[stroke-dasharray="4 3"]')

afterEach(() => setCurrency(null))

describe('CostSeriesChart', () => {
    it('draws the solid DS and dashed grid-only lines with no comparison switch', () => {
        const { container } = render(<CostSeriesChart series={series(comparison())} loading={false} />)
        expect(dashedGridPath(container)).not.toBeNull()
        expect(container.querySelector('[data-testid="ds-line"]')).not.toHaveAttribute('stroke-dasharray')
        expect(screen.getByText('DS')).toBeInTheDocument()
        expect(screen.getByText('grid')).toBeInTheDocument()
        expect(screen.queryByRole('tab')).not.toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /comparison/i })).not.toBeInTheDocument()
    })

    it('shades only between matching covered segments and breaks at the excluded slot', () => {
        const { container } = render(<CostSeriesChart series={series(comparison('partial'))} loading={false} />)
        expect(container.querySelectorAll('[data-testid="grid-only-line"]')).toHaveLength(2)
        expect(container.querySelectorAll('[data-testid="ds-line"]')).toHaveLength(2)
        expect(container.querySelectorAll('[data-testid="cost-chart-saving"]').length).toBeGreaterThan(0)
    })

    it('falls back to Actual and omits comparison lines when no amount is available', () => {
        const { container } = render(<CostSeriesChart series={series(comparison('unavailable'))} loading={false} />)
        expect(container.querySelector('[data-testid="actual-line"]')).not.toBeNull()
        expect(dashedGridPath(container)).toBeNull()
        expect(screen.getByText('Actual')).toBeInTheDocument()
        expect(screen.queryByText('grid')).not.toBeInTheDocument()
    })

    it('shows a local bucket readout for keyboard focus and pointer hover', () => {
        render(<CostSeriesChart series={series(comparison())} loading={false} />)
        const bucket = screen.getByRole('button', { name: 'Hour 12:00 cost details' })
        fireEvent.focus(bucket)
        expect(screen.getByTestId('cost-chart-readout')).toHaveTextContent('12:00')
        expect(screen.getByTestId('cost-chart-readout')).toHaveTextContent('12:00 · DS −8.0 / GRID −10.0')
        expect(screen.getByTestId('cost-chart-readout')).toHaveTextContent('IMP −3.0')
        fireEvent.blur(bucket)
        expect(screen.queryByTestId('cost-chart-readout')).not.toBeInTheDocument()
    })

    it('shows readout amounts in the configured currency', () => {
        setCurrency('EUR')
        render(<CostSeriesChart series={series(comparison())} loading={false} />)
        fireEvent.focus(screen.getByRole('button', { name: 'Hour 12:00 cost details' }))
        const text = screen.getByTestId('cost-chart-readout').textContent ?? ''
        expect(text).toMatch(/\d EUR/)
        expect(text.match(/EUR/g)).toHaveLength(1)
        expect(text).not.toMatch(/SEK|\bkr\b/)
    })

    it('shows readout amounts without a unit before the currency is known', () => {
        render(<CostSeriesChart series={series(comparison())} loading={false} />)
        fireEvent.focus(screen.getByRole('button', { name: 'Hour 12:00 cost details' }))
        expect(screen.getByTestId('cost-chart-readout').textContent ?? '').not.toMatch(/SEK|EUR/)
    })

    describe('bucket readout interaction', () => {
        const twoHours = () => {
            const gridOnly = comparison()
            gridOnly.points = [
                ...gridOnly.points!,
                {
                    ...gridOnly.points![0],
                    start: '2026-10-05T13:00:00+02:00',
                    end: '2026-10-05T14:00:00+02:00',
                },
            ]
            const value = series(gridOnly)
            value.points = [actualPoint, { ...actualPoint, start: '2026-10-05T13:00:00+02:00' }]
            return value
        }
        const hour12 = () => screen.getByRole('button', { name: 'Hour 12:00 cost details' })
        const hour13 = () => screen.getByRole('button', { name: 'Hour 13:00 cost details' })
        const readout = () => screen.queryByTestId('cost-chart-readout')

        // Sequence a touch browser fires for one tap (compat mouse events included).
        const tap = (el: HTMLElement) => {
            fireEvent.pointerEnter(el, { pointerType: 'touch' })
            fireEvent.pointerDown(el, { pointerType: 'touch' })
            fireEvent.mouseEnter(el)
            fireEvent.focus(el)
            fireEvent.pointerUp(el, { pointerType: 'touch' })
            fireEvent.click(el)
        }

        it('opens the readout on the first touch tap and closes it on the second', () => {
            render(<CostSeriesChart series={twoHours()} loading={false} />)
            tap(hour12())
            expect(readout()).toHaveTextContent('12:00')
            tap(hour12())
            expect(readout()).not.toBeInTheDocument()
        })

        it('switches to another bucket when it is tapped', () => {
            render(<CostSeriesChart series={twoHours()} loading={false} />)
            tap(hour12())
            fireEvent.blur(hour12())
            tap(hour13())
            expect(readout()).toHaveTextContent('13:00')
            expect(readout()).not.toHaveTextContent('12:00')
        })

        it('shows the readout on mouse hover, keeps it on click and clears it on leave', () => {
            render(<CostSeriesChart series={twoHours()} loading={false} />)
            fireEvent.pointerEnter(hour12(), { pointerType: 'mouse' })
            expect(readout()).toHaveTextContent('12:00')
            fireEvent.pointerDown(hour12(), { pointerType: 'mouse' })
            fireEvent.focus(hour12())
            fireEvent.pointerUp(hour12(), { pointerType: 'mouse' })
            fireEvent.click(hour12())
            expect(readout()).toHaveTextContent('12:00')
            fireEvent.mouseLeave(hour12().parentElement!.parentElement!)
            expect(readout()).not.toBeInTheDocument()
        })

        it('does not open on a touch pointerenter alone', () => {
            render(<CostSeriesChart series={twoHours()} loading={false} />)
            fireEvent.pointerEnter(hour12(), { pointerType: 'touch' })
            expect(readout()).not.toBeInTheDocument()
        })

        it('keyboard focus opens, Enter/Space keep it open, blur closes', () => {
            render(<CostSeriesChart series={twoHours()} loading={false} />)
            fireEvent.focus(hour12())
            expect(readout()).toHaveTextContent('12:00')
            fireEvent.click(hour12()) // Enter or Space: click with no pointer events
            expect(readout()).toHaveTextContent('12:00')
            fireEvent.click(hour12())
            expect(readout()).toHaveTextContent('12:00')
            fireEvent.blur(hour12())
            expect(readout()).not.toBeInTheDocument()
        })
    })

    it('retains the empty state and loading skeleton', () => {
        const { rerender, container } = render(<CostSeriesChart series={null} loading />)
        expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
        rerender(<CostSeriesChart series={null} loading={false} seriesError />)
        expect(screen.getByTestId('cost-chart-error')).toHaveTextContent('Unable to load chart data for this period')
        expect(screen.queryByText('No recorded slots yet for this period')).not.toBeInTheDocument()
        rerender(<CostSeriesChart series={series()} loading={false} />)
        expect(screen.getByText('Actual cost so far')).toBeInTheDocument()
        rerender(<CostSeriesChart series={{ period: 'today', bucket: 'hour', points: [] }} loading={false} />)
        expect(screen.getByText('No recorded slots yet for this period')).toBeInTheDocument()
    })

    it('identifies a repeated-hour bucket by offset even when the other occurrence has no data', () => {
        const gridOnly = comparison('unavailable')
        gridOnly.time_axis = {
            timezone: 'Europe/Stockholm',
            start: '2026-10-25T00:00:00+02:00',
            end: '2026-10-26T00:00:00+01:00',
        }
        const value = series(gridOnly)
        value.points = [{ ...actualPoint, start: '2026-10-25T02:00:00+01:00' }]
        render(<CostSeriesChart series={value} loading={false} />)
        fireEvent.focus(screen.getByRole('button', { name: 'Hour 02:00 +01:00 cost details' }))
        expect(screen.getByTestId('cost-chart-readout')).toHaveTextContent('02:00 +01:00')
    })
    describe('axis labels on a repeated-hour day', () => {
        const fallBack = () => {
            const gridOnly = comparison('unavailable')
            gridOnly.time_axis = {
                timezone: 'Europe/Stockholm',
                start: '2026-10-25T00:00:00+02:00',
                end: '2026-10-26T00:00:00+01:00',
            }
            const value = series(gridOnly)
            value.points = [{ ...actualPoint, start: '2026-10-25T02:00:00+01:00' }]
            return value
        }
        const axisLabels = (container: HTMLElement) =>
            [...container.querySelectorAll<HTMLElement>('[data-testid="cost-chart-axis"] > span')].map((node) => ({
                text: node.textContent,
                left: Number.parseFloat(node.style.left),
                row: Number.parseInt(node.style.top, 10) / 11,
            }))

        afterEach(() => vi.restoreAllMocks())

        it('shows every label while the width is unknown', () => {
            const { container } = render(<CostSeriesChart series={fallBack()} loading={false} />)
            expect(axisLabels(container).map((label) => label.text)).toContain('05:00')
        })

        it('keeps the repeated-hour labels and the axis start and drops or moves what would overlap at 290 px', () => {
            vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 290 } as DOMRect)
            const { container } = render(<CostSeriesChart series={fallBack()} loading={false} />)
            const labels = axisLabels(container)
            const texts = labels.map((label) => label.text)
            expect(texts).toEqual(expect.arrayContaining(['00:00', '02+2', '02+1']))
            const sameRow = (row: number) => labels.filter((label) => label.row === row)
            for (const row of [0, 1]) {
                const lefts = sameRow(row).map((label) => label.left)
                expect(lefts).toEqual([...lefts].sort((a, b) => a - b))
            }
            // Raw layout puts 02+1 (row 1, start-aligned at 12 %) on top of 05:00 (row 1, centred at 24 %).
            expect(labels.filter((l) => l.row === 1 && (l.text === '02+1' || l.text === '05:00'))).toHaveLength(1)
        })
    })

    describe('excluded spans', () => {
        const span = {
            start: '2026-10-05T12:15:00+02:00',
            end: '2026-10-05T12:30:00+02:00',
            slots: 1,
            reason: 'unknown_component',
            component: 'ev',
        }

        it('draws one muted band per span under the lines', () => {
            const value = comparison('partial')
            value.excluded_spans = [
                span,
                { ...span, start: '2026-10-05T12:00:00+02:00', end: '2026-10-05T12:15:00+02:00' },
            ]
            const { container } = render(<CostSeriesChart series={series(value)} loading={false} />)
            const bands = container.querySelectorAll('[data-testid="cost-excluded-span"]')
            expect(bands).toHaveLength(2)
            expect(bands[0]).toHaveClass('cost-chart-excluded')
            expect(bands[0]).toHaveAttribute('aria-hidden', 'true')
            const svg = container.querySelector('svg')
            expect(bands[0].compareDocumentPosition(svg as Element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
        })

        it('draws partial spans as a distinct band and leaves the lines unbroken', () => {
            const paths = (container: HTMLElement) =>
                [...container.querySelectorAll('[data-testid="ds-line"], [data-testid="grid-only-line"]')].map((node) =>
                    node.getAttribute('d'),
                )
            const plain = render(<CostSeriesChart series={series(comparison('partial'))} loading={false} />)
            const withPartial = comparison('partial')
            withPartial.partial_spans = [{ ...span, reason: 'unmeasured_component' }]
            const { container } = render(<CostSeriesChart series={series(withPartial)} loading={false} />)
            const bands = container.querySelectorAll('[data-testid="cost-partial-span"]')
            expect(bands).toHaveLength(1)
            expect(bands[0]).toHaveClass('cost-partial-band')
            expect(bands[0]).not.toHaveClass('cost-chart-excluded')
            expect(container.querySelector('[data-testid="cost-excluded-span"]')).toBeNull()
            expect(paths(container)).toEqual(paths(plain.container))
        })

        it('renders no partial band without partial spans', () => {
            const { container } = render(<CostSeriesChart series={series(comparison('partial'))} loading={false} />)
            expect(container.querySelector('[data-testid="cost-partial-span"]')).toBeNull()
        })

        it('renders no band for an empty or absent list', () => {
            const empty = comparison('partial')
            empty.excluded_spans = []
            const { container, rerender } = render(<CostSeriesChart series={series(empty)} loading={false} />)
            expect(container.querySelector('[data-testid="cost-excluded-span"]')).toBeNull()
            rerender(<CostSeriesChart series={series(comparison('partial'))} loading={false} />)
            expect(container.querySelector('[data-testid="cost-excluded-span"]')).toBeNull()
            expect(container.querySelectorAll('[data-testid="ds-line"]')).toHaveLength(2)
        })

        it('keeps the DS and Grid-only paths identical with and without spans', () => {
            const paths = (container: HTMLElement) =>
                [...container.querySelectorAll('[data-testid="ds-line"], [data-testid="grid-only-line"]')].map((node) =>
                    node.getAttribute('d'),
                )
            const plain = render(<CostSeriesChart series={series(comparison('partial'))} loading={false} />)
            const before = paths(plain.container)
            plain.unmount()
            const value = comparison('partial')
            value.excluded_spans = [span]
            const spanned = render(<CostSeriesChart series={series(value)} loading={false} />)
            expect(paths(spanned.container)).toEqual(before)
            expect(before).toHaveLength(4)
        })

        it('names the reason and time range when a bucket over a span is focused', () => {
            const value = comparison('partial')
            value.excluded_spans = [span]
            render(<CostSeriesChart series={series(value)} loading={false} />)
            fireEvent.focus(screen.getByRole('button', { name: 'Hour 12:00 cost details' }))
            expect(screen.getByTestId('cost-chart-excluded-readout')).toHaveTextContent(
                'Not compared: EV charger not measured (12:15–12:30)',
            )
            expect(screen.getByTestId('cost-chart-excluded-readout')).not.toHaveTextContent('unknown_component')
        })

        it('adds no reason line to a bucket that does not overlap a span', () => {
            const value = comparison('partial')
            value.excluded_spans = [{ ...span, start: '2026-10-05T08:00:00+02:00', end: '2026-10-05T09:00:00+02:00' }]
            render(<CostSeriesChart series={series(value)} loading={false} />)
            fireEvent.focus(screen.getByRole('button', { name: 'Hour 12:00 cost details' }))
            expect(screen.queryByTestId('cost-chart-excluded-readout')).not.toBeInTheDocument()
        })
    })

    describe('scrubbing', () => {
        const hour12 = () => screen.getByRole('button', { name: 'Hour 12:00 cost details' })

        it('shows a crosshair and two round HTML dots, and the readout replaces the title and legend', () => {
            const { container } = render(<CostSeriesChart series={series(comparison())} loading={false} />)
            expect(screen.getByText('Actual cost so far')).toBeInTheDocument()
            expect(screen.getByText('imp')).toBeInTheDocument()
            expect(screen.queryByTestId('cost-chart-crosshair')).not.toBeInTheDocument()
            fireEvent.focus(hour12())
            expect(screen.queryByText('Actual cost so far')).not.toBeInTheDocument()
            expect(screen.queryByText('imp')).not.toBeInTheDocument()
            expect(screen.getByTestId('cost-chart-readout')).toBeInTheDocument()
            const ds = screen.getByTestId('cost-chart-dot-ds')
            const grid = screen.getByTestId('cost-chart-dot-grid')
            for (const dot of [ds, grid]) {
                expect(dot.tagName).toBe('SPAN')
                expect(dot).toHaveClass('rounded-full')
                expect(container.querySelector('svg')).not.toContainElement(dot)
            }
            expect(Number.parseFloat(ds.style.left)).toBeCloseTo((13 / 24) * 100)
            expect(Number.parseFloat(grid.style.top)).toBeLessThan(Number.parseFloat(ds.style.top))
        })

        it('puts no dot on a line that has a gap at that bucket', () => {
            const value = comparison('partial')
            value.segments = [{ ...value.segments![0] }]
            render(<CostSeriesChart series={series(value)} loading={false} />)
            fireEvent.focus(hour12())
            expect(screen.getByTestId('cost-chart-readout')).toBeInTheDocument()
            expect(screen.queryByTestId('cost-chart-dot-ds')).not.toBeInTheDocument()
            expect(screen.queryByTestId('cost-chart-dot-grid')).not.toBeInTheDocument()
        })

        it('shows one actual dot without a comparison', () => {
            render(<CostSeriesChart series={series(comparison('unavailable'))} loading={false} />)
            fireEvent.focus(hour12())
            expect(screen.getByTestId('cost-chart-readout')).toHaveTextContent('12:00 · ACTUAL −2.0')
            expect(screen.getByTestId('cost-chart-dot-actual')).toBeInTheDocument()
            expect(screen.queryByTestId('cost-chart-dot-ds')).not.toBeInTheDocument()
        })

        it('keeps the readout on one line so it never pushes the layout', () => {
            render(<CostSeriesChart series={series(comparison())} loading={false} />)
            fireEvent.focus(hour12())
            expect(screen.getByTestId('cost-chart-readout')).toHaveClass('truncate', 'whitespace-nowrap')
        })

        it('uses touch-action pan-y so the page still scrolls', () => {
            const { container } = render(<CostSeriesChart series={series(comparison())} loading={false} />)
            expect(container.querySelector('.cursor-crosshair')).toHaveClass('touch-pan-y')
        })

        describe('touch drag', () => {
            afterEach(() => vi.restoreAllMocks())

            it('scrubs the bucket under the finger and clears on release', () => {
                vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
                    left: 0,
                    width: 100,
                } as DOMRect)
                const { container } = render(<CostSeriesChart series={series(comparison())} loading={false} />)
                const plot = container.querySelector('.cursor-crosshair') as HTMLElement
                // 12:00-13:00 spans 50 % to 54.2 % of the day.
                fireEvent.touchStart(plot, { touches: [{ clientX: 40 }] })
                fireEvent.touchMove(plot, { touches: [{ clientX: 52 }] })
                expect(screen.getByTestId('cost-chart-readout')).toHaveTextContent('12:00')
                fireEvent.touchMove(plot, { touches: [{ clientX: 10 }] })
                expect(screen.queryByTestId('cost-chart-readout')).not.toBeInTheDocument()
                fireEvent.touchMove(plot, { touches: [{ clientX: 53 }] })
                expect(screen.getByTestId('cost-chart-readout')).toBeInTheDocument()
                fireEvent.touchEnd(plot)
                expect(screen.queryByTestId('cost-chart-readout')).not.toBeInTheDocument()
            })
        })
    })

    describe('legend', () => {
        it('names hindsight only when a hindsight line exists, and exp only with export', () => {
            const none = render(<CostSeriesChart series={series(comparison())} loading={false} />)
            expect(screen.queryByText('hindsight')).not.toBeInTheDocument()
            expect(screen.getByText('exp')).toBeInTheDocument()
            none.unmount()

            const noExport = comparison()
            noExport.points = noExport.points!.map((point) => ({ ...point, export_revenue_sek: 0 }))
            const value = series(noExport)
            value.points = value.points.map((point) => ({ ...point, export_revenue_sek: 0 }))
            const quiet = render(<CostSeriesChart series={value} loading={false} />)
            expect(screen.queryByText('exp')).not.toBeInTheDocument()
            quiet.unmount()

            const day = series(comparison())
            day.bucket = 'day'
            const benchmark = {
                start_date: '2026-10-05',
                end_date: '2026-10-05',
                days: [{ date: '2026-10-05', status: 'scored', missed_sek: 1 }],
                totals: {},
            } as never
            render(<CostSeriesChart series={day} benchmark={benchmark} loading={false} />)
            expect(screen.getByText('hindsight')).toBeInTheDocument()
        })
    })

    it('gives every chart its own gradient ids and references them from the fill', () => {
        const first = render(<CostSeriesChart series={series(comparison())} loading={false} />)
        const second = render(<CostSeriesChart series={series(comparison())} loading={false} />)
        const ids = (container: HTMLElement) =>
            [...container.querySelectorAll('linearGradient')].map((node) => node.getAttribute('id') as string)
        const firstIds = ids(first.container)
        const secondIds = ids(second.container)
        expect(firstIds).toHaveLength(2)
        expect(new Set([...firstIds, ...secondIds]).size).toBe(4)
        for (const id of firstIds) expect(id).not.toMatch(/[:#]/)
        const fill = first.container.querySelector('[data-testid="cost-chart-saving"]')?.getAttribute('fill')
        expect(fill).toMatch(/^url\(#/)
        expect(firstIds.map((id) => `url(#${id})`)).toContain(fill)
    })

    it('draws the zero line and keeps the plot a fixed, scrollable-safe frame', () => {
        const { container } = render(<CostSeriesChart series={series(comparison())} loading={false} />)
        expect(container.querySelector('[data-testid="cost-chart-zero-line"]')).not.toBeNull()
        expect(container.querySelector('path[data-testid="ds-line"]')).toHaveAttribute(
            'vector-effect',
            'non-scaling-stroke',
        )
    })
})
