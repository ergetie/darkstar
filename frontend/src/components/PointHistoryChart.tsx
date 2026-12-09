import { useId, useMemo } from 'react'
import type { DeviceHistory, LoadBalancerPointStatus, ProtectionHistoryPoint } from '../lib/api'
import { PHASE_COLORS, toneColor, type RadarTone } from '../lib/fuseRadar'
import {
    PHASES,
    TREND_ARROW,
    bucketMs,
    deviceValueText,
    heatCells,
    heatTone,
    nearestIndex,
    noDataSpans,
    pointSamples,
    reliefPeriods,
    runs,
    timeTicks,
    type PointSample,
} from '../lib/loadBalancerPanel'
import { formatHistoryTime } from '../lib/protectionHistory'
import { useElementWidth } from '../lib/useElementWidth'
import { CHART, plotWidth, usePlotPointer, type HoverState } from './chartLayout'

const ink = (alpha: number) => `rgb(var(--color-text) / ${alpha})`
const MUTED = 'rgb(var(--color-muted))'
const phaseAlpha = (i: number, a: number) => `rgb(var(--color-phase-l${i + 1}) / ${a})`
const toneAlpha = (tone: RadarTone, a: number, halo = false) =>
    `rgb(var(--color-radar-${tone}${halo ? '-halo' : ''}) / ${a})`

type Props = {
    point: LoadBalancerPointStatus
    history?: ProtectionHistoryPoint
    devices: DeviceHistory[]
    hours: number
    nowMs: number
    timeZone: string
    targetPercent: number
    safetyPercent: number
    stale: boolean
    compact: boolean
    hover: HoverState | null
    onHover: (h: HoverState | null) => void
}

/** History of one protection point: phase currents with zones, relief and gaps, heat strip, crosshair. */
export default function PointHistoryChart({
    point,
    history,
    devices,
    hours,
    nowMs,
    timeZone,
    targetPercent,
    safetyPercent,
    stale,
    compact,
    hover,
    onHover,
}: Props) {
    const uid = useId().replace(/:/g, '')
    const [ref, width] = useElementWidth<HTMLDivElement>()
    const plotW = plotWidth(width)
    const totalW = plotW + CHART.gutterLeft + CHART.gutterRight
    const { top, heatRow: HS } = CHART
    const H = compact ? 84 : 112
    const heatTop = top + H + 5
    const totalH = heatTop + 3 * HS + CHART.axis
    const rating = point.rating_a ?? history?.rating_a ?? 0
    const spanMs = hours * 3_600_000
    const minMs = nowMs - spanMs
    const bucket = bucketMs(history?.bucket_minutes)
    const samples = useMemo(() => pointSamples(history), [history])
    const gaps = useMemo(() => noDataSpans(samples, bucket, nowMs), [samples, bucket, nowMs])
    const reliefs = useMemo(() => reliefPeriods(samples, bucket), [samples, bucket])

    const x = (ms: number) => Math.max(0, Math.min(plotW, ((ms - minMs) / spanMs) * plotW))
    const peakMax = Math.max(0, ...samples.flatMap((s) => s.peak.map((v) => v ?? 0)))
    const ymax = Math.max(rating * 1.2, peakMax * 1.05, 1)
    const y = (v: number) => top + H - (Math.min(v, ymax) / ymax) * H
    const yRating = y(rating)
    const yTarget = y((rating * targetPercent) / 100)
    const visible = samples.filter((s) => s.tMs + bucket > minMs)

    const pathOf = (pick: (s: PointSample) => number | null) =>
        runs(visible, bucket, pick)
            .map(
                (run) =>
                    run
                        .map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.tMs).toFixed(1)} ${y(p.value).toFixed(1)}`)
                        .join('') +
                    (run.length === 1 ? `L${(x(run[0].tMs) + 0.5).toFixed(1)} ${y(run[0].value).toFixed(1)}` : ''),
            )
            .join('')
    const bandOf = (i: number) =>
        runs(visible, bucket, (s) =>
            s.avg[i] !== null ? { a: s.avg[i] as number, p: (s.peak[i] ?? s.avg[i]) as number } : null,
        )
            .filter((run) => run.length > 1)
            .map(
                (run) =>
                    `M${run.map((p) => `${x(p.tMs).toFixed(1)} ${y(p.value.p).toFixed(1)}`).join('L')}L${run
                        .slice()
                        .reverse()
                        .map((p) => `${x(p.tMs).toFixed(1)} ${y(p.value.a).toFixed(1)}`)
                        .join('L')}Z`,
            )
            .join('')

    // Live values at the right end of the lines (status), spaced so they never overlap.
    const live = PHASES.map((p) => (stale ? null : (point.phase_current_a[p] ?? null)))
    const liveY = live.map((v) => (v === null ? null : y(v) + 3))
    const placed: (number | null)[] = [...liveY]
    {
        const order = liveY
            .map((v, i) => ({ v, i }))
            .filter((e): e is { v: number; i: number } => e.v !== null)
            .sort((a, b) => a.v - b.v)
        let last = -99
        for (const e of order) {
            const v = Math.max(e.v, last + 11)
            placed[e.i] = v
            last = v
        }
        // Keep the labels inside the plot: when the stack runs past the bottom, shift it up.
        let limit = top + H
        for (const e of [...order].reverse()) {
            const v = Math.min(placed[e.i] ?? 0, limit)
            placed[e.i] = v
            limit = v - 11
        }
    }

    const hasData = visible.length > 0
    const ticks = timeTicks(hours)
    const hovered = hover && hover.ms >= minMs && hover.ms <= nowMs ? hover : null
    const hoverIdx = hovered
        ? nearestIndex(
              samples.map((s) => s.tMs),
              bucket,
              hovered.ms,
          )
        : null
    const hoverSample = hoverIdx !== null ? samples[hoverIdx] : null
    const pointer = usePlotPointer(minMs, spanMs, plotW, point.id, onHover)
    const carried = point.carries ?? null
    const tipDevices = devices.filter(
        (d) => carried === null || carried.includes(d.key) || carried.includes(`${d.key}:`),
    )
    const tipRows = hoverSample
        ? tipDevices
              .map((d) => {
                  const idx = nearestIndex(
                      d.samples.map((s) => Date.parse(s.t)),
                      bucketMs(d.bucket_minutes),
                      hovered?.ms ?? 0,
                  )
                  return idx === null ? null : { name: d.name, text: deviceValueText(d, d.samples[idx]) }
              })
              .filter((r): r is { name: string; text: string } => r !== null)
        : []
    const showTip = hovered && hovered.source === point.id && hoverSample
    const tipW = 196
    const tipH =
        30 + 12 * 3 + (tipRows.length > 0 ? 6 + 11 * Math.min(tipRows.length, 4) + (tipRows.length > 4 ? 11 : 0) : 0)
    const cx = hovered ? x(hovered.ms) : 0
    const tipX = cx > plotW / 2 ? cx - tipW - 10 : cx + 10

    const summary = `${point.name || point.id} phase currents, last ${hours} hours, rating ${rating} A`

    return (
        <div ref={ref} className="min-w-0" data-testid={`point-chart-${point.id}`}>
            <svg
                width={totalW}
                height={totalH}
                viewBox={`0 0 ${totalW} ${totalH}`}
                className="block max-w-full overflow-visible"
                role="img"
                aria-label={summary}
                style={{ fontVariantNumeric: 'tabular-nums' }}
            >
                <defs>
                    <filter id={`${uid}gl`} x="-5%" y="-30%" width="110%" height="160%">
                        <feGaussianBlur stdDeviation="2.2" />
                    </filter>
                    <pattern
                        id={`${uid}hatch`}
                        width="6"
                        height="6"
                        patternUnits="userSpaceOnUse"
                        patternTransform="rotate(45)"
                    >
                        <line x1="0" y1="0" x2="0" y2="6" strokeWidth="2" style={{ stroke: ink(0.09) }} />
                    </pattern>
                    <clipPath id={`${uid}over`}>
                        <rect x="0" y={top} width={plotW} height={Math.max(0, yRating - top)} />
                    </clipPath>
                </defs>
                <g transform={`translate(${CHART.gutterLeft} 0)`}>
                    {/* zones: faint gold between target and rating, coral above the rating */}
                    <rect
                        x="0"
                        y={yTarget}
                        width={plotW}
                        height={Math.max(0, yRating - yTarget)}
                        style={{ fill: toneAlpha('gold', 0.09, true) }}
                    />
                    <rect
                        x="0"
                        y={top}
                        width={plotW}
                        height={Math.max(0, yRating - top)}
                        style={{ fill: toneAlpha('coral', 0.08, true) }}
                    />
                    {ticks.map((t) => (
                        <g key={t.frac}>
                            <line
                                x1={t.frac * plotW}
                                y1={top}
                                x2={t.frac * plotW}
                                y2={top + H}
                                style={{ stroke: ink(0.04) }}
                            />
                            <text
                                x={t.frac * plotW}
                                y={heatTop + 3 * HS + 14}
                                fontSize="9"
                                textAnchor="middle"
                                style={{ fill: MUTED }}
                            >
                                {t.label}
                            </text>
                        </g>
                    ))}
                    {reliefs.map((r) => {
                        const x0 = x(r.startMs)
                        const x1 = Math.max(x(r.endMs), x0 + 2)
                        const label = r.amps !== null ? `RELIEF −${+r.amps.toFixed(1)} A` : 'RELIEF'
                        const flip = x0 + 4 + label.length * 5.6 > plotW
                        return (
                            <g key={r.startMs} data-testid="chart-relief">
                                <rect
                                    x={x0}
                                    y={top}
                                    width={x1 - x0}
                                    height={H}
                                    style={{ fill: toneAlpha('coral', 0.08, true) }}
                                />
                                <line
                                    x1={x0}
                                    y1={top}
                                    x2={x0}
                                    y2={top + H}
                                    strokeDasharray="2 2"
                                    style={{ stroke: toneAlpha('coral', 0.45, true) }}
                                />
                                <text
                                    x={flip ? x0 - 4 : x0 + 4}
                                    y={top + H - 5}
                                    fontSize="8.5"
                                    fontWeight="800"
                                    textAnchor={flip ? 'end' : 'start'}
                                    style={{ fill: toneColor('coral') }}
                                >
                                    {label}
                                </text>
                            </g>
                        )
                    })}
                    <line
                        x1="0"
                        y1={yRating}
                        x2={plotW}
                        y2={yRating}
                        style={{ stroke: toneAlpha('coral', 0.6, true) }}
                    />
                    <text x={plotW + 6} y={yRating + 3} fontSize="9" style={{ fill: toneColor('coral') }}>
                        {+rating.toFixed(1)} A
                    </text>
                    <line
                        x1="0"
                        y1={yTarget}
                        x2={plotW}
                        y2={yTarget}
                        strokeDasharray="4 3"
                        style={{ stroke: toneAlpha('gold', 0.5, true) }}
                    />
                    <text
                        x={plotW + 6}
                        y={yTarget + 3}
                        fontSize="9"
                        style={{ fill: toneColor('gold') }}
                        data-testid="chart-target-label"
                    >
                        {+targetPercent.toFixed(1)}%
                    </text>
                    <line x1="0" y1={top + H} x2={plotW} y2={top + H} style={{ stroke: ink(0.12) }} />

                    {/* average to peak band, then the average line with a glow in dark mode */}
                    {PHASES.map((p, i) => (
                        <path key={`b${p}`} d={bandOf(i)} style={{ fill: phaseAlpha(i, 0.13) }} />
                    ))}
                    {PHASES.map((p, i) => {
                        const d = pathOf((s) => s.avg[i])
                        const dPeak = pathOf((s) => s.peak[i] ?? s.avg[i])
                        return (
                            <g key={`l${p}`} data-testid={`chart-line-l${p}`}>
                                <path
                                    className="radar-glow"
                                    d={dPeak}
                                    fill="none"
                                    strokeWidth="6"
                                    opacity="0.5"
                                    filter={`url(#${uid}gl)`}
                                    clipPath={`url(#${uid}over)`}
                                    style={{ stroke: toneColor('coral', 'halo') }}
                                />
                                <path
                                    className="radar-glow"
                                    d={d}
                                    fill="none"
                                    strokeWidth="4"
                                    opacity="0.28"
                                    filter={`url(#${uid}gl)`}
                                    style={{ stroke: PHASE_COLORS[i] }}
                                />
                                <path
                                    d={d}
                                    fill="none"
                                    strokeWidth="1.6"
                                    strokeLinejoin="round"
                                    style={{ stroke: PHASE_COLORS[i] }}
                                />
                            </g>
                        )
                    })}
                    {live.map((v, i) =>
                        v === null ? null : (
                            <g key={`e${i}`}>
                                <circle cx={plotW} cy={y(v)} r="2.6" style={{ fill: PHASE_COLORS[i] }} />
                                <text
                                    x={plotW + 32}
                                    y={placed[i] ?? 0}
                                    fontSize="9"
                                    fontWeight="800"
                                    style={{ fill: PHASE_COLORS[i] }}
                                    data-testid={`chart-live-l${i + 1}`}
                                >
                                    L{i + 1} {v.toFixed(1)}
                                </text>
                            </g>
                        ),
                    )}

                    {/* heat strip */}
                    {PHASES.map((p, i) => {
                        const yy = heatTop + i * HS
                        const heat = stale ? null : (point.phase_heat_percent?.[p] ?? null)
                        const state = point.phase_heat_state?.[p]
                        const arrow = state ? (TREND_ARROW[state] ?? '') : ''
                        return (
                            <g key={`h${p}`}>
                                <rect x="0" y={yy} width={plotW} height={HS - 3} rx="2" style={{ fill: ink(0.035) }} />
                                <text
                                    x="-6"
                                    y={yy + 7}
                                    fontSize="8.5"
                                    fontWeight="800"
                                    textAnchor="end"
                                    style={{ fill: PHASE_COLORS[i] }}
                                >
                                    L{p}
                                </text>
                                {heatCells(visible, i, bucket, safetyPercent).map((c) => (
                                    <rect
                                        key={c.startMs}
                                        x={x(c.startMs)}
                                        y={yy}
                                        width={Math.max(1, x(c.endMs) - x(c.startMs))}
                                        height={HS - 3}
                                        opacity={c.opacity}
                                        style={{ fill: toneColor(c.tone) }}
                                    />
                                ))}
                                {heat !== null && (
                                    <text
                                        x={plotW + 6}
                                        y={yy + 7}
                                        fontSize="8.5"
                                        fontWeight="700"
                                        role="meter"
                                        aria-label={`${point.name ? `${point.name} ` : ''}L${p} estimated fuse heat`}
                                        aria-valuemin={0}
                                        aria-valuemax={100}
                                        aria-valuenow={Math.min(100, Math.round(heat))}
                                        aria-valuetext={`${Math.round(heat)}%${state ? `, ${state}` : ''}; intervention at ${safetyPercent}%`}
                                        data-testid={`chart-heat-l${p}`}
                                        style={{
                                            fill: heat >= HEAT_SHOWN ? toneColor(heatTone(heat, safetyPercent)) : MUTED,
                                        }}
                                    >
                                        {Math.round(heat)}%{heat >= 1 && arrow ? ` ${arrow}` : ''}
                                    </text>
                                )}
                            </g>
                        )
                    })}
                    <text x={plotW + 58} y={heatTop + HS * 1.5 + 3} fontSize="8" style={{ fill: MUTED }}>
                        HEAT
                    </text>
                    <text
                        x={plotW + 58}
                        y={heatTop + HS * 2.5 + 3}
                        fontSize="7.5"
                        style={{ fill: MUTED }}
                        data-testid="chart-act-label"
                    >
                        act {+safetyPercent.toFixed(1)}%
                    </text>

                    {/* no data: hatched, over lines and heat strip */}
                    {gaps.map((g) => {
                        const x0 = x(Math.max(g.startMs, minMs))
                        const x1 = x(Math.min(g.endMs, nowMs))
                        if (x1 - x0 < 1) return null
                        return (
                            <g key={g.startMs} data-testid="chart-no-data">
                                <rect
                                    x={x0}
                                    y={top}
                                    width={x1 - x0}
                                    height={H + 5 + 3 * HS}
                                    style={{ fill: `url(#${uid}hatch)` }}
                                />
                                {x1 - x0 > 64 && (
                                    <text
                                        x={(x0 + x1) / 2}
                                        y={top + H / 2}
                                        fontSize="9.5"
                                        fontWeight="800"
                                        textAnchor="middle"
                                        letterSpacing="1"
                                        style={{ fill: MUTED }}
                                    >
                                        NO DATA
                                    </text>
                                )}
                            </g>
                        )
                    })}
                    {!hasData && (
                        <text
                            x={plotW / 2}
                            y={top + H / 2}
                            fontSize="10"
                            textAnchor="middle"
                            style={{ fill: MUTED }}
                            data-testid="chart-empty"
                        >
                            No history recorded yet for this range
                        </text>
                    )}

                    {/* crosshair and tooltip */}
                    {hovered && (
                        <g pointerEvents="none" data-testid="chart-crosshair">
                            <line
                                x1={cx}
                                y1={top}
                                x2={cx}
                                y2={heatTop + 3 * HS + 4}
                                strokeDasharray="2 2"
                                style={{ stroke: ink(0.5) }}
                            />
                            {showTip &&
                                hoverSample &&
                                PHASES.map((p, i) => {
                                    const v = hoverSample.avg[i]
                                    return v === null ? null : (
                                        <circle
                                            key={p}
                                            cx={cx}
                                            cy={y(v)}
                                            r="3"
                                            strokeWidth="1.6"
                                            style={{ fill: 'rgb(var(--color-surface))', stroke: PHASE_COLORS[i] }}
                                        />
                                    )
                                })}
                        </g>
                    )}
                    {showTip && hoverSample && (
                        <g pointerEvents="none" data-testid="chart-tooltip" transform={`translate(${tipX} ${top + 2})`}>
                            <rect
                                width={tipW}
                                height={tipH}
                                rx="5"
                                style={{ fill: 'rgb(var(--color-surface))', stroke: ink(0.18) }}
                            />
                            <text x="8" y="13" fontSize="8.5" style={{ fill: MUTED }}>
                                {formatHistoryTime(hoverSample.tMs, timeZone, hours > 24)} ·{' '}
                                {Math.max(0, Math.round((nowMs - hoverSample.tMs) / 60_000))} min ago
                            </text>
                            <text x="8" y="25" fontSize="8" style={{ fill: MUTED }}>
                                avg / peak · heat
                            </text>
                            {PHASES.map((p, i) => {
                                const avg = hoverSample.avg[i]
                                const peak = hoverSample.peak[i]
                                const heat = hoverSample.heat[i]
                                return (
                                    <text key={p} x="8" y={38 + i * 12} fontSize="9" fontWeight="700">
                                        <tspan style={{ fill: PHASE_COLORS[i] }}>L{p}</tspan>
                                        <tspan dx="6" style={{ fill: 'rgb(var(--color-text))' }}>
                                            {avg === null ? '—' : `${avg.toFixed(1)} / ${(peak ?? avg).toFixed(1)} A`}
                                        </tspan>
                                        <tspan
                                            dx="8"
                                            style={{
                                                fill:
                                                    heat !== null && heat >= HEAT_SHOWN
                                                        ? toneColor(heatTone(heat, safetyPercent))
                                                        : MUTED,
                                            }}
                                        >
                                            {heat === null ? '' : `${Math.round(heat)}%`}
                                        </tspan>
                                    </text>
                                )
                            })}
                            {tipRows.slice(0, 4).map((r, i) => (
                                <text
                                    key={r.name}
                                    x="8"
                                    y={78 + i * 11}
                                    fontSize="8.5"
                                    style={{ fill: 'rgb(var(--color-text))' }}
                                >
                                    <tspan style={{ fill: MUTED }}>{r.name}</tspan>
                                    <tspan dx="6" fontWeight="700">
                                        {r.text}
                                    </tspan>
                                </text>
                            ))}
                            {tipRows.length > 4 && (
                                <text x="8" y={78 + 4 * 11} fontSize="8.5" style={{ fill: MUTED }}>
                                    +{tipRows.length - 4} more
                                </text>
                            )}
                        </g>
                    )}
                    <rect
                        x="0"
                        y={top}
                        width={plotW}
                        height={H + 5 + 3 * HS}
                        fill="transparent"
                        style={{ touchAction: 'pan-y', cursor: 'crosshair' }}
                        data-testid={`chart-hit-${point.id}`}
                        {...pointer}
                    />
                </g>
            </svg>
        </div>
    )
}

const HEAT_SHOWN = 40
