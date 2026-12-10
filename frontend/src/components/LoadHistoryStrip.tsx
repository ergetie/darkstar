import type { LoadBalancerPointStatus, ProtectionHistoryPoint } from '../lib/api'
import { DEFAULT_SAFETY_PERCENT, PHASE_COLORS, toneColor } from '../lib/fuseRadar'
import { buildStrip } from '../lib/loadHistoryStrip'
import { pointPhases } from '../lib/fuseTelemetry'
import { useElementSize } from '../lib/useElementSize'
import CornerFrame from './gridFinancial/CornerFrame'

const INK = (alpha: number) => `rgb(var(--color-text) / ${alpha})`

/** Smallest height of the strip (px); it grows with the space the column leaves over. */
export const STRIP_MIN_HEIGHT = 80

function Placeholder({ label }: { label: string }) {
    return (
        <div
            data-testid="lb-history-empty"
            className="flex min-h-0 flex-1 items-center justify-center font-mono text-[9px] uppercase tracking-[0.14em] text-muted"
        >
            {label}
        </div>
    )
}

/**
 * Last hour of one protection point: the phase currents as thin lines against the dashed rating, and a heat
 * strip with the heat action level marked. Same data as the Executor page's history chart.
 */
export function PointLoadHistory({
    point,
    history,
    nowMs,
    hours,
    grid = true,
}: {
    point: LoadBalancerPointStatus
    history?: ProtectionHistoryPoint
    nowMs: number
    hours: number
    /** Blueprint grid behind the plot (off in the details drawer). */
    grid?: boolean
}) {
    const [ref, { width, height }] = useElementSize<HTMLDivElement>()
    const phases = pointPhases(point)
    const rating = point.rating_a ?? history?.rating_a ?? 0
    const action = point.fuse_safety_percent ?? history?.safety_percent ?? DEFAULT_SAFETY_PERCENT
    const model = buildStrip(history, phases, nowMs, hours, width, height, rating, action)
    const name = point.name || point.id
    const summary = `${name} phase currents, last ${hours} hour${hours === 1 ? '' : 's'}${rating > 0 ? `, rating ${rating} A` : ''}`

    return (
        <CornerFrame
            className="flex min-h-0 flex-col px-2.5 pb-1.5 pt-1.5"
            testId={`lb-history-${point.id}`}
            grid={grid}
        >
            <div className="mb-1 flex shrink-0 items-center justify-between gap-2 font-mono text-[9px] uppercase tracking-[0.1em] text-muted">
                <span className="min-w-0 truncate">
                    {name} · {hours}H
                </span>
                <span className="flex shrink-0 items-center gap-1.5" aria-hidden>
                    {phases.map((p) => (
                        <span key={p} className="flex items-center gap-1">
                            <span className="h-[2px] w-2.5 rounded-full" style={{ background: PHASE_COLORS[p - 1] }} />L
                            {p}
                        </span>
                    ))}
                </span>
            </div>
            <div ref={ref} className="relative min-h-0 flex-1">
                {model === null ? (
                    <Placeholder label="Collecting history…" />
                ) : (
                    <svg
                        width={width}
                        height={height}
                        viewBox={`0 0 ${width} ${height}`}
                        className="absolute inset-0 block overflow-visible"
                        role="img"
                        aria-label={summary}
                        style={{ fontVariantNumeric: 'tabular-nums' }}
                    >
                        <g data-testid={`lb-history-plot-${point.id}`}>
                            {model.ratingY !== null && (
                                <>
                                    <line
                                        data-testid={`lb-history-rating-${point.id}`}
                                        x1="0"
                                        x2={model.plotW}
                                        y1={model.ratingY}
                                        y2={model.ratingY}
                                        strokeDasharray="4 3"
                                        style={{ stroke: toneColor('coral', 'halo'), strokeOpacity: 0.7 }}
                                    />
                                    <text
                                        x={model.plotW + 4}
                                        y={model.ratingY + 3}
                                        fontSize="8.5"
                                        style={{ fill: toneColor('coral') }}
                                    >
                                        {+rating.toFixed(1)} A
                                    </text>
                                </>
                            )}
                            {model.lines.map((line) => (
                                <path
                                    key={line.phase}
                                    data-testid={`lb-history-line-l${line.phase}`}
                                    d={line.d}
                                    fill="none"
                                    strokeWidth="1.4"
                                    strokeLinejoin="round"
                                    strokeLinecap="round"
                                    style={{ stroke: PHASE_COLORS[line.phase - 1] }}
                                />
                            ))}
                            <rect
                                x="0"
                                y={model.heatTop}
                                width={model.plotW}
                                height={model.heatBottom - model.heatTop}
                                rx="1.5"
                                style={{ fill: INK(0.05) }}
                            />
                            {model.heatArea && (
                                <path
                                    d={model.heatArea}
                                    style={{ fill: toneColor(model.heatTone), fillOpacity: 0.35 }}
                                />
                            )}
                            <path
                                d={model.heatLine}
                                fill="none"
                                strokeWidth="1.2"
                                style={{ stroke: toneColor(model.heatTone) }}
                            />
                            <line
                                data-testid={`lb-history-action-${point.id}`}
                                x1="0"
                                x2={model.plotW}
                                y1={model.actionY}
                                y2={model.actionY}
                                strokeDasharray="3 2"
                                style={{ stroke: toneColor('gold'), strokeOpacity: 0.8 }}
                            />
                            <text
                                x={model.plotW + 4}
                                y={model.heatBottom - 1}
                                fontSize="8.5"
                                style={{ fill: toneColor('gold') }}
                            >
                                heat {Math.round(action)}%
                            </text>
                        </g>
                    </svg>
                )}
            </div>
        </CornerFrame>
    )
}

/** One frame per protection point (the Dashboard card's details drawer). */
export default function LoadHistoryStrip({
    points,
    history,
    nowMs,
    hours,
    columns,
    grid = true,
}: {
    points: LoadBalancerPointStatus[]
    history: { points: ProtectionHistoryPoint[] } | null
    nowMs: number
    hours: number
    columns: 1 | 2
    grid?: boolean
}) {
    return (
        <div
            data-testid="lb-history"
            className={`grid min-h-[80px] flex-1 gap-4 ${columns === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}
            style={{ gridAutoRows: 'minmax(80px, 1fr)' }}
        >
            {points.map((point) => (
                <PointLoadHistory
                    key={point.id}
                    point={point}
                    history={history?.points.find((p) => p.id === point.id)}
                    nowMs={nowMs}
                    hours={hours}
                    grid={grid}
                />
            ))}
        </div>
    )
}
