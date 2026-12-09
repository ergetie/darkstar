import { useId, useMemo, type ReactNode } from 'react'
import type { DeviceHistory } from '../lib/api'
import { PHASE_COLORS, toneColor, type RadarTone } from '../lib/fuseRadar'
import {
    bucketMs,
    cutSpans,
    deviceValueText,
    hatchedSpans,
    isCut,
    laneMax,
    laneSteps,
    nearestIndex,
    oneToneSpans,
    shedKind,
    timeTicks,
    type LaneStep,
    type Span,
} from '../lib/loadBalancerPanel'
import { formatHistoryTime } from '../lib/protectionHistory'
import { useElementWidth } from '../lib/useElementWidth'
import { CHART, LANES_SOURCE, plotWidth, usePlotPointer, type HoverState } from './chartLayout'

const ink = (alpha: number) => `rgb(var(--color-text) / ${alpha})`
const MUTED = 'rgb(var(--color-muted))'
const toneAlpha = (tone: RadarTone, a: number) => `rgb(var(--color-radar-${tone}-halo) / ${a})`

const LANE_ORDER: Record<string, number> = { charger: 0, shed: 1, battery: 2 }
const LABEL_H = 13
const BODY_H = { charger: 30, battery: 30, shed: 10 } as const
const LANE_GAP = 8

/** Stepped path of `value` over contiguous steps; a hole between steps starts a new segment. */
function stepPath(
    steps: LaneStep[],
    value: (s: LaneStep) => number | null,
    x: (ms: number) => number,
    y: (v: number) => number,
    bucket: number,
): string {
    let d = ''
    let previous: LaneStep | null = null
    for (const s of steps) {
        const v = value(s)
        if (v === null) {
            previous = null
            continue
        }
        const x0 = x(s.t0).toFixed(1)
        const x1 = x(s.t1).toFixed(1)
        const yy = y(v).toFixed(1)
        if (previous && s.t0 - previous.t1 <= bucket * 0.5 && value(previous) !== null) d += `V${yy}H${x1}`
        else d += `M${x0} ${yy}H${x1}`
        previous = s
    }
    return d
}

type Props = {
    devices: DeviceHistory[]
    hours: number
    nowMs: number
    timeZone: string
    hover: HoverState | null
    onHover: (h: HoverState | null) => void
}

/** What the balancer did to each controlled device over the same time range as the charts. */
export default function DeviceLanes({ devices, hours, nowMs, timeZone, hover, onHover }: Props) {
    const uid = useId().replace(/:/g, '')
    const [ref, width] = useElementWidth<HTMLDivElement>()
    const plotW = plotWidth(width)
    const totalW = plotW + CHART.gutterLeft + CHART.gutterRight
    const spanMs = hours * 3_600_000
    const minMs = nowMs - spanMs
    const x = (ms: number) => Math.max(0, Math.min(plotW, ((ms - minMs) / spanMs) * plotW))
    const lanes = useMemo(
        () =>
            [...devices]
                .sort((a, b) => (LANE_ORDER[a.type] ?? 9) - (LANE_ORDER[b.type] ?? 9) || a.name.localeCompare(b.name))
                .map((device) => ({ device, steps: laneSteps(device, nowMs).filter((s) => s.t1 > minMs) })),
        [devices, nowMs, minMs],
    )
    const pointer = usePlotPointer(minMs, spanMs, plotW, LANES_SOURCE, onHover)
    if (lanes.length === 0) return null

    const layout = lanes.reduce<{
        top: number
        items: ((typeof lanes)[number] & { top: number; bodyTop: number; bodyH: number })[]
    }>(
        (acc, lane) => {
            const bodyH = BODY_H[lane.device.type as keyof typeof BODY_H] ?? BODY_H.charger
            return {
                top: acc.top + LABEL_H + bodyH + LANE_GAP,
                items: [...acc.items, { ...lane, top: acc.top, bodyTop: acc.top + LABEL_H, bodyH }],
            }
        },
        { top: 4, items: [] },
    )
    const plotBottom = layout.top - LANE_GAP
    const totalH = plotBottom + CHART.axis
    const ticks = timeTicks(hours)
    const hovered = hover && hover.ms >= minMs && hover.ms <= nowMs ? hover : null
    const cx = hovered ? x(hovered.ms) : 0
    const tipRows = hovered
        ? lanes
              .map(({ device }) => {
                  const idx = nearestIndex(
                      device.samples.map((s) => Date.parse(s.t)),
                      bucketMs(device.bucket_minutes),
                      hovered.ms,
                  )
                  return idx === null ? null : { name: device.name, text: deviceValueText(device, device.samples[idx]) }
              })
              .filter((r): r is { name: string; text: string } => r !== null)
        : []
    const showTip = hovered?.source === LANES_SOURCE && tipRows.length > 0
    const tipW = 210
    const tipH = 22 + tipRows.length * 11
    const tipX = cx > plotW / 2 ? cx - tipW - 10 : cx + 10

    const hatchSpan = (spans: Span[], label: string, top: number, h: number) =>
        spans.map((s) => {
            const x0 = x(Math.max(s.startMs, minMs))
            const x1 = x(s.endMs)
            return (
                <g key={`${label}${s.startMs}`} data-testid="lane-hatch">
                    <rect
                        x={x0}
                        y={top}
                        width={Math.max(1, x1 - x0)}
                        height={h}
                        style={{ fill: `url(#${uid}hatch)` }}
                    />
                    {x1 - x0 > label.length * 6 + 8 && (
                        <text
                            x={(x0 + x1) / 2}
                            y={top + h / 2 + 3}
                            fontSize="8.5"
                            fontWeight="800"
                            textAnchor="middle"
                            letterSpacing="1"
                            style={{ fill: MUTED }}
                        >
                            {label}
                        </text>
                    )}
                </g>
            )
        })

    return (
        <div ref={ref} className="min-w-0" data-testid="device-lanes">
            <svg
                width={totalW}
                height={totalH}
                viewBox={`0 0 ${totalW} ${totalH}`}
                className="block max-w-full overflow-visible"
                role="img"
                aria-label={`Device actions of the load balancer, last ${hours} hours`}
            >
                <defs>
                    <pattern
                        id={`${uid}hatch`}
                        width="6"
                        height="6"
                        patternUnits="userSpaceOnUse"
                        patternTransform="rotate(45)"
                    >
                        <line x1="0" y1="0" x2="0" y2="6" strokeWidth="2" style={{ stroke: ink(0.12) }} />
                    </pattern>
                </defs>
                <g transform={`translate(${CHART.gutterLeft} 0)`}>
                    {ticks.map((t) => (
                        <g key={t.frac}>
                            <line
                                x1={t.frac * plotW}
                                y1={0}
                                x2={t.frac * plotW}
                                y2={plotBottom}
                                style={{ stroke: ink(0.04) }}
                            />
                            <text
                                x={t.frac * plotW}
                                y={plotBottom + 14}
                                fontSize="9"
                                textAnchor="middle"
                                style={{ fill: MUTED }}
                            >
                                {t.label}
                            </text>
                        </g>
                    ))}
                    {layout.items.map(({ device, steps, top, bodyTop, bodyH }) => {
                        const bucket = bucketMs(device.bucket_minutes)
                        const last = steps[steps.length - 1]
                        const sample = device.samples[device.samples.length - 1]
                        const liveText = last && sample ? deviceValueText(device, sample) : ''
                        const unit = device.type === 'battery' ? 'kW' : device.type === 'charger' ? 'A' : ''
                        const title = `${device.name.toUpperCase()}${unit ? ` · ${unit}` : ''}`
                        let body: ReactNode
                        if (device.type === 'shed') {
                            body = (
                                <g>
                                    <rect
                                        x="0"
                                        y={bodyTop}
                                        width={plotW}
                                        height={bodyH}
                                        rx="2"
                                        style={{ fill: ink(0.035) }}
                                    />
                                    {steps.map((s) => {
                                        const kind = shedKind(s)
                                        const fill =
                                            kind === 'on'
                                                ? toneColor('mint', 'halo')
                                                : kind === 'shed'
                                                  ? toneColor('coral', 'halo')
                                                  : ink(0.28)
                                        return (
                                            <rect
                                                key={s.t0}
                                                x={x(Math.max(s.t0, minMs))}
                                                y={bodyTop}
                                                width={Math.max(1, x(s.t1) - x(Math.max(s.t0, minMs)))}
                                                height={bodyH}
                                                opacity={kind === 'on' ? 0.75 : 0.9}
                                                data-kind={kind}
                                                data-testid="lane-shed-step"
                                                style={{ fill }}
                                            />
                                        )
                                    })}
                                </g>
                            )
                        } else {
                            const scale = device.type === 'battery' ? 1 / 1000 : 1
                            const vmax = Math.max(laneMax(steps) * scale, 1) * 1.1
                            const y = (v: number) => bodyTop + bodyH - (Math.min(v, vmax) / vmax) * bodyH
                            const toY = (v: number | null) => (v === null ? null : v * scale)
                            const cuts = cutSpans(steps)
                            const hatched = hatchedSpans(steps)
                            const failsafeOnly = steps.some((s) => s.failsafe)
                            const applied = stepPath(steps, (s) => toY(s.applied), x, y, bucket)
                            const cutApplied = stepPath(steps.filter(isCut), (s) => toY(s.applied), x, y, bucket)
                            return (
                                <g key={device.key} data-testid={`lane-${device.key}`}>
                                    <LaneTitle top={top} title={title} liveText={liveText} plotW={plotW} />
                                    <rect
                                        x="0"
                                        y={bodyTop}
                                        width={plotW}
                                        height={bodyH}
                                        rx="2"
                                        style={{ fill: ink(0.035) }}
                                    />
                                    {cuts.map((s) => (
                                        <rect
                                            key={s.startMs}
                                            data-testid="lane-cut"
                                            x={x(Math.max(s.startMs, minMs))}
                                            y={bodyTop}
                                            width={Math.max(1, x(s.endMs) - x(Math.max(s.startMs, minMs)))}
                                            height={bodyH}
                                            style={{ fill: toneAlpha('gold', 0.14) }}
                                        />
                                    ))}
                                    {device.type === 'charger' &&
                                        steps
                                            .filter((s) => s.measured !== null)
                                            .map((s) => (
                                                <rect
                                                    key={`m${s.t0}`}
                                                    x={x(Math.max(s.t0, minMs))}
                                                    y={y((s.measured ?? 0) * scale)}
                                                    width={Math.max(1, x(s.t1) - x(Math.max(s.t0, minMs)))}
                                                    height={bodyTop + bodyH - y((s.measured ?? 0) * scale)}
                                                    style={{ fill: ink(0.1) }}
                                                />
                                            ))}
                                    <path
                                        d={stepPath(steps, (s) => toY(s.planned), x, y, bucket)}
                                        fill="none"
                                        strokeWidth="1.2"
                                        strokeDasharray="3 2.5"
                                        data-testid="lane-planned"
                                        style={{ stroke: ink(0.55) }}
                                    />
                                    <path
                                        className="radar-glow"
                                        d={applied}
                                        fill="none"
                                        strokeWidth="3.5"
                                        opacity="0.25"
                                        style={{ stroke: ink(0.9) }}
                                    />
                                    <path
                                        d={applied}
                                        fill="none"
                                        strokeWidth="1.6"
                                        strokeLinejoin="round"
                                        data-testid="lane-applied"
                                        style={{ stroke: ink(0.9) }}
                                    />
                                    <path
                                        d={cutApplied}
                                        fill="none"
                                        strokeWidth="2"
                                        style={{ stroke: toneColor('gold') }}
                                    />
                                    {oneToneSpans(steps).map((s) => {
                                        const x0 = x(Math.max(s.startMs, minMs))
                                        const x1 = x(s.endMs)
                                        const tag = `1P${s.line ? ` L${s.line}` : ''}`
                                        const color = PHASE_COLORS[(s.line ?? 1) - 1] ?? PHASE_COLORS[0]
                                        return (
                                            <g key={`p${s.startMs}`} data-testid="lane-1p">
                                                <rect
                                                    x={x0}
                                                    y={bodyTop}
                                                    width={Math.max(1, x1 - x0)}
                                                    height="3"
                                                    style={{ fill: color }}
                                                />
                                                {x1 - x0 > 30 && (
                                                    <text
                                                        x={x0 + 3}
                                                        y={bodyTop + bodyH - 3}
                                                        fontSize="8.5"
                                                        fontWeight="800"
                                                        style={{ fill: color }}
                                                    >
                                                        {tag}
                                                    </text>
                                                )}
                                            </g>
                                        )
                                    })}
                                    {hatchSpan(hatched, failsafeOnly ? 'FAIL-SAFE' : 'PAUSED', bodyTop, bodyH)}
                                </g>
                            )
                        }
                        return (
                            <g key={device.key} data-testid={`lane-${device.key}`}>
                                <LaneTitle top={top} title={title} liveText={liveText} plotW={plotW} />
                                {body}
                            </g>
                        )
                    })}
                    {hovered && (
                        <line
                            x1={cx}
                            y1={0}
                            x2={cx}
                            y2={plotBottom}
                            strokeDasharray="2 2"
                            pointerEvents="none"
                            data-testid="lanes-crosshair"
                            style={{ stroke: ink(0.5) }}
                        />
                    )}
                    {showTip && hovered && (
                        <g pointerEvents="none" transform={`translate(${tipX} 2)`} data-testid="lanes-tooltip">
                            <rect
                                width={tipW}
                                height={tipH}
                                rx="5"
                                style={{ fill: 'rgb(var(--color-surface))', stroke: ink(0.18) }}
                            />
                            <text x="8" y="13" fontSize="8.5" style={{ fill: MUTED }}>
                                {formatHistoryTime(hovered.ms, timeZone, hours > 24)}
                            </text>
                            {tipRows.map((r, i) => (
                                <text
                                    key={r.name}
                                    x="8"
                                    y={25 + i * 11}
                                    fontSize="8.5"
                                    style={{ fill: 'rgb(var(--color-text))' }}
                                >
                                    <tspan style={{ fill: MUTED }}>{r.name}</tspan>
                                    <tspan dx="6" fontWeight="700">
                                        {r.text}
                                    </tspan>
                                </text>
                            ))}
                        </g>
                    )}
                    <rect
                        x="0"
                        y="0"
                        width={plotW}
                        height={plotBottom}
                        fill="transparent"
                        style={{ touchAction: 'pan-y', cursor: 'crosshair' }}
                        data-testid="lanes-hit"
                        {...pointer}
                    />
                </g>
            </svg>
        </div>
    )
}

function LaneTitle({ top, title, liveText, plotW }: { top: number; title: string; liveText: string; plotW: number }) {
    return (
        <g>
            <text x="0" y={top + 9} fontSize="8.5" fontWeight="800" letterSpacing="0.6" style={{ fill: MUTED }}>
                {title}
            </text>
            {liveText && (
                <text
                    x={plotW + 6}
                    y={top + 9 + LABEL_H + 4}
                    fontSize="8.5"
                    fontWeight="700"
                    style={{ fill: 'rgb(var(--color-text))' }}
                >
                    {liveText}
                </text>
            )}
        </g>
    )
}
