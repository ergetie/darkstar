import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import BatteryStrategyCard from './BatteryStrategyCard'
import type { PriceOutlookResponse } from '../lib/api'

const floor = {
    min_soc_kwh: 4.8,
    calculated_floor_kwh: 11.6,
    final_floor_kwh: 11.6,
    effective_reserve_kwh: 6.8,
    price_reserve_reason: 'disabled',
}
const outlook: PriceOutlookResponse = {
    enabled: true,
    reference_avg: 2,
    status: 'ok',
    days: ['Mon', 'Tue', 'Wed'].map((day_label, i) => ({
        date: `2026-07-1${i}`,
        day_label,
        days_ahead: i,
        avg_spot_p50: 1 + i,
        avg_spot_p10: null,
        avg_spot_p90: null,
        min_hour_p50: 0,
        max_hour_p50: 3,
        level: i === 0 ? 'cheap' : 'normal',
        confidence: 'high',
    })),
}

function renderCard(over: Partial<React.ComponentProps<typeof BatteryStrategyCard>> = {}) {
    return render(
        <BatteryStrategyCard
            soc={44}
            socTarget={14}
            batteryCapacity={34.2}
            plannerMeta={
                {
                    s_index: { effective_load_margin: 1.12, avg_deficit: 0.1, base_factor: 1, temp_adjustment: 0 },
                } as never
            }
            batteryCycles={0.4}
            priceOutlook={outlook}
            currentAction="discharge"
            {...over}
        />,
    )
}

afterEach(() => vi.restoreAllMocks())

describe('BatteryStrategyCard', () => {
    it('shows SoC, target, strategy line, cycles and S-Index', () => {
        renderCard()
        expect(screen.getByTestId('bat-soc')).toHaveTextContent('44%')
        expect(screen.getByTestId('bat-soc')).toHaveTextContent('14%')
        expect(screen.getByTestId('bat-context')).toHaveTextContent('discharging — next charge D1')
        expect(screen.getByTestId('bat-cycles')).toHaveTextContent('0.4 cycles today')
        expect(screen.getByTestId('bat-sindex')).toHaveTextContent('×1.12')
        expect(screen.getByTestId('bat-sindex')).toHaveTextContent('base 1.00')
    })

    it('renders the floor zones, the held-back total and one bar per outlook day', () => {
        renderCard({ plannerMeta: { s_index: { safety_floor: floor } } as never })
        expect(screen.getByTestId('bat-stack')).toHaveTextContent('11.6 kWh')
        expect(screen.getByTestId('bat-zone-min')).toBeInTheDocument()
        expect(screen.getByTestId('bat-reserve')).toHaveTextContent('Price reserve is turned off')
        expect(screen.getByTestId('bat-outlook-day-2')).toBeInTheDocument()
    })

    it('draws the outlook as a 20 x 8 LED grid lit from the bottom, coloured by level, today outlined', () => {
        renderCard()
        const grid = screen.getByTestId('bat-outlook-grid')
        expect(grid).toHaveAttribute('data-led-grid')
        expect(grid.querySelectorAll('[data-state]')).toHaveLength(3 * 2 * 8)
        const states = (bar: number) =>
            Array.from(grid.children)
                .slice(0, 160)
                .filter((_, i) => Math.floor((i % 20) / 3) === bar && (i % 20) % 3 !== 2)
                .map((el) => el.getAttribute('data-state'))
        const count = (bar: number, state: string) => states(bar).filter((s) => s === state).length
        // prices 1, 2, 3 of max 3: 2.67, 5.33 and 8 rows
        expect([count(0, 'lit'), count(0, 'half')]).toEqual([4, 2])
        expect([count(1, 'lit'), count(1, 'half')]).toEqual([10, 2])
        expect([count(2, 'lit'), count(2, 'half')]).toEqual([16, 0])
        expect(screen.getByTestId('bat-outlook-day-0')).toHaveAttribute('data-today', 'true')
        expect(screen.getByTestId('bat-outlook-day-1')).not.toHaveAttribute('data-today')
        // today's marker is the bar's top lit row only (4 full rows + a half row = row 5, both 2 cells wide)
        const marked = Array.from(grid.querySelectorAll('[data-today-cell]'))
        expect(marked).toHaveLength(2)
        expect(marked.every((el) => el.getAttribute('data-state') === 'half')).toBe(true)
        expect(marked.every((el) => (el as HTMLElement).style.outline.startsWith('1.5px solid'))).toBe(true)
        expect(screen.getByTestId('bat-outlook-day-0').style.outline).toBe('')
        // reference 2 of max 3 -> 5.33 -> line 5
        expect(screen.getByTestId('bat-outlook-ref')).toHaveAttribute('data-line', '5')
    })

    it('outlines the bottom row of today when nothing is lit', () => {
        const flat: PriceOutlookResponse = {
            ...outlook,
            days: outlook.days.map((d, i) => ({ ...d, avg_spot_p50: i === 0 ? -0.5 : 2 })),
        }
        renderCard({ priceOutlook: flat })
        const marked = Array.from(screen.getByTestId('bat-outlook-grid').querySelectorAll('[data-today-cell]'))
        expect(marked).toHaveLength(2)
        expect(marked.every((el) => el.getAttribute('data-state') === 'off')).toBe(true)
        // the last grid row (8 x 20 columns)
        const grid = screen.getByTestId('bat-outlook-grid')
        expect(marked.every((el) => Array.from(grid.children).indexOf(el) >= 7 * 20)).toBe(true)
    })

    it('keeps each held-back label next to its value and the reserve notice in the status line', () => {
        renderCard({ plannerMeta: { s_index: { safety_floor: floor } } as never })
        const legend = screen.getByTestId('bat-stack').querySelector('.flex-wrap')!
        expect(legend.className).not.toContain('grid')
        expect(legend.textContent).toContain('Min SoC4.8')
        const soc = screen.getByTestId('bat-soc').parentElement!
        expect(soc).toContainElement(screen.getByTestId('bat-reserve'))
        expect(screen.getByTestId('bat-reserve')).toHaveAttribute('title', expect.stringContaining('turned off'))
    })

    it('grows and centres the outlook on a wide frame, in whole cells', () => {
        const width = 66 * 15 - 3
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
            width,
            height: 100,
            x: 0,
            y: 0,
            top: 0,
            left: 0,
            right: width,
            bottom: 100,
            toJSON: () => ({}),
        })
        renderCard()
        const grid = screen.getByTestId('bat-outlook-grid')
        expect(grid.style.gridTemplateColumns).toBe('repeat(66, var(--led-cell))')
        // 66 columns: bars 6 wide, gaps 3, 60 used, 3 empty columns on the left
        expect(screen.getByTestId('bat-outlook-day-0').style.gridColumn).toBe('4 / span 6')
        expect(screen.getByTestId('bat-outlook-day-2').style.gridColumn).toBe('22 / span 6')
        expect(screen.getByTestId('bat-outlook-ref').style.left).toBe('calc(3 * var(--led-pitch))')
        const lit = Array.from(grid.children).filter((el) => el.hasAttribute('data-state'))
        expect(lit).toHaveLength(3 * 6 * 8)
        expect(grid.children[0].hasAttribute('data-state')).toBe(false)
        expect(grid.children[3].hasAttribute('data-state')).toBe(true)
    })

    it('draws the loading skeleton on the same LED grid', () => {
        renderCard({ priceOutlook: undefined })
        const grid = screen.getByTestId('bat-outlook-grid')
        expect(grid).toHaveAttribute('data-led-grid')
        expect(grid.querySelectorAll('[data-state="skeleton"]').length).toBeGreaterThan(0)
        expect(screen.queryByTestId('bat-outlook-day-0')).toBeNull()
    })

    it('shows the loading skeleton without an outlook and no cycles chip without a value', () => {
        renderCard({ priceOutlook: undefined, batteryCycles: null })
        expect(screen.getByLabelText('Loading price outlook')).toBeInTheDocument()
        expect(screen.queryByTestId('bat-cycles')).toBeNull()
    })
})
