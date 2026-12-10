import type { CSSProperties } from 'react'
import CornerFrame from './gridFinancial/CornerFrame'
import type { PriceOutlookDay } from '../lib/api'
import { LED_GAP_PX, LED_PITCH_PX, ledPitchVars, ledTotalForWidth } from '../lib/ledGrid'
import { OUTLOOK_MIN_COLS, OUTLOOK_ROWS, computeOutlookLeds, outlookGeometry } from '../lib/priceOutlookLeds'
import { useLedAlignedGrid, useLedFit } from '../lib/useLedAlignedGrid'

/** 7 daily bars; their width, gaps and centring follow the available columns (lib/priceOutlookLeds). */
const BARS = 7

/** Colour token of a price level (the cell colours of the old bar chart). */
const LEVEL_RGB: Record<string, string> = {
    cheap: 'var(--color-good)',
    normal: 'var(--color-warn)',
    expensive: 'var(--color-bad)',
    unknown: 'var(--color-muted)',
}

/** Skeleton bar heights in rows. */
const SKELETON_ROWS = [4, 6, 3, 5, 7, 4, 3]

const OFF = 'bg-lb-cell-off shadow-[inset_0_1px_1px_rgb(0_0_0/0.18)]'

type CellState = 'lit' | 'half' | 'off' | 'skeleton'

const CELL_CLASS: Record<CellState, string> = {
    lit: 'pf-led-lit shadow-[inset_0_1px_0_rgb(255_255_255/0.35)]',
    half: '',
    off: OFF,
    skeleton: 'skeleton',
}

/**
 * 7-day price outlook as a dot-matrix chart on the app's LED grid: 7 bars of 8 rows lit from the bottom (2 cells wide, wider on a wide frame, centred in whole cells),
 * scaled from 0, coloured by price level, with a dashed reference line snapped to a grid line. Without `days` it is the
 * loading skeleton on the same grid, so the frame's blueprint grid stays aligned when the data arrives.
 */
export default function PriceOutlookLeds({
    days,
    referenceAvg,
    caption,
    unit,
    onShowTooltip,
    onHideTooltip,
    tooltipFor,
}: {
    days: PriceOutlookDay[] | null
    referenceAvg?: number | null
    caption: string
    unit: string
    tooltipFor: (day: PriceOutlookDay) => string
    onShowTooltip: (e: React.MouseEvent | React.FocusEvent, text: string) => void
    onHideTooltip: () => void
}) {
    const [frameRef, frameStyle] = useLedAlignedGrid<HTMLDivElement>()
    const [fitRef, { pitch: fitted, width }] = useLedFit<HTMLDivElement>(OUTLOOK_MIN_COLS)
    const { cols, barWidth, gap, used, leftPad } = outlookGeometry(ledTotalForWidth(width, OUTLOOK_MIN_COLS), BARS)
    const slot = barWidth + gap
    /** Grid placement of bar `i`: whole columns, so everything stays on the LED grid. */
    const barColumn = (i: number): CSSProperties => ({ gridColumn: `${leftPad + i * slot + 1} / span ${barWidth}` })
    const columnsGrid: CSSProperties = {
        display: 'grid',
        gridTemplateColumns: `repeat(${cols}, var(--led-cell))`,
        columnGap: LED_GAP_PX,
    }
    const pitchVars = ledPitchVars(fitted > 0 ? fitted : LED_PITCH_PX)

    const shown = days ? days.slice(0, BARS) : []
    const loading = days === null
    const leds = computeOutlookLeds(
        shown.map((d) => d.avg_spot_p50 ?? 0),
        referenceAvg,
    )
    const barCount = loading ? BARS : shown.length

    const cellState = (bar: number, rowFromBottom: number): CellState => {
        if (loading) return rowFromBottom <= SKELETON_ROWS[bar] ? 'skeleton' : 'off'
        if (rowFromBottom <= leds.full[bar]) return 'lit'
        return rowFromBottom === leds.full[bar] + 1 && leds.half[bar] ? 'half' : 'off'
    }

    /** Row (from the bottom) of today's marker: the bar's top lit cell, the bottom row when nothing is lit. */
    const todayRow = (bar: number): number => leds.full[bar] + (leds.half[bar] ? 1 : 0) || 1

    const cells = []
    for (let r = 0; r < OUTLOOK_ROWS; r++) {
        for (let c = 0; c < cols; c++) {
            const rel = c - leftPad
            const bar = Math.floor(rel / slot)
            if (rel < 0 || rel % slot >= barWidth || bar >= BARS || bar >= barCount) {
                cells.push(<span key={`${r}-${c}`} aria-hidden />)
                continue
            }
            const state = cellState(bar, OUTLOOK_ROWS - r)
            const isToday = !loading && shown[bar].days_ahead === 0 && OUTLOOK_ROWS - r === todayRow(bar)
            const rgb = loading ? '' : (LEVEL_RGB[shown[bar].level] ?? LEVEL_RGB.unknown)
            cells.push(
                <span
                    key={`${r}-${c}`}
                    data-state={state}
                    data-today-cell={isToday ? 'true' : undefined}
                    className={`aspect-square rounded-[2px] ${CELL_CLASS[state]}`}
                    style={{
                        ...(state === 'lit' ? { background: `rgb(${rgb})` } : undefined),
                        ...(state === 'half' ? { background: `rgb(${rgb} / 0.5)` } : undefined),
                        ...(state === 'skeleton' ? { animationDelay: `${bar * 120}ms` } : undefined),
                        // Today: outline the bar's top lit cells like the EV target cell, in the text colour and
                        // offset by 1px, since an outline in the bar's own colour vanishes on a lit cell.
                        ...(isToday ? { outline: '1.5px solid rgb(var(--color-text))', outlineOffset: 1 } : undefined),
                        ['--pf-led-glow' as string]: `rgb(${rgb || 'var(--color-muted)'} / 0.5)`,
                    }}
                />,
            )
        }
    }

    return (
        <CornerFrame className="px-2.5 py-2" grid frameRef={frameRef} style={frameStyle} testId="bat-outlook">
            <div className="mb-2 flex items-baseline justify-between gap-2">
                <span className="text-[10px] uppercase tracking-[0.14em] text-muted">{caption}</span>
                <span className="text-[9px] tabular-nums text-muted">{unit}</span>
            </div>
            <div
                ref={fitRef}
                style={pitchVars}
                {...(loading ? { 'aria-busy': true, 'aria-label': 'Loading price outlook' } : undefined)}
            >
                <div
                    data-led-grid
                    data-testid="bat-outlook-grid"
                    className="relative grid w-fit"
                    style={{
                        gridTemplateColumns: `repeat(${cols}, var(--led-cell))`,
                        gridTemplateRows: `repeat(${OUTLOOK_ROWS}, var(--led-cell))`,
                        gap: LED_GAP_PX,
                    }}
                >
                    {cells}
                    {leds.refLine != null && (
                        <div
                            data-testid="bat-outlook-ref"
                            data-line={leds.refLine}
                            aria-hidden
                            data-span={`${leftPad}+${used}`}
                            className="pointer-events-none absolute z-[1] border-t border-dashed border-muted"
                            style={{
                                // Spans the bars' extent: first bar's left edge to the last bar's right edge.
                                left: `calc(${leftPad} * var(--led-pitch))`,
                                width: `calc(${used} * var(--led-pitch) - var(--led-gap))`,
                                // Middle of the gap above row `refLine` (counted from the bottom), where the blueprint line runs.
                                top: `calc(${OUTLOOK_ROWS - leds.refLine} * var(--led-pitch) - var(--led-gap) / 2 - 0.5px)`,
                            }}
                        />
                    )}
                    {!loading && (
                        <div className="absolute inset-0 z-[2]" style={{ ...columnsGrid, gridTemplateRows: '100%' }}>
                            {shown.map((day, i) => {
                                const text = tooltipFor(day)
                                const today = day.days_ahead === 0
                                return (
                                    <div
                                        key={i}
                                        data-testid={`bat-outlook-day-${i}`}
                                        data-today={today ? 'true' : undefined}
                                        className="rounded-[2px]"
                                        style={barColumn(i)}
                                        onMouseEnter={(e) => onShowTooltip(e, text)}
                                        onMouseLeave={onHideTooltip}
                                    />
                                )
                            })}
                        </div>
                    )}
                </div>
                <div
                    data-testid="bat-outlook-labels"
                    className="mt-1.5 w-fit text-[9px] uppercase tracking-tighter text-muted"
                    style={columnsGrid}
                >
                    {loading
                        ? Array.from({ length: BARS }, (_, i) => (
                              <div key={i} className="skeleton mx-auto h-5 w-full rounded-ds-sm" style={barColumn(i)} />
                          ))
                        : shown.map((day, i) => (
                              <div key={i} className="flex flex-col items-center leading-tight" style={barColumn(i)}>
                                  <span>{day.day_label.slice(0, 2)}</span>
                                  <span className="whitespace-nowrap tabular-nums">
                                      {day.avg_spot_p50?.toFixed(day.avg_spot_p50 < 10 ? 1 : 0) ?? '—'}
                                  </span>
                              </div>
                          ))}
                </div>
            </div>
        </CornerFrame>
    )
}
