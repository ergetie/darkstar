import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import LoadBalancerCard from './LoadBalancerCard'
import { Api, type LoadBalancerStatusResponse } from '../lib/api'

const status: LoadBalancerStatusResponse = {
    enabled: true,
    state: 'idle',
    reason: '',
    main_fuse_a: 20,
    phase_current_a: { '1': 5, '2': 5, '3': 5 },
    phase_headroom_a: { '1': 15, '2': 15, '3': 15 },
    ev: [],
    shed: [],
}

describe('LoadBalancerCard', () => {
    it('shows the title, the balancer status chip and the fuse view of the given status', () => {
        render(
            <MemoryRouter>
                <LoadBalancerCard status={status} />
            </MemoryRouter>,
        )
        expect(screen.getByText('Load Balancer')).toBeInTheDocument()
        expect(screen.getByTestId('fuse-badge')).toBeInTheDocument()
        expect(screen.getByRole('region', { name: 'Fuse protection' })).toBeInTheDocument()
    })

    it('shows a loading note and no chip while the status is unknown', () => {
        render(
            <MemoryRouter>
                <LoadBalancerCard status={null} />
            </MemoryRouter>,
        )
        expect(screen.getByText(/Loading load balancer status/)).toBeInTheDocument()
        expect(screen.queryByTestId('fuse-badge')).not.toBeInTheDocument()
    })

    it('puts the state chip in the header next to the title, outlined', () => {
        render(
            <MemoryRouter>
                <LoadBalancerCard status={status} />
            </MemoryRouter>,
        )
        const title = screen.getByText('Load Balancer')
        const chip = screen.getByTestId('fuse-badge')
        expect(title.parentElement?.parentElement).toContainElement(chip)
        expect(title.parentElement).toHaveClass('uppercase', 'tracking-[0.14em]')
        expect(chip).toHaveClass('border')
        expect(chip).toHaveTextContent('NOMINAL')
    })

    describe('details drawer', () => {
        beforeEach(() => {
            vi.restoreAllMocks()
        })
        const history = () =>
            vi.spyOn(Api.executor, 'loadBalancerHistory').mockResolvedValue({ hours: 1, points: [], devices: [] })
        const renderCard = () =>
            render(
                <MemoryRouter>
                    <LoadBalancerCard status={status} />
                </MemoryRouter>,
            )

        it('is closed at first, inert, and does not fetch the history', () => {
            const spy = history()
            renderCard()
            const drawer = screen.getByTestId('lb-details-drawer')
            expect(drawer).toHaveAttribute('data-open', 'false')
            expect(drawer).toHaveAttribute('aria-hidden', 'true')
            expect(spy).not.toHaveBeenCalled()
        })

        it('opens from Details, focuses Close, fetches the last hour and links to the Executor page', () => {
            const spy = history()
            renderCard()
            fireEvent.click(screen.getByRole('button', { name: 'Details →' }))
            const drawer = screen.getByRole('dialog', { name: 'Load balancer details' })
            expect(drawer).toHaveAttribute('data-open', 'true')
            expect(screen.getByRole('button', { name: /close/i })).toHaveFocus()
            expect(spy).toHaveBeenCalledWith(1)
            expect(screen.getByRole('link', { name: 'Open executor →' })).toHaveAttribute('href', '/executor')
            expect(screen.getByTestId('lb-history-main')).not.toHaveClass('gf-blueprint')
            expect(screen.getByRole('region', { name: 'Fuse protection' }).closest('[inert]')).not.toBeNull()
        })

        it('closes with the Close button and with Escape, and returns focus to Details', () => {
            history()
            renderCard()
            const details = screen.getByRole('button', { name: 'Details →' })
            fireEvent.click(details)
            fireEvent.click(screen.getByRole('button', { name: /close/i }))
            expect(screen.getByTestId('lb-details-drawer')).toHaveAttribute('data-open', 'false')
            expect(details).toHaveFocus()

            fireEvent.click(details)
            expect(screen.getByTestId('lb-details-drawer')).toHaveAttribute('data-open', 'true')
            fireEvent.keyDown(document, { key: 'Escape' })
            expect(screen.getByTestId('lb-details-drawer')).toHaveAttribute('data-open', 'false')
            expect(details).toHaveFocus()
        })
    })
})
