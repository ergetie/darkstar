import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import EVChargingCard from './EVChargingCard'
import { Api } from '../lib/api'
import { defaultReadyByDate } from '../lib/evGoal'
import { advancedFieldList } from '../pages/settings/types'
import type { ConfigResponse, EVChargerState, LoadBalancerEvStatus, LoadBalancerStatusResponse } from '../lib/api'

vi.mock('../lib/api', () => ({
    Api: {
        ev: {
            setSchedule: vi.fn(),
            manualCharge: { stop: vi.fn().mockResolvedValue({ success: true, was_active: true }) },
        },
    },
}))

vi.mock('../lib/useToast', () => ({
    useToast: () => ({ toast: vi.fn() }),
}))

function baseCharger(overrides: Partial<EVChargerState> = {}): EVChargerState {
    return {
        id: 'ev1',
        name: 'Tesla',
        plugged_in: true,
        soc_percent: 50,
        power_kw: 0,
        target_soc_percent: 80,
        ready_by: '07:00',
        repeat: 'daily',
        ready_by_date: null,
        deadline: null,
        required_kwh: 10,
        delivered_kwh: 2,
        remaining_kwh: 8,
        planned_by_day: [],
        keep_on_after_target: false,
        ha_ready_by_entity: null,
        ha_target_soc_entity: null,
        type: 'current',
        n_days: null,
        status: 'on_track',
        source: 'api',
        externally_controlled: false,
        last_updated: null,
        last_planned_at: null,
        ...overrides,
    }
}

function baseEvStatus(overrides: Partial<LoadBalancerEvStatus> = {}): LoadBalancerEvStatus {
    return {
        charger_id: 'ev1',
        charger_name: 'Tesla',
        setpoint_a: null,
        planned_target_a: null,
        state: 'idle',
        reason: '',
        ...overrides,
    }
}

function baseLoadBalancing(ev: LoadBalancerEvStatus[]): LoadBalancerStatusResponse {
    return {
        enabled: true,
        state: 'idle',
        reason: '',
        main_fuse_a: null,
        phase_current_a: {},
        phase_headroom_a: {},
        ev,
        shed: [],
    }
}

function renderCard(
    charger: EVChargerState,
    config: ConfigResponse = {},
    onRefresh: () => Promise<void> = async () => {},
) {
    return render(
        <MemoryRouter>
            <EVChargingCard charger={charger} config={config} loadBalancing={null} onRefresh={onRefresh} />
        </MemoryRouter>,
    )
}

describe('EVChargingCard goal display', () => {
    it('shows the goal pill and status chip when the charger has a goal', () => {
        renderCard(baseCharger())
        expect(screen.getByTestId('ev-goal-pill')).toHaveTextContent('By 07:00 · Daily')
        expect(screen.getByText('ON TRACK')).toBeInTheDocument()
        expect(screen.queryByText('SET GOAL')).not.toBeInTheDocument()
    })

    it('folds the progress into the readout row without repeating the SoC to target line', () => {
        renderCard(baseCharger({ soc_percent: 44, target_soc_percent: 80, delivered_kwh: 1.2, required_kwh: 12.4 }))
        const readout = screen.getByTestId('ev-readout')
        expect(readout).toContainElement(screen.getByTestId('ev-progress'))
        expect(screen.getByTestId('ev-progress')).toHaveTextContent(/^\d+% of goal$/)
        expect(screen.queryByText('44% to 80%')).not.toBeInTheDocument()
        expect(screen.queryByText(/Drag to change the target/)).not.toBeInTheDocument()
    })

    it('puts delivered today and remaining need on one line', () => {
        renderCard(baseCharger({ delivered_kwh: 1.2, required_kwh: 12.4, remaining_kwh: 11.2 }))
        const values = screen.getByTestId('ev-plan-values')
        expect(values).toHaveTextContent('Delivered Today1.2 kWhRemaining Need11.2 kWh')
        expect(values.className).toContain('justify-between')
        expect(values.querySelector('.block')).toBeNull()
    })

    it('shows SET GOAL and no phantom goal when target_soc_percent is null', () => {
        renderCard(baseCharger({ target_soc_percent: null, ready_by: null }))
        expect(screen.getByTestId('ev-goal-pill')).toHaveTextContent('Set goal')
        expect(screen.getByText('NO GOAL')).toBeInTheDocument()
        expect(screen.queryByText(/On track/i)).not.toBeInTheDocument()
        expect(screen.getByTestId('ev-target')).toHaveTextContent('—')
        expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', 'No target set')
    })

    it('shows the one-off date, keep-on and surplus state in the footer', () => {
        renderCard(baseCharger({ repeat: 'none', ready_by_date: '2026-12-24', keep_on_after_target: true }), {
            executor: { excess_pv: { priority: [{ type: 'ev', charger_id: 'ev1' }] } },
        })
        expect(screen.getByTestId('ev-once-date')).toHaveTextContent('Once (2026-12-24)')
        expect(screen.getByTestId('ev-keep-on')).toHaveTextContent('Keep on')
        expect(screen.getByTestId('ev-surplus-chip')).toHaveTextContent('Surplus PV')
    })

    it('lights the SoC cells and outlines the target cell', () => {
        renderCard(baseCharger({ soc_percent: 44, target_soc_percent: 80 }))
        const cells = screen.getByTestId('ev-target-bar').querySelectorAll('[data-state]')
        expect(cells).toHaveLength(20)
        expect([...cells].filter((c) => c.getAttribute('data-state') === 'lit')).toHaveLength(9)
        const target = screen.getByTestId('ev-target-bar').querySelector('[data-target="true"]')
        expect(cells[15]).toBe(target)
    })
})

describe('EVChargingCard unreachable charger', () => {
    it('shows "Charger unreachable" instead of Plugged/Away', () => {
        renderCard(baseCharger({ unreachable: true }))
        expect(screen.getByText(/Charger unreachable/)).toBeInTheDocument()
        expect(screen.queryByText(/Plugged/)).not.toBeInTheDocument()
    })

    it('shows Plugged when reachable', () => {
        renderCard(baseCharger({ unreachable: false }))
        expect(screen.getByText(/Plugged/)).toBeInTheDocument()
        expect(screen.queryByText(/Charger unreachable/)).not.toBeInTheDocument()
    })
})

describe('EVChargingCard balancer badge (7.6)', () => {
    it('shows Throttling (not throttled) when the balancer reports throttling', () => {
        renderCard(baseCharger())
        render(
            <MemoryRouter>
                <EVChargingCard
                    charger={baseCharger()}
                    config={{}}
                    loadBalancing={baseLoadBalancing([baseEvStatus({ state: 'throttling' })])}
                    onRefresh={async () => {}}
                />
            </MemoryRouter>,
        )
        expect(screen.getAllByText(/THROTTLING BY LOAD BALANCER/i).length).toBeGreaterThan(0)
    })

    it('shows the stale_fallback fail-safe badge, never "ON TRACK"', () => {
        render(
            <MemoryRouter>
                <EVChargingCard
                    charger={baseCharger()}
                    config={{}}
                    loadBalancing={baseLoadBalancing([baseEvStatus({ state: 'stale_fallback' })])}
                    onRefresh={async () => {}}
                />
            </MemoryRouter>,
        )
        expect(screen.getByText(/LOAD BALANCER FAIL-SAFE/i)).toBeInTheDocument()
        expect(screen.queryByText(/^ON TRACK$/i)).not.toBeInTheDocument()
    })

    it('shows the paused badge distinctly', () => {
        render(
            <MemoryRouter>
                <EVChargingCard
                    charger={baseCharger()}
                    config={{}}
                    loadBalancing={baseLoadBalancing([baseEvStatus({ state: 'paused' })])}
                    onRefresh={async () => {}}
                />
            </MemoryRouter>,
        )
        expect(screen.getByText(/PAUSED BY LOAD BALANCER/i)).toBeInTheDocument()
    })
})

describe('EVChargingCard settings link (7.7)', () => {
    it('links to the Excess PV priority field on the Advanced tab via a React Router Link', () => {
        renderCard(baseCharger({ type: 'current' }))
        fireEvent.click(screen.getByTestId('ev-goal-pill'))
        const link = screen.getByRole('link', { name: /add this charger to Excess PV priority/i })
        expect(link).toHaveAttribute('href', '/settings?tab=advanced&field=executor.excess_pv.priority')
    })

    it('points at a field that really lives on the Advanced tab', () => {
        expect(advancedFieldList.some((f) => f.key === 'executor.excess_pv.priority')).toBe(true)
    })
})

describe('EVChargingCard at-risk goal (fix-ev-current-charger-control 5.3)', () => {
    it('shows AT RISK with the undelivered kWh, ready-by time and reason', () => {
        const deadline = new Date(2026, 8, 23, 18, 30).toISOString()
        renderCard(
            baseCharger({
                status: 'at_risk',
                deadline,
                shortfall_kwh: 0.6,
                shortfall_reason: 'grid_limit',
                max_import_kw: 8,
            }),
        )
        expect(screen.getByText('AT RISK')).toBeInTheDocument()
        expect(screen.queryByText('ON TRACK')).not.toBeInTheDocument()
        expect(screen.getByTestId('ev-shortfall')).toHaveTextContent(
            "0.6 kWh won't be delivered by 18:30 — grid limit (8 kW) leaves no room",
        )
    })

    it('explains a too-close ready-by and a cost trade-off', () => {
        const { unmount } = renderCard(
            baseCharger({ status: 'at_risk', shortfall_kwh: 1.2, shortfall_reason: 'deadline_too_close' }),
        )
        expect(screen.getByTestId('ev-shortfall')).toHaveTextContent('ready-by too close')
        unmount()
        renderCard(baseCharger({ status: 'at_risk', shortfall_kwh: 1.2, shortfall_reason: 'cost_tradeoff' }))
        expect(screen.getByTestId('ev-shortfall')).toHaveTextContent('cheaper to miss than to charge')
    })

    it('shows no shortfall line while on track', () => {
        renderCard(baseCharger())
        expect(screen.getByText('ON TRACK')).toBeInTheDocument()
        expect(screen.queryByTestId('ev-shortfall')).not.toBeInTheDocument()
    })
})

describe('EVChargingCard manual charge line', () => {
    it('shows "Manual charge → X%" with Stop when active', async () => {
        const onRefresh = vi.fn().mockResolvedValue(undefined)
        render(
            <MemoryRouter>
                <EVChargingCard
                    charger={baseCharger({
                        manual_charge: { target_soc: 80, current_a: null, started_at: '2026-09-24T10:00:00+02:00' },
                    })}
                    config={{}}
                    loadBalancing={null}
                    onRefresh={onRefresh}
                />
            </MemoryRouter>,
        )
        expect(screen.getByTestId('ev-manual-charge')).toHaveTextContent('Manual charge → 80%')

        fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
        await waitFor(() => expect(onRefresh).toHaveBeenCalled())
        expect(Api.ev.manualCharge.stop).toHaveBeenCalledWith('ev1')
    })

    it('shows no manual charge line when inactive', () => {
        renderCard(baseCharger({ manual_charge: null }))
        expect(screen.queryByTestId('ev-manual-charge')).not.toBeInTheDocument()
    })
})

describe('EVChargingCard planned per day', () => {
    function isoOffset(days: number): string {
        const d = new Date()
        d.setDate(d.getDate() + days)
        const pad = (n: number) => String(n).padStart(2, '0')
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    }

    it('renders known days solid and estimated days de-emphasised with "est."', () => {
        const today = isoOffset(0)
        const d1 = isoOffset(1)
        const d2 = isoOffset(2)
        renderCard(
            baseCharger({
                planned_by_day: [
                    { date: today, kwh: 0, basis: 'known' },
                    { date: d1, kwh: 8, basis: 'known' },
                    { date: d2, kwh: 14, basis: 'estimated' },
                ],
            }),
        )
        expect(screen.getByText('Planned per day')).toBeInTheDocument()
        expect(screen.queryByText('Upcoming Daily Quotas')).not.toBeInTheDocument()

        const todayChip = screen.getByTestId(`planned-day-${today}`)
        const d1Chip = screen.getByTestId(`planned-day-${d1}`)
        const d2Chip = screen.getByTestId(`planned-day-${d2}`)
        expect(todayChip.className).toContain('text-accent')
        expect(todayChip.className).not.toContain('opacity-60')
        expect(d1Chip.className).not.toContain('opacity-60')
        expect(d1Chip.textContent).not.toContain('est.')
        expect(d2Chip.className).toContain('opacity-60')
        expect(d2Chip.textContent).toContain('est.')
        expect(d2Chip.getAttribute('title')).toMatch(/forecast prices/i)
        expect(screen.getAllByText('est.')).toHaveLength(1)
    })

    it('hides the section when planned_by_day is empty', () => {
        renderCard(baseCharger({ planned_by_day: [] }))
        expect(screen.queryByText('Planned per day')).not.toBeInTheDocument()
    })

    it('hides the section when planned_by_day is absent', () => {
        renderCard(baseCharger({ planned_by_day: undefined }))
        expect(screen.queryByText('Planned per day')).not.toBeInTheDocument()
    })
})

describe('EVChargingCard disabled charger', () => {
    it('shows the disabled reason instead of hiding the charger', () => {
        renderCard(baseCharger({ disabled_reason: 'Configure phases for Garage EV to enable planning' }))
        expect(screen.getByTestId('ev-disabled-reason')).toHaveTextContent(
            'Planning disabled: Configure phases for Garage EV to enable planning',
        )
    })

    it('shows no disabled notice for an enabled charger', () => {
        renderCard(baseCharger({ disabled_reason: null }))
        expect(screen.queryByTestId('ev-disabled-reason')).not.toBeInTheDocument()
    })
})

describe('EVChargingCard stale SoC (ev-soc-staleness)', () => {
    it('shows SOC UNAVAILABLE with the age of the last reading', () => {
        renderCard(
            baseCharger({ status: 'soc_unavailable', soc_percent: null, soc_status: 'stale', soc_age_minutes: 42.3 }),
        )
        expect(screen.getByText('SOC UNAVAILABLE')).toBeInTheDocument()
        expect(screen.getByTestId('ev-soc-unavailable')).toHaveTextContent(
            'No SoC reading for 42 min — goal charging paused',
        )
    })

    it('handles no reading since startup', () => {
        renderCard(baseCharger({ status: 'soc_unavailable', soc_percent: null, soc_age_minutes: null }))
        expect(screen.getByTestId('ev-soc-unavailable')).toHaveTextContent('No SoC reading since startup')
    })

    it('shows no warning for a live SoC', () => {
        renderCard(baseCharger({ soc_status: 'live' }))
        expect(screen.queryByTestId('ev-soc-unavailable')).not.toBeInTheDocument()
    })
})

describe('EVChargingCard goal menu', () => {
    const openMenu = () => fireEvent.click(screen.getByTestId('ev-goal-pill'))

    it('offers all five repeat options, ready-by, keep-on and clear, and returns focus to the pill on Escape', () => {
        renderCard(baseCharger())
        const pill = screen.getByTestId('ev-goal-pill')
        expect(screen.queryByTestId('ev-goal-menu')).not.toBeInTheDocument()
        openMenu()
        const menu = screen.getByTestId('ev-goal-menu')
        expect(
            within(menu)
                .getAllByRole('radio')
                .map((r) => r.textContent),
        ).toEqual(['Once', 'Daily', 'Weekdays', 'Weekends', 'Every N days'])
        expect(within(menu).getByDisplayValue('07:00')).toBeInTheDocument()
        expect(within(menu).getByRole('switch')).toBeInTheDocument()
        expect(within(menu).getByText('Clear goal')).toBeInTheDocument()
        fireEvent.keyDown(document, { key: 'Escape' })
        expect(screen.queryByTestId('ev-goal-menu')).not.toBeInTheDocument()
        expect(pill).toHaveFocus()
    })

    it('closes on a pointer press outside', () => {
        renderCard(baseCharger())
        openMenu()
        fireEvent.pointerDown(document.body)
        expect(screen.queryByTestId('ev-goal-menu')).not.toBeInTheDocument()
    })

    it('shows the date for Once and the 2-7 interval for Every N days', () => {
        renderCard(baseCharger({ repeat: 'none', ready_by_date: '2026-12-24' }))
        openMenu()
        const menu = screen.getByTestId('ev-goal-menu')
        expect(within(menu).getByDisplayValue('2026-12-24')).toBeInTheDocument()
        fireEvent.click(within(menu).getByRole('radio', { name: 'Every N days' }))
        const select = within(menu).getByRole('combobox')
        expect([...select.querySelectorAll('option')].map((o) => o.value)).toEqual(['2', '3', '4', '5', '6', '7'])
    })

    it('saves the whole goal from the draft, including keep-on at a target below 100%', async () => {
        vi.mocked(Api.ev.setSchedule).mockClear()
        vi.mocked(Api.ev.setSchedule).mockResolvedValue({} as never)
        renderCard(baseCharger({ target_soc_percent: 80, keep_on_after_target: false }))
        openMenu()
        fireEvent.click(screen.getByRole('switch'))
        fireEvent.click(screen.getByRole('radio', { name: 'Weekdays' }))
        fireEvent.click(screen.getByText('Save goal'))
        await waitFor(() =>
            expect(Api.ev.setSchedule).toHaveBeenCalledWith('ev1', {
                target_soc_percent: 80,
                ready_by: '07:00',
                repeat: 'weekdays',
                ready_by_date: null,
                n_days: null,
                keep_on_after_target: true,
            }),
        )
        expect(screen.queryByTestId('ev-goal-menu')).not.toBeInTheDocument()
    })

    it('refuses a one-off goal whose deadline is in the past', () => {
        vi.mocked(Api.ev.setSchedule).mockClear()
        renderCard(baseCharger({ repeat: 'none', ready_by_date: '2020-01-01' }))
        openMenu()
        fireEvent.change(screen.getByDisplayValue(/^\d{4}-\d{2}-\d{2}$/), { target: { value: '2020-01-01' } })
        fireEvent.click(screen.getByText('Save goal'))
        expect(screen.getByRole('alert')).toHaveTextContent('deadline in the future')
        expect(Api.ev.setSchedule).not.toHaveBeenCalled()
    })

    it('moves a stale one-off date to the next deadline when the menu opens', () => {
        renderCard(baseCharger({ repeat: 'none', ready_by_date: '2020-01-01' }))
        openMenu()
        expect(screen.getByDisplayValue(defaultReadyByDate(new Date(), '07:00'))).toBeInTheDocument()
    })

    it('creates a goal from the menu when none is set, and has no Clear action', () => {
        renderCard(baseCharger({ target_soc_percent: null, ready_by: null, repeat: null }))
        openMenu()
        expect(screen.queryByText('Clear goal')).not.toBeInTheDocument()
        expect(screen.getByTestId('ev-goal-target')).toHaveTextContent('80%')
    })

    it('clears the goal after confirmation', async () => {
        vi.mocked(Api.ev.setSchedule).mockClear()
        vi.mocked(Api.ev.setSchedule).mockResolvedValue({} as never)
        vi.spyOn(window, 'confirm').mockReturnValue(true)
        renderCard(baseCharger())
        openMenu()
        fireEvent.click(screen.getByText('Clear goal'))
        await waitFor(() => expect(Api.ev.setSchedule).toHaveBeenCalledWith('ev1', { target_soc_percent: null }))
    })

    it('does not clear when the confirmation is declined', () => {
        vi.mocked(Api.ev.setSchedule).mockClear()
        vi.spyOn(window, 'confirm').mockReturnValue(false)
        renderCard(baseCharger())
        openMenu()
        fireEvent.click(screen.getByText('Clear goal'))
        expect(Api.ev.setSchedule).not.toHaveBeenCalled()
    })

    it('shows surplus PV on, off with a settings link, and the binary note', () => {
        const { unmount } = renderCard(baseCharger(), {
            executor: { excess_pv: { priority: [{ type: 'ev', charger_id: 'ev1' }] } },
        })
        openMenu()
        expect(screen.getByTestId('ev-surplus-pv')).toHaveAttribute('data-state', 'on')
        expect(screen.queryByRole('link')).not.toBeInTheDocument()
        unmount()
        const second = renderCard(baseCharger({ type: 'binary' }))
        openMenu()
        expect(screen.getByTestId('ev-surplus-pv')).toHaveAttribute('data-state', 'binary')
        second.unmount()
        renderCard(baseCharger())
        openMenu()
        expect(screen.getByTestId('ev-surplus-pv')).toHaveAttribute('data-state', 'off')
    })
})

describe('EVChargingCard target bar saves', () => {
    function mockBar() {
        const bar = screen.getByTestId('ev-target-bar')
        bar.getBoundingClientRect = () => ({
            left: 0,
            width: 200,
            top: 0,
            height: 12,
            right: 200,
            bottom: 12,
            x: 0,
            y: 0,
            toJSON: () => ({}),
        })
        return bar
    }

    it('saves once on release with the whole existing goal, not per drag step', async () => {
        vi.mocked(Api.ev.setSchedule).mockClear()
        vi.mocked(Api.ev.setSchedule).mockResolvedValue({} as never)
        renderCard(baseCharger({ target_soc_percent: 80, repeat: 'weekdays', keep_on_after_target: true }))
        const bar = mockBar()
        fireEvent.pointerDown(bar, { clientX: 150, button: 0 }) // cell 15 -> 75
        expect(screen.getByTestId('ev-target')).toHaveTextContent('75%')
        fireEvent.pointerMove(bar, { clientX: 170 }) // 85
        fireEvent.pointerMove(bar, { clientX: 185 }) // 95
        expect(screen.getByTestId('ev-target')).toHaveTextContent('95%')
        expect(Api.ev.setSchedule).not.toHaveBeenCalled()
        fireEvent.pointerUp(bar)
        await waitFor(() => expect(Api.ev.setSchedule).toHaveBeenCalledTimes(1))
        expect(Api.ev.setSchedule).toHaveBeenCalledWith('ev1', {
            target_soc_percent: 95,
            ready_by: '07:00',
            repeat: 'weekdays',
            ready_by_date: null,
            n_days: null,
            keep_on_after_target: true,
        })
    })

    it('gives a one-off goal with a stale date a fresh deadline when the bar changes the target', async () => {
        vi.mocked(Api.ev.setSchedule).mockClear()
        vi.mocked(Api.ev.setSchedule).mockResolvedValue({} as never)
        renderCard(baseCharger({ repeat: 'none', ready_by_date: '2020-01-01' }))
        const bar = mockBar()
        fireEvent.pointerDown(bar, { clientX: 100, button: 0 })
        fireEvent.pointerUp(bar)
        await waitFor(() => expect(Api.ev.setSchedule).toHaveBeenCalled())
        expect(vi.mocked(Api.ev.setSchedule).mock.calls[0][1]).toMatchObject({
            ready_by_date: defaultReadyByDate(new Date(), '07:00'),
        })
    })

    it('never sets a target below 10%', async () => {
        vi.mocked(Api.ev.setSchedule).mockClear()
        vi.mocked(Api.ev.setSchedule).mockResolvedValue({} as never)
        renderCard(baseCharger())
        const bar = mockBar()
        fireEvent.pointerDown(bar, { clientX: 1, button: 0 })
        fireEvent.pointerUp(bar)
        await waitFor(() => expect(Api.ev.setSchedule).toHaveBeenCalled())
        expect(vi.mocked(Api.ev.setSchedule).mock.calls[0][1]).toMatchObject({ target_soc_percent: 10 })
    })

    it('with no goal saves the 07:00 once default with today or tomorrow as the date', async () => {
        vi.mocked(Api.ev.setSchedule).mockClear()
        vi.mocked(Api.ev.setSchedule).mockResolvedValue({} as never)
        renderCard(baseCharger({ target_soc_percent: null, ready_by: null, repeat: null }))
        const bar = mockBar()
        fireEvent.pointerDown(bar, { clientX: 160, button: 0 })
        fireEvent.pointerUp(bar)
        await waitFor(() => expect(Api.ev.setSchedule).toHaveBeenCalledTimes(1))
        const body = vi.mocked(Api.ev.setSchedule).mock.calls[0][1] as Record<string, unknown>
        expect(body).toMatchObject({
            target_soc_percent: 80,
            ready_by: '07:00',
            repeat: 'none',
            n_days: null,
            keep_on_after_target: false,
        })
        expect(body.ready_by_date).toBe(defaultReadyByDate(new Date(), '07:00'))
    })

    it('reverts and shows the error when the save fails', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined)
        vi.mocked(Api.ev.setSchedule).mockRejectedValue(new Error('deadline must be in the future'))
        renderCard(baseCharger({ target_soc_percent: 80 }))
        const bar = mockBar()
        fireEvent.pointerDown(bar, { clientX: 100, button: 0 })
        fireEvent.pointerUp(bar)
        expect(await screen.findByTestId('ev-save-error')).toHaveTextContent('deadline must be in the future')
        expect(screen.getByTestId('ev-target')).toHaveTextContent('80%')
    })

    it('shows the saving state until the refetch lands, then the re-planning state from the server', async () => {
        let release: () => void = () => {}
        vi.mocked(Api.ev.setSchedule).mockResolvedValue({} as never)
        const onRefresh = vi.fn(() => new Promise<void>((resolve) => (release = resolve)))
        renderCard(baseCharger({ target_soc_percent: 80 }), {}, onRefresh)
        const bar = mockBar()
        fireEvent.pointerDown(bar, { clientX: 100, button: 0 })
        fireEvent.pointerUp(bar)
        expect(await screen.findByText('SAVING…')).toBeInTheDocument()
        expect(screen.getByTestId('ev-target')).toHaveTextContent('50%')
        release()
        await waitFor(() => expect(screen.queryByText('SAVING…')).not.toBeInTheDocument())
    })
})

describe('EVChargingCard layout', () => {
    it('pins the footer to the bottom of the card', () => {
        renderCard(baseCharger())
        expect(screen.getByTestId('ev-card-footer').className).toMatch(/mt-auto/)
        expect(screen.getByTestId('ev-card-footer').className).toMatch(/shrink-0/)
    })
})
