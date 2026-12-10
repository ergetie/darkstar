import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import EvCard from './EvCard'
import { Api } from '../lib/api'
import type { LoadBalancerStatusResponse } from '../lib/api'

vi.mock('../lib/api', () => ({
    Api: { ev: { chargers: vi.fn() } },
}))

vi.mock('./EVChargingCard', () => ({
    default: ({
        charger,
        loadBalancing,
        title,
    }: {
        charger: { name: string }
        loadBalancing?: { state: string } | null
        title?: string
    }) => (
        <div data-title={title ?? ''}>
            <div>{`charger-${charger.name}`}</div>
            <span data-testid="lb-state">{loadBalancing?.state ?? 'none'}</span>
        </div>
    ),
}))

const socketStatus = vi.hoisted(() => ({ value: 'connected' }))
vi.mock('../lib/hooks', () => ({
    useSocket: vi.fn(),
    useSocketStatus: () => socketStatus.value,
}))

const tesla = { id: 'tesla', name: 'Tesla', externally_controlled: false } as never

beforeEach(() => {
    socketStatus.value = 'connected'
    vi.mocked(Api.ev.chargers).mockReset()
    vi.mocked(Api.ev.chargers).mockResolvedValue([])
})

describe('EvCard', () => {
    it('says so when no charger is enabled or configured', async () => {
        render(<EvCard config={null} loadBalancing={null} />)
        expect(screen.getByText('EV Charging')).toBeInTheDocument()
        expect(await screen.findByText(/No EV chargers enabled or configured/)).toBeInTheDocument()
    })

    it('shows the load failure when there is nothing to show', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined)
        vi.mocked(Api.ev.chargers).mockRejectedValue(new Error('down'))
        render(<EvCard config={null} loadBalancing={null} />)
        expect(await screen.findByText('Failed to load chargers')).toBeInTheDocument()
    })

    it('skips externally controlled chargers', async () => {
        vi.mocked(Api.ev.chargers).mockResolvedValue([
            tesla,
            { id: 'ext', name: 'Remote', externally_controlled: true } as never,
        ])
        render(<EvCard config={null} loadBalancing={null} />)
        expect(await screen.findByText('charger-Tesla')).toBeInTheDocument()
        expect(screen.queryByText('charger-Remote')).not.toBeInTheDocument()
    })

    it('titles each charger section with its name only when several chargers share the card', async () => {
        const garage = { id: 'garage', name: 'Garage', externally_controlled: false } as never
        vi.mocked(Api.ev.chargers).mockResolvedValue([tesla])
        const { unmount } = render(<EvCard config={null} loadBalancing={null} />)
        expect((await screen.findByText('charger-Tesla')).parentElement).toHaveAttribute('data-title', '')
        unmount()
        vi.mocked(Api.ev.chargers).mockResolvedValue([tesla, garage])
        render(<EvCard config={null} loadBalancing={null} />)
        expect((await screen.findByText('charger-Garage')).parentElement).toHaveAttribute('data-title', 'Garage')
        expect(screen.getByText('charger-Tesla').parentElement).toHaveAttribute('data-title', 'Tesla')
    })

    it('refetches chargers once when the socket reconnects, and not on the initial connect', async () => {
        const { rerender } = render(<EvCard config={null} loadBalancing={null} />)
        await screen.findByText(/No EV chargers enabled or configured/)
        expect(Api.ev.chargers).toHaveBeenCalledTimes(1)

        socketStatus.value = 'offline'
        rerender(<EvCard config={null} loadBalancing={null} />)
        expect(Api.ev.chargers).toHaveBeenCalledTimes(1)

        vi.mocked(Api.ev.chargers).mockResolvedValue([tesla])
        socketStatus.value = 'connected'
        rerender(<EvCard config={null} loadBalancing={null} />)
        await waitFor(() => expect(Api.ev.chargers).toHaveBeenCalledTimes(2))
        expect(await screen.findByText('charger-Tesla')).toBeInTheDocument()
    })

    it('hands each charger the live load-balancer status it is given, and follows its updates', async () => {
        vi.mocked(Api.ev.chargers).mockResolvedValue([tesla])
        const lb = (state: string) => ({ enabled: true, state }) as LoadBalancerStatusResponse
        const { rerender } = render(<EvCard config={null} loadBalancing={lb('throttling')} />)
        await screen.findByText('charger-Tesla')
        expect(screen.getByTestId('lb-state')).toHaveTextContent('throttling')

        rerender(<EvCard config={null} loadBalancing={lb('idle')} />)
        expect(screen.getByTestId('lb-state')).toHaveTextContent('idle')
    })
})
