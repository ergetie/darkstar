import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { LoadBalancerPointStatus, ProtectionHistoryPoint } from '../lib/api'
import LoadHistoryStrip, { STRIP_MIN_HEIGHT } from './LoadHistoryStrip'

vi.mock('../lib/useElementSize', () => ({
    useElementSize: () => [() => undefined, { width: 300, height: 60 }],
}))

const NOW = Date.parse('2026-12-11T12:00:00Z')

const point = (id: string, name = id): LoadBalancerPointStatus => ({
    id,
    name,
    position: 'grid',
    rating_a: 16,
    phase_current_a: { 1: 5, 2: 5, 3: 5 },
    phase_headroom_a: {},
    fuse_safety_percent: 70,
})

const history = (id: string): ProtectionHistoryPoint => ({
    id,
    name: id,
    configured: true,
    rating_a: 16,
    safety_percent: 70,
    bucket_minutes: 1,
    samples: Array.from({ length: 20 }, (_, i) => ({
        t: new Date(NOW - (19 - i) * 60_000).toISOString(),
        relief: false,
        stale: false,
        current_l1_a: 8 + i * 0.2,
        current_l2_a: 6,
        current_l3_a: 4,
        peak_l1_a: 12,
        peak_l2_a: 7,
        peak_l3_a: 5,
        heat_l1_pct: 10,
        heat_l2_pct: 0,
        heat_l3_pct: 0,
    })),
})

describe('LoadHistoryStrip', () => {
    it('keeps a minimum height and grows into the space left over', () => {
        render(<LoadHistoryStrip points={[point('main')]} history={null} nowMs={NOW} hours={1} columns={1} />)
        const strip = screen.getByTestId('lb-history')
        expect(STRIP_MIN_HEIGHT).toBe(80)
        expect(strip.className).toContain('min-h-[80px]')
        expect(strip.className).toContain('flex-1')
    })

    it('shows a collecting-history placeholder while there is no history', () => {
        render(<LoadHistoryStrip points={[point('main')]} history={null} nowMs={NOW} hours={1} columns={1} />)
        expect(screen.getByTestId('lb-history-empty')).toHaveTextContent(/collecting history/i)
        expect(screen.queryByTestId('lb-history-plot-main')).not.toBeInTheDocument()
    })

    it('draws the phase lines, the dashed rating and the heat action level from the history', () => {
        render(
            <LoadHistoryStrip
                points={[point('main', 'Grid')]}
                history={{ points: [history('main')] }}
                nowMs={NOW}
                hours={1}
                columns={1}
            />,
        )
        expect(screen.getByRole('img', { name: /Grid phase currents, last 1 hour, rating 16 A/ })).toBeInTheDocument()
        for (const p of [1, 2, 3]) expect(screen.getByTestId(`lb-history-line-l${p}`)).toBeInTheDocument()
        expect(screen.getByTestId('lb-history-rating-main')).toHaveAttribute('stroke-dasharray')
        expect(screen.getByTestId('lb-history-action-main')).toBeInTheDocument()
        expect(screen.getByText('heat 70%')).toBeInTheDocument()
        expect(screen.getByText('16 A')).toBeInTheDocument()
    })

    it('lays out one frame per point and falls back to a placeholder for a point without samples', () => {
        render(
            <LoadHistoryStrip
                points={[point('main'), point('house')]}
                history={{ points: [history('main')] }}
                nowMs={NOW}
                hours={1}
                columns={2}
            />,
        )
        expect(screen.getByTestId('lb-history').className).toContain('grid-cols-2')
        expect(screen.getByTestId('lb-history-main')).toBeInTheDocument()
        expect(screen.getByTestId('lb-history-house')).toHaveTextContent(/collecting history/i)
    })
})
