import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import LoadBalancerStatusCard from './LoadBalancerStatusCard'
import { Api, type LoadBalancerStatusResponse } from '../lib/api'

vi.mock('../lib/api', () => ({
    Api: {
        executor: {
            loadBalancerStatus: vi.fn(),
            loadBalancerHistory: vi.fn(),
        },
    },
}))

vi.mock('../lib/hooks', () => ({
    useSocket: vi.fn(),
}))

function renderCard() {
    vi.mocked(Api.executor.loadBalancerHistory).mockResolvedValue({ hours: 6, points: [], devices: [] })
    return render(
        <MemoryRouter>
            <LoadBalancerStatusCard />
        </MemoryRouter>,
    )
}

const base = (over: Partial<LoadBalancerStatusResponse> = {}): LoadBalancerStatusResponse => ({
    enabled: true,
    state: 'idle',
    reason: '',
    main_fuse_a: 20,
    phase_current_a: { 1: 5, 2: 5, 3: 5 },
    phase_headroom_a: {},
    ev: [],
    shed: [],
    ...over,
})

afterEach(() => {
    vi.useRealTimers()
    delete (Api as unknown as { config?: unknown }).config
})

describe('LoadBalancerStatusCard', () => {
    it('keeps current visible alongside live heat and trend', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(
            base({
                phase_current_a: { 1: 24, 2: 18, 3: 19 },
                phase_heat_percent: { 1: 32, 2: 10, 3: 0 },
                phase_heat_state: { 1: 'heating', 2: 'cooling', 3: 'cold' },
                fuse_safety_percent: 80,
            }),
        )
        renderCard()
        expect(await screen.findByText('WATCHING HEAT')).toBeInTheDocument()
        expect(screen.getByTestId('chart-live-l1')).toHaveTextContent('L1 24.0')
        const meter = screen.getByRole('meter', { name: 'L1 estimated fuse heat' })
        expect(meter).toHaveAttribute('aria-valuenow', '32')
        expect(meter).toHaveTextContent('32% ↑')
        expect(screen.getByTestId('chart-act-label')).toHaveTextContent('act 80%')
    })

    it('shows the off state as one line pointing to settings, without the freshness chip', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue({
            enabled: false,
            state: 'disabled',
            reason: 'Load balancing disabled or unconfigured',
            main_fuse_a: null,
            phase_current_a: {},
            phase_headroom_a: {},
            ev: [],
            shed: [],
        } as LoadBalancerStatusResponse)
        renderCard()
        expect(await screen.findByTestId('lb-disabled')).toHaveTextContent('Load balancing is off')
        expect(screen.getByRole('link', { name: 'Settings → Load Balancing' })).toHaveAttribute(
            'href',
            '/settings?tab=load-balancing',
        )
        expect(screen.getByTestId('fuse-badge')).toHaveTextContent('OFF')
        expect(screen.queryByTestId('lb-freshness')).not.toBeInTheDocument()
    })

    it('lists chargers in surplus mode while fuse protection is off', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue({
            enabled: false,
            state: 'disabled',
            reason: '',
            main_fuse_a: null,
            phase_current_a: {},
            phase_headroom_a: {},
            measured_surplus_kw: 2.4,
            ev: [
                {
                    charger_id: 'g',
                    charger_name: 'Garage EV',
                    setpoint_a: 8,
                    planned_target_a: null,
                    state: 'idle',
                    reason: '',
                    surplus_mode: true,
                    phase_mode: 1,
                },
            ],
            shed: [],
        } as LoadBalancerStatusResponse)
        renderCard()
        expect(await screen.findByText('Garage EV')).toBeInTheDocument()
        expect(screen.getByText(/2\.4 kW available/)).toBeInTheDocument()
    })

    it('explains a relief in the reason line, the badge and the cut charger chip', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(
            base({
                state: 'throttling',
                reason: 'Reduced 16A -> 10A (headroom -6.0A)',
                phase_current_a: { 1: 26, 2: 5, 3: 5 },
                ev: [
                    {
                        charger_id: 'goe',
                        charger_name: 'Garage EV',
                        setpoint_a: 10,
                        planned_target_a: 16,
                        state: 'throttling',
                        reason: 'Reduced 16A -> 10A (headroom -6.0A)',
                    },
                ],
            }),
        )
        renderCard()
        expect(await screen.findByText('RELIEVING')).toBeInTheDocument()
        expect(screen.getByTestId('lb-reason')).toHaveTextContent('Relieving')
        expect(screen.getByTestId('lb-reason')).toHaveTextContent('Garage EV throttled 16→10 A')
        const chip = screen.getByTestId('device-chip')
        expect(chip).toHaveTextContent('Garage EV')
        expect(chip).toHaveTextContent('16→10 A')
        expect(chip).toHaveAttribute('data-cut', 'true')
    })

    it('shows a distinct chip per charger', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(
            base({
                state: 'throttling',
                ev: [
                    {
                        charger_id: 'goe',
                        charger_name: 'Garage EV',
                        setpoint_a: 10,
                        planned_target_a: 16,
                        state: 'throttling',
                        reason: '',
                    },
                    {
                        charger_id: 'main_ev',
                        charger_name: 'Driveway EV',
                        setpoint_a: 16,
                        planned_target_a: 16,
                        state: 'idle',
                        reason: '',
                    },
                ],
            }),
        )
        renderCard()
        expect(await screen.findByText('Garage EV')).toBeInTheDocument()
        expect(screen.getByText('Driveway EV')).toBeInTheDocument()
        expect(screen.getAllByTestId('device-chip')).toHaveLength(2)
    })

    it('tags a 1-phase relief on the chip and names it once in the reason line', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(
            base({
                state: 'throttling',
                main_fuse_a: 16,
                phase_current_a: { 1: 8, 2: 8, 3: 17 },
                ev: [
                    {
                        charger_id: 'goe',
                        charger_name: 'Garage EV',
                        setpoint_a: 6,
                        planned_target_a: 8,
                        state: 'throttling',
                        reason: '1-phase on L1 — relieving L3',
                        phase_mode: 1,
                        relief_1p: true,
                        relief_reason: '1-phase on L1 — relieving L3',
                        phase_1_line: 1,
                    },
                ],
            }),
        )
        renderCard()
        expect(await screen.findByTestId('chip-tag')).toHaveTextContent('1P L1')
        expect(screen.getByTestId('lb-reason')).toHaveTextContent('Garage EV throttled 8→6 A on 1 phase')
    })

    it('does not mention routine off loads but names a load shed by the balancer', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(
            base({
                shed: [
                    {
                        load_id: 'main_tank',
                        device_type: 'water_heater',
                        shed: true,
                        actively_shedding: false,
                        reason: 'Planned off',
                    },
                ],
            }),
        )
        const first = renderCard()
        await screen.findByText('NOMINAL')
        expect(screen.getByTestId('lb-reason')).not.toHaveTextContent(/shed/i)
        first.unmount()

        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(
            base({
                state: 'shedding',
                phase_current_a: { 1: 5, 2: 25, 3: 5 },
                shed: [
                    {
                        load_id: 'main_tank',
                        device_type: 'water_heater',
                        shed: true,
                        actively_shedding: true,
                        reason: 'phase overloaded',
                    },
                ],
            }),
        )
        renderCard()
        await waitFor(() => expect(screen.getByTestId('lb-reason')).toHaveTextContent('main_tank shed'))
    })

    it('renders a throttled house battery chip with planned and capped kW', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(
            base({
                state: 'throttling',
                phase_current_a: { 1: 24, 2: 16, 3: 16 },
                battery: {
                    planned_w: 10000,
                    cap_w: 7000,
                    state: 'throttling',
                    reason: 'Battery: grid charge capped 10.0 -> 7.0 kW (headroom -4.0A)',
                    phases: [1, 2, 3],
                },
            }),
        )
        renderCard()
        const chip = await screen.findByTestId('device-chip')
        expect(chip).toHaveTextContent('Battery')
        expect(chip).toHaveTextContent('7 / 10 kW')
        expect(chip).toHaveAttribute('data-cut', 'true')
        expect(screen.queryByText('No controlled loads.')).not.toBeInTheDocument()
    })
})

describe('LoadBalancerStatusCard give-way strip', () => {
    it('orders chips by the configured give-way order and numbers them', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(
            base({
                ev: [
                    {
                        charger_id: 'tesla',
                        charger_name: 'Tesla',
                        setpoint_a: 10,
                        planned_target_a: 10,
                        state: 'idle',
                        reason: '',
                    },
                ],
                shed: [
                    { load_id: 'water', device_type: 'water_heater', shed: true, actively_shedding: false, reason: '' },
                ],
            }),
        )
        ;(Api as unknown as { config: () => Promise<unknown> }).config = vi.fn().mockResolvedValue({
            load_balancing: {
                give_way_order: [
                    { kind: 'shed', id: 'water' },
                    { kind: 'charger', id: 'tesla' },
                ],
            },
        })
        renderCard()
        await waitFor(() => {
            const chips = screen.getAllByTestId('device-chip')
            expect(chips[0]).toHaveTextContent(/^1water/)
            expect(chips[1]).toHaveTextContent(/^2Tesla/)
        })
    })

    it('opens the reason on hover, keyboard focus and tap and closes it on Escape', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(
            base({
                state: 'throttling',
                ev: [
                    {
                        charger_id: 'tesla',
                        charger_name: 'Tesla',
                        setpoint_a: 10,
                        planned_target_a: 16,
                        state: 'throttling',
                        reason: 'Throttled to relieve Grid L2',
                    },
                ],
            }),
        )
        renderCard()
        const chip = await screen.findByTestId('device-chip')
        expect(screen.queryByTestId('chip-popover')).not.toBeInTheDocument()

        fireEvent.pointerEnter(chip.parentElement!, { pointerType: 'mouse' })
        expect(screen.getByRole('tooltip')).toHaveTextContent('Throttled to relieve Grid L2')
        fireEvent.pointerLeave(chip.parentElement!, { pointerType: 'mouse' })
        expect(screen.queryByTestId('chip-popover')).not.toBeInTheDocument()

        fireEvent.click(chip) // tap
        expect(chip).toHaveAttribute('aria-describedby', screen.getByRole('tooltip').id)
        fireEvent.keyDown(document, { key: 'Escape' })
        expect(screen.queryByTestId('chip-popover')).not.toBeInTheDocument()

        fireEvent.click(chip)
        fireEvent.click(chip) // second tap closes
        expect(screen.queryByTestId('chip-popover')).not.toBeInTheDocument()

        fireEvent.focus(chip)
        expect(within(chip.parentElement!).getByRole('tooltip')).toBeInTheDocument()
    })
})

describe('LoadBalancerStatusCard freshness indicator (load-balancing-completion 8.3)', () => {
    const enabledStatus = () =>
        base({ reason: 'Within limits', tick_interval_s: 5, phase_current_a: { 1: 0.237, 2: 0.1, 3: 0.05 } })

    it('shows "updated Xs ago" with the tick and keeps it ticking', async () => {
        vi.useFakeTimers()
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(enabledStatus())
        renderCard()
        await act(async () => {
            await Promise.resolve()
        })
        expect(screen.getByTestId('lb-freshness')).toHaveTextContent('updated 0 s ago · tick 5 s')
        act(() => {
            vi.advanceTimersByTime(3000)
        })
        expect(screen.getByTestId('lb-freshness')).toHaveTextContent('updated 3 s ago')
        expect(screen.getByTestId('lb-freshness')).not.toHaveTextContent(/stale/)
    })

    it('flags staleness once the payload age materially exceeds the tick interval', async () => {
        vi.useFakeTimers()
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(enabledStatus())
        renderCard()
        await act(async () => {
            await Promise.resolve()
        })
        // tick_interval_s = 5 -> stale threshold max(3*5, 15) = 15s
        act(() => {
            vi.advanceTimersByTime(20000)
        })
        expect(screen.getByTestId('lb-freshness')).toHaveTextContent(/stale — last update 20 s ago/)
        expect(screen.getByTestId('fuse-badge')).toHaveTextContent('STALE')
    })

    it('re-reads the status over REST once the feed turns stale, and recovers', async () => {
        vi.useFakeTimers()
        vi.mocked(Api.executor.loadBalancerStatus).mockClear()
        vi.mocked(Api.executor.loadBalancerStatus).mockImplementation(() => Promise.resolve(enabledStatus()))
        renderCard()
        await act(async () => {
            await Promise.resolve()
        })
        expect(Api.executor.loadBalancerStatus).toHaveBeenCalledTimes(1)
        // tick 5 s -> stale after 15 s; the self-heal read then applies a fresh status.
        await act(async () => {
            vi.advanceTimersByTime(16_000)
        })
        expect(Api.executor.loadBalancerStatus).toHaveBeenCalledTimes(2)
        expect(screen.getByTestId('lb-freshness')).toHaveTextContent(/updated 0 s ago/)
        expect(screen.getByTestId('fuse-badge')).not.toHaveTextContent('STALE')
    })

    it('measures the age on the backend clock, whatever the browser clock says', async () => {
        vi.useFakeTimers()
        // Browser clock 10 minutes ahead of the backend that stamped the status.
        vi.setSystemTime(Date.parse('2026-12-09T12:10:00Z'))
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(
            base({
                tick_interval_s: 15,
                server_now: '2026-12-09T12:00:02Z',
                heat_sampled_at: '2026-12-09T12:00:00Z',
            }),
        )
        renderCard()
        await act(async () => {
            await Promise.resolve()
        })
        expect(screen.getByTestId('lb-freshness')).toHaveTextContent('updated 2 s ago')
        expect(screen.getByTestId('fuse-badge')).not.toHaveTextContent('STALE')
        act(() => {
            vi.advanceTimersByTime(50_000)
        })
        expect(screen.getByTestId('lb-freshness')).toHaveTextContent(/stale — last update 52 s ago/)
    })

    it('fetches the history for the selected range and refetches on change', async () => {
        vi.mocked(Api.executor.loadBalancerStatus).mockResolvedValue(enabledStatus())
        renderCard()
        await screen.findByText('NOMINAL')
        await waitFor(() => expect(Api.executor.loadBalancerHistory).toHaveBeenCalledWith(6))
        fireEvent.click(screen.getByRole('button', { name: '24H' }))
        await waitFor(() => expect(Api.executor.loadBalancerHistory).toHaveBeenCalledWith(24))
        expect(screen.getByRole('button', { name: '24H' })).toHaveAttribute('aria-pressed', 'true')
    })
})
