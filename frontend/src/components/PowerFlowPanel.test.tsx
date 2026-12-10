import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PowerFlowPanel from './PowerFlowPanel'
import type { PowerFlowData } from './PowerFlowRegistry'

// jsdom's localStorage is unavailable under this Node version's built-in
// (disabled without a flag) global localStorage shadowing it: use an in-memory stub.
function makeMemoryStorage(): Storage {
    const store = new Map<string, string>()
    return {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
        clear: () => store.clear(),
        key: (index: number) => Array.from(store.keys())[index] ?? null,
        get length() {
            return store.size
        },
    } as Storage
}

const KEY = 'darkstar-powerflow-forecast'

const flowData = (over: Partial<PowerFlowData> = {}): PowerFlowData => ({
    solar: {
        kw: 0,
        todayKwh: 1.1,
        forecastKwh: 2.0,
        sourceLabel: 'Open-Meteo + tuned',
        sourceActive: true,
    },
    battery: { kw: 0, soc: 50 },
    grid: { kw: 0 },
    house: { kw: 1, todayKwh: 31.2, avgKwh: 28.4 },
    water: { kw: 0 },
    ev: { kw: 0 },
    ...over,
})

const toggleButton = (name: string) =>
    within(screen.getByRole('group', { name: 'Power flow view' })).getByRole('button', { name })

afterEach(() => {
    vi.restoreAllMocks()
})

beforeEach(() => {
    // jsdom has no layout: give every element a 1000 px width so the schematic takes its wide layout
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
        width: 1000,
        height: 300,
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 1000,
        bottom: 300,
        toJSON: () => ({}),
    })
    window.localStorage.clear?.()
    Object.defineProperty(window, 'localStorage', { value: makeMemoryStorage(), configurable: true })
})

describe('PowerFlowPanel', () => {
    it('shows the title, the backdrop grid and the live view by default', () => {
        render(<PowerFlowPanel data={flowData()} />)
        expect(screen.getByText('Power Flow')).toBeInTheDocument()
        expect(screen.getByTestId('pf-grid')).toBeInTheDocument()
        expect(toggleButton('LIVE')).toHaveAttribute('aria-pressed', 'true')
        expect(toggleButton('VS FCST')).toHaveAttribute('aria-pressed', 'false')
        expect(screen.queryByTestId('pf-forecast-solar')).not.toBeInTheDocument()
        expect(screen.queryByTestId('pf-forecast-house')).not.toBeInTheDocument()
    })

    it('VS FCST shows today against the forecast and the daily average, other modules unchanged', () => {
        render(<PowerFlowPanel data={flowData()} />)
        fireEvent.click(toggleButton('VS FCST'))
        expect(toggleButton('VS FCST')).toHaveAttribute('aria-pressed', 'true')
        expect(screen.getByTestId('pf-forecast-solar')).toHaveTextContent(/^1\.1 of 2\.0 kWh fcst · 55%$/)
        expect(screen.getByTestId('pf-forecast-house')).toHaveTextContent(/^31\.2 of 28\.4 kWh avg · 110%$/)
        expect(screen.getByTestId('pf-node-battery')).toHaveTextContent('IDLE')
        expect(screen.getByTestId('pf-node-grid')).not.toHaveTextContent('kWh avg')
        // the forecast source sits in the solar title
        expect(screen.getByTestId('pf-node-solar')).toHaveTextContent(/TUNED|OPEN-METEO/)
    })

    it('shows a dash for missing values, never 0', () => {
        render(
            <PowerFlowPanel
                data={flowData({
                    solar: { kw: 0, todayKwh: 1.1, forecastKwh: null },
                    house: { kw: 1, todayKwh: undefined, avgKwh: null },
                })}
            />,
        )
        fireEvent.click(toggleButton('VS FCST'))
        expect(screen.getByTestId('pf-forecast-solar')).toHaveTextContent('1.1 of — kWh fcst · —')
        expect(screen.getByTestId('pf-forecast-house')).toHaveTextContent('— of — kWh avg · —')
    })

    it('draws the share on the LED bar', () => {
        render(<PowerFlowPanel data={flowData()} />)
        const litCells = () =>
            [...screen.getByTestId('pf-node-solar').querySelectorAll<HTMLElement>('.grid > div')].filter(
                (el) => el.style.backgroundColor === 'rgb(var(--color-pf-solar))',
            ).length
        expect(litCells()).toBe(0)
        fireEvent.click(toggleButton('VS FCST'))
        expect(litCells()).toBe(8)
        expect(screen.getByTestId('pf-node-solar').querySelector('.pf-led-lit')).toBeNull()
    })

    it('the solar and house modules toggle too, by tap and by keyboard, as pressed buttons', () => {
        render(<PowerFlowPanel data={flowData()} />)
        const solar = screen.getByRole('button', { name: /solar/i })
        expect(solar).toHaveAttribute('aria-pressed', 'false')
        fireEvent.click(solar)
        expect(solar).toHaveAttribute('aria-pressed', 'true')
        expect(toggleButton('VS FCST')).toHaveAttribute('aria-pressed', 'true')

        const house = screen.getByRole('button', { name: /house/i })
        expect(house).toHaveAttribute('tabindex', '0')
        fireEvent.keyDown(house, { key: 'Enter' })
        expect(toggleButton('LIVE')).toHaveAttribute('aria-pressed', 'true')
        fireEvent.keyDown(house, { key: ' ' })
        expect(toggleButton('VS FCST')).toHaveAttribute('aria-pressed', 'true')
    })

    it('other modules are not buttons', () => {
        render(<PowerFlowPanel data={flowData()} />)
        expect(screen.getByTestId('pf-node-battery')).not.toHaveAttribute('role')
        expect(screen.getByTestId('pf-node-grid')).not.toHaveAttribute('role')
    })

    it('persists the choice and restores it on the next mount', () => {
        const { unmount } = render(<PowerFlowPanel data={flowData()} />)
        fireEvent.click(toggleButton('VS FCST'))
        expect(localStorage.getItem(KEY)).toBe('fcst')
        unmount()

        render(<PowerFlowPanel data={flowData()} />)
        expect(toggleButton('VS FCST')).toHaveAttribute('aria-pressed', 'true')
        expect(screen.getByTestId('pf-forecast-solar')).toBeInTheDocument()

        fireEvent.click(toggleButton('LIVE'))
        expect(localStorage.getItem(KEY)).toBe('live')
    })

    it('ignores a stored value it does not know', () => {
        localStorage.setItem(KEY, 'bogus')
        render(<PowerFlowPanel data={flowData()} />)
        expect(toggleButton('LIVE')).toHaveAttribute('aria-pressed', 'true')
    })
})
