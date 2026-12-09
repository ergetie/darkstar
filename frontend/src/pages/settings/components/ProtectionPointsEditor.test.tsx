import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { ProtectionPointsEditor } from './ProtectionPointsEditor'
import type { CarryDevice } from '../protectionPoints'

const devices: CarryDevice[] = [
    { key: 'charger:goe', label: 'Go-e', kind: 'charger' },
    { key: 'battery', label: 'House battery (grid charging)', kind: 'battery' },
]
const grid = {
    id: 'grid',
    name: 'Grid',
    position: 'grid',
    phase_sensors: { l1: 'sensor.a', l2: 'sensor.b', l3: 'sensor.c' },
}

function setup(points: unknown[], extra: Partial<React.ComponentProps<typeof ProtectionPointsEditor>> = {}) {
    const onChange = vi.fn()
    render(
        <MemoryRouter>
            <ProtectionPointsEditor
                value={JSON.stringify(points)}
                onChange={onChange}
                devices={devices}
                mainFuseA={25}
                {...extra}
            />
        </MemoryRouter>,
    )
    return onChange
}
const lastValue = (fn: ReturnType<typeof vi.fn>) => JSON.parse(fn.mock.calls[fn.mock.calls.length - 1][0])

describe('ProtectionPointsEditor', () => {
    it('shows an empty state and adds a default grid point', () => {
        const onChange = setup([])
        expect(screen.getByText(/No protection point yet/)).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: /Add protection point/ }))
        const [added] = lastValue(onChange)
        expect(added.position).toBe('grid')
        expect(added.fuse_preset).toBe('typ_c')
        expect(added.id).toBe('point-1')
    })

    it('shows the grid rating read-only from the System settings with a link', () => {
        setup([grid])
        expect(screen.getByTestId('pp-grid-rating')).toHaveTextContent('25 A')
        expect(screen.getByRole('link', { name: /System settings/ })).toBeInTheDocument()
        expect(screen.queryByRole('spinbutton', { name: /Rating/ })).not.toBeInTheDocument()
    })

    it('offers an editable rating for non-grid points and validates it', () => {
        setup([{ ...grid, id: 'h', name: 'House', position: 'house', rating_a: 200 }])
        expect(screen.getByText(/between 1 and 125/)).toBeInTheDocument()
    })

    it('states the phase label rule and explains position in a collapsed disclosure', () => {
        setup([grid])
        expect(screen.getByText(/same physical phases on every point/)).toBeInTheDocument()
        const summary = screen.getByText('What does position change?')
        expect(summary.closest('details')).not.toHaveAttribute('open')
    })

    it('ticks devices by default except the battery on a house point', () => {
        setup([{ ...grid, id: 'h', name: 'House', position: 'house', rating_a: 16 }])
        expect(screen.getByRole('checkbox', { name: 'Go-e' })).toBeChecked()
        expect(screen.getByRole('checkbox', { name: /House battery/ })).not.toBeChecked()
    })

    it('stores unticked devices in not_carried', () => {
        const onChange = setup([grid])
        fireEvent.click(screen.getByRole('checkbox', { name: 'Go-e' }))
        expect(lastValue(onChange)[0].not_carried).toEqual(['charger:goe'])
    })

    it('warns about a device ticked on no point', () => {
        setup([{ ...grid, not_carried: ['charger:goe'] }])
        const alert = screen.getByText(/Not protected by any point/).closest('[role=alert]')!
        expect(within(alert as HTMLElement).getByText(/Go-e/)).toBeInTheDocument()
    })

    it('does not warn when another point carries the device', () => {
        setup([
            { ...grid, not_carried: ['charger:goe'] },
            { ...grid, id: 'h', name: 'House', position: 'house', rating_a: 16, not_carried: [] },
        ])
        expect(screen.queryByText(/Not protected by any point/)).not.toBeInTheDocument()
    })

    it('limits the list to four points', () => {
        const four = [1, 2, 3, 4].map((n) => ({
            ...grid,
            id: `p${n}`,
            name: `P${n}`,
            position: 'unspecified',
            rating_a: 16,
        }))
        setup(four)
        expect(screen.getByRole('button', { name: /Add protection point/ })).toBeDisabled()
    })

    it('removes a point', () => {
        const onChange = setup([grid, { ...grid, id: 'h', name: 'House', position: 'house', rating_a: 16 }])
        fireEvent.click(screen.getByRole('button', { name: 'Remove House' }))
        expect(lastValue(onChange).map((p: { id: string }) => p.id)).toEqual(['grid'])
    })

    it('reports a second house point on its card', () => {
        const house = { ...grid, position: 'house', rating_a: 16 }
        setup([
            { ...house, id: 'a', name: 'A' },
            { ...house, id: 'b', name: 'B' },
        ])
        expect(screen.getAllByText(/Only one house point is allowed/).length).toBe(2)
    })

    it('reports a duplicate id', () => {
        setup([
            { ...grid, position: 'unspecified', rating_a: 16 },
            { ...grid, position: 'unspecified', rating_a: 16 },
        ])
        expect(screen.getAllByText(/same name/).length).toBe(2)
    })

    it('renames a point and follows the id while it is name-derived', () => {
        const onChange = setup([grid])
        fireEvent.change(screen.getByRole('textbox', { name: /Name/ }), { target: { value: 'House fuse' } })
        const [renamed] = lastValue(onChange)
        expect(renamed.name).toBe('House fuse')
        expect(renamed.id).toBe('house-fuse')
    })

    it('keeps a saved id stable when the name no longer matches it', () => {
        const onChange = setup([{ ...grid, id: 'custom-id' }])
        fireEvent.change(screen.getByRole('textbox', { name: /Name/ }), { target: { value: 'Other' } })
        expect(lastValue(onChange)[0].id).toBe('custom-id')
    })
})
