import { useEffect, useState } from 'react'
import { Api, type BatteryBenchmarkResponse, type ConfigResponse, type CostSeriesResponse } from '../../lib/api'
import { normalizeRange, type PeriodSel, type RangeData } from '../../lib/gridFinancial'
import GridFinancialView from './GridFinancialView'
import type { PresetPeriod } from './TimeframeMenu'

interface GridCardProps {
    netCost: number | null
    importKwh: number | null
    exportKwh: number | null
    hasEvCharger?: boolean
    config?: ConfigResponse | null
}

/** The "Grid & Financial" dashboard card: fetches the selected period and hands it to the view. */
export default function GridFinancialCard({
    netCost,
    importKwh,
    exportKwh,
    hasEvCharger = false,
    config = null,
}: GridCardProps) {
    const [period, setPeriod] = useState<PeriodSel>('today')
    const [basePeriod, setBasePeriod] = useState<PeriodSel>('today')
    const [startDate, setStartDate] = useState('')
    const [endDate, setEndDate] = useState('')
    const [fetchError, setFetchError] = useState<string | null>(null)
    const [rangeData, setRangeData] = useState<RangeData | null>(null)
    const [loading, setLoading] = useState(true)
    const [costSeries, setCostSeries] = useState<CostSeriesResponse | null>(null)
    const [costSeriesError, setCostSeriesError] = useState(false)
    const [benchmark, setBenchmark] = useState<BatteryBenchmarkResponse | null>(null)

    // Fetch data when the applied period changes
    useEffect(() => {
        let cancelled = false

        const fetchData = async () => {
            if (period === 'custom' && (!startDate || !endDate)) {
                setLoading(false)
                return
            }

            // Another period's figures must never stand in for the new one while it loads.
            setRangeData(null)
            setCostSeries(null)
            setCostSeriesError(false)
            setBenchmark(null)
            try {
                setFetchError(null)
                const [seriesResult, rangeResult] = await Promise.allSettled([
                    Api.energyCostSeries(period, startDate, endDate),
                    Api.energyRange(period, startDate, endDate),
                ])
                if (cancelled) return
                setCostSeries(seriesResult.status === 'fulfilled' ? seriesResult.value : null)
                setCostSeriesError(seriesResult.status === 'rejected')
                const seriesValue = seriesResult.status === 'fulfilled' ? seriesResult.value : null
                // Hindsight scores finished days only; Today has none.
                if (period !== 'today' && seriesValue?.start_date && seriesValue.end_date) {
                    Api.batteryBenchmark(seriesValue.start_date, seriesValue.end_date)
                        .then((value) => {
                            if (!cancelled) setBenchmark(value)
                        })
                        .catch(() => {
                            if (!cancelled) setBenchmark(null)
                        })
                }
                if (rangeResult.status === 'rejected') throw rangeResult.reason
                if (!cancelled) setRangeData(normalizeRange(rangeResult.value))
            } catch (err) {
                if (!cancelled) {
                    setRangeData(null)
                    setFetchError(err instanceof Error ? err.message : 'Failed to fetch energy data')
                }
            } finally {
                if (!cancelled) setLoading(false)
            }
        }

        fetchData()

        return () => {
            cancelled = true
        }
    }, [period, startDate, endDate])

    const selectPreset = (next: PresetPeriod) => {
        if (next === period) return
        setBasePeriod(next)
        setStartDate('')
        setEndDate('')
        setFetchError(null)
        setPeriod(next)
        setLoading(true)
    }

    const applyCustom = (start: string, end: string) => {
        if (period === 'custom' && start === startDate && end === endDate) return
        setFetchError(null)
        setStartDate(start)
        setEndDate(end)
        setPeriod('custom')
        setLoading(true)
    }

    return (
        <GridFinancialView
            period={period}
            startDate={startDate}
            endDate={endDate}
            basePeriod={basePeriod}
            loading={loading}
            fetchError={fetchError}
            rangeData={rangeData}
            costSeries={costSeries}
            costSeriesError={costSeriesError}
            benchmark={benchmark}
            netCost={netCost}
            importKwh={importKwh}
            exportKwh={exportKwh}
            hasEvCharger={hasEvCharger}
            config={config}
            onSelectPreset={selectPreset}
            onApplyCustom={applyCustom}
        />
    )
}
