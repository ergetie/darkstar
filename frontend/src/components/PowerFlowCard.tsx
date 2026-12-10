/**
 * PowerFlowCard.tsx
 *
 * Industrial telemetry power-flow schematic.
 * 2x3 module grid with C-shaped brackets, 16-cell discrete LED bars,
 * unified central bus, active glowing conduits, and animated flow dots.
 */

import { useMemo, useState, useCallback, useEffect, useId, type CSSProperties } from 'react'
import { NODE_REGISTRY, type PowerFlowData } from './PowerFlowRegistry'
import type { ConfigResponse } from '../lib/api'
import { Plug } from 'lucide-react'
import { deriveEvNodeView, evTargetSoc, type EvLiveReading, type EvNodeView } from './evNodeView'
import { useElementWidth } from '../lib/useElementWidth'
import {
    LED_CELLS,
    computeConduitGraph,
    computeLedBar,
    FLOW_ACTIVE_KW,
    computePowerFlowLayout,
    deriveModuleDisplay,
    type FlowRoute,
    type LayoutMode,
    type ModuleBox,
    type ModuleDisplay,
    type ModuleId,
    type SourceTone,
} from '../lib/powerFlowGeometry'
import {
    deriveForecastView,
    fitForecastLine,
    forecastSourceTitle,
    shareLedBar,
    type ForecastModuleId,
    type ForecastView,
} from '../lib/powerFlowForecast'
import {
    MODULE_TYPE,
    VALUE_ICON_EM,
    VALUE_ICON_GAP_PX,
    secondaryValueSize,
    splitValueUnit,
    statusLineSize,
} from '../lib/powerFlowType'

interface PowerFlowCardProps {
    data: PowerFlowData
    systemConfig?: ConfigResponse | null
    /** VS FCST view: the solar and house modules show today's total against the forecast / daily average. */
    forecastView?: boolean
    /** Tapping the solar or house module toggles the forecast view. */
    onToggleForecast?: () => void
}

/** What a solar or house module shows in the VS FCST view. */
interface ModuleForecast {
    view: ForecastView
    /** Forecast source shown in the solar title (null: keep the standard title). */
    sourceTitle: string | null
}

interface Entity {
    id: string
    kw: number
    color: string
}

// =============================================================================
// CONSTANTS & TOKEN MAPPINGS
// =============================================================================

const COLORS: Record<string, string> = {
    solar: 'rgb(var(--color-pf-solar))',
    battery: 'rgb(var(--color-pf-battery))',
    grid: 'rgb(var(--color-pf-grid))',
    house: 'rgb(var(--color-pf-house))',
    water: 'rgb(var(--color-pf-water))',
    ev: 'rgb(var(--color-pf-ev))',
}

const MUTED = 'rgb(var(--color-muted))'

const EV_ICON_COLORS: Partial<Record<'charging' | 'plugged' | 'unplugged', string>> = {
    charging: 'rgb(var(--color-ai))',
    plugged: 'rgb(var(--color-good))',
}

const TONE_CONDUIT_COLORS: Record<SourceTone, { core: string; glow: string; ambient: string }> = {
    battery: {
        core: 'rgb(var(--color-pf-conduit-battery))',
        glow: 'rgb(var(--color-pf-glow-battery))',
        ambient: 'rgb(var(--color-pf-glow-battery) / 0.075)',
    },
    solar: {
        core: 'rgb(var(--color-pf-solar))',
        glow: 'rgb(var(--color-pf-solar))',
        ambient: 'rgb(var(--color-pf-solar) / 0.075)',
    },
    grid: {
        core: 'rgb(var(--color-pf-grid))',
        glow: 'rgb(var(--color-pf-grid))',
        ambient: 'rgb(var(--color-pf-grid) / 0.06)',
    },
}

const MODULE_PALETTE: Record<ModuleId, { core: string; dim: string; glow: string }> = {
    solar: {
        core: 'rgb(var(--color-pf-solar))',
        dim: 'rgb(var(--color-pf-solar-dim))',
        glow: 'rgb(var(--color-pf-solar) / 0.32)',
    },
    battery: {
        core: 'rgb(var(--color-pf-battery))',
        dim: 'rgb(var(--color-pf-battery-dim))',
        glow: 'rgb(var(--color-pf-battery) / 0.35)',
    },
    grid: {
        core: 'rgb(var(--color-pf-grid))',
        dim: 'rgb(var(--color-pf-grid-dim))',
        glow: 'rgb(var(--color-pf-grid) / 0.25)',
    },
    house: {
        core: 'rgb(var(--color-pf-house))',
        dim: 'rgb(var(--color-pf-house-dim))',
        glow: 'rgb(var(--color-pf-house) / 0.35)',
    },
    water: {
        core: 'rgb(var(--color-pf-water))',
        dim: 'rgb(var(--color-pf-water-dim))',
        glow: 'rgb(var(--color-pf-water) / 0.32)',
    },
    ev: {
        core: 'rgb(var(--color-pf-ev))',
        dim: 'rgb(var(--color-pf-ev-dim))',
        glow: 'rgb(var(--color-pf-ev) / 0.35)',
    },
}

const DOT_RADII: Record<LayoutMode, { core: number; halo: number }> = {
    wide: { core: 4.0, halo: 5.5 },
    bento: { core: 3.4, halo: 4.8 },
    compact: { core: 2.8, halo: 4.0 },
}

// ---- Flow marker: 'chevron' (trial) or 'dot' (previous look). Change this one line to switch back. ----
type FlowMarker = 'chevron' | 'dot'
const FLOW_MARKER = 'chevron' as FlowMarker
/** Chevron: tip at +tipX, tails at -tipX, +-halfHeight (apex about 80 degrees), drawn around the path point. */
const CHEVRON = { halfHeight: 4, tipX: 2.4, stroke: 1.8, haloStroke: 5 }

// ---- Glow tuning (dark mode only): a crisp bright core, a tight glow hugging it, a faint wide light wash ----
/** Idle base bus and stems (px): must read clearly above the backdrop grid. */
const IDLE_LINE_WIDTH = 2
/** Crisp core line (unfiltered). */
const CONDUIT_CORE = { width: 2.5 }
/**
 * Tight glow hugging the line (stroke width px, opacity 0..1, blur stdDeviation px).
 * A larger blur also lowers the visible peak, so judge brightness by both values together.
 */
const CONDUIT_GLOW = { width: 5, opacity: 0.46, blur: 5 }
/** Padding (px) of the tight-glow filter region: 3x blur plus half the stroke width. */
const CONDUIT_FILTER_PAD = 3 * CONDUIT_GLOW.blur + CONDUIT_GLOW.width / 2
/** Faint wide, very blurred wash along active conduits. */
const CONDUIT_HALO = { width: 44, opacity: 0.045, blur: 30 }
/** Padding of the wash filter region: 3x blur plus half the stroke width, so nothing clips. */
const CONDUIT_HALO_PAD = 3 * CONDUIT_HALO.blur + CONDUIT_HALO.width / 2
/** Opacity of the flow markers' own tight glow (same treatment as the conduits). */
const MARKER_GLOW_OPACITY = 0.46
/** Wash behind each active module (fainter than the conduit wash): peak opacity and px reached past the box. */
const NODE_GLOW = { opacity: 0.0425, spread: 120 }

/** Smooth radial falloff (no visible edge) from the module colour to transparent. */
function nodeGlowGradient(color: string): string {
    const mix = (pct: number) => `color-mix(in srgb, ${color} ${pct}%, transparent)`
    return `radial-gradient(closest-side, ${color} 0%, ${mix(60)} 25%, ${mix(25)} 50%, ${mix(7)} 78%, transparent 100%)`
}

const TOP_ORDER = ['solar', 'battery', 'grid'] as const
const BOT_ORDER = ['house', 'water', 'ev'] as const

// Legacy layout constants kept for pure helper backward compatibility
const W = 400
const PAD_X = 12
const SPAN = W - 2 * PAD_X
const B_H = 20
const TOP_CY = 32
const BOT_CY = 128

// =============================================================================
// PURE HELPERS (exported and tested directly)
// =============================================================================

// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function cxFor(idx: number, count: number) {
    return PAD_X + (SPAN * (idx + 0.5)) / count
}

// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function exitYFor(row: 'top' | 'bot') {
    return row === 'top' ? TOP_CY + B_H : BOT_CY - B_H
}

// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function toPathD(pts: { x: number; y: number }[]): string {
    if (!pts.length) return ''
    return pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')
}

// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function computeEnabledNodes(configMap: Record<string, unknown> | null, data: PowerFlowData) {
    if (!configMap) return NODE_REGISTRY.filter((n) => !n.configKey || ['solar', 'battery', 'water'].includes(n.id))
    return NODE_REGISTRY.filter((node) => {
        if (node.configKey) {
            const val = configMap[node.configKey]
            if (val !== undefined) {
                if (val === false) return false
            } else {
                if (!['solar', 'battery', 'water'].includes(node.id)) return false
            }
        }
        if (node.shouldRender) return node.shouldRender(data, configMap)
        return true
    })
}

// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function partitionFlow(data: PowerFlowData, enabledIds: Set<string>): { sources: Entity[]; loads: Entity[] } {
    const sources: Entity[] = []
    const loads: Entity[] = []

    if (enabledIds.has('solar') && data.solar.kw > FLOW_ACTIVE_KW)
        sources.push({ id: 'solar', kw: data.solar.kw, color: COLORS.solar })
    if (enabledIds.has('battery') && data.battery.kw > FLOW_ACTIVE_KW)
        sources.push({ id: 'battery', kw: data.battery.kw, color: COLORS.battery })
    if (enabledIds.has('grid') && data.grid.kw > FLOW_ACTIVE_KW)
        sources.push({ id: 'grid', kw: data.grid.kw, color: COLORS.grid })

    if (data.house.kw > FLOW_ACTIVE_KW) loads.push({ id: 'house', kw: data.house.kw, color: COLORS.house })
    if (enabledIds.has('water') && data.water.kw > FLOW_ACTIVE_KW)
        loads.push({ id: 'water', kw: data.water.kw, color: COLORS.water })
    if (enabledIds.has('ev') && (data.ev?.kw ?? 0) > FLOW_ACTIVE_KW)
        loads.push({ id: 'ev', kw: data.ev!.kw, color: COLORS.ev })

    if (enabledIds.has('battery') && data.battery.kw < -FLOW_ACTIVE_KW)
        loads.push({ id: 'battery', kw: -data.battery.kw, color: COLORS.battery })
    if (enabledIds.has('grid') && data.grid.kw < -FLOW_ACTIVE_KW)
        loads.push({ id: 'grid', kw: -data.grid.kw, color: COLORS.grid })

    return { sources, loads }
}

/**
 * Splits every load across the sources in proportion to their power. Tiny shares are dropped as noise, but
 * every source and load keeps at least its largest share: a node shown as active always has its conduit.
 */
// eslint-disable-next-line react-refresh/only-export-components -- pure helper, tested directly
export function allocatePairs(sources: Entity[], loads: Entity[]): { src: Entity; load: Entity; kw: number }[] {
    const totalSrc = sources.reduce((s, x) => s + x.kw, 0)
    if (!(totalSrc > 0)) return []
    const all = loads.flatMap((load) => sources.map((src) => ({ src, load, kw: load.kw * (src.kw / totalSrc) })))
    const keep = new Set(all.filter((p) => p.kw >= FLOW_ACTIVE_KW))
    const largest = (match: (p: (typeof all)[number]) => boolean) =>
        all.filter(match).reduce<(typeof all)[number] | null>((b, p) => (b == null || p.kw > b.kw ? p : b), null)
    for (const src of sources) {
        const best = largest((p) => p.src === src)
        if (best) keep.add(best)
    }
    for (const load of loads) {
        const best = largest((p) => p.load === load)
        if (best) keep.add(best)
    }
    return all.filter((p) => keep.has(p))
}

// =============================================================================
// ANIMATED FLOW DOTS — CSS offset-path (GPU-composited, smooth rounded turns)
// =============================================================================

function FlowRouteDots({
    routes,
    mode,
    glowFilterId,
}: {
    routes: readonly FlowRoute[]
    mode: LayoutMode
    glowFilterId: string
}) {
    if (routes.length === 0) return null
    const radii = DOT_RADII[mode]

    return (
        <g className="pointer-events-none" aria-hidden="true">
            {routes.map((route) => {
                const toneColors = TONE_CONDUIT_COLORS[route.tone]
                const dotCount = route.isVertical ? 2 : Math.max(2, Math.min(4, Math.round(route.kw * 0.85) + 1))
                const speed = Math.min(route.kw * 0.22, 1.5)
                const duration = Math.max(2.6 - speed, 0.85)

                return Array.from({ length: dotCount }, (_, i) => {
                    const dotStyle = {
                        offsetPath: `path('${route.pathD}')`,
                        '--pf-flow-dur': `${duration}s`,
                        '--pf-flow-delay': `${-(i / dotCount) * duration}s`,
                    } as CSSProperties

                    if (FLOW_MARKER === 'chevron') {
                        const chevronD = `M ${-CHEVRON.tipX} ${-CHEVRON.halfHeight} L ${CHEVRON.tipX} 0 L ${-CHEVRON.tipX} ${CHEVRON.halfHeight}`
                        return (
                            <g key={`${route.key}-${i}`}>
                                <path
                                    d={chevronD}
                                    fill="none"
                                    stroke={toneColors.glow}
                                    strokeWidth={CHEVRON.haloStroke}
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    opacity={MARKER_GLOW_OPACITY}
                                    filter={`url(#${glowFilterId})`}
                                    className="pf-glow pf-flow-dot"
                                    style={dotStyle}
                                />
                                <path
                                    d={chevronD}
                                    fill="none"
                                    stroke={toneColors.core}
                                    strokeWidth={CHEVRON.stroke}
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    className="pf-flow-dot"
                                    style={dotStyle}
                                />
                            </g>
                        )
                    }
                    return (
                        <g key={`${route.key}-${i}`}>
                            <circle
                                r={radii.halo}
                                fill={toneColors.glow}
                                opacity={MARKER_GLOW_OPACITY}
                                filter={`url(#${glowFilterId})`}
                                className="pf-glow pf-flow-dot"
                                style={dotStyle}
                            />
                            <circle r={radii.core} fill={toneColors.core} className="pf-flow-dot" style={dotStyle} />
                        </g>
                    )
                })
            })}
        </g>
    )
}

// =============================================================================
// TELEMETRY MODULE CARD
// =============================================================================

function TelemetryModule({
    box,
    display,
    led,
    mode,
    bracketW,
    bracketR,
    evView,
    interactive,
    expanded,
    onInteract,
    onClose,
    forecast,
    onToggleForecast,
}: {
    box: ModuleBox
    display: ModuleDisplay
    led: ReturnType<typeof computeLedBar>
    mode: LayoutMode
    bracketW: number
    bracketR: number
    evView: EvNodeView | null
    interactive: boolean
    expanded: boolean
    onInteract?: (e: React.MouseEvent | React.KeyboardEvent) => void
    onClose?: () => void
    /** Set while the module shows the forecast comparison (its LED bar then shows the share). */
    forecast: ModuleForecast | null
    /** Set on the modules that toggle the forecast view when tapped. */
    onToggleForecast?: () => void
}) {
    const palette = MODULE_PALETTE[display.id]
    const active = display.isActive

    const bracketColor = active
        ? palette.core
        : display.id === 'grid'
          ? 'rgb(var(--color-pf-bracket-grid))'
          : 'rgb(var(--color-pf-bracket-idle))'

    const titleColor = active ? palette.core : 'rgb(var(--color-pf-idle-title))'
    const titleSepColor = active ? 'rgb(var(--color-pf-sep))' : 'rgb(var(--color-pf-idle-title))'
    const kwColor = active ? palette.core : 'rgb(var(--color-pf-idle-val))'

    // The battery's and a connected car's state of charge stays in full colour while the node is idle
    const secondaryColor =
        display.id === 'ev' && evView
            ? (EV_ICON_COLORS[evView.state] ?? 'rgb(var(--color-pf-idle-status))')
            : active || display.id === 'battery'
              ? palette.core
              : kwColor

    const statusLeftColor = active ? palette.core : 'rgb(var(--color-pf-idle-status))'
    const statusRightColor = display.id === 'solar' && active ? 'rgb(var(--color-pf-solar-sub))' : statusLeftColor
    const statusSepColor = display.id === 'solar' && active ? 'rgb(var(--color-pf-sep))' : statusLeftColor

    const padding = mode === 'wide' ? '8px 13px 7px 13px' : mode === 'bento' ? '6px 8px 5px 8px' : '5px 6px 5px 6px'
    const titleTracking = mode === 'wide' ? '0.08em' : mode === 'bento' ? '0.04em' : '0.03em'
    const { titleSize, kwSize, kwUnitSize, unitPullEm, statusTrackingEm } = MODULE_TYPE[mode]
    const hasEvIcon = display.id === 'ev' && evView != null
    // Narrow modules need the room: "44% → 80%" loses the spaces around its arrow there
    const secondaryText = mode === 'wide' ? display.secondaryValue : display.secondaryValue.replace(' → ', '→')
    const secSize = secondaryValueSize(mode, box.width, display.kwText, secondaryText, hasEvIcon)
    const secondary = splitValueUnit(secondaryText)
    const ledH = mode === 'wide' ? 11 : mode === 'bento' ? 8.5 : 7.5
    const ledGap = mode === 'wide' ? 3 : mode === 'bento' ? 2 : 1.5
    const statusSize = statusLineSize(mode, box.width)
    const iconSize = secSize * VALUE_ICON_EM
    const sepMargin = mode === 'wide' ? 'mx-1' : 'mx-0.5'

    // The idle battery's SoC bar is drawn softly so the charge level is readable without looking active
    const idleBatterySoc = display.id === 'battery' && !active
    // A share bar (VS FCST) is drawn in the module colour even while the module is idle, and does not breathe
    const shareBar = forecast != null
    const ledAnimated = active && !shareBar
    const litColor = idleBatterySoc ? 'rgb(var(--color-pf-battery) / 0.35)' : palette.core
    const dimColor = active || shareBar ? palette.dim : 'rgb(var(--color-pf-led-idle))'
    const forecastLine = forecast ? fitForecastLine(mode, box.width, forecast.view.lines) : null
    const titleRight = forecast?.sourceTitle ?? display.titleRight
    const markerColor = idleBatterySoc
        ? 'rgb(var(--color-pf-battery-marker) / 0.5)'
        : 'rgb(var(--color-pf-battery-marker))'

    const EvIcon = evView?.icon

    const togglesForecast = onToggleForecast != null
    const activate = interactive ? onInteract : togglesForecast ? onToggleForecast : undefined
    const clickable = interactive || togglesForecast

    return (
        <div
            data-testid={`pf-node-${display.id}`}
            data-active={active ? 'true' : 'false'}
            data-dimmed={display.dimmed ? 'true' : 'false'}
            role={clickable ? 'button' : undefined}
            tabIndex={clickable ? 0 : undefined}
            aria-expanded={interactive ? expanded : undefined}
            aria-pressed={!interactive && togglesForecast ? forecast != null : undefined}
            aria-label={
                interactive
                    ? 'Toggle EV charger details'
                    : togglesForecast
                      ? `Compare ${display.id === 'solar' ? 'solar with forecast' : 'house with daily average'}`
                      : undefined
            }
            onClick={clickable ? (e) => activate?.(e) : undefined}
            onKeyDown={
                clickable
                    ? (e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              activate?.(e)
                          } else if (e.key === 'Escape') {
                              onClose?.()
                          }
                      }
                    : undefined
            }
            className={`absolute select-none font-mono ${clickable ? 'cursor-pointer focus:outline-none focus-visible:ring-1 focus-visible:ring-accent rounded-ds-sm' : ''}`}
            style={{
                left: `${box.x}px`,
                top: `${box.y}px`,
                width: `${box.width}px`,
                height: `${box.height}px`,
                padding,
                opacity: display.dimmed ? 0.72 : 1,
            }}
        >
            {/* Left Open-Top/Bottom C-Shaped Side Bracket */}
            <div
                aria-hidden="true"
                className="pointer-events-none absolute top-0 bottom-0 left-0"
                style={{
                    width: `${bracketW}px`,
                    borderTop: `2px solid ${bracketColor}`,
                    borderBottom: `2px solid ${bracketColor}`,
                    borderLeft: `2px solid ${bracketColor}`,
                    borderTopLeftRadius: `${bracketR}px`,
                    borderBottomLeftRadius: `${bracketR}px`,
                }}
            />

            {/* Right Open-Top/Bottom C-Shaped Side Bracket */}
            <div
                aria-hidden="true"
                className="pointer-events-none absolute top-0 bottom-0 right-0"
                style={{
                    width: `${bracketW}px`,
                    borderTop: `2px solid ${bracketColor}`,
                    borderBottom: `2px solid ${bracketColor}`,
                    borderRight: `2px solid ${bracketColor}`,
                    borderTopRightRadius: `${bracketR}px`,
                    borderBottomRightRadius: `${bracketR}px`,
                }}
            />

            {/* Module Telemetry Content */}
            <div className="relative z-10 flex flex-col justify-between h-full min-w-0">
                {/* Top Header */}
                <div
                    className="text-center font-semibold uppercase truncate"
                    style={{
                        fontSize: `${titleSize}px`,
                        lineHeight: `${titleSize + 2}px`,
                        letterSpacing: titleTracking,
                    }}
                >
                    <span style={{ color: titleColor }}>{display.titleLeft}</span>
                    <span style={{ color: titleSepColor }} className={sepMargin}>
                        {display.titleSep}
                    </span>
                    <span style={{ color: titleColor }}>{titleRight}</span>
                </div>

                {/* Middle Metrics Row */}
                <div className="flex items-baseline justify-between gap-1 min-w-0">
                    <div
                        className="font-bold tracking-tight tabular-nums shrink-0 whitespace-nowrap"
                        style={{
                            fontSize: `${kwSize}px`,
                            lineHeight: `${kwSize + 3}px`,
                            color: kwColor,
                        }}
                    >
                        {display.kwText}{' '}
                        <span
                            className="font-semibold"
                            style={{ fontSize: `${kwUnitSize}px`, marginLeft: `${-unitPullEm * kwSize}px` }}
                        >
                            kW
                        </span>
                    </div>

                    {display.secondaryValue ? (
                        display.id === 'ev' && evView && EvIcon ? (
                            <div
                                data-testid="ev-node-sub"
                                data-ev-state={evView.state}
                                className="font-bold tracking-tight tabular-nums min-w-0 whitespace-nowrap"
                                style={{
                                    fontSize: `${secSize}px`,
                                    lineHeight: `${secSize + 3}px`,
                                    color: secondaryColor,
                                }}
                            >
                                <EvIcon
                                    size={iconSize}
                                    color={EV_ICON_COLORS[evView.state] ?? MUTED}
                                    strokeWidth={2.2}
                                    aria-hidden="true"
                                    className="inline-block align-[-0.1em]"
                                    style={{ marginRight: `${VALUE_ICON_GAP_PX}px` }}
                                />
                                {secondaryText}
                            </div>
                        ) : (
                            <div
                                className="font-bold tracking-tight tabular-nums min-w-0 whitespace-nowrap"
                                style={{
                                    fontSize: `${secSize}px`,
                                    lineHeight: `${secSize + 3}px`,
                                    color: secondaryColor,
                                }}
                            >
                                {secondary.value}
                                {secondary.unit && (
                                    <>
                                        {' '}
                                        <span
                                            className="font-semibold"
                                            style={{
                                                fontSize: `${(secSize * kwUnitSize) / kwSize}px`,
                                                marginLeft: `${-unitPullEm * secSize}px`,
                                            }}
                                        >
                                            {secondary.unit}
                                        </span>
                                    </>
                                )}
                            </div>
                        )
                    ) : null}
                </div>

                {/* 16-Cell Discrete LED Bar */}
                <div
                    className="grid w-full"
                    style={{
                        gridTemplateColumns: `repeat(${LED_CELLS}, minmax(0, 1fr))`,
                        gap: `${ledGap}px`,
                        height: `${ledH}px`,
                        ['--pf-led-glow' as string]: palette.glow,
                    }}
                >
                    {Array.from({ length: LED_CELLS }).map((_, idx) => {
                        const isFullLit = idx < led.litCells
                        const isHalfLit = idx === led.litCells && led.fractionalFill > 0
                        const isMarkerBoundary = idx === led.litCells && led.showMarker && led.fractionalFill === 0

                        if (isHalfLit || isMarkerBoundary) {
                            const pct = Math.round(led.fractionalFill * 100)
                            return (
                                <div
                                    key={idx}
                                    className="relative h-full rounded-[2px] overflow-hidden"
                                    style={{ backgroundColor: dimColor }}
                                >
                                    {isHalfLit && (
                                        <div
                                            className={`h-full ${ledAnimated ? 'pf-led-lit pf-led-breathe' : ''}`}
                                            style={{
                                                width: `${pct}%`,
                                                backgroundColor: litColor,
                                                animationDelay: `${idx * 65}ms`,
                                            }}
                                        />
                                    )}
                                    {led.showMarker && (
                                        <div
                                            className={`absolute top-0 bottom-0 w-[1.5px] ${ledAnimated ? 'pf-led-marker' : ''}`}
                                            style={{
                                                left: `${pct}%`,
                                                backgroundColor: markerColor,
                                            }}
                                        />
                                    )}
                                </div>
                            )
                        }

                        return (
                            <div
                                key={idx}
                                className={`h-full rounded-[2px] ${isFullLit && ledAnimated ? 'pf-led-lit pf-led-breathe' : ''}`}
                                style={{
                                    backgroundColor: isFullLit ? litColor : dimColor,
                                    animationDelay: isFullLit && ledAnimated ? `${idx * 65}ms` : undefined,
                                }}
                            />
                        )
                    })}
                </div>

                {/* Bottom Status Label */}
                <div
                    className="text-center font-medium uppercase truncate"
                    data-testid={forecastLine ? `pf-forecast-${display.id}` : undefined}
                    style={{
                        fontSize: `${forecastLine?.size ?? statusSize}px`,
                        lineHeight: `${statusSize + 2}px`,
                        letterSpacing: `${statusTrackingEm}em`,
                    }}
                >
                    {forecastLine ? (
                        <span style={{ color: statusLeftColor }}>{forecastLine.text}</span>
                    ) : display.isGridStandby ? (
                        <>
                            <span style={{ color: 'rgb(var(--color-pf-idle-status))' }}>[ </span>
                            <span style={{ color: 'rgb(var(--color-pf-ok))', fontWeight: 600 }}>OK</span>
                            <span style={{ color: 'rgb(var(--color-pf-idle-status))' }}> ] STANDBY</span>
                        </>
                    ) : (
                        <>
                            <span style={{ color: statusLeftColor }}>{display.statusLeft}</span>
                            <span style={{ color: statusSepColor }} className={sepMargin}>
                                {display.statusSep}
                            </span>
                            <span style={{ color: statusRightColor }}>{display.statusRight}</span>
                        </>
                    )}
                </div>
            </div>
        </div>
    )
}

// =============================================================================
// MAIN COMPONENT
// =============================================================================

export default function PowerFlowCard({
    data,
    systemConfig,
    forecastView = false,
    onToggleForecast,
}: PowerFlowCardProps) {
    const uid = useId().replace(/:/g, '')
    const glowFilterId = `${uid}-pf-glow`
    const dotGlowFilterId = `${uid}-pf-dot-glow`
    const haloFilterId = `${uid}-pf-halo`
    const [containerRef, measuredWidth] = useElementWidth<HTMLDivElement>()
    const [showEvTooltip, setShowEvTooltip] = useState(false)

    const handleOutsideClick = useCallback(() => setShowEvTooltip(false), [])

    useEffect(() => {
        if (!showEvTooltip) return
        const handleKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setShowEvTooltip(false)
        }
        const tid = setTimeout(() => {
            document.addEventListener('click', handleOutsideClick)
            document.addEventListener('touchstart', handleOutsideClick)
            document.addEventListener('keydown', handleKey)
        }, 0)
        return () => {
            clearTimeout(tid)
            document.removeEventListener('click', handleOutsideClick)
            document.removeEventListener('touchstart', handleOutsideClick)
            document.removeEventListener('keydown', handleKey)
        }
    }, [showEvTooltip, handleOutsideClick])

    const handleEvInteract = useCallback((e: React.MouseEvent | React.KeyboardEvent) => {
        e.stopPropagation()
        setShowEvTooltip((p) => !p)
    }, [])

    const evTooltipContent = useMemo(() => {
        if (!data.evChargers || data.evChargers.length === 0) return null
        const evCount = data.evChargers.length
        const statuses = data.evChargerStatuses ?? []
        const targetFor = (ev: EvLiveReading) =>
            evTargetSoc(ev.id != null ? statuses.find((s) => s.id === ev.id) : undefined)
        const header = evCount > 1 ? `${evCount} EVs Connected` : data.evChargers[0]?.name || 'EV'
        return (
            <div
                onClick={(e) => e.stopPropagation()}
                className="bg-surface-elevated border border-line rounded-ds-md shadow-float font-mono text-sm text-text"
                style={{
                    padding: '10px 14px',
                    maxHeight: '180px',
                    overflowY: 'auto',
                    minWidth: '180px',
                    width: 'max-content',
                }}
            >
                <div className="font-bold mb-1.5 whitespace-nowrap" style={{ color: COLORS.ev }}>
                    {header}
                </div>
                {data.evChargers.map((ev, idx) => (
                    <div
                        key={ev.id ?? idx}
                        className={`flex items-center gap-2 py-1 whitespace-nowrap ${idx > 0 ? 'border-t border-line' : ''}`}
                    >
                        <Plug
                            size={12}
                            style={{ color: ev.pluggedIn ? 'rgb(var(--color-good))' : MUTED, flexShrink: 0 }}
                        />
                        <span className="flex-1">{ev.name}</span>
                        <span className="tabular-nums">{ev.kw.toFixed(1)} kW</span>
                        {ev.soc !== null && <span className="tabular-nums">{ev.soc.toFixed(0)}%</span>}
                        {targetFor(ev) != null && <span className="text-muted tabular-nums">→ {targetFor(ev)}%</span>}
                    </div>
                ))}
            </div>
        )
    }, [data.evChargers, data.evChargerStatuses])

    const evView = useMemo(
        () => deriveEvNodeView(data.evChargers, data.evChargerStatuses),
        [data.evChargers, data.evChargerStatuses],
    )

    // Config-based node visibility
    const configMap = useMemo(() => {
        if (!systemConfig || typeof systemConfig !== 'object') return null
        const map: Record<string, unknown> = {}
        const flatten = (obj: unknown, prefix = '') => {
            if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
                const record = obj as Record<string, unknown>
                for (const k in record) {
                    const path = prefix ? `${prefix}.${k}` : k
                    const val = record[k]
                    if (typeof val === 'object' && !Array.isArray(val)) flatten(val, path)
                    else map[path] = val
                }
            }
        }
        flatten(systemConfig)
        return map
    }, [systemConfig])

    const enabledNodes = useMemo(() => computeEnabledNodes(configMap, data), [configMap, data])
    const enabledIds = useMemo(() => new Set(enabledNodes.map((n) => n.id)), [enabledNodes])

    const topSlots = useMemo(() => TOP_ORDER.filter((id) => enabledIds.has(id)), [enabledIds])
    const botSlots = useMemo(() => BOT_ORDER.filter((id) => enabledIds.has(id)), [enabledIds])

    const { sources, loads } = useMemo(() => partitionFlow(data, enabledIds), [data, enabledIds])
    const pairs = useMemo(() => allocatePairs(sources, loads), [sources, loads])

    const layout = useMemo(
        () => computePowerFlowLayout(measuredWidth, topSlots, botSlots),
        [measuredWidth, topSlots, botSlots],
    )

    const conduitGraph = useMemo(
        () => computeConduitGraph(pairs, topSlots, botSlots, layout),
        [pairs, topSlots, botSlots, layout],
    )

    const allBoxes = useMemo(() => [...layout.topBoxes, ...layout.botBoxes], [layout])

    // Read by the Dashboard card to align its backdrop grid: bus line, middle column and column spacing, all
    // in stage pixels and always in the same commit as the layout they describe.
    const stageDataset = useMemo(() => {
        const xs = allBoxes.map((b) => b.cx)
        if (xs.length === 0) return {}
        return {
            'data-pf-bus-y': layout.busY,
            'data-pf-center-x': (Math.min(...xs) + Math.max(...xs)) / 2,
            'data-pf-column-spacing': layout.modW + layout.colGap,
        }
    }, [allBoxes, layout])

    const displayById = useMemo(() => {
        const map: Partial<Record<ModuleId, ModuleDisplay>> = {}
        for (const box of allBoxes) {
            const id = box.id as ModuleId
            map[id] = deriveModuleDisplay(id, data, evView, layout.mode)
        }
        return map
    }, [allBoxes, data, evView, layout.mode])

    // VS FCST: the solar and house modules compare today's total with the forecast / daily average
    const forecastById = useMemo(() => {
        const map: Partial<Record<ForecastModuleId, ModuleForecast>> = {}
        if (!forecastView) return map
        for (const box of allBoxes) {
            if (box.id !== 'solar' && box.id !== 'house') continue
            map[box.id] = {
                view: deriveForecastView(box.id, data),
                sourceTitle:
                    box.id === 'solar'
                        ? forecastSourceTitle(layout.mode, box.width, data.solar.sourceLabel, !!data.solar.sourceActive)
                        : null,
            }
        }
        return map
    }, [forecastView, allBoxes, data, layout.mode])

    const ledById = useMemo(() => {
        const map: Partial<Record<ModuleId, ReturnType<typeof computeLedBar>>> = {}
        for (const box of allBoxes) {
            const id = box.id as ModuleId
            const forecast = id === 'solar' || id === 'house' ? forecastById[id] : undefined
            map[id] = forecast ? shareLedBar(forecast.view.share) : computeLedBar(id, data, systemConfig)
        }
        return map
    }, [allBoxes, data, systemConfig, forecastById])

    // Base inactive schematic traces along the unified central horizontal bus
    const baseBusGeometry = useMemo(() => {
        const xs = allBoxes.map((b) => b.cx)
        if (xs.length === 0) return null
        const minX = Math.min(...xs)
        const maxX = Math.max(...xs)
        const busY = layout.busY

        // The idle base is a plain rail (square T junctions); stems that are active are drawn by the conduits,
        // and the rail is trimmed where an active chamfered corner takes over.
        const { activeStems, cornerXs, chamfer } = conduitGraph
        const stems: string[] = []
        for (const box of layout.topBoxes) {
            if (activeStems.has(`top:${box.cx}`)) continue
            stems.push(`M ${box.cx} ${layout.row1Bottom} L ${box.cx} ${busY}`)
        }
        for (const box of layout.botBoxes) {
            if (activeStems.has(`bot:${box.cx}`)) continue
            stems.push(`M ${box.cx} ${busY} L ${box.cx} ${layout.row2Top}`)
        }

        const horizStart = minX + (cornerXs.has(minX) ? chamfer : 0)
        const horizEnd = maxX - (cornerXs.has(maxX) ? chamfer : 0)
        const busLine = horizEnd > horizStart ? `M ${horizStart} ${busY} L ${horizEnd} ${busY}` : ''

        return { busLine, stems }
    }, [allBoxes, layout, conduitGraph])

    const ambientStyle: CSSProperties | undefined = conduitGraph.dominantSourceId
        ? {
              backgroundImage: `radial-gradient(circle at 38% 54%, ${TONE_CONDUIT_COLORS[conduitGraph.dominantSourceId].ambient} 0%, transparent 72%)`,
          }
        : undefined

    const evBox = layout.byId['ev']

    return (
        <>
            {/* Dark-mode subtle ambient radial wash spanning the full parent Card */}
            {ambientStyle && (
                <div
                    aria-hidden="true"
                    className="pf-ambient pointer-events-none absolute inset-0"
                    style={ambientStyle}
                />
            )}

            <div
                ref={containerRef}
                data-pf-stage=""
                {...stageDataset}
                className="relative z-10 w-full min-w-0"
                style={{ height: `${layout.height}px` }}
            >
                {/* Faint halos behind active modules (dark mode only) */}
                {allBoxes.map((box) => {
                    const id = box.id as ModuleId
                    if (!displayById[id]?.isActive) return null
                    return (
                        <div
                            key={`node-glow-${id}`}
                            aria-hidden="true"
                            data-testid={`pf-node-glow-${id}`}
                            className="pf-node-glow pointer-events-none absolute"
                            style={{
                                left: box.x - NODE_GLOW.spread,
                                top: box.y - NODE_GLOW.spread,
                                width: box.width + 2 * NODE_GLOW.spread,
                                height: box.height + 2 * NODE_GLOW.spread,
                                opacity: NODE_GLOW.opacity,
                                backgroundImage: nodeGlowGradient(MODULE_PALETTE[id].core),
                            }}
                        />
                    )
                })}

                {/* 1:1 Pixel Schematic Conduits & Animated Flow Dots */}
                <svg
                    width={layout.width}
                    height={layout.height}
                    viewBox={`0 0 ${layout.width} ${layout.height}`}
                    className="absolute inset-0 w-full h-full pointer-events-none"
                    style={{ overflow: 'visible' }}
                >
                    <defs>
                        <filter
                            id={glowFilterId}
                            filterUnits="userSpaceOnUse"
                            x={-CONDUIT_FILTER_PAD}
                            y={-CONDUIT_FILTER_PAD}
                            width={layout.width + 2 * CONDUIT_FILTER_PAD}
                            height={layout.height + 2 * CONDUIT_FILTER_PAD}
                        >
                            <feGaussianBlur stdDeviation={CONDUIT_GLOW.blur} />
                        </filter>
                        <filter
                            id={haloFilterId}
                            filterUnits="userSpaceOnUse"
                            x={-CONDUIT_HALO_PAD}
                            y={-CONDUIT_HALO_PAD}
                            width={layout.width + 2 * CONDUIT_HALO_PAD}
                            height={layout.height + 2 * CONDUIT_HALO_PAD}
                        >
                            <feGaussianBlur stdDeviation={CONDUIT_HALO.blur} />
                        </filter>
                        <filter
                            id={dotGlowFilterId}
                            filterUnits="userSpaceOnUse"
                            x={-24}
                            y={-24}
                            width={48}
                            height={48}
                        >
                            <feGaussianBlur stdDeviation="3.5" />
                        </filter>
                    </defs>

                    {/* 1. Inactive base bus & curved stems */}
                    {baseBusGeometry && (
                        <g
                            fill="none"
                            stroke="rgb(var(--color-pf-bus))"
                            strokeWidth={IDLE_LINE_WIDTH}
                            strokeLinecap="round"
                        >
                            {baseBusGeometry.busLine && <path d={baseBusGeometry.busLine} />}
                            {baseBusGeometry.stems.map((d, i) => (
                                <path key={`stem-${i}`} d={d} />
                            ))}
                        </g>
                    )}

                    {/* 3. Active glowing conduits grouped by source tone */}
                    {(['grid', 'solar', 'battery'] as SourceTone[]).map((tone) => {
                        const d = conduitGraph.conduitsByTone[tone]
                        if (!d) return null
                        const toneColors = TONE_CONDUIT_COLORS[tone]
                        return (
                            <g key={`conduit-${tone}`} className="pf-conduit-pulse">
                                <path
                                    d={d}
                                    fill="none"
                                    stroke={toneColors.glow}
                                    strokeWidth={CONDUIT_HALO.width}
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    opacity={CONDUIT_HALO.opacity}
                                    filter={`url(#${haloFilterId})`}
                                    className="pf-glow"
                                />
                                <path
                                    d={d}
                                    fill="none"
                                    stroke={toneColors.glow}
                                    strokeWidth={CONDUIT_GLOW.width}
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    opacity={CONDUIT_GLOW.opacity}
                                    filter={`url(#${glowFilterId})`}
                                    className="pf-glow"
                                />
                                <path
                                    d={d}
                                    fill="none"
                                    stroke={toneColors.core}
                                    strokeWidth={CONDUIT_CORE.width}
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                />
                            </g>
                        )
                    })}

                    {/* 4. Animated Power Flow Dots */}
                    <FlowRouteDots routes={conduitGraph.flowRoutes} mode={layout.mode} glowFilterId={dotGlowFilterId} />
                </svg>

                {/* Positioned Telemetry Module Cards */}
                {allBoxes.map((box) => {
                    const id = box.id as ModuleId
                    const display = displayById[id]
                    const led = ledById[id]
                    if (!display || !led) return null
                    const isEvInteractive = id === 'ev' && evTooltipContent != null

                    return (
                        <TelemetryModule
                            key={id}
                            box={box}
                            display={display}
                            led={led}
                            mode={layout.mode}
                            bracketW={layout.bracketW}
                            bracketR={layout.bracketR}
                            evView={id === 'ev' ? evView : null}
                            interactive={isEvInteractive}
                            expanded={isEvInteractive && showEvTooltip}
                            onInteract={isEvInteractive ? handleEvInteract : undefined}
                            onClose={isEvInteractive ? handleOutsideClick : undefined}
                            forecast={id === 'solar' || id === 'house' ? (forecastById[id] ?? null) : null}
                            onToggleForecast={id === 'solar' || id === 'house' ? onToggleForecast : undefined}
                        />
                    )
                })}

                {/* EV Charger Detail Popover */}
                {showEvTooltip && evTooltipContent && evBox && (
                    <div
                        className="absolute z-30"
                        style={{
                            bottom: `${Math.max(8, layout.height - evBox.y + 6)}px`,
                            right: `${layout.padX}px`,
                        }}
                    >
                        {evTooltipContent}
                    </div>
                )}
            </div>
        </>
    )
}
