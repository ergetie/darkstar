import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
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

function renderView(status: LoadBalancerStatusResponse | null) {
    return render(
        <MemoryRouter>
            <LoadBalancerCompactView status={status} />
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
    it('shows a radar callout, hides the raw heat line and reports stale readings', () => {
        renderView(
            baseStatus({
                phase_heat_percent: { 1: 0, 2: 10, 3: 0 },
                phase_heat_state: { 1: 'stale', 2: 'cooling', 3: 'cold' },
                fuse_safety_percent: 80,
                reason: 'Fuse heat: L1 0%, L2 10%, L3 0%; safety 80%',
            }),
        )
        expect(screen.getByTestId('fuse-badge')).toHaveTextContent('STALE')
        expect(screen.getByTestId('fuse-radar-callout')).toHaveTextContent('STALE')
        expect(screen.queryByText(/^Fuse heat:/)).not.toBeInTheDocument()
        expect(screen.getByRole('img', { name: /L2 5\.0 A, heat 10%/ })).toBeInTheDocument()
    })

    it('shows a loading placeholder while status is null', () => {
        renderView(null)
        expect(screen.getByText(/Loading load balancer status/)).toBeInTheDocument()
    })

    it('shows NOMINAL with the free amps of the worst phase and links to the Executor page', () => {
        renderView(baseStatus({ phase_current_a: { '1': 4, '2': 6.5, '3': 3 } }))
        expect(screen.getByTestId('fuse-badge')).toHaveTextContent('NOMINAL')
        expect(screen.getByTestId('fuse-radar-callout')).toHaveTextContent('L2 · 13.5 A FREE')
        expect(screen.getByRole('link', { name: 'Details →' })).toHaveAttribute('href', '/executor')
    })

    it('shows RELIEVING while the balancer intervenes and keeps the reason accessible', () => {
        renderView(baseStatus({ state: 'throttling', reason: 'Reduced 16A -> 10A (headroom -6.0A)' }))
        expect(screen.getByTestId('fuse-badge')).toHaveTextContent('RELIEVING')
        expect(screen.getByText(/Reduced 16A -> 10A/)).toBeInTheDocument()
    })

    it('shows WATCHING HEAT while a phase heats up without intervention', () => {
        renderView(
            baseStatus({
                phase_heat_percent: { 1: 5, 2: 50, 3: 5 },
                phase_heat_state: { 1: 'cold', 2: 'heating', 3: 'cold' },
                fuse_safety_percent: 80,
            }),
        )
        expect(screen.getByTestId('fuse-badge')).toHaveTextContent('WATCHING HEAT')
        expect(screen.getByTestId('fuse-radar-callout')).toHaveTextContent('L2 · HEAT 50%')
    })

    it('calls out amps over the rating and heat', () => {
        renderView(
            baseStatus({
                main_fuse_a: 16,
                phase_current_a: { '1': 4, '2': 17.5, '3': 2 },
                phase_heat_percent: { 1: 0, 2: 50, 3: 0 },
                phase_heat_state: { 1: 'cold', 2: 'heating', 3: 'cold' },
            }),
        )
        expect(screen.getByTestId('fuse-radar-callout')).toHaveTextContent('L2 · +1.5 A OVER · HEAT 50%')
    })

    it('draws no heat arc for a heat of zero', () => {
        const { container } = renderView(baseStatus({ phase_heat_percent: { 1: 0, 2: 0, 3: 0 } }))
        // only the three faint tracks, no coloured arc layers
        expect(container.querySelectorAll('path')).toHaveLength(3)
    })

    it('renders one radar per point', () => {
        renderView(baseStatus())
        expect(screen.getAllByTestId('fuse-radar')).toHaveLength(1)
        expect(screen.getByText('L1', { selector: 'text' })).toBeInTheDocument()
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
        expect(chips[0]).toHaveTextContent('Tesla16→10 A')
        expect(chips[0]).toHaveAttribute('data-cut', 'true')
        expect(chips[1]).toHaveTextContent('waterOFF')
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
        expect(chips.map((c) => c.textContent)).toEqual(['TeslaPAUSED', 'Battery10→7 kW', 'poolSHED'])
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
        expect(chips[0].parentElement?.parentElement).toHaveClass('flex-wrap')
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
        expect(chips[0]).toHaveTextContent('Tesla8→6 A1P L2')
        expect(chips[0]).not.toHaveTextContent(/draws/)
        expect(chips[1]).toHaveTextContent('ZoeFAIL-SAFE 6 A')
        expect(chips[1]).toHaveAttribute('data-cut', 'true')
        expect(chips[2]).toHaveTextContent(/^waterON$/)
    })

    it('shows the reason in a popover on hover, focus and tap', () => {
        renderView(
            baseStatus({
                ev: [
                    ev({
                        setpoint_a: 10,
                        planned_target_a: 16,
                        state: 'throttling',
                        reason: 'Throttled to relieve Grid L2',
                    }),
                ],
            }),
        )
        const chip = screen.getByTestId('device-chip')
        fireEvent.pointerEnter(chip.parentElement!, { pointerType: 'mouse' })
        expect(screen.getByRole('tooltip')).toHaveTextContent('Throttled to relieve Grid L2')
        fireEvent.pointerLeave(chip.parentElement!, { pointerType: 'mouse' })
        expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
        fireEvent.focus(chip)
        expect(screen.getByRole('tooltip')).toBeInTheDocument()
        fireEvent.blur(chip)
        fireEvent.click(chip)
        expect(screen.getByRole('tooltip')).toBeInTheDocument()
    })
})
