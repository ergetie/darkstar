import { act, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScheduleSlot } from '../lib/types'

// Minimal Chart.js stand-in: jsdom has no canvas. Captures the instance so the
// test can drive the baked-in onClick handler and count data updates.
const { charts, FakeChart } = vi.hoisted(() => {
    type Options = { onClick: (event: unknown, elements: { index: number }[]) => void; plugins: unknown }
    const charts: InstanceType<typeof FakeChart>[] = []
    class FakeChart {
        static register() {}
        data: unknown
        options: Options
        $plugins = {}
        update = vi.fn()
        draw = vi.fn()
        destroy = vi.fn()
        resetZoom = vi.fn()
        zoomScale = vi.fn()
        constructor(_canvas: unknown, cfg: { data: unknown; options: Options }) {
            this.data = cfg.data
            this.options = cfg.options
            charts.push(this)
        }
    }
    return { charts, FakeChart }
})
type FakeChart = InstanceType<typeof FakeChart>
vi.mock('chart.js/auto', () => ({ Chart: FakeChart }))
vi.mock('chartjs-plugin-zoom', () => ({ default: {} }))
vi.mock('../lib/api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../lib/api')>()
    return {
        ...actual,
        Api: {
            ...actual.Api,
            config: vi.fn(() => Promise.resolve({})),
            theme: vi.fn(() =>
                Promise.resolve({
                    current: 'test',
                    themes: [{ name: 'test', palette: ['#111111'], background: '#000000', foreground: '#ffffff' }],
                }),
            ),
        },
    }
})

import ChartCard from './ChartCard'

// jsdom's localStorage is shadowed by Node's disabled global one; stub it.
function makeMemoryStorage(): Storage {
    const store = new Map<string, string>()
    return {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
        clear: () => store.clear(),
        key: (index: number) => Array.from(store.keys())[index] ?? null,
        get length() {
            return store.size
        },
    } as Storage
}

// Stockholm midnight (CEST, UTC+2): the chart window starts at the start of the browser day.
const DAY_START = Date.UTC(2026, 9, 3, 22, 0, 0)

function makeSlots(count: number, stepMinutes: number): ScheduleSlot[] {
    return Array.from({ length: count }, (_, i) => ({
        start_time: new Date(DAY_START + i * stepMinutes * 60 * 1000).toISOString(),
        import_price_sek_kwh: 1 + i / 100,
    }))
}

function chart(): FakeChart {
    const latest = charts[charts.length - 1]
    if (!latest) throw new Error('chart not created')
    return latest
}

function panel(container: HTMLElement): Element | null {
    // The info panel is always shown; it is pinned to a slot only while one is selected
    return container.querySelector('[data-slot-panel][data-pinned="true"]')
}

async function renderWithSelection(slots: ScheduleSlot[], index: number) {
    const view = render(<ChartCard slotsOverride={slots} />)
    await waitFor(() => expect(charts.length).toBeGreaterThan(0))
    await waitFor(() => expect(chart().update).toHaveBeenCalled())
    act(() => chart().options.onClick(null, [{ index }]))
    await waitFor(() => expect(panel(view.container)).not.toBeNull())
    return view
}

describe('ChartCard mobile slot selection', () => {
    beforeEach(() => {
        charts.length = 0
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date(DAY_START + 10 * 60 * 60 * 1000))
        vi.stubGlobal('localStorage', makeMemoryStorage())
        vi.stubGlobal(
            'matchMedia',
            vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
        )
    })

    afterEach(() => {
        vi.useRealTimers()
        vi.unstubAllGlobals()
    })

    it('keeps the selection when the parent re-renders with the same schedule array', async () => {
        const slots = makeSlots(96, 15)
        const view = await renderWithSelection(slots, 40)
        const updates = chart().update.mock.calls.length

        view.rerender(<ChartCard slotsOverride={slots} />)
        view.rerender(<ChartCard slotsOverride={slots} />)

        expect(panel(view.container)).not.toBeNull()
        // Same array: the data effect does not re-run, so the chart is not rebuilt
        expect(chart().update.mock.calls.length).toBe(updates)
    })

    it('keeps a still-valid selection when the schedule data refreshes', async () => {
        const view = await renderWithSelection(makeSlots(96, 15), 40)
        const updates = chart().update.mock.calls.length

        view.rerender(<ChartCard slotsOverride={makeSlots(96, 15)} />)

        await waitFor(() => expect(chart().update.mock.calls.length).toBeGreaterThan(updates))
        expect(panel(view.container)).not.toBeNull()
    })

    it('clears the selection when the new data no longer contains the index', async () => {
        // 15-min slots give 192 buckets; hourly slots give 48, so index 100 is gone
        const view = await renderWithSelection(makeSlots(96, 15), 100)

        view.rerender(<ChartCard slotsOverride={makeSlots(24, 60)} />)

        await waitFor(() => expect(panel(view.container)).toBeNull())
    })
})

// The chart and selected-slot panel consume the same API plan/actual contract.
describe('water plan and actual rendering', () => {
    beforeEach(() => {
        charts.length = 0
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.stubGlobal('localStorage', makeMemoryStorage())
        vi.stubGlobal(
            'matchMedia',
            vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
        )
    })
    afterEach(() => {
        vi.useRealTimers()
        vi.unstubAllGlobals()
    })

    it.each([
        { now: '2026-10-04T16:56:00Z', actual: null, source: null, expected: '3.1 kW', estimate: false },
        { now: '2026-10-04T17:00:00Z', actual: null, source: null, expected: '3.1 kW', estimate: false },
        {
            now: '2026-10-04T17:00:00Z',
            actual: 0,
            source: 'power_history' as const,
            expected: '0.0 kW',
            estimate: false,
        },
        { now: '2026-10-04T17:00:00Z', actual: 1.2, source: 'snapshot' as const, expected: '1.2 kW', estimate: true },
        { now: '2026-10-04T17:00:00Z', actual: 1.2, source: 'legacy' as const, expected: '1.2 kW', estimate: false },
    ])(
        'renders the retained plan and supported actual: $now/$source/$actual',
        async ({ now, actual, source, expected, estimate }) => {
            vi.setSystemTime(new Date(now))
            const slots = makeSlots(96, 15)
            // 18:45–19:00 Stockholm, while the chart buckets use UTC day alignment.
            slots[67] = {
                ...slots[67],
                end_time: '2026-10-04T17:00:00Z',
                water_heating_kw: 3.1,
                planned_water_heating_kw: 3.1,
                actual_water_kw: actual,
                actual_water_available: actual !== null,
                actual_water_source: source,
            }
            const view = await renderWithSelection(slots, 67)
            fireEvent.click(view.getByRole('button', { name: 'Details' }))
            const selected = panel(view.container)
            expect(selected?.textContent).toContain(expected)
            expect(selected?.textContent).toContain(estimate ? 'Water heating (estimate)' : 'Water heating')
            const data = chart().data as { datasets: { label: string; data: (number | null)[] }[] }
            expect(data.datasets.find((dataset) => dataset.label === 'Water Heating (kW)')?.data[67]).toBe(3.1)
            expect(data.datasets.find((dataset) => dataset.label === 'Actual Water (kW)')?.data[67]).toBe(actual)
        },
    )
})

describe('planned water hidden, history kept when has_water_heater is false', () => {
    beforeEach(() => {
        charts.length = 0
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-10-04T17:00:00Z'))
        vi.stubGlobal('localStorage', makeMemoryStorage())
        vi.stubGlobal(
            'matchMedia',
            vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
        )
    })
    afterEach(() => {
        vi.useRealTimers()
        vi.unstubAllGlobals()
    })

    const waterSlots = () => {
        const slots = makeSlots(96, 15)
        slots[67] = {
            ...slots[67],
            end_time: '2026-10-04T17:00:00Z',
            water_heating_kw: 3.1,
            planned_water_heating_kw: 3.1,
            actual_water_kw: 1.2,
            actual_water_available: true,
            actual_water_source: 'power_history',
        }
        slots[80] = { ...slots[80], water_heating_kw: 2.5, planned_water_heating_kw: 2.5 }
        return slots
    }

    it('hides planned future water but keeps past water history and the legend toggle', async () => {
        const view = render(<ChartCard slotsOverride={waterSlots()} hasWaterHeater={false} />)
        await waitFor(() => expect(charts.length).toBeGreaterThan(0))
        await waitFor(() => expect(chart().update).toHaveBeenCalled())
        act(() => chart().options.onClick(null, [{ index: 67 }]))
        await waitFor(() => expect(panel(view.container)).not.toBeNull())
        fireEvent.click(view.getByRole('button', { name: 'Details' }))
        fireEvent.click(view.getByRole('button', { name: 'Overlays' }))

        const data = chart().data as { datasets: { label: string; data: (number | null)[] }[] }
        const series = (label: string) => data.datasets.find((d) => d.label === label)?.data
        expect(series('Water Heating (kW)')?.[80]).toBeNull()
        expect(series('Water Heating (kW)')?.[67]).toBe(3.1)
        expect(series('Actual Water (kW)')?.[67]).toBe(1.2)
        expect(view.getByRole('button', { name: 'Water' })).toBeInTheDocument()
    })

    it('keeps the water legend toggle when the flag is on', async () => {
        const view = render(<ChartCard slotsOverride={waterSlots()} />)
        await waitFor(() => expect(charts.length).toBeGreaterThan(0))
        fireEvent.click(view.getByRole('button', { name: 'Overlays' }))
        expect(view.getByRole('button', { name: 'Water' })).toBeInTheDocument()
    })

    it('shows the Schedule header, legend and toggles Overlays / Show Actual', async () => {
        const view = render(<ChartCard slotsOverride={waterSlots()} />)
        await waitFor(() => expect(charts.length).toBeGreaterThan(0))
        const header = view.getByTestId('chart-header')
        expect(header).toHaveTextContent('Schedule')
        expect(header).toHaveTextContent('actual')
        expect(header).toHaveTextContent('plan')
        const overlays = view.getByRole('button', { name: 'Overlays' })
        fireEvent.click(overlays)
        const actual = view.getByRole('button', { name: 'Actual' })
        expect(actual.className).toContain('bg-accent')
        fireEvent.click(actual)
        expect(view.getByRole('button', { name: 'Actual' }).className).not.toContain('bg-accent ')
        fireEvent.click(overlays)
        expect(view.queryByRole('button', { name: 'Actual' })).toBeNull()
    })
})
