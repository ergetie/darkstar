import { useId } from 'react'
import {
    RADAR,
    arcPath,
    blendColor,
    heatBlend,
    TONE_TEXT,
    heatHalfSpan,
    PHASE_COLORS,
    loadBlend,
    polar,
    radarLabel,
    radarSummary,
    vertexRadius,
    type RadarBlend,
    type RadarReading,
} from '../lib/fuseRadar'

const MUTED: RadarBlend = { from: 'mint', to: 'mint', t: 0 }
const ink = (alpha: number) => `rgb(var(--color-text) / ${alpha})`
const EDGES: [number, number][] = [
    [0, 1],
    [1, 2],
    [2, 0],
]

/** Colour of a blend, or a neutral grey while readings are stale. */
function paint(blend: RadarBlend, layer: 'core' | 'halo', stale: boolean): string {
    return stale ? 'rgb(var(--color-muted))' : blendColor(blend, layer)
}

export type FuseRadarProps = {
    name: string
    ratingA: number
    readings: RadarReading[]
    /** Ramp-up target as % of the rating (ring and colour threshold) */
    targetPercent: number
    /** Heat level where the balancer intervenes (colour threshold) */
    safetyPercent: number
    stale?: boolean
    /** Show "—" instead of amps (readings are not a measurement while stale) */
    hideAmps?: boolean
    className?: string
}

/** Tri-phase radar of one protection point: current as a triangle, heat as arcs around it. */
export function FuseRadar({
    name,
    ratingA,
    readings,
    targetPercent,
    safetyPercent,
    stale = false,
    hideAmps = false,
    className,
}: FuseRadarProps) {
    const uid = useId().replace(/:/g, '')
    const { cx, cy, r50, r85, r100, rHeat, angles, span } = RADAR
    const verts = readings.map((r, i) => polar(vertexRadius(r.amps, ratingA), angles[i]))
    const loads = readings.map((r) => loadBlend(ratingA > 0 ? r.amps / ratingA : 0, targetPercent))
    const heats = readings.map((r) => (r.heat != null ? heatBlend(r.heat, safetyPercent) : MUTED))
    const polygon = verts.map((v) => v.join(',')).join(' ')
    const arcs = readings.map((r, i) => {
        const half = heatHalfSpan(r.heat)
        return half > 0 ? arcPath(rHeat, angles[i] - half, angles[i] + half) : null
    })
    const spokeLabels: [number, number, 'middle' | 'end' | 'start'][] = [
        [cx, 13, 'middle'],
        [27, 144, 'end'],
        [159, 144, 'start'],
    ]

    const layer = (
        cls: string | undefined,
        filter: string | undefined,
        opacity: number,
        e: number,
        h: number,
        v: number,
        l: 'core' | 'halo',
    ) => (
        <g className={cls} filter={filter ? `url(#${filter})` : undefined} opacity={opacity} strokeLinecap="round">
            {EDGES.map(([a, b], k) => (
                <line
                    key={k}
                    x1={verts[a][0]}
                    y1={verts[a][1]}
                    x2={verts[b][0]}
                    y2={verts[b][1]}
                    strokeWidth={e}
                    style={{ stroke: `url(#${uid}e${k})` }}
                />
            ))}
            {arcs.map(
                (d, i) =>
                    d && (
                        <path key={i} d={d} fill="none" strokeWidth={h} style={{ stroke: paint(heats[i], l, stale) }} />
                    ),
            )}
            {verts.map((p, i) => (
                <circle key={i} cx={p[0]} cy={p[1]} r={v} style={{ fill: paint(loads[i], l, stale) }} />
            ))}
        </g>
    )

    return (
        <svg
            viewBox={`0 ${RADAR.top} ${RADAR.width} ${RADAR.height}`}
            className={className}
            style={{ overflow: 'visible' }}
            role="img"
            aria-label={radarLabel(name, ratingA, readings)}
            data-testid="fuse-radar"
        >
            <defs>
                <filter id={`${uid}w`} x="-60%" y="-60%" width="220%" height="220%">
                    <feGaussianBlur stdDeviation="6.5" />
                </filter>
                <filter id={`${uid}t`} x="-45%" y="-45%" width="190%" height="190%">
                    <feGaussianBlur stdDeviation="2" />
                </filter>
                {EDGES.map(([a, b], k) => (
                    <linearGradient
                        key={k}
                        id={`${uid}e${k}`}
                        gradientUnits="userSpaceOnUse"
                        x1={verts[a][0]}
                        y1={verts[a][1]}
                        x2={verts[b][0]}
                        y2={verts[b][1]}
                    >
                        <stop offset="0" style={{ stopColor: paint(loads[a], 'core', stale) }} />
                        <stop offset="1" style={{ stopColor: paint(loads[b], 'core', stale) }} />
                    </linearGradient>
                ))}
                {verts.map((v, i) => (
                    <radialGradient
                        key={i}
                        id={`${uid}f${i}`}
                        gradientUnits="userSpaceOnUse"
                        cx={v[0]}
                        cy={v[1]}
                        r="64"
                    >
                        <stop offset="0" style={{ stopColor: paint(loads[i], 'halo', stale), stopOpacity: 0.18 }} />
                        <stop offset="1" style={{ stopColor: paint(loads[i], 'halo', stale), stopOpacity: 0.01 }} />
                    </radialGradient>
                ))}
                <clipPath id={`${uid}c`}>
                    <polygon points={polygon} />
                </clipPath>
            </defs>

            <circle cx={cx} cy={cy} r={r50} fill="none" strokeWidth={0.9} style={{ stroke: ink(0.07) }} />
            <circle
                cx={cx}
                cy={cy}
                r={r85}
                fill="none"
                strokeDasharray="3 2.5"
                data-testid="fuse-radar-target-ring"
                style={{ stroke: ink(0.22) }}
            />
            <circle cx={cx} cy={cy} r={r100} fill="none" strokeWidth={1.1} style={{ stroke: ink(0.18) }} />
            {Array.from({ length: 24 }, (_, n) => n * 15).map((d) => {
                const major = [270, 150, 30].includes(d)
                const [x1, y1] = polar(r100 - (major ? 3.5 : 2), d)
                const [x2, y2] = polar(r100, d)
                return (
                    <line
                        key={d}
                        x1={x1}
                        y1={y1}
                        x2={x2}
                        y2={y2}
                        strokeWidth={0.9}
                        style={{ stroke: ink(major ? 0.24 : 0.11) }}
                    />
                )
            })}
            {angles.map((d) => {
                const [x, y] = polar(r100, d)
                return (
                    <g key={d}>
                        <line x1={cx} y1={cy} x2={x} y2={y} style={{ stroke: ink(0.11) }} />
                        <path
                            d={arcPath(rHeat, d - span / 2, d + span / 2)}
                            fill="none"
                            strokeWidth={2.4}
                            strokeLinecap="round"
                            style={{ stroke: ink(0.08) }}
                        />
                        {[-1, 1].map((sg) => {
                            const [a, b] = polar(rHeat - 3.2, d + sg * (span / 2) * 0.8)
                            const [c, e] = polar(rHeat + 3.2, d + sg * (span / 2) * 0.8)
                            return (
                                <line
                                    key={sg}
                                    x1={a}
                                    y1={b}
                                    x2={c}
                                    y2={e}
                                    strokeWidth={1.1}
                                    style={{ stroke: ink(0.34) }}
                                />
                            )
                        })}
                    </g>
                )
            })}

            <g clipPath={`url(#${uid}c)`}>
                {verts.map((_, i) => (
                    <rect key={i} x="20" y="25" width="146" height="146" style={{ fill: `url(#${uid}f${i})` }} />
                ))}
            </g>
            {layer('radar-glow', `${uid}w`, 0.36, 5.5, 6, 11, 'halo')}
            {layer('radar-glow', `${uid}t`, 0.52, 2.5, 3.2, 5.5, 'halo')}
            {layer(undefined, undefined, 1, 1.6, 2.6, 3.4, 'core')}

            {readings.map((r, i) => {
                const [x, y, anchor] = spokeLabels[i]
                const hot = ratingA > 0 && r.amps / ratingA >= targetPercent / 100
                return (
                    <g key={i}>
                        <text
                            x={x}
                            y={y}
                            textAnchor={anchor}
                            fontSize="9.5"
                            fontWeight="800"
                            data-testid={`fuse-radar-label-l${i + 1}`}
                            style={{ fill: PHASE_COLORS[i] }}
                        >
                            L{i + 1}
                        </text>
                        <text
                            x={x}
                            y={y + 10.5}
                            textAnchor={anchor}
                            fontSize="8.5"
                            fontWeight="600"
                            style={{ fill: hot && !stale ? blendColor(loads[i], 'core') : 'rgb(var(--color-text))' }}
                        >
                            {hideAmps ? '—' : `${r.amps.toFixed(1)}A`}
                        </text>
                    </g>
                )
            })}
        </svg>
    )
}

/** One-line callout under a radar for the worst phase. */
export function FuseRadarCallout({
    ratingA,
    readings,
    targetPercent,
    safetyPercent,
    stale = false,
}: Omit<FuseRadarProps, 'name' | 'className' | 'hideAmps'>) {
    const summary = radarSummary(ratingA, readings, targetPercent, safetyPercent)
    return (
        <div
            data-testid="fuse-radar-callout"
            className={`text-center text-xs font-bold tracking-wide ${stale ? 'text-muted' : TONE_TEXT[summary.tone]}`}
        >
            {stale ? 'READINGS STALE' : summary.text}
        </div>
    )
}
