import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import FuseStatusChip from './FuseStatusChip'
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
            <FuseStatusChip status={status} />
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

    it('puts Details next to the chips in the footer', () => {
        renderView(baseStatus({ ev: [ev()] }))
        const link = screen.getByRole('link', { name: 'Details →' })
        expect(link.parentElement).toContainElement(screen.getByTestId('device-chip'))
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

    it('shows NOMINAL with an OK point and links to the Executor page', () => {
        renderView(baseStatus({ phase_current_a: { '1': 4, '2': 6.5, '3': 3 } }))
        expect(screen.getByTestId('fuse-badge')).toHaveTextContent('NOMINAL')
        expect(screen.getByTestId('fuse-point-badge')).toHaveTextContent('[ OK ]')
        expect(screen.getByTestId('fuse-amps-2')).toHaveTextContent('6.5 A')
        expect(screen.getByRole('link', { name: 'Details →' })).toHaveAttribute('href', '/executor')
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
        expect(screen.queryByRole('button')).not.toBeInTheDocument()
        expect(chips[0]).toHaveAttribute('title', 'Throttled to relieve Grid L2')
        expect(chips[0].querySelector('.bg-lb-led')).toBeNull()
        expect(chips[1].querySelector('.bg-lb-led')).not.toBeNull()
    })

    it('says so when no loads are controlled', () => {
        renderView(baseStatus())
        expect(screen.getByText('No controlled loads')).toBeInTheDocument()
    })
})
