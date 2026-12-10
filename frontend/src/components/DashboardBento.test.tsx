import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import DashboardBento from './DashboardBento'

function renderBento(showLoadBalancer: boolean, showEv: boolean) {
    render(
        <DashboardBento
            showLoadBalancer={showLoadBalancer}
            showEv={showEv}
            gridFinancial={<div>finance-card</div>}
            powerFlow={<div>flow-card</div>}
            battery={<div>battery-card</div>}
            loadBalancer={<div>lb-card</div>}
            ev={<div>ev-card</div>}
        />,
    )
}

/** Card names in a column, top to bottom. */
function column(name: 'left' | 'middle' | 'right'): string[] {
    const col = screen.getByTestId(`bento-col-${name}`)
    return within(col)
        .queryAllByText(/-card$/)
        .map((el) => el.textContent ?? '')
}

describe('DashboardBento placement', () => {
    it('all cards: Grid & Financial | Flow, Load Balancer | Battery, EV', () => {
        renderBento(true, true)
        expect(column('left')).toEqual(['finance-card'])
        expect(column('middle')).toEqual(['flow-card', 'lb-card'])
        expect(column('right')).toEqual(['battery-card', 'ev-card'])
    })

    it('no EV charger: no EV card, Battery alone on the right', () => {
        renderBento(true, false)
        expect(column('middle')).toEqual(['flow-card', 'lb-card'])
        expect(column('right')).toEqual(['battery-card'])
        expect(screen.queryByText('ev-card')).not.toBeInTheDocument()
    })

    it('no load balancer: no LB card, the EV card moves under Flow', () => {
        renderBento(false, true)
        expect(column('middle')).toEqual(['flow-card', 'ev-card'])
        expect(column('right')).toEqual(['battery-card'])
        expect(screen.queryByText('lb-card')).not.toBeInTheDocument()
    })

    it('neither: Flow alone in the middle, Battery on the right', () => {
        renderBento(false, false)
        expect(column('left')).toEqual(['finance-card'])
        expect(column('middle')).toEqual(['flow-card'])
        expect(column('right')).toEqual(['battery-card'])
        expect(screen.queryByText('lb-card')).not.toBeInTheDocument()
        expect(screen.queryByText('ev-card')).not.toBeInTheDocument()
    })

    it('Flow keeps its natural height while the other middle cards grow', () => {
        renderBento(true, true)
        expect(screen.getByTestId('bento-flow').className).toContain('shrink-0')
        expect(screen.getByTestId('bento-flow').className).not.toContain('flex-1')
        for (const key of ['finance', 'lb', 'battery']) {
            expect(screen.getByTestId(`bento-${key}`).className).toContain('lg:flex-1')
        }
        expect(screen.getByTestId('bento-ev').className).not.toContain('lg:flex-1')
    })

    it('the EV card grows only when it sits under Flow (the column would end short otherwise)', () => {
        renderBento(false, true)
        expect(screen.getByTestId('bento-ev').className).toContain('lg:flex-1')
    })

    it('below lg the cells order as Flow, Grid & Financial, Battery, Load Balancer, EV', () => {
        renderBento(true, true)
        const order = (key: string) =>
            Number(/(?:^|\s)order-(\d)/.exec(screen.getByTestId(`bento-${key}`).className)?.[1])
        const keys = ['flow', 'finance', 'battery', 'lb', 'ev']
        expect(keys.map(order)).toEqual([1, 2, 3, 4, 5])
    })
})
