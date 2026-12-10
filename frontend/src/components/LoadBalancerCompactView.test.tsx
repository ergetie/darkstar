import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import FuseStatusChip from './FuseStatusChip'
import { litCells } from '../lib/fuseTelemetry'
import { ONE_LINE_MIN_PX } from './FuseTelemetry'
import LoadBalancerCompactView from './LoadBalancerCompactView'
import type { LoadBalancerStatusResponse } from '../lib/api'

function baseStatus(overrides: Partial<LoadBalancerStatusResponse> = {}): LoadBalancerStatusResponse {
    return {
        enabled: true,
        state: 'idle',
        reason: '',
        main_fuse_a: 20,
        phase_current_a: { '1': 5, '2': 5, '3': 5 },
        phase_headroom_a: { '1': 15, '2': 15, '3': 15 },
        target_margin_percent: 90,
        ev: [],
        shed: [],
        ...overrides,
    }
}

const onOpenDetails = vi.fn()

function renderView(status: LoadBalancerStatusResponse | null) {
    return render(
        <MemoryRouter>
            <FuseStatusChip status={status} />
            <LoadBalancerCompactView status={status} onOpenDetails={onOpenDetails} />
        </MemoryRouter>,
    )
}

const ev = (
    over: Partial<LoadBalancerStatusResponse['ev'][number]> = {},
): LoadBalancerStatusResponse['ev'][number] => ({
    charger_id: 'tesla',
    charger_name: 'Tesla',
    setpoint_a: 10,
    planned_target_a: null,
    state: 'idle',
    reason: '',
    ...over,
})

describe('LoadBalancerCompactView', () => {
    it('reports stale readings, hides the raw heat line and mutes the point', () => {
        renderView(
            baseStatus({
                phase_heat_percent: { 1: 0, 2: 10, 3: 0 },
                phase_heat_state: { 1: 'stale', 2: 'cooling', 3: 'cold' },
                fuse_safety_percent: 80,
                reason: 'Fuse heat: L1 0%, L2 10%, L3 0%; safety 80%',
            }),
        )
        expect(screen.getByTestId('fuse-badge')).toHaveTextContent('STALE')
        expect(screen.getByTestId('fuse-point-badge')).toHaveTextContent('[ STALE ]')
        expect(screen.queryByText(/^Fuse heat:/)).not.toBeInTheDocument()
        expect(screen.getByTestId('fuse-led-2')).toHaveAttribute('data-lit', '0')
    })

    it('puts the Details button next to the chips in the footer', () => {
        renderView(baseStatus({ ev: [ev()] }))
        const button = screen.getByRole('button', { name: 'Details →' })
        expect(button.parentElement).toContainElement(screen.getByTestId('device-chip'))
    })

    it('shows only the status chip, with an accessible label and no title text', () => {
        renderView(baseStatus())
        const chip = screen.getByRole('status', { name: 'Fuse protection status' })
        expect(chip).toHaveTextContent('NOMINAL')
        expect(screen.queryByText(/fuse protection/i)).not.toBeInTheDocument()
    })

    it('shows a loading placeholder while status is null', () => {
        renderView(null)
        expect(screen.getByText(/Loading load balancer status/)).toBeInTheDocument()
    })

    it('shows NOMINAL with an OK point', () => {
        renderView(baseStatus({ phase_current_a: { '1': 4, '2': 6.5, '3': 3 } }))
        expect(screen.getByTestId('fuse-badge')).toHaveTextContent('NOMINAL')
        expect(screen.getByTestId('fuse-point-badge')).toHaveTextContent('[ OK ]')
        expect(screen.getByTestId('fuse-amps-2')).toHaveTextContent('6.5 A')
        expect(screen.getByRole('button', { name: 'Details →' })).toBeInTheDocument()
    })

    it('shows RELIEVING while the balancer intervenes and keeps the reason accessible', () => {
        renderView(baseStatus({ state: 'throttling', reason: 'Reduced 16A -> 10A (headroom -6.0A)' }))
        expect(screen.getByTestId('fuse-badge')).toHaveTextContent('RELIEVING')
        expect(screen.getByText(/Reduced 16A -> 10A/)).toBeInTheDocument()
    })

    it('shows WATCHING HEAT while a phase heats up, with its heat under the amps', () => {
        renderView(
            baseStatus({
                phase_heat_percent: { 1: 5, 2: 50, 3: 5 },
                phase_heat_state: { 1: 'cold', 2: 'heating', 3: 'cold' },
                fuse_safety_percent: 80,
            }),
        )
        expect(screen.getByTestId('fuse-badge')).toHaveTextContent('WATCHING HEAT')
        expect(screen.getByTestId('fuse-phase-2')).toHaveTextContent('heat 50%')
        expect(screen.getByTestId('fuse-heat-track-2')).toHaveAttribute('data-state', 'normal')
    })

    it('shows a hazard badge, coral amps and a hot track at the heat action level and over the rating', () => {
        renderView(
            baseStatus({
                main_fuse_a: 16,
                phase_current_a: { '1': 4, '2': 17.5, '3': 2 },
                phase_heat_percent: { 1: 0, 2: 60, 3: 0 },
                phase_heat_state: { 1: 'cold', 2: 'heating', 3: 'cold' },
                fuse_safety_percent: 60,
            }),
        )
        expect(screen.getByTestId('fuse-point-badge')).toHaveTextContent('HEAT 60% // OVERLOAD')
        expect(screen.getByTestId('fuse-amps-2')).toHaveClass('text-bad')
        expect(screen.getByTestId('fuse-amps-1')).not.toHaveClass('text-bad')
        expect(screen.getByTestId('fuse-heat-track-2')).toHaveAttribute('data-state', 'hot')
    })

    it('tags a phase over its rating with warn OVER RATING, not the hazard badge, while heat is below the safety level', () => {
        renderView(
            baseStatus({
                main_fuse_a: 16,
                phase_current_a: { '1': 4, '2': 16.9, '3': 2 },
                phase_heat_percent: { 1: 0, 2: 10, 3: 0 },
                phase_heat_state: { 1: 'cold', 2: 'cold', 3: 'cold' },
                fuse_safety_percent: 80,
            }),
        )
        const badge = screen.getByTestId('fuse-point-badge')
        expect(badge).toHaveTextContent('[ OVER RATING ]')
        expect(badge).toHaveAttribute('data-kind', 'over')
    })

    it('draws an empty track when heat is not available', () => {
        renderView(baseStatus())
        expect(screen.getByTestId('fuse-heat-track-1')).toHaveAttribute('data-state', 'none')
        expect(screen.queryByText(/^heat /)).not.toBeInTheDocument()
    })

    it('lights the LED bar against the rating', () => {
        renderView(baseStatus({ main_fuse_a: 20, phase_current_a: { '1': 10, '2': 20, '3': 0 } }))
        expect(screen.getByTestId('fuse-led-1')).toHaveAttribute('data-lit', '7')
        expect(screen.getByTestId('fuse-led-2')).toHaveAttribute('data-lit', '14')
        expect(screen.getByTestId('fuse-led-3')).toHaveAttribute('data-lit', '0')
    })

    it('lays each phase out on one line: label left, LED bar and heat track in the middle, amps and heat right', () => {
        renderView(
            baseStatus({
                phase_current_a: { '1': 3.4, '2': 5, '3': 5 },
                phase_heat_percent: { 1: 0, 2: 0, 3: 0 },
                phase_heat_state: { 1: 'cold', 2: 'cold', 3: 'cold' },
            }),
        )
        const row = screen.getByTestId('fuse-phase-1')
        expect(row).toHaveAttribute('data-layout', 'one-line')
        const [label, middle, readout] = Array.from(row.children)
        expect(label).toHaveTextContent('L1')
        expect(middle).toContainElement(screen.getByTestId('fuse-led-1'))
        expect(middle).toContainElement(screen.getByTestId('fuse-heat-track-1'))
        expect(readout).toContainElement(screen.getByTestId('fuse-amps-1'))
        expect(readout).toHaveTextContent('3.4 Aheat 0%')
        // whole grid squares tall: the LED row of each phase sits on the grid
        expect(row).toHaveStyle({ height: 'calc(2 * var(--led-pitch))' })
    })

    describe('narrow cards', () => {
        afterEach(() => vi.restoreAllMocks())
        const atWidth = (width: number) =>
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

        it('falls back to text above the LEDs below the one-line width, keeping the standard LED size', () => {
            atWidth(ONE_LINE_MIN_PX - 1)
            renderView(baseStatus())
            const row = screen.getByTestId('fuse-phase-1')
            expect(row).toHaveAttribute('data-layout', 'two-line')
            expect(row.firstElementChild).toContainElement(screen.getByTestId('fuse-amps-1'))
            expect(row.firstElementChild).not.toContainElement(screen.getByTestId('fuse-led-1'))
            expect(screen.getByTestId('lb-compact-point-main').style.getPropertyValue('--led-pitch')).toBe('')
        })

        it('stays one line at the one-line width', () => {
            atWidth(ONE_LINE_MIN_PX)
            renderView(baseStatus())
            expect(screen.getByTestId('fuse-phase-1')).toHaveAttribute('data-layout', 'one-line')
        })

        it('grows the bar in whole LEDs with the room, the same on every point and phase', () => {
            // 22 label + 8 + bar + 8 + 52 readout: a 447 px bar holds floor(450 / 15) = 30 LEDs
            atWidth(ONE_LINE_MIN_PX + 150)
            renderView(baseStatus())
            const row = screen.getByTestId('fuse-phase-1')
            expect(row).toHaveAttribute('data-layout', 'one-line')
            for (const p of [1, 2, 3]) {
                expect(screen.getByTestId(`fuse-led-${p}`).querySelectorAll('[data-state]')).toHaveLength(30)
            }
            // rated zone stays 70 % (21 of 30 cells) and the lit count follows the 30-cell scale
            const rating = Number(screen.getByTestId('lb-compact-point-main').textContent?.match(/(\d+) A/)?.[1])
            expect(screen.getByTestId('fuse-led-1')).toHaveAttribute('data-lit', String(litCells(5, rating, 30)))
            expect(row.style.gridTemplateColumns).toContain('calc(30 *')
        })

        it('keeps 20 LEDs just below the next whole LED and when unmeasured', () => {
            atWidth(ONE_LINE_MIN_PX + 14)
            renderView(baseStatus())
            expect(screen.getByTestId('fuse-led-1').querySelectorAll('[data-state]')).toHaveLength(20)
        })

        it('shrinks the LEDs to the largest whole-pixel pitch only when 20 of them do not fit at all', () => {
            atWidth(257)
            renderView(baseStatus())
            expect(screen.getByTestId('fuse-phase-1')).toHaveAttribute('data-layout', 'two-line')
            expect(screen.getByTestId('lb-compact-point-main').style.getPropertyValue('--led-pitch')).toBe('13px')
        })
    })

    it('has no history strips in the body', () => {
        renderView(baseStatus())
        expect(screen.queryByTestId('lb-history')).not.toBeInTheDocument()
    })

    it('renders one telemetry section with three phases per point', () => {
        renderView(baseStatus())
        expect(screen.getAllByTestId(/^fuse-phase-/)).toHaveLength(3)
        expect(screen.getByTestId('lb-compact-point-main')).toBeInTheDocument()
    })

    it('lists devices as chips and highlights a cut charger', () => {
        renderView(
            baseStatus({
                ev: [ev({ setpoint_a: 10, planned_target_a: 16, state: 'throttling' })],
                shed: [
                    {
                        load_id: 'water',
                        device_type: 'water_heater',
                        shed: true,
                        actively_shedding: false,
                        reason: 'Planned off',
                    },
                ],
            }),
        )
        const chips = screen.getAllByTestId('device-chip')
        expect(chips[0]).toHaveTextContent('Tesla•16→10 A')
        expect(chips[0]).toHaveAttribute('data-cut', 'true')
        expect(chips[1]).toHaveTextContent('water•OFF')
        expect(chips[1]).not.toHaveAttribute('data-cut')
    })

    it('marks an actively shed load, paused charger and capped battery as cut', () => {
        renderView(
            baseStatus({
                ev: [ev({ setpoint_a: null })],
                shed: [{ load_id: 'pool', device_type: 'other', shed: true, actively_shedding: true, reason: '' }],
                battery: { planned_w: 10000, cap_w: 7000, state: 'throttling', reason: 'capped', phases: [1, 2, 3] },
            }),
        )
        const chips = screen.getAllByTestId('device-chip')
        expect(chips.map((c) => c.textContent)).toEqual(['Tesla•PAUSED', 'Battery•10→7 kW', 'pool•SHED'])
        chips.forEach((c) => expect(c).toHaveAttribute('data-cut', 'true'))
    })

    it('hides an idle battery and wraps every chip in one row without an overflow count', () => {
        renderView(
            baseStatus({
                ev: [ev({ charger_id: 'a', charger_name: 'A' }), ev({ charger_id: 'b', charger_name: 'B' })],
                shed: [
                    { load_id: 'c', device_type: 'other', shed: false, reason: '' },
                    { load_id: 'd', device_type: 'other', shed: false, reason: '' },
                ],
                battery: { planned_w: 0, cap_w: 0, state: 'idle', reason: '', phases: [1, 2, 3] },
            }),
        )
        const chips = screen.getAllByTestId('device-chip')
        expect(chips).toHaveLength(4)
        expect(chips[0].parentElement).toHaveClass('flex-wrap')
        expect(screen.queryByText('+1')).not.toBeInTheDocument()
    })

    it('uses the short chip form: 1P tag, no measured draw or power source, fail-safe', () => {
        renderView(
            baseStatus({
                ev: [
                    ev({ setpoint_a: 6, planned_target_a: 8, measured_a: 5.4, relief_1p: true, phase_1_line: 2 }),
                    ev({
                        charger_id: 'b',
                        charger_name: 'Zoe',
                        setpoint_a: 6,
                        planned_target_a: 16,
                        state: 'stale_fallback',
                    }),
                ],
                shed: [
                    {
                        load_id: 'water',
                        device_type: 'water_heater',
                        shed: false,
                        reason: '',
                        power_w: 3000,
                        power_source: 'sensor',
                    },
                ],
            }),
        )
        const chips = screen.getAllByTestId('device-chip')
        expect(chips[0]).toHaveTextContent('Tesla•8→6 A1P L2')
        expect(chips[0]).not.toHaveTextContent(/draws/)
        expect(chips[1]).toHaveTextContent('Zoe•FAIL-SAFE 6 A')
        expect(chips[1]).toHaveAttribute('data-cut', 'true')
        expect(chips[2]).toHaveTextContent(/^water•ON$/)
    })

    it('keeps chips non-interactive, with the reason as a title and a dot for running devices', () => {
        renderView(
            baseStatus({
                ev: [
                    ev({
                        setpoint_a: 10,
                        planned_target_a: 16,
                        state: 'throttling',
                        reason: 'Throttled to relieve Grid L2',
                    }),
                    ev({ charger_id: 'b', charger_name: 'Zoe', setpoint_a: 10 }),
                ],
            }),
        )
        const chips = screen.getAllByTestId('device-chip')
        expect(chips[0].closest('button')).toBeNull()
        expect(chips[0]).toHaveAttribute('title', 'Throttled to relieve Grid L2')
        expect(chips[0].querySelector('.bg-lb-led')).toBeNull()
        expect(chips[1].querySelector('.bg-lb-led')).not.toBeNull()
    })

    it('says so when no loads are controlled', () => {
        renderView(baseStatus())
        expect(screen.getByText('No controlled loads')).toBeInTheDocument()
    })

    describe('point layout', () => {
        const point = (id: string, name: string) => ({
            id,
            name,
            position: 'grid' as const,
            rating_a: 16,
            phase_current_a: { '1': 3, '2': 4, '3': 5 },
            phase_headroom_a: { '1': 13, '2': 12, '3': 11 },
        })
        const withPoints = (n: number) =>
            baseStatus({
                points: ['Grid', 'House', 'Garage', 'Shed'].slice(0, n).map((name, i) => point(`p${i}`, name)),
            })

        it.each([1, 2, 3, 4])('stacks %i point(s) in one column, each in a corner frame', (n) => {
            renderView(withPoints(n))
            expect(screen.getByTestId('lb-compact-points')).toHaveClass('flex-col')
            expect(screen.getAllByTestId(/^lb-compact-point-/)).toHaveLength(n)
            // the corner frame replaces the point's own corner marks
            screen.getAllByTestId(/^lb-compact-point-/).forEach((el) => {
                expect(el.parentElement).toHaveClass('border-line/60')
                expect(el.querySelectorAll('span[style*="width: 7px"]')).toHaveLength(0)
            })
        })

        it('keeps the footer after the points', () => {
            renderView(withPoints(2))
            const points = screen.getByTestId('lb-compact-points')
            const button = screen.getByRole('button', { name: 'Details →' })
            expect(points.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
            expect(button.parentElement).toHaveClass('mt-auto')
        })
    })
})
