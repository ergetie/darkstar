import { describe, expect, it } from 'vitest'
import type { PowerFlowData } from '../components/PowerFlowRegistry'
import { deriveForecastView, fitForecastLine, forecastSourceTitle, shareLedBar } from './powerFlowForecast'
import { LED_CELLS } from './powerFlowGeometry'

const data = (over: { solar?: Partial<PowerFlowData['solar']>; house?: Partial<PowerFlowData['house']> } = {}) =>
    ({
        solar: { kw: 0, ...over.solar },
        battery: { kw: 0, soc: 50 },
        grid: { kw: 0 },
        house: { kw: 0, ...over.house },
        water: { kw: 0 },
    }) as PowerFlowData

describe('deriveForecastView', () => {
    it('compares today with the PV forecast', () => {
        const v = deriveForecastView('solar', data({ solar: { todayKwh: 1.1, forecastKwh: 2.0 } }))
        expect(v.lines[0]).toBe('1.1 of 2.0 kWh fcst · 55%')
        expect(v.lines[1]).toBe('1.1/2.0 kWh · 55%')
        expect(v.lines[2]).toBe('1.1/2.0 · 55%')
        expect(v.share).toBeCloseTo(0.55)
    })

    it('compares today with the daily average and can exceed 100%', () => {
        const v = deriveForecastView('house', data({ house: { todayKwh: 31.2, avgKwh: 28.4 } }))
        expect(v.lines[0]).toBe('31.2 of 28.4 kWh avg · 110%')
        expect(v.share).toBeGreaterThan(1)
    })

    it('shows a dash, never 0, for a missing value', () => {
        expect(deriveForecastView('solar', data({ solar: { todayKwh: 1.1 } })).lines[0]).toBe('1.1 of — kWh fcst · —')
        expect(deriveForecastView('solar', data({ solar: { forecastKwh: 2 } })).lines[0]).toBe('— of 2.0 kWh fcst · —')
        expect(deriveForecastView('house', data({ house: { todayKwh: null as never, avgKwh: null } })).lines[0]).toBe(
            '— of — kWh avg · —',
        )
        expect(deriveForecastView('solar', data()).share).toBeNull()
    })

    it('keeps a real zero as 0.0 but gives no percentage against a zero reference', () => {
        const v = deriveForecastView('solar', data({ solar: { todayKwh: 0, forecastKwh: 2 } }))
        expect(v.lines[0]).toBe('0.0 of 2.0 kWh fcst · 0%')
        const none = deriveForecastView('solar', data({ solar: { todayKwh: 1, forecastKwh: 0 } }))
        expect(none.lines[0]).toBe('1.0 of 0.0 kWh fcst · —')
        expect(none.share).toBeNull()
    })
})

describe('shareLedBar', () => {
    it('lights the share of the bar, capped at full', () => {
        expect(shareLedBar(0.55)).toMatchObject({ litCells: 8, dimmed: false })
        expect(shareLedBar(0.55).fractionalFill).toBeCloseTo(0.8)
        expect(shareLedBar(1.1)).toMatchObject({ litCells: LED_CELLS, fractionalFill: 0 })
    })

    it('lights nothing without a share', () => {
        expect(shareLedBar(null)).toMatchObject({ litCells: 0, fractionalFill: 0, dimmed: true })
        expect(shareLedBar(0)).toMatchObject({ litCells: 0, dimmed: true })
    })
})

describe('fitForecastLine', () => {
    const lines = ['31.2 of 28.4 kWh avg · 110%', '31.2/28.4 kWh · 110%', '31.2/28.4 · 110%'] as const

    it('keeps the full wording in a wide module and the standard size', () => {
        expect(fitForecastLine('wide', 260, lines)).toEqual({ text: lines[0], size: 10.5 })
    })

    it('falls back to a shorter wording in a narrow module, within its width', () => {
        const fitted = fitForecastLine('compact', 100, lines)
        expect(fitted.text).not.toBe(lines[0])
        expect(fitted.size).toBeGreaterThan(0)
        expect(fitted.text.length * fitted.size * 0.6).toBeLessThanOrEqual(100 - 12)
    })
})

describe('forecastSourceTitle', () => {
    it('uses the full label when it fits, else tuned/baseline, nothing without a label', () => {
        expect(forecastSourceTitle('wide', 300, 'Open-Meteo + tuned', true)).toBe('OPEN-METEO + TUNED')
        expect(forecastSourceTitle('bento', 150, 'Open-Meteo + tuned', true)).toBe('TUNED')
        expect(forecastSourceTitle('bento', 150, 'Open-Meteo baseline', false)).toBe('BASELINE')
        expect(forecastSourceTitle('compact', 90, 'Open-Meteo baseline', false)).toBe('BASE')
        expect(forecastSourceTitle('wide', 300, null, false)).toBeNull()
    })
})
