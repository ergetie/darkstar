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
import { LED_GAP_PX, LED_PITCH_PX, ledPitchVars, ledRowWidth, ledTotalForWidth } from '../lib/ledGrid'
import { useLedFit } from '../lib/useLedAlignedGrid'

export type FuseDensity = 'normal' | 'compact'

/** Space above a LED row inside its grid square: the grid line runs through the middle of the gap above the cells. */
const LED_INSET_PX = Math.ceil(LED_GAP_PX / 2)
/** One grid square of the compact point: the standard LED pitch (a point on a very narrow card overrides it). */
const PITCH = 'var(--led-pitch)'
/** Phase label column and amps/heat column of the one-line compact row, and the gap between its three columns. */
const LABEL_COL_PX = 22
const READOUT_COL_PX = 52
const ROW_GAP_PX = 8
/** Narrowest point (px) that fits the one-line row at the standard pitch; narrower ones put the text above the LEDs. */
export const ONE_LINE_MIN_PX = LABEL_COL_PX + ROW_GAP_PX + ledRowWidth(LED_TOTAL) + ROW_GAP_PX + READOUT_COL_PX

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

function HeaderBadge({ header, compact = false }: { header: PointHeader; compact?: boolean }) {
    if (header.kind === 'hazard') {
        return (
            <span
                data-testid="fuse-point-badge"
                data-kind="hazard"
                className="inline-flex items-stretch overflow-hidden rounded-[2px] font-bold"
            >
                <span aria-hidden className={compact ? 'w-1' : 'w-1.5'} style={{ background: HAZARD_STRIPES }} />
                <span
                    className={`whitespace-nowrap bg-lb-hazard py-px text-lb-hazard-ink ${compact ? 'px-1 tracking-tight' : 'px-1.5'}`}
                >
                    {header.label}
                </span>
                <span aria-hidden className={compact ? 'w-1' : 'w-1.5'} style={{ background: HAZARD_STRIPES }} />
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
            [ <span className={stale || over ? 'text-accent-ink dark:text-warn' : 'text-good'}>{header.label}</span> ]
        </span>
    )
}

function LedBar({
    lit,
    dim,
    targetPercent,
    phase,
    compact = false,
    total = LED_TOTAL,
}: {
    total?: number
    lit: number
    dim: boolean
    targetPercent: number
    phase: number
    /** Dashboard card: square cells on the standard LED grid, inset so the row sits in its grid square. */
    compact?: boolean
}) {
    const states = ledCellStates(dim ? 0 : lit, total)
    return (
        <div
            className={`relative ${compact ? 'w-fit' : ''}`}
            style={compact ? { paddingTop: LED_INSET_PX } : undefined}
            data-testid={`fuse-led-${phase}`}
            data-lit={dim ? 0 : lit}
        >
            <div
                data-led-grid={compact ? '' : undefined}
                className={compact ? 'grid w-fit' : 'grid gap-[2px] sm:gap-[3px]'}
                style={
                    compact
                        ? { gridTemplateColumns: `repeat(${total}, var(--led-cell))`, gap: LED_GAP_PX }
                        : { gridTemplateColumns: `repeat(${total}, minmax(0, 1fr))` }
                }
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
                style={{ left: `${targetTickPercent(targetPercent, total)}%` }}
            />
        </div>
    )
}

function HeatTrackBar({
    track,
    dim,
    phase,
    inGrid = false,
}: {
    track: HeatTrack
    dim: boolean
    phase: number
    /** Sits in its own grid square (compact density) instead of below the LED row. */
    inGrid?: boolean
}) {
    const hot = track.state === 'hot'
    return (
        <div
            data-testid={`fuse-heat-track-${phase}`}
            data-state={track.state}
            data-fill={track.fill}
            className={`relative ${inGrid ? '' : 'mt-[5px]'} h-[3px] w-full overflow-hidden rounded-full bg-lb-track ${dim ? 'opacity-60' : ''}`}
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
    bare = false,
    className = '',
    testId,
}: {
    point: LoadBalancerPointStatus
    stale: boolean
    targetPercent: number
    enabled?: boolean
    /** `compact` is the Dashboard card variant: LEDs and rows on the standard LED grid. */
    density?: FuseDensity
    /** Skip the corner marks: the caller wraps the point in its own corner frame. */
    bare?: boolean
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
    // Compact: standard pitch, or the largest whole-pixel one on a card too narrow for 20 LEDs.
    const [rootRef, { pitch: fitted, width }] = useLedFit<HTMLDivElement>(LED_TOTAL)
    // Unmeasured (width 0) counts as wide: the one-line row is the design, the two-line one the narrow fallback.
    const oneLine = compact && (width === 0 || (fitted === LED_PITCH_PX && width >= ONE_LINE_MIN_PX))
    // One-line rows grow in whole LEDs with the room left of the label and readout columns (never below 20).
    const total = oneLine ? ledTotalForWidth(width - LABEL_COL_PX - READOUT_COL_PX - 2 * ROW_GAP_PX) : LED_TOTAL
    const cols = 'grid-cols-[24px_minmax(0,1fr)_64px] sm:grid-cols-[44px_minmax(0,1fr)_92px]'

    return (
        <div
            ref={compact ? rootRef : undefined}
            data-testid={testId}
            data-fuse-point={point.id}
            style={compact ? ledPitchVars(fitted) : undefined}
            data-stale={stale ? 'true' : undefined}
            className={`relative font-mono ${compact ? 'text-[9px]' : 'px-1.5 py-2.5 text-[11px]'} ${className}`}
        >
            {!bare && (
                <>
                    <Corner pos="tl" />
                    <Corner pos="tr" />
                    <Corner pos="bl" />
                    <Corner pos="br" />
                </>
            )}
            <div>
                <div
                    className={`flex items-center justify-between gap-x-2 gap-y-1 ${compact ? 'flex-wrap' : 'mb-2'}`}
                    style={compact ? { height: `calc(2 * ${PITCH})`, alignContent: 'center' } : undefined}
                >
                    <div
                        className={`min-w-0 truncate font-bold uppercase text-text ${compact ? 'text-[10px] tracking-[0.06em]' : 'tracking-[0.18em]'}`}
                    >
                        {name}
                        {rating > 0 && (
                            <span className="text-muted">
                                {compact ? '\u00a0·\u00a0' : '\u00a0\u00a0•\u00a0\u00a0'}
                                {rating} A
                            </span>
                        )}
                    </div>
                    {/* ml-auto keeps the badge right-aligned when the compact header wraps */}
                    <span className="ml-auto inline-flex shrink-0">
                        <HeaderBadge header={header} compact={compact} />
                    </span>
                </div>
                <div className={compact ? '' : 'space-y-1.5'}>
                    {phases.map((phase) => {
                        const r = readings[phase - 1]
                        const track = heatTrack(r.heat, action)
                        const over = rating > 0 && r.amps > rating
                        const ampsClass = `font-bold ${stale ? 'text-muted' : over ? 'text-bad' : 'text-text'}`
                        const heatBar = <HeatTrackBar track={track} dim={stale} phase={phase} inGrid={compact} />
                        const led = (
                            <LedBar
                                lit={litCells(r.amps, rating, total)}
                                dim={stale}
                                targetPercent={targetPercent}
                                phase={phase}
                                compact={compact}
                                total={total}
                            />
                        )
                        const amps = (
                            <span data-testid={`fuse-amps-${phase}`} className={ampsClass}>
                                {r.amps.toFixed(1)} <span className="font-medium text-muted">A</span>
                            </span>
                        )
                        if (compact && oneLine) {
                            // Two grid squares per phase: the LED row over the heat track, label and readout beside them.
                            return (
                                <div
                                    key={phase}
                                    data-testid={`fuse-phase-${phase}`}
                                    data-layout="one-line"
                                    className="grid tabular-nums"
                                    style={{
                                        height: `calc(2 * ${PITCH})`,
                                        gridTemplateColumns: `${LABEL_COL_PX}px calc(${total} * ${PITCH} - var(--led-gap)) ${READOUT_COL_PX}px`,
                                        columnGap: ROW_GAP_PX,
                                        justifyContent: 'start',
                                    }}
                                >
                                    <span
                                        className="flex items-center font-bold tracking-wider text-muted"
                                        style={{ height: PITCH }}
                                    >
                                        L{phase}
                                    </span>
                                    <div>
                                        <div style={{ height: PITCH }}>{led}</div>
                                        <div className="flex items-center" style={{ height: PITCH }}>
                                            {heatBar}
                                        </div>
                                    </div>
                                    <div className="whitespace-nowrap text-right">
                                        <div className="flex items-center justify-end" style={{ height: PITCH }}>
                                            {amps}
                                        </div>
                                        {r.heat != null && (
                                            <div
                                                className="flex items-center justify-end text-muted"
                                                style={{ height: PITCH }}
                                            >
                                                heat {Math.round(r.heat)}%
                                            </div>
                                        )}
                                    </div>
                                </div>
                            )
                        }
                        if (compact) {
                            // Narrow fallback, three grid squares per phase: text line, LED row, heat track.
                            return (
                                <div
                                    key={phase}
                                    data-testid={`fuse-phase-${phase}`}
                                    data-layout="two-line"
                                    style={{ height: `calc(3 * ${PITCH})` }}
                                >
                                    <div
                                        className="flex items-center justify-between gap-2 tabular-nums"
                                        style={{ height: PITCH }}
                                    >
                                        <span className="font-bold tracking-wider text-muted">L{phase}</span>
                                        <span className="whitespace-nowrap">
                                            {amps}
                                            {r.heat != null && (
                                                <span className="text-muted"> · heat {Math.round(r.heat)}%</span>
                                            )}
                                        </span>
                                    </div>
                                    <div style={{ height: PITCH }}>{led}</div>
                                    <div className="flex items-center" style={{ height: PITCH }}>
                                        {heatBar}
                                    </div>
                                </div>
                            )
                        }
                        return (
                            <div
                                key={phase}
                                data-testid={`fuse-phase-${phase}`}
                                className={`grid items-center ${cols} gap-x-2`}
                            >
                                <span className="font-bold tracking-wider text-muted">L{phase}</span>
                                <div className="min-w-0">
                                    {led}
                                    {heatBar}
                                </div>
                                <div className="text-right leading-tight tabular-nums">
                                    <div data-testid={`fuse-amps-${phase}`} className={ampsClass}>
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
