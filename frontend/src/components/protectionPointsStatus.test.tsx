import { render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import LoadBalancerCompactView from './LoadBalancerCompactView'
import type { LoadBalancerPointStatus, LoadBalancerStatusResponse } from '../lib/api'

const grid: LoadBalancerPointStatus = {
    id: 'grid',
    name: 'Grid',
    position: 'grid',
    rating_a: 25,
    phase_current_a: { 1: 10, 2: 11, 3: 12 },
    phase_headroom_a: {},
    phase_heat_percent: { 1: 20, 2: 25, 3: 30 },
    phase_heat_state: { 1: 'cold', 2: 'cold', 3: 'cooling' },
    fuse_safety_percent: 80,
    stale: false,
}
const house: LoadBalancerPointStatus = {
    id: 'house',
    name: 'House',
    position: 'house',
    rating_a: 16,
    phase_current_a: { 1: 14, 2: 5, 3: 5 },
    phase_headroom_a: {},
    phase_heat_percent: { 1: 70, 2: 10, 3: 10 },
    phase_heat_state: { 1: 'heating', 2: 'cold', 3: 'cold' },
    fuse_safety_percent: 80,
    stale: false,
    worst: true,
}

function status(points: LoadBalancerPointStatus[], over: Partial<LoadBalancerStatusResponse> = {}) {
    const first = points[0]
    return {
        enabled: true,
        state: 'idle',
        reason: '',
        main_fuse_a: first.rating_a,
        phase_current_a: first.phase_current_a,
        phase_headroom_a: {},
        phase_heat_percent: first.phase_heat_percent,
        phase_heat_state: first.phase_heat_state,
        fuse_safety_percent: first.fuse_safety_percent,
        tick_interval_s: 5,
        ev: [],
        shed: [],
        points,
        worst_point: points.find((p) => p.worst)?.id ?? null,
        ...over,
    } as LoadBalancerStatusResponse
}

describe('LoadBalancerCompactView per point', () => {
    const view = (s: LoadBalancerStatusResponse) =>
        render(
            <MemoryRouter>
                <LoadBalancerCompactView status={s} />
            </MemoryRouter>,
        )

    it('shows one radar per point with its name, rating and worst-phase callout', () => {
        view(status([grid, house], { state: 'throttling' }))
        expect(screen.getAllByTestId('fuse-radar')).toHaveLength(2)
        expect(screen.getByTestId('lb-compact-point-grid')).toHaveTextContent('Grid · 25 A')
        expect(screen.getByTestId('lb-compact-point-house')).toHaveTextContent('House · 16 A')
        expect(
            within(screen.getByTestId('lb-compact-point-house')).getByTestId('fuse-radar-callout'),
        ).toHaveTextContent('L1 · HEAT 70%')
        expect(screen.getByTestId('fuse-badge')).toHaveTextContent('RELIEVING')
    })

    it('shows stale on the stale point only', () => {
        view(status([grid, { ...house, stale: true }]))
        const callouts = screen.getAllByTestId('fuse-radar-callout')
        expect(callouts[0]).not.toHaveTextContent('STALE')
        expect(callouts[1]).toHaveTextContent('STALE')
    })

    it('lays four points out in a two-column grid', () => {
        const { container } = view(status([grid, house, { ...grid, id: 'a' }, { ...house, id: 'b' }]))
        expect(screen.getAllByTestId('fuse-radar')).toHaveLength(4)
        expect(container.querySelector('.grid-cols-2.grid-rows-2')).not.toBeNull()
    })

    it('keeps a single point as one radar', () => {
        view(status([grid]))
        expect(screen.getAllByTestId('fuse-radar')).toHaveLength(1)
    })
})
