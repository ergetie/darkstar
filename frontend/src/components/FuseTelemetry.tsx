/**
 * FuseTelemetry.tsx
 *
 * Industrial LED telemetry view of a protection point: header with state badge, one row per phase
 * (label | 20-cell LED bar over a heat track | amps and heat) and the controlled device chips.
 * Shared by the Dashboard card (LoadBalancerCompactView) and the Executor page (LoadBalancerPanel).
 */

import type { CSSProperties } from 'react'
import type { LoadBalancerPointStatus } from '../lib/api'
import { DEFAULT_SAFETY_PERCENT, readingsOf } from '../lib/fuseRadar'
import {
    FUSE_CORNER_OUTSET,
    LED_TOTAL,
    chipIsOn,
    heatTrack,
    ledCellStates,
    litCells,
    pointHeader,
    pointPhases,
    targetTickPercent,
    type HeatTrack,
    type LedCellState,
    type PointHeader,
} from '../lib/fuseTelemetry'
import type { RichChip } from '../lib/loadBalancerPanel'

export type FuseDensity = 'normal' | 'compact'

const HAZARD_STRIPES =
    'repeating-linear-gradient(-45deg, rgb(var(--color-lb-hazard)) 0 3px, rgb(var(--color-lb-hazard-ink) / 0.85) 3px 6px)'
const HAZARD_HATCH =
    'repeating-linear-gradient(-45deg, rgb(var(--color-lb-hazard) / 0.55) 0 3px, rgb(var(--color-lb-hazard) / 0.08) 3px 6px)'

const CELL_CLASS: Record<LedCellState, string> = {
    lit: 'pf-led-lit bg-lb-led shadow-[inset_0_1px_0_rgb(255_255_255/0.35)]',
    'lit-over': 'pf-led-lit bg-bad shadow-[inset_0_1px_0_rgb(255_255_255/0.3)]',
    off: 'bg-lb-cell-off shadow-[inset_0_1px_1px_rgb(0_0_0/0.18)]',
    threshold: 'border border-lb-threshold bg-lb-cell-off/50',
    zone: 'bg-lb-zone shadow-[inset_0_1px_1px_rgb(0_0_0/0.12)]',
}

const CELL_GLOW: Partial<Record<LedCellState, string>> = {
    lit: 'rgb(var(--color-lb-led) / 0.55)',
    'lit-over': 'rgb(var(--color-bad) / 0.55)',
}

function Corner({ pos }: { pos: 'tl' | 'tr' | 'bl' | 'br' }) {
    const edge = '1px solid rgb(var(--color-lb-bracket))'
    const style: CSSProperties = {
        width: 7,
        height: 7,
        ...(pos[0] === 't'
            ? { top: -FUSE_CORNER_OUTSET, borderTop: edge }
            : { bottom: -FUSE_CORNER_OUTSET, borderBottom: edge }),
        ...(pos[1] === 'l'
            ? { left: -FUSE_CORNER_OUTSET, borderLeft: edge }
            : { right: -FUSE_CORNER_OUTSET, borderRight: edge }),
    }
    return <span aria-hidden className="pointer-events-none absolute" style={style} />
}

function HeaderBadge({ header }: { header: PointHeader }) {
    if (header.kind === 'hazard') {
        return (
            <span
                data-testid="fuse-point-badge"
                data-kind="hazard"
                className="inline-flex items-stretch overflow-hidden rounded-[2px] font-bold"
            >
                <span aria-hidden className="w-1.5" style={{ background: HAZARD_STRIPES }} />
                <span className="whitespace-nowrap bg-lb-hazard px-1.5 py-px text-lb-hazard-ink">{header.label}</span>
                <span aria-hidden className="w-1.5" style={{ background: HAZARD_STRIPES }} />
            </span>
        )
    }
    const stale = header.kind === 'stale'
    const over = header.kind === 'over'
    return (
        <span
            data-testid="fuse-point-badge"
            data-kind={header.kind}
            className="whitespace-nowrap font-bold text-lb-bracket"
        >
            [ <span className={stale || over ? 'text-warn' : 'text-good'}>{header.label}</span> ]
        </span>
    )
}

function LedBar({
    lit,
    dim,
    targetPercent,
    phase,
}: {
    lit: number
    dim: boolean
    targetPercent: number
    phase: number
}) {
    const states = ledCellStates(dim ? 0 : lit)
    return (
        <div className="relative" data-testid={`fuse-led-${phase}`} data-lit={dim ? 0 : lit}>
            <div
                className="grid gap-[2px] sm:gap-[3px]"
                style={{ gridTemplateColumns: `repeat(${LED_TOTAL}, minmax(0, 1fr))` }}
            >
                {states.map((state, i) => (
                    <span
                        key={i}
                        data-state={state}
                        className={`aspect-square rounded-[2px] ${CELL_CLASS[state]} ${dim ? 'opacity-60' : ''}`}
                        style={{ ['--pf-led-glow' as string]: CELL_GLOW[state] }}
                    />
                ))}
            </div>
            <span
                aria-hidden
                data-testid={`fuse-target-${phase}`}
                className="pointer-events-none absolute -bottom-[3px] h-[3px] w-px bg-lb-tick"
                style={{ left: `${targetTickPercent(targetPercent)}%` }}
            />
        </div>
    )
}

function HeatTrackBar({ track, dim, phase }: { track: HeatTrack; dim: boolean; phase: number }) {
    const hot = track.state === 'hot'
    return (
        <div
            data-testid={`fuse-heat-track-${phase}`}
            data-state={track.state}
            data-fill={track.fill}
            className={`relative mt-[5px] h-[3px] w-full overflow-hidden rounded-full bg-lb-track ${dim ? 'opacity-60' : ''}`}
            style={hot ? { backgroundImage: HAZARD_HATCH } : undefined}
        >
            {track.state !== 'none' && (
                <span
                    className={`absolute inset-y-0 left-0 rounded-full ${hot ? 'bg-lb-hazard' : 'bg-lb-led/70'}`}
                    style={{ width: `${track.fill}%` }}
                />
            )}
        </div>
    )
}

export function FusePointTelemetry({
    point,
    stale,
    targetPercent,
    enabled = true,
    density = 'normal',
    className = '',
    testId,
}: {
    point: LoadBalancerPointStatus
    stale: boolean
    targetPercent: number
    enabled?: boolean
    density?: FuseDensity
    className?: string
    testId?: string
}) {
    const compact = density === 'compact'
    const rating = point.rating_a ?? 0
    const action = point.fuse_safety_percent ?? DEFAULT_SAFETY_PERCENT
    const hasHeat = enabled && point.phase_heat_percent != null
    const readings = readingsOf(point).map((r) => (hasHeat ? r : { ...r, heat: null }))
    const phases = pointPhases(point)
    const header = pointHeader(
        rating,
        phases.map((p) => readings[p - 1]),
        action,
        stale,
    )
    const name = point.name || point.id
    const cols = compact
        ? 'grid-cols-[22px_minmax(0,1fr)_56px]'
        : 'grid-cols-[24px_minmax(0,1fr)_64px] sm:grid-cols-[44px_minmax(0,1fr)_92px]'

    return (
        <div
            data-testid={testId}
            data-fuse-point={point.id}
            data-stale={stale ? 'true' : undefined}
            className={`relative font-mono ${compact ? 'px-1.5 py-2 text-[9px]' : 'px-1.5 py-2.5 text-[11px]'} ${className}`}
        >
            <Corner pos="tl" />
            <Corner pos="tr" />
            <Corner pos="bl" />
            <Corner pos="br" />
            <div className={`flex items-center justify-between gap-2 ${compact ? 'mb-1.5' : 'mb-2'}`}>
                <div className="min-w-0 truncate font-bold uppercase tracking-[0.18em] text-text">
                    {name}
                    {rating > 0 && (
                        <span className="text-muted">
                            {'\u00a0\u00a0•\u00a0\u00a0'}
                            {rating} A
                        </span>
                    )}
                </div>
                <HeaderBadge header={header} />
            </div>
            <div className={compact ? 'space-y-1' : 'space-y-1.5'}>
                {phases.map((phase) => {
                    const r = readings[phase - 1]
                    const track = heatTrack(r.heat, action)
                    const over = rating > 0 && r.amps > rating
                    return (
                        <div
                            key={phase}
                            data-testid={`fuse-phase-${phase}`}
                            className={`grid items-center ${cols} ${compact ? 'gap-x-1.5' : 'gap-x-2'}`}
                        >
                            <span className="font-bold tracking-wider text-muted">L{phase}</span>
                            <div className={`min-w-0 ${compact ? 'mx-auto w-full' : ''}`}>
                                <LedBar
                                    lit={litCells(r.amps, rating)}
                                    dim={stale}
                                    targetPercent={targetPercent}
                                    phase={phase}
                                />
                                <HeatTrackBar track={track} dim={stale} phase={phase} />
                            </div>
                            <div className="text-right leading-tight tabular-nums">
                                <div
                                    data-testid={`fuse-amps-${phase}`}
                                    className={`font-bold ${stale ? 'text-muted' : over ? 'text-bad' : 'text-text'}`}
                                >
                                    {r.amps.toFixed(1)} <span className="font-medium text-muted">A</span>
                                </div>
                                {r.heat != null && (
                                    <div className="text-[0.85em] text-muted">heat {Math.round(r.heat)}%</div>
                                )}
                            </div>
                        </div>
                    )
                })}
            </div>
        </div>
    )
}

/** Non-interactive device chip: `NAME • state`, filled amber when throttled or cut, a green dot when running. */
function FuseChip({ chip, compact }: { chip: RichChip; compact: boolean }) {
    const on = chipIsOn(chip)
    return (
        <span
            data-testid="device-chip"
            data-cut={chip.cut ? 'true' : undefined}
            title={chip.reason || undefined}
            className={`inline-flex max-w-full items-center gap-1.5 rounded-[3px] border px-2 font-mono font-bold uppercase tracking-wider shadow-[0_1px_0_rgb(0_0_0/0.18)] ${
                compact ? 'py-0.5 text-[9px]' : 'py-1 text-[10px]'
            } ${chip.cut ? 'border-lb-hazard bg-lb-hazard text-lb-hazard-ink' : 'border-line bg-surface2 text-text'}`}
        >
            {on && <span aria-hidden className="h-1.5 w-1.5 shrink-0 rounded-full bg-lb-led" />}
            <span className="truncate">{chip.name}</span>
            <span aria-hidden className={chip.cut ? '' : 'text-muted'}>
                •
            </span>
            <span className="whitespace-nowrap">{chip.main}</span>
            {chip.tag && (
                <span
                    data-testid="chip-tag"
                    className="rounded-[2px] bg-lb-hazard-ink/80 px-1 text-[0.85em] text-lb-hazard"
                >
                    {chip.tag}
                </span>
            )}
        </span>
    )
}

export function FuseChipRow({ chips, compact = false }: { chips: RichChip[]; compact?: boolean }) {
    if (chips.length === 0) {
        return <span className="font-mono text-[10px] uppercase tracking-wider text-muted">No controlled loads</span>
    }
    return (
        <div className="flex flex-wrap items-center gap-1.5">
            {chips.map((chip) => (
                <FuseChip key={chip.key} chip={chip} compact={compact} />
            ))}
        </div>
    )
}
