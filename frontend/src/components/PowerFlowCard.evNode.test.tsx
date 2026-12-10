import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import PowerFlowCard from './PowerFlowCard'
import type { PowerFlowData } from './PowerFlowRegistry'

const config = { system: { has_ev_charger: true } } as never

function renderWithEv(ev: NonNullable<PowerFlowData['evChargers']>[number]) {
    const data: PowerFlowData = {
        solar: { kw: 0 },
        battery: { kw: 0, soc: 50 },
        grid: { kw: 0 },
        house: { kw: 1 },
        water: { kw: 0 },
        ev: { kw: ev.kw },
        evChargers: [ev],
    }
    render(<PowerFlowCard data={data} systemConfig={config} />)
    const sub = screen.getByTestId('ev-node-sub')
    return { sub, icon: sub.querySelector('svg')! }
}

describe('PowerFlowCard EV node icon colour', () => {
    it('plugged in and idle: green plug', () => {
        const { sub, icon } = renderWithEv({ id: 'ev1', name: 'Car', kw: 0, soc: 49, pluggedIn: true })
        expect(sub).toHaveAttribute('data-ev-state', 'plugged')
        expect(icon).toHaveAttribute('stroke', 'rgb(var(--color-good))')
        expect(sub.closest('[data-dimmed]')).toHaveAttribute('data-dimmed', 'false')
    })

    it('charging: EV violet lightning', () => {
        const { icon } = renderWithEv({ id: 'ev1', name: 'Car', kw: 7.2, soc: 49, pluggedIn: true })
        expect(icon).toHaveAttribute('stroke', 'rgb(var(--color-ai))')
    })

    it('away: muted', () => {
        const { icon } = renderWithEv({ id: 'ev1', name: 'Car', kw: 0, soc: null, pluggedIn: false })
        expect(icon).toHaveAttribute('stroke', 'rgb(var(--color-muted))')
        expect(screen.getByTestId('ev-node-sub').closest('[data-dimmed]')).toHaveAttribute('data-dimmed', 'true')
    })
})

describe('PowerFlowCard idle state of charge', () => {
    const metrics = (id: string) =>
        [...screen.getByTestId(`pf-node-${id}`).querySelectorAll<HTMLElement>('.items-baseline > div')].map(
            (el) => el.style.color,
        )

    it('keeps only the SoC in full colour on an idle battery and a connected idle EV', () => {
        renderWithEv({ id: 'ev1', name: 'Car', kw: 0, soc: 49, pluggedIn: true })
        expect(metrics('battery')).toEqual(['rgb(var(--color-pf-idle-val))', 'rgb(var(--color-pf-battery))'])
        expect(metrics('ev')).toEqual(['rgb(var(--color-pf-idle-val))', 'rgb(var(--color-good))'])
        for (const id of ['battery', 'ev']) {
            expect(screen.getByTestId(`pf-node-${id}`)).toHaveAttribute('data-dimmed', 'false')
        }
    })
})
