import { useId, useMemo, useRef, useState, type TouchEvent } from 'react'
import type {
    BatteryBenchmarkResponse,
    CostSeriesPoint,
    CostSeriesResponse,
    ExcludedSpan,
    GridOnlyBucketPoint,
} from '../lib/api'
import { compactAxisLabel, layoutAxisTicks, type AxisTick } from '../lib/costAxisTicks'
import { exclusionPhrase } from '../lib/costExclusion'
import { useElementWidth } from '../lib/useElementWidth'
import { moneyUnitLabel, useCurrency } from '../lib/currency'
import { readoutAmount } from '../lib/gridFinancial'

interface Props {
    series: CostSeriesResponse | null
    benchmark?: BatteryBenchmarkResponse | null
    loading: boolean
    seriesError?: boolean
}

type PlotPoint = { x: number; y: number; value: number; time: number }
type SavingShape = { tone: 'good' | 'bad'; points: { x: number; y: number }[] }
type Bar = {
    index: number
    left: number
    width: number
    importH: number
    exportH: number
    importCost: number
    exportRevenue: number
    dsRunning: number | null
    gridRunning: number | null
    actualRunning: number | null
    start: string
    end: string
    /** x (percent) of the bucket end, where the running lines hold the bucket's value */
    endX: number
    /** y (percent) of each running line at the bucket end; null where that line has a gap there */
    dsY: number | null
    gridY: number | null
    actualY: number | null
}
type ExcludedBand = {
    left: number
    width: number
    startMs: number
    endMs: number
    slots: number
    reason: string
    component: string | null
}

export interface CostChartGeometry {
    slots: number
    bars: Bar[]
    actualSegments: PlotPoint[][]
    dsSegments: { tone: 'good' | 'bad'; points: PlotPoint[] }[]
    gridSegments: PlotPoint[][]
    saving: SavingShape[]
    hindsightSegments: PlotPoint[][]
    hindsightArea: SavingShape[]
    hindsightExcluded: { left: number; width: number }[]
    /** Slots left out of the comparison, positioned on the full period axis (epoch ms based) */
    excludedBands: ExcludedBand[]
    /** Slots kept in the comparison with an unmeasured component; the lines run through them */
    partialBands: ExcludedBand[]
    ticks: AxisTick[]
    zeroY: number
    hasComparison: boolean
}

const BAR_ZONE = 30
const PAD = 8

function localParts(timestamp: number, timezone: string) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    }).formatToParts(new Date(timestamp))
    const get = (key: string) => Number(parts.find((part) => part.type === key)?.value ?? 0)
    return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute') }
}

function localMidnightEpoch(timestamp: number, timezone: string, addDays = 0): number {
    const local = localParts(timestamp, timezone)
    const targetDate = new Date(Date.UTC(local.year, local.month - 1, local.day + addDays))
    const target = Date.UTC(targetDate.getUTCFullYear(), targetDate.getUTCMonth(), targetDate.getUTCDate())
    let candidate = target
    for (let attempt = 0; attempt < 5; attempt += 1) {
        const represented = localParts(candidate, timezone)
        const representedAsUtc = Date.UTC(
            represented.year,
            represented.month - 1,
            represented.day,
            represented.hour,
            represented.minute,
        )
        const delta = target - representedAsUtc
        if (delta === 0) return candidate
        candidate += delta
    }
    return candidate
}

function offsetLabel(timestamp: number, timezone: string): string {
    const local = localParts(timestamp, timezone)
    const localAsUtc = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute)
    const minutes = Math.round((localAsUtc - timestamp) / 60_000)
    const sign = minutes < 0 ? '−' : '+'
    const absolute = Math.abs(minutes)
    return `${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`
}

function hourKey(timestamp: number, timezone: string): string {
    const local = localParts(timestamp, timezone)
    return `${local.year}-${local.month}-${local.day}T${local.hour}`
}

function formatHour(timestamp: number, timezone: string, includeOffset: boolean): string {
    const local = localParts(timestamp, timezone)
    const time = `${String(local.hour).padStart(2, '0')}:${String(local.minute).padStart(2, '0')}`
    return includeOffset ? `${time} ${offsetLabel(timestamp, timezone)}` : time
}

function formatDay(timestamp: number, timezone: string): string {
    const parts = localParts(timestamp, timezone)
    const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day))
    return new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: '2-digit', month: '2-digit' }).format(date)
}

function buildTicks(axisStart: number, axisEnd: number, hourly: boolean, timezone: string): AxisTick[] {
    const duration = axisEnd - axisStart
    const position = (time: number) => ((time - axisStart) / duration) * 100
    if (!hourly) {
        return [
            { x: 0, label: formatDay(axisStart, timezone), row: 1, align: 'start' },
            { x: 100, label: formatDay(axisEnd - 1, timezone), row: 1, align: 'end' },
        ]
    }

    const ticks: { time: number; elapsedHours: number; key: string }[] = []
    for (let time = axisStart, elapsedHours = 0; time <= axisEnd; time += 3_600_000, elapsedHours += 1) {
        ticks.push({ time: Math.min(time, axisEnd), elapsedHours, key: hourKey(Math.min(time, axisEnd), timezone) })
        if (time + 3_600_000 > axisEnd) break
    }
    const keyCounts = new Map<string, number>()
    for (const tick of ticks) keyCounts.set(tick.key, (keyCounts.get(tick.key) ?? 0) + 1)
    const totalHours = duration / 3_600_000
    const repeatedIndexes = new Map<string, number>()
    return ticks
        .filter(
            (tick, index) =>
                index === 0 ||
                tick.time === axisEnd ||
                tick.elapsedHours % 6 === 0 ||
                (keyCounts.get(tick.key) ?? 0) > 1,
        )
        .map((tick) => {
            const repeated = (keyCounts.get(tick.key) ?? 0) > 1
            const repeatedIndex = repeatedIndexes.get(tick.key) ?? 0
            repeatedIndexes.set(tick.key, repeatedIndex + 1)
            const label = tick.time === axisEnd ? String(totalHours) : formatHour(tick.time, timezone, repeated)
            return {
                x: position(tick.time),
                label,
                repeated,
                row: repeated ? ((repeatedIndex % 2) as 0 | 1) : tick.time === axisEnd && totalHours > 24 ? 0 : 1,
                align:
                    repeated && repeatedIndex === 1
                        ? 'start'
                        : tick.time === axisStart
                          ? 'start'
                          : tick.time === axisEnd
                            ? 'end'
                            : 'center',
            }
        })
}

function splitDsAtZero(points: PlotPoint[]): { tone: 'good' | 'bad'; points: PlotPoint[] }[] {
    const result: { tone: 'good' | 'bad'; points: PlotPoint[] }[] = []
    const append = (tone: 'good' | 'bad', segment: PlotPoint[]) => {
        const previous = result[result.length - 1]
        if (previous?.tone === tone && previous.points[previous.points.length - 1]?.time === segment[0]?.time) {
            previous.points.push(...segment.slice(1))
        } else {
            result.push({ tone, points: segment })
        }
    }
    for (let index = 1; index < points.length; index += 1) {
        const a = points[index - 1]
        const b = points[index]
        const toneFor = (value: number): 'good' | 'bad' => (value <= 0 ? 'good' : 'bad')
        if (a.value * b.value < 0) {
            const t = a.value / (a.value - b.value)
            const cross: PlotPoint = {
                time: a.time + (b.time - a.time) * t,
                x: a.x + (b.x - a.x) * t,
                y: a.y + (b.y - a.y) * t,
                value: 0,
            }
            append(toneFor(a.value), [a, cross])
            append(toneFor(b.value), [cross, b])
        } else {
            append(toneFor((a.value + b.value) / 2), [a, b])
        }
    }
    if (points.length === 1) append(points[0].value <= 0 ? 'good' : 'bad', points)
    return result
}

function makeSavingShapes(ds: PlotPoint[][], grid: PlotPoint[][]): SavingShape[] {
    const shapes: SavingShape[] = []
    const pushPair = (a: PlotPoint, b: PlotPoint, gridA: PlotPoint, gridB: PlotPoint) => {
        const differenceA = gridA.value - a.value
        const differenceB = gridB.value - b.value
        if (differenceA === 0 && differenceB === 0) return
        const polygon = (ds0: PlotPoint, ds1: PlotPoint, grid0: PlotPoint, grid1: PlotPoint, toneValue: number) => {
            const tone = toneValue >= 0 ? 'good' : 'bad'
            shapes.push({ tone, points: [ds0, ds1, grid1, grid0].map(({ x, y }) => ({ x, y })) })
        }
        if (differenceA * differenceB < 0) {
            const t = differenceA / (differenceA - differenceB)
            const crossDs: PlotPoint = {
                ...a,
                x: a.x + (b.x - a.x) * t,
                y: a.y + (b.y - a.y) * t,
                value: a.value + (b.value - a.value) * t,
                time: a.time + (b.time - a.time) * t,
            }
            const crossGrid: PlotPoint = {
                ...gridA,
                x: gridA.x + (gridB.x - gridA.x) * t,
                y: gridA.y + (gridB.y - gridA.y) * t,
                value: gridA.value + (gridB.value - gridA.value) * t,
                time: gridA.time + (gridB.time - gridA.time) * t,
            }
            polygon(a, crossDs, gridA, crossGrid, differenceA)
            polygon(crossDs, b, crossGrid, gridB, differenceB)
        } else {
            polygon(a, b, gridA, gridB, differenceA + differenceB)
        }
    }
    ds.forEach((segment, index) => {
        const gridSegment = grid[index]
        if (!gridSegment || segment.length !== gridSegment.length) return
        for (let point = 1; point < segment.length; point += 1) {
            pushPair(segment[point - 1], segment[point], gridSegment[point - 1], gridSegment[point])
        }
    })
    return shapes
}

/** Pure geometry uses the full installation-local period and elapsed UTC time. */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function computeCostChartGeometry(
    series: CostSeriesResponse,
    benchmark: BatteryBenchmarkResponse | null = null,
): CostChartGeometry {
    const comparison = series.grid_only_comparison
    const axis = comparison?.time_axis
    const timezone = axis?.timezone ?? 'UTC'
    const axisStart = axis ? Date.parse(axis.start) : Math.min(...series.points.map((point) => Date.parse(point.start)))
    const fallbackEnd = axisStart + (series.bucket === 'hour' ? 24 : 86_400) * 3_600_000
    const axisEnd = axis ? Date.parse(axis.end) : fallbackEnd
    const duration = Math.max(1, axisEnd - axisStart)
    const hasComparison = !!comparison && (comparison.status === 'available' || comparison.status === 'partial')
    const comparisonPoints = hasComparison && comparison && 'points' in comparison ? comparison.points : []
    const dataBars: (GridOnlyBucketPoint | CostSeriesPoint)[] = hasComparison ? comparisonPoints : series.points
    const barMax = Math.max(
        1e-6,
        ...dataBars.flatMap((point) => [Math.abs(point.import_cost_sek), Math.abs(point.export_revenue_sek)]),
    )
    const bars: Bar[] = dataBars.map((point, index) => {
        const start = Date.parse(point.start)
        const end =
            'end' in point
                ? Date.parse(point.end)
                : series.bucket === 'hour'
                  ? start + 3_600_000
                  : localMidnightEpoch(start, timezone, 1)
        const left = ((start - axisStart) / duration) * 100
        const width = Math.max(0, ((end - start) / duration) * 100)
        const importH = (Math.abs(point.import_cost_sek) / barMax) * BAR_ZONE
        const exportH = (Math.abs(point.export_revenue_sek) / barMax) * BAR_ZONE
        return {
            index,
            left,
            width,
            importH,
            exportH,
            importCost: point.import_cost_sek,
            exportRevenue: point.export_revenue_sek,
            dsRunning: 'cumulative_ds_cost_sek' in point ? point.cumulative_ds_cost_sek : null,
            gridRunning: 'cumulative_grid_only_cost_sek' in point ? point.cumulative_grid_only_cost_sek : null,
            actualRunning: 'cumulative_net_cost_sek' in point ? point.cumulative_net_cost_sek : null,
            start: point.start,
            end: 'end' in point ? point.end : new Date(end).toISOString(),
            endX: ((end - axisStart) / duration) * 100,
            dsY: null,
            gridY: null,
            actualY: null,
        }
    })

    const values: number[] = [0]
    let actualSegments: PlotPoint[][] = []
    const dsRawSegments: PlotPoint[][] = []
    const gridRawSegments: PlotPoint[][] = []
    const xOf = (time: number) => ((time - axisStart) / duration) * 100

    if (hasComparison && comparison) {
        for (const segment of comparison.segments) {
            const ds: PlotPoint[] = []
            const grid: PlotPoint[] = []
            for (const point of segment.points) {
                const time = Date.parse(point.at)
                const dsValue = point.cumulative_ds_cost_sek
                const gridValue = point.cumulative_grid_only_cost_sek
                values.push(dsValue, gridValue)
                ds.push({ x: xOf(time), y: 0, value: dsValue, time })
                grid.push({ x: xOf(time), y: 0, value: gridValue, time })
            }
            dsRawSegments.push(ds)
            gridRawSegments.push(grid)
        }
    } else if (series.points.length > 0) {
        let actual = 0
        const points: PlotPoint[] = [{ x: xOf(axisStart), y: 0, value: 0, time: axisStart }]
        for (const point of series.points) {
            actual = point.cumulative_net_cost_sek
            const start = Date.parse(point.start)
            const end = series.bucket === 'hour' ? start + 3_600_000 : localMidnightEpoch(start, timezone, 1)
            values.push(actual)
            points.push({ x: xOf(end), y: 0, value: actual, time: end })
        }
        actualSegments = [points]
    }

    // Hindsight: day-end DS cumulative minus cumulative missed value of scored days.
    const hindsightRaw: PlotPoint[][] = []
    const hindsightDs: PlotPoint[][] = []
    const hindsightExcluded: { left: number; width: number }[] = []
    if (benchmark && series.bucket === 'day' && hasComparison) {
        const byDate = new Map(benchmark.days.map((day) => [day.date, day]))
        let missed = 0
        let open = false
        for (const point of comparisonPoints) {
            const start = Date.parse(point.start)
            const end = Date.parse(point.end)
            const local = localParts(start, timezone)
            const date = `${local.year}-${String(local.month).padStart(2, '0')}-${String(local.day).padStart(2, '0')}`
            const day = byDate.get(date)
            if (day?.status !== 'scored' || day.missed_sek == null) {
                if (day) hindsightExcluded.push({ left: xOf(start), width: xOf(end) - xOf(start) })
                open = false
                continue
            }
            const dsEnd = point.cumulative_ds_cost_sek
            if (!open) {
                const dsStart = dsEnd - point.ds_cost_sek
                hindsightDs.push([{ x: xOf(start), y: 0, value: dsStart, time: start }])
                hindsightRaw.push([{ x: xOf(start), y: 0, value: dsStart - missed, time: start }])
                open = true
            }
            missed += day.missed_sek
            hindsightDs[hindsightDs.length - 1].push({ x: xOf(end), y: 0, value: dsEnd, time: end })
            hindsightRaw[hindsightRaw.length - 1].push({ x: xOf(end), y: 0, value: dsEnd - missed, time: end })
            values.push(dsEnd - missed)
        }
    }

    // Excluded spans arrive as offset-qualified ISO strings; epoch ms keeps DST days exact.
    const bandsOf = (spans: readonly ExcludedSpan[] | undefined): ExcludedBand[] => {
        const bands: ExcludedBand[] = []
        for (const span of spans ?? []) {
            const startMs = Date.parse(span.start)
            const endMs = Date.parse(span.end)
            const from = Math.max(startMs, axisStart)
            const to = Math.min(endMs, axisEnd)
            if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) continue
            bands.push({
                left: xOf(from),
                width: xOf(to) - xOf(from),
                startMs,
                endMs,
                slots: span.slots,
                reason: span.reason,
                component: span.component,
            })
        }
        return bands
    }
    const excludedBands = hasComparison && comparison ? bandsOf(comparison.excluded_spans) : []
    const partialBands = hasComparison && comparison ? bandsOf(comparison.partial_spans) : []

    const high = Math.max(0, ...values)
    const low = Math.min(0, ...values)
    const span = high - low || 1
    const yOf = (value: number) => PAD + ((high - value) / span) * (100 - 2 * PAD)
    const withY = (points: PlotPoint[][]) =>
        points.map((segment) => segment.map((point) => ({ ...point, y: yOf(point.value) })))
    const actualWithY = withY(actualSegments)
    const dsWithY = withY(dsRawSegments)
    const dsSegments = dsWithY.flatMap((segment) => splitDsAtZero(segment))
    const gridSegments = withY(gridRawSegments)
    const saving = makeSavingShapes(dsWithY, gridSegments)
    // A bucket's crosshair dot sits on a line only where the line really has a point at the bucket end.
    const yAt = (segments: PlotPoint[][], time: number): number | null => {
        for (const segment of segments) {
            for (const point of segment) if (Math.abs(point.time - time) < 1000) return point.y
        }
        return null
    }
    for (const bar of bars) {
        const endMs = Date.parse(bar.end)
        bar.dsY = yAt(dsWithY, endMs)
        bar.gridY = yAt(gridSegments, endMs)
        bar.actualY = yAt(actualWithY, endMs)
    }
    const zeroY = yOf(0)
    const hindsightSegments = withY(hindsightRaw)
    const hindsightArea = makeSavingShapes(withY(hindsightDs), hindsightSegments)

    if (!hasComparison && actualWithY.length > 0) {
        const final = actualWithY[0][actualWithY[0].length - 1]?.value ?? 0
        const areaStart = actualWithY[0][0]
        const areaEnd = actualWithY[0][actualWithY[0].length - 1]
        if (areaStart && areaEnd) {
            saving.push({
                tone: final <= 0 ? 'good' : 'bad',
                points: [
                    { x: areaStart.x, y: zeroY },
                    ...actualWithY[0].map(({ x, y }) => ({ x, y })),
                    { x: areaEnd.x, y: zeroY },
                ],
            })
        }
    }

    return {
        slots: duration / (series.bucket === 'hour' ? 3_600_000 : 86_400_000),
        bars,
        actualSegments: actualWithY,
        dsSegments,
        gridSegments,
        saving,
        hindsightSegments,
        hindsightArea,
        hindsightExcluded,
        excludedBands,
        partialBands,
        ticks: buildTicks(axisStart, axisEnd, series.bucket === 'hour', timezone),
        zeroY,
        hasComparison,
    }
}

function pathOf(points: Pick<PlotPoint, 'x' | 'y'>[]): string {
    return points.map((point, index) => `${index === 0 ? 'M' : 'L'}${point.x},${point.y}`).join(' ')
}

/** Tone of an amount where a positive cost means paying (bad) and a negative one earning (good). */
function costTone(value: number): string {
    return value > 0 ? 'text-bad' : value < 0 ? 'text-good' : 'text-muted'
}

const PLOT_FRAME = 'relative flex-1 min-h-[88px] rounded border border-line/60 bg-canvas/90'

export default function CostSeriesChart({ series, benchmark = null, loading, seriesError = false }: Props) {
    const currency = useCurrency()
    const gradientId = useId().replace(/:/g, '')
    const [hover, setHover] = useState<number | null>(null)
    // Pointer type of the press in progress; null when the click came from the keyboard.
    const pressType = useRef<string | null>(null)
    // A touch that moved scrubs; it clears on release instead of toggling like a tap.
    const dragged = useRef(false)
    const plotRef = useRef<HTMLDivElement>(null)
    const [axisRef, axisWidth] = useElementWidth<HTMLDivElement>()
    const hasComparisonPoints =
        !!series?.grid_only_comparison &&
        (series.grid_only_comparison.status === 'available' || series.grid_only_comparison.status === 'partial') &&
        series.grid_only_comparison.points.length > 0
    const hasRenderablePoints = !!series && (series.points.length > 0 || hasComparisonPoints)
    const geometry = useMemo(
        () => (hasRenderablePoints && series ? computeCostChartGeometry(series, benchmark) : null),
        [hasRenderablePoints, series, benchmark],
    )

    if (loading && !series) {
        return <div className="skeleton flex-1 min-h-[88px] w-full rounded" aria-busy="true" />
    }
    if (seriesError && !series) {
        return (
            <div
                className="flex-1 min-h-[88px] flex items-center justify-center rounded border border-line/60 bg-canvas/90 text-xs text-muted"
                role="status"
                data-testid="cost-chart-error"
            >
                Unable to load chart data for this period
            </div>
        )
    }
    if (!series || !hasRenderablePoints) {
        return (
            <div className="flex-1 min-h-[88px] flex items-center justify-center rounded border border-line/60 bg-canvas/90 text-xs text-muted">
                No recorded slots yet for this period
            </div>
        )
    }
    if (!geometry) return null

    const hovered = hover === null ? null : (geometry.bars[hover] ?? null)
    const comparison = series.grid_only_comparison
    const timezone = comparison?.time_axis.timezone ?? 'UTC'
    const repeatedHours = new Map<string, number>()
    const axis = comparison?.time_axis
    const hourStarts =
        axis && series.bucket === 'hour'
            ? Array.from(
                  { length: Math.ceil((Date.parse(axis.end) - Date.parse(axis.start)) / 3_600_000) },
                  (_, index) => Date.parse(axis.start) + index * 3_600_000,
              )
            : geometry.bars.map((bar) => Date.parse(bar.start))
    for (const start of hourStarts) {
        const key = hourKey(start, timezone)
        repeatedHours.set(key, (repeatedHours.get(key) ?? 0) + 1)
    }
    const bucketLabel = (startIso: string) =>
        series.bucket === 'hour'
            ? formatHour(
                  Date.parse(startIso),
                  timezone,
                  (repeatedHours.get(hourKey(Date.parse(startIso), timezone)) ?? 0) > 1,
              )
            : formatDay(Date.parse(startIso), timezone)
    const hoveredLabel = hovered ? bucketLabel(hovered.start) : null
    const hoveredStartMs = hovered ? Date.parse(hovered.start) : null
    const hoveredEndMs = hovered ? Date.parse(hovered.end) : null
    const hoveredExclusions =
        hoveredStartMs === null || hoveredEndMs === null
            ? []
            : geometry.excludedBands.filter((band) => band.startMs < hoveredEndMs && band.endMs > hoveredStartMs)
    const clock = (timestamp: number) =>
        formatHour(timestamp, timezone, (repeatedHours.get(hourKey(timestamp, timezone)) ?? 0) > 1)
    const spanRange = (band: ExcludedBand) =>
        series.bucket === 'hour'
            ? `${clock(band.startMs)}–${clock(band.endMs)}`
            : `${formatDay(band.startMs, timezone)} ${clock(band.startMs)}–${formatDay(band.endMs, timezone)} ${clock(band.endMs)}`
    const lineTone = series.points[series.points.length - 1]?.cumulative_net_cost_sek ?? 0
    const actualTone = lineTone <= 0 ? 'stroke-good' : 'stroke-bad'
    const hasExport = geometry.bars.some((bar) => bar.exportH > 0)
    const hasHindsight = geometry.hindsightSegments.length > 0 || geometry.hindsightExcluded.length > 0
    const unit = moneyUnitLabel(currency)
    // The fill takes the tone of the DS line it hangs from: earning (at or below zero) good, paying bad.
    const fillTone = (shape: { tone: 'good' | 'bad'; points: { y: number }[] }): 'good' | 'bad' => {
        if (!geometry.hasComparison) return shape.tone
        return (shape.points[0].y + shape.points[1].y) / 2 >= geometry.zeroY ? 'good' : 'bad'
    }

    const barAt = (clientX: number): number | null => {
        const rect = plotRef.current?.getBoundingClientRect()
        if (!rect || rect.width <= 0) return null
        const percent = ((clientX - rect.left) / rect.width) * 100
        const bar = geometry.bars.find((item) => percent >= item.left && percent <= item.left + item.width)
        return bar ? bar.index : null
    }
    const onTouchMove = (event: TouchEvent) => {
        const touch = event.touches[0]
        if (!touch) return
        dragged.current = true
        setHover(barAt(touch.clientX))
    }
    const endTouch = () => {
        if (dragged.current) {
            dragged.current = false
            pressType.current = null
            setHover(null)
        }
    }

    const readoutTail = (bar: Bar) => (
        <>
            {' '}
            {unit}
            {' · IMP '}
            <span className="text-bad">{readoutAmount(bar.importCost)}</span>
        </>
    )

    return (
        <div className={`flex h-full min-h-0 flex-1 flex-col ${loading ? 'opacity-60' : ''} transition-opacity`}>
            <div
                className="mb-1.5 flex min-h-4 flex-wrap items-center justify-between gap-x-2 gap-y-0.5 px-0.5 text-[9px] tracking-wider text-muted"
                data-testid="cost-chart-header"
            >
                {hovered ? (
                    <div
                        className="min-w-0 max-w-full truncate whitespace-nowrap rounded bg-accent/10 px-1.5 py-0.5 font-semibold uppercase tabular-nums text-text"
                        data-testid="cost-chart-readout"
                    >
                        {hoveredLabel}
                        {geometry.hasComparison ? (
                            <>
                                {' · DS '}
                                <span className={costTone(hovered.dsRunning ?? 0)}>
                                    {readoutAmount(hovered.dsRunning ?? 0)}
                                </span>
                                {' / GRID '}
                                <span className={costTone(hovered.gridRunning ?? 0)}>
                                    {readoutAmount(hovered.gridRunning ?? 0)}
                                </span>
                            </>
                        ) : (
                            <>
                                {' · ACTUAL '}
                                <span className={costTone(hovered.actualRunning ?? 0)}>
                                    {readoutAmount(hovered.actualRunning ?? 0)}
                                </span>
                            </>
                        )}
                        {readoutTail(hovered)}
                    </div>
                ) : (
                    <>
                        <span className="min-w-0 truncate font-semibold uppercase">
                            {series.bucket === 'hour' ? 'Actual cost so far' : 'Actual cost per day'}
                        </span>
                        <div className="flex shrink-0 items-center gap-2">
                            <span className="flex items-center gap-1 whitespace-nowrap">
                                <span className="h-1.5 w-1.5 rounded-[1px] bg-bad/60" />
                                imp
                            </span>
                            {hasExport && (
                                <span className="flex items-center gap-1 whitespace-nowrap">
                                    <span className="h-1.5 w-1.5 rounded-[1px] bg-good/60" />
                                    exp
                                </span>
                            )}
                            {geometry.hasComparison ? (
                                <>
                                    <span className="flex items-center gap-1 whitespace-nowrap">
                                        <span className="h-0.5 w-2.5 rounded-full bg-gradient-to-r from-bad to-good" />
                                        DS
                                    </span>
                                    <span className="flex items-center gap-1 whitespace-nowrap">
                                        <span className="w-2.5 border-t border-dashed border-muted" />
                                        grid
                                    </span>
                                    {hasHindsight && (
                                        <span className="flex items-center gap-1 whitespace-nowrap">
                                            <span className="w-2.5 border-t-2 border-dotted border-accent" />
                                            hindsight
                                        </span>
                                    )}
                                </>
                            ) : (
                                <span className="flex items-center gap-1 whitespace-nowrap">
                                    <span className="h-0.5 w-2.5 rounded-full bg-gradient-to-r from-bad to-good" />
                                    Actual
                                </span>
                            )}
                        </div>
                    </>
                )}
            </div>

            <div
                ref={plotRef}
                className={`${PLOT_FRAME} cursor-crosshair touch-pan-y overflow-hidden`}
                onMouseLeave={() => setHover(null)}
                onTouchStart={() => {
                    dragged.current = false
                }}
                onTouchMove={onTouchMove}
                onTouchEnd={endTouch}
                onTouchCancel={endTouch}
            >
                {geometry.partialBands.map((band) => (
                    <div
                        key={`partial-${band.startMs}-${band.reason}-${band.component}`}
                        data-testid="cost-partial-span"
                        data-component={band.component ?? ''}
                        aria-hidden="true"
                        className="cost-partial-band"
                        style={{ left: `${band.left}%`, width: `${band.width}%` }}
                    />
                ))}
                {geometry.excludedBands.map((band) => (
                    <div
                        key={`excluded-${band.startMs}-${band.reason}-${band.component}`}
                        data-testid="cost-excluded-span"
                        data-reason={band.reason}
                        aria-hidden="true"
                        className="cost-chart-excluded"
                        style={{ left: `${band.left}%`, width: `${band.width}%` }}
                    />
                ))}
                <svg
                    className="absolute inset-0 h-full w-full cost-chart-reveal"
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                >
                    <defs>
                        {(['good', 'bad'] as const).map((tone) => (
                            <linearGradient key={tone} id={`${gradientId}-${tone}`} x1="0" y1="0" x2="0" y2="1">
                                <stop
                                    offset="0%"
                                    style={{ stopColor: `rgb(var(--color-${tone}))`, stopOpacity: 0.3 }}
                                />
                                <stop
                                    offset="100%"
                                    style={{ stopColor: `rgb(var(--color-${tone}))`, stopOpacity: 0.03 }}
                                />
                            </linearGradient>
                        ))}
                    </defs>
                    {[33, 66].map((y) => (
                        <line
                            key={y}
                            x1="0"
                            x2="100"
                            y1={y}
                            y2={y}
                            className="stroke-line"
                            strokeOpacity={0.5}
                            strokeDasharray="1 3"
                            vectorEffect="non-scaling-stroke"
                        />
                    ))}
                    <line
                        x1="0"
                        x2="100"
                        y1={geometry.zeroY}
                        y2={geometry.zeroY}
                        className="stroke-muted"
                        strokeOpacity={0.5}
                        strokeDasharray="2 2"
                        vectorEffect="non-scaling-stroke"
                        data-testid="cost-chart-zero-line"
                    />
                    {geometry.bars.map((bar) => (
                        <g key={bar.index} className="cost-chart-bar" style={{ animationDelay: `${bar.index * 15}ms` }}>
                            <rect
                                x={bar.left + bar.width * 0.12}
                                width={bar.width * 0.35}
                                y={100 - bar.importH}
                                height={bar.importH}
                                className={`fill-bad ${hover === bar.index ? 'opacity-80' : 'opacity-35'}`}
                            />
                            <rect
                                x={bar.left + bar.width * 0.53}
                                width={bar.width * 0.35}
                                y={100 - bar.exportH}
                                height={bar.exportH}
                                className={`fill-good ${hover === bar.index ? 'opacity-80' : 'opacity-35'}`}
                            />
                        </g>
                    ))}
                    {geometry.saving.map((shape, index) => (
                        <path
                            key={`saving-${index}`}
                            data-testid="cost-chart-saving"
                            d={`${pathOf(shape.points)} Z`}
                            fill={`url(#${gradientId}-${fillTone(shape)})`}
                        />
                    ))}
                    {geometry.hindsightExcluded.map((band, index) => (
                        <rect
                            key={`hindsight-excluded-${index}`}
                            data-testid="hindsight-excluded"
                            x={band.left}
                            width={band.width}
                            y={0}
                            height={100}
                            className="fill-muted"
                            fillOpacity={0.08}
                        />
                    ))}
                    {geometry.hindsightArea.map((shape, index) => (
                        <path
                            key={`hindsight-area-${index}`}
                            data-testid="hindsight-area"
                            d={`${pathOf(shape.points)} Z`}
                            className="fill-accent"
                            fillOpacity={0.18}
                        />
                    ))}
                    {geometry.hasComparison ? (
                        <>
                            {geometry.hindsightSegments.map((segment, index) => (
                                <path
                                    key={`hindsight-${index}`}
                                    data-testid="hindsight-line"
                                    d={pathOf(segment)}
                                    fill="none"
                                    className="stroke-accent"
                                    strokeWidth="1.5"
                                    strokeDasharray="1 3"
                                    strokeLinecap="round"
                                    vectorEffect="non-scaling-stroke"
                                />
                            ))}
                            {geometry.gridSegments.map((segment, index) => (
                                <path
                                    key={`grid-${index}`}
                                    data-testid="grid-only-line"
                                    d={pathOf(segment)}
                                    fill="none"
                                    className="stroke-muted"
                                    strokeWidth="1.4"
                                    strokeDasharray="4 3"
                                    strokeLinecap="round"
                                    vectorEffect="non-scaling-stroke"
                                />
                            ))}
                            {geometry.dsSegments.map((segment, index) => (
                                <path
                                    key={`ds-${index}`}
                                    data-testid="ds-line"
                                    d={pathOf(segment.points)}
                                    fill="none"
                                    className={segment.tone === 'good' ? 'stroke-good' : 'stroke-bad'}
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    vectorEffect="non-scaling-stroke"
                                />
                            ))}
                        </>
                    ) : (
                        geometry.actualSegments.map((segment, index) => (
                            <path
                                key={`actual-${index}`}
                                data-testid="actual-line"
                                d={pathOf(segment)}
                                fill="none"
                                className={actualTone}
                                strokeWidth="2"
                                strokeLinejoin="round"
                                vectorEffect="non-scaling-stroke"
                            />
                        ))
                    )}
                </svg>
                <div
                    ref={axisRef}
                    data-testid="cost-chart-axis"
                    className="pointer-events-none absolute inset-x-0 bottom-1 h-6 text-[9px] tabular-nums text-muted"
                >
                    {layoutAxisTicks(geometry.ticks, axisWidth).map((tick, index) => (
                        <span
                            key={`${tick.x}-${tick.label}-${index}`}
                            title={tick.label}
                            className="absolute whitespace-nowrap"
                            style={{
                                left: `${tick.x}%`,
                                top: `${tick.row * 11}px`,
                                marginLeft: tick.align === 'start' ? 6 : tick.align === 'end' ? -6 : 0,
                                transform:
                                    tick.align === 'start'
                                        ? 'translateX(0)'
                                        : tick.align === 'end'
                                          ? 'translateX(-100%)'
                                          : 'translateX(-50%)',
                            }}
                        >
                            {compactAxisLabel(tick.label)}
                        </span>
                    ))}
                </div>
                {hovered && (
                    <div className="pointer-events-none absolute inset-0" data-testid="cost-chart-crosshair">
                        <div
                            className="absolute inset-y-0 border-l border-dashed border-accent-ink/80"
                            style={{ left: `${hovered.endX}%` }}
                        />
                        {geometry.hasComparison ? (
                            <>
                                {hovered.gridY !== null && (
                                    <span
                                        data-testid="cost-chart-dot-grid"
                                        className="absolute h-[7px] w-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px] border-muted bg-canvas"
                                        style={{ left: `${hovered.endX}%`, top: `${hovered.gridY}%` }}
                                    />
                                )}
                                {hovered.dsY !== null && (
                                    <span
                                        data-testid="cost-chart-dot-ds"
                                        className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px] border-canvas bg-accent-ink"
                                        style={{ left: `${hovered.endX}%`, top: `${hovered.dsY}%` }}
                                    />
                                )}
                            </>
                        ) : (
                            hovered.actualY !== null && (
                                <span
                                    data-testid="cost-chart-dot-actual"
                                    className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px] border-canvas bg-accent-ink"
                                    style={{ left: `${hovered.endX}%`, top: `${hovered.actualY}%` }}
                                />
                            )
                        )}
                    </div>
                )}
                {hoveredExclusions.length > 0 && (
                    <div className="pointer-events-none absolute left-1 top-1 max-w-[calc(100%-8px)] rounded bg-canvas/85 px-1 py-0.5 text-[9px] leading-tight text-warn">
                        {hoveredExclusions.map((band) => (
                            <div
                                key={`${band.startMs}-${band.reason}-${band.component}`}
                                data-testid="cost-chart-excluded-readout"
                            >
                                Not compared: {exclusionPhrase(band.reason, band.component)} ({spanRange(band)})
                            </div>
                        ))}
                    </div>
                )}
                <div className="absolute inset-0" aria-label="Cost-series chart buckets">
                    {geometry.bars.map((bar) => (
                        <button
                            key={bar.index}
                            type="button"
                            aria-label={`${series.bucket === 'hour' ? 'Hour' : 'Day'} ${bucketLabel(bar.start)} cost details`}
                            className={`absolute top-0 h-full focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${hover === bar.index ? 'bg-text/5' : ''}`}
                            style={{ left: `${bar.left}%`, width: `${Math.max(bar.width, 0.25)}%` }}
                            // Hover is for mouse/pen only. A touch tap also fires emulated mouseenter and
                            // focus, which would open the readout and let the click toggle it straight back.
                            onPointerEnter={(e) => e.pointerType !== 'touch' && setHover(bar.index)}
                            onPointerDown={(e) => {
                                pressType.current = e.pointerType
                            }}
                            onFocus={() => {
                                if (pressType.current === null) setHover(bar.index)
                            }}
                            onBlur={() => {
                                pressType.current = null
                                setHover(null)
                            }}
                            onClick={() => {
                                const type = pressType.current
                                pressType.current = null
                                // Only a touch tap toggles. Mouse and keyboard already show the readout via
                                // hover/focus, so their click keeps it open instead of flickering it shut.
                                if (type === 'touch') setHover((current) => (current === bar.index ? null : bar.index))
                                else setHover(bar.index)
                            }}
                        />
                    ))}
                </div>
            </div>
        </div>
    )
}
