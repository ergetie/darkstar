import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import LoadBalancerPanel from './LoadBalancerPanel'
import { panelFixtures, type PanelFixture } from '../lib/loadBalancerFixtures'

const NOW = Date.parse('2026-12-09T12:00:00Z')
const fixtures = panelFixtures(NOW)
const fixture = (key: string): PanelFixture => fixtures.find((f) => f.key === key)!

function renderPanel(f: PanelFixture, over: Partial<Parameters<typeof LoadBalancerPanel>[0]> = {}) {
    const onHoursChange = vi.fn()
    const view = render(
        <MemoryRouter>
            <LoadBalancerPanel
                status={f.status}
                history={f.history}
                hours={6}
                onHoursChange={onHoursChange}
                nowMs={NOW}
                axisEndMs={NOW}
                ageSeconds={6}
                feedStale={false}
                timeZone="Europe/Stockholm"
                {...over}
            />
        </MemoryRouter>,
    )
    return { ...view, onHoursChange }
}

describe('LoadBalancerPanel relieving', () => {
    it('shows badge, freshness chip, reason line and one row per point', () => {
        renderPanel(fixture('relieving'))
        expect(screen.getByTestId('fuse-badge')).toHaveTextContent('RELIEVING')
        expect(screen.getByTestId('lb-freshness')).toHaveTextContent('updated 6 s ago · tick 5 s')
        expect(screen.getByTestId('lb-reason')).toHaveTextContent(/Relieving Grid L\d/)
        expect(screen.getByTestId('lb-reason')).toHaveTextContent('Tesla throttled 16→10 A on 1 phase')
        const grid = screen.getByTestId('lb-point-grid')
        expect(within(grid).queryByTestId('point-badge')).not.toBeInTheDocument()
        expect(within(grid).getByTestId('point-worst')).toHaveTextContent('WORST')
        expect(within(screen.getByTestId('lb-point-house')).queryByTestId('point-worst')).not.toBeInTheDocument()
        expect(grid).toHaveTextContent('GRID FUSE')
        expect(grid).toHaveTextContent('CARRIES TESLA · WATER · BATTERY')
        expect(within(screen.getByTestId('lb-point-house')).getByTestId('fuse-point-badge')).toHaveTextContent('OK')
    })

    it('shows the range selector once and reports a change', () => {
        const { onHoursChange } = renderPanel(fixture('relieving'))
        expect(screen.getAllByRole('group', { name: 'History range' })).toHaveLength(1)
        fireEvent.click(screen.getByRole('button', { name: '24H' }))
        expect(onHoursChange).toHaveBeenCalledWith(24)
    })

    it('shows an LED telemetry section per point and uses the phase identity colours in the charts', () => {
        renderPanel(fixture('relieving'))
        expect(within(screen.getByTestId('lb-point-grid')).getAllByTestId(/^fuse-phase-/)).toHaveLength(3)
        expect(within(screen.getByTestId('lb-point-grid')).getByTestId('fuse-point-badge')).toBeInTheDocument()
        const line = within(screen.getByTestId('point-chart-grid'))
            .getByTestId('chart-line-l3')
            .querySelectorAll('path')
        expect((line[line.length - 1] as SVGElement).style.stroke).toBe('rgb(var(--color-phase-l3))')
        expect(within(screen.getByTestId('point-chart-grid')).getByTestId('chart-live-l1').style.fill).toBe(
            'rgb(var(--color-phase-l1))',
        )
    })

    it('marks relief with its amps and takes target and action level from the data', () => {
        const f = fixture('relieving')
        f.status.target_margin_percent = 80
        f.status.points![0].fuse_safety_percent = 70
        renderPanel(f)
        const chart = within(screen.getByTestId('point-chart-grid'))
        expect(chart.getAllByTestId('chart-relief')[0]).toHaveTextContent('RELIEF −6 A')
        expect(chart.getByTestId('chart-target-label')).toHaveTextContent('80%')
        expect(chart.getByTestId('chart-act-label')).toHaveTextContent('act 70%')
        // the other point keeps its own action level
        expect(within(screen.getByTestId('point-chart-house')).getByTestId('chart-act-label')).toHaveTextContent(
            'act 75%',
        )
        f.status.target_margin_percent = 85
        f.status.points![0].fuse_safety_percent = 75
    })

    it('draws a lane per device, aligned to the chart range', () => {
        renderPanel(fixture('relieving'))
        const lanes = within(screen.getByTestId('device-lanes'))
        expect(lanes.getByTestId('lane-charger:tesla')).toBeInTheDocument()
        expect(lanes.getByTestId('lane-shed:Water')).toBeInTheDocument()
        expect(lanes.getByTestId('lane-battery')).toBeInTheDocument()
        expect(lanes.getAllByTestId('lane-cut').length).toBeGreaterThan(0)
        expect(lanes.getByTestId('lane-1p')).toHaveTextContent('1P L1')
        const kinds = lanes.getAllByTestId('lane-shed-step').map((el) => el.getAttribute('data-kind'))
        expect(new Set(kinds)).toEqual(new Set(['on', 'off', 'shed']))
    })

    it('shows a crosshair through charts and lanes with a tooltip of phases and devices on hover', () => {
        renderPanel(fixture('relieving'))
        expect(screen.queryByTestId('chart-crosshair')).not.toBeInTheDocument()
        fireEvent.pointerMove(screen.getByTestId('chart-hit-grid'), { clientX: 300, pointerType: 'mouse' })
        expect(screen.getAllByTestId('chart-crosshair').length).toBeGreaterThanOrEqual(1)
        expect(screen.getByTestId('lanes-crosshair')).toBeInTheDocument()
        const tip = screen.getByTestId('chart-tooltip')
        expect(tip).toHaveTextContent('avg / peak')
        expect(tip).toHaveTextContent('L1')
        expect(tip).toHaveTextContent('Tesla')
        fireEvent.pointerLeave(screen.getByTestId('chart-hit-grid'), { pointerType: 'mouse' })
        expect(screen.queryByTestId('chart-crosshair')).not.toBeInTheDocument()
    })

    it('shows the lanes tooltip when hovering a lane and keeps a touch crosshair until a tap elsewhere', () => {
        renderPanel(fixture('relieving'))
        fireEvent.pointerDown(screen.getByTestId('lanes-hit'), { clientX: 200, pointerType: 'touch' })
        expect(screen.getByTestId('lanes-tooltip')).toHaveTextContent('Battery')
        fireEvent.pointerLeave(screen.getByTestId('lanes-hit'), { pointerType: 'touch' })
        expect(screen.getByTestId('lanes-crosshair')).toBeInTheDocument()
        fireEvent.pointerDown(document.body)
        expect(screen.queryByTestId('lanes-crosshair')).not.toBeInTheDocument()
    })

    it('gives the strip chips ranks, a popover reason and the 1P tag', () => {
        renderPanel(fixture('relieving'), {
            order: [
                { kind: 'battery', id: '' },
                { kind: 'shed', id: 'Water' },
                { kind: 'charger', id: 'tesla' },
            ],
        })
        const chips = screen.getAllByTestId('device-chip')
        expect(chips[0]).toHaveTextContent(/^1Batterygrid charge/)
        expect(chips[2]).toHaveTextContent('16→10 A')
        expect(within(chips[2]).getByTestId('chip-tag')).toHaveTextContent('1P L1')
        fireEvent.click(chips[2])
        expect(screen.getByTestId('chip-popover')).toHaveTextContent('Throttled to relieve Grid L2')
        expect(screen.getByTestId('chip-popover')).toHaveTextContent('1-phase on L1')
    })
})

describe('LoadBalancerPanel edge states', () => {
    it('shows a stale point greyed with dashes and READINGS STALE, and others unaffected', () => {
        renderPanel(fixture('stale'))
        expect(screen.getAllByTestId('fuse-point-badge')).toHaveLength(4)
        const garage = screen.getByTestId('lb-point-garage')
        expect(garage).toHaveAttribute('data-stale', 'true')
        expect(within(garage).getByTestId('fuse-point-badge')).toHaveTextContent('[ STALE ]')
        expect(within(garage).getByTestId('fuse-led-1')).toHaveAttribute('data-lit', '0')
        expect(within(garage).getAllByTestId('chart-no-data').length).toBeGreaterThan(0)
        expect(within(screen.getByTestId('lb-point-shop')).getByTestId('fuse-point-badge')).not.toHaveTextContent(
            'STALE',
        )
        expect(screen.getByTestId('fuse-badge')).toHaveTextContent('STALE')
        expect(screen.getByTestId('lb-reason')).toHaveTextContent('Garage readings stale')
        expect(screen.getByTestId('lb-reason')).toHaveTextContent('fail-safe 6 A')
    })

    it('uses shorter charts for four points', () => {
        renderPanel(fixture('four'))
        const svg = within(screen.getByTestId('point-chart-grid')).getByRole('img')
        const heightFour = Number(svg.getAttribute('height'))
        cleanup()
        renderPanel(fixture('relieving'))
        const heightTwo = Number(within(screen.getByTestId('point-chart-grid')).getByRole('img').getAttribute('height'))
        expect(heightFour).toBeLessThan(heightTwo)
    })

    it('shows one line pointing to Settings when disabled, without the chip, rows or lanes', () => {
        renderPanel(fixture('disabled'))
        expect(screen.getByTestId('fuse-badge')).toHaveTextContent('OFF')
        expect(screen.getByRole('link', { name: 'Settings → Load Balancing' })).toBeInTheDocument()
        expect(screen.queryByTestId('lb-freshness')).not.toBeInTheDocument()
        expect(screen.queryByTestId('fuse-point-badge')).not.toBeInTheDocument()
        expect(screen.queryByTestId('device-lanes')).not.toBeInTheDocument()
    })

    it('omits lanes and says no history when none is recorded', () => {
        const f = fixture('relieving')
        renderPanel({ ...f, history: { hours: 6, points: [], devices: [] } })
        expect(screen.queryByTestId('device-lanes')).not.toBeInTheDocument()
        expect(screen.getAllByTestId('chart-empty').length).toBe(2)
    })
})
