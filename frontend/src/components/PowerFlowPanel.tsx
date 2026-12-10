import { useCallback, useEffect, useRef, useState } from 'react'
import { Zap } from 'lucide-react'
import { powerFlowPadX } from '../lib/powerFlowGeometry'
import { useElementWidth } from '../lib/useElementWidth'
import Card from './Card'
import PowerFlowCard from './PowerFlowCard'
import PowerFlowGrid, { type GridAnchor } from './PowerFlowGrid'
import type { PowerFlowData } from './PowerFlowRegistry'
import type { ConfigResponse } from '../lib/api'
import { uiZoomOf } from '../lib/uiZoom'

const FORECAST_STORAGE_KEY = 'darkstar-powerflow-forecast'

/** LIVE / VS FCST choice, kept in localStorage. */
// eslint-disable-next-line react-refresh/only-export-components -- hook tested through the panel
export function usePersistedForecastView(): [boolean, () => void] {
    const [forecastView, setForecastView] = useState<boolean>(() => {
        try {
            return localStorage.getItem(FORECAST_STORAGE_KEY) === 'fcst'
        } catch (e) {
            console.error('Failed to read power flow view from localStorage', e)
            return false
        }
    })
    const toggle = useCallback(() => {
        setForecastView((prev) => {
            const next = !prev
            try {
                localStorage.setItem(FORECAST_STORAGE_KEY, next ? 'fcst' : 'live')
            } catch (e) {
                console.error('Failed to save power flow view to localStorage', e)
            }
            return next
        })
    }, [])
    return [forecastView, toggle]
}

interface PowerFlowPanelProps {
    data: PowerFlowData
    systemConfig?: ConfigResponse | null
}

/**
 * Dashboard Power Flow card: header with the LIVE | VS FCST toggle, the schematic below on its blueprint
 * backdrop. The card is as tall as its content (the schematic's height follows from its width) and never stretches.
 */
export default function PowerFlowPanel({ data, systemConfig }: PowerFlowPanelProps) {
    const [forecastView, toggleForecast] = usePersistedForecastView()
    const [measureCard, bodyWidth] = useElementWidth<HTMLDivElement>()
    const bodyEl = useRef<HTMLDivElement | null>(null)
    // Backdrop grid: aligned to the schematic's bus line and middle column, in Card coordinates.
    const [gridState, setGridState] = useState<{ anchor: GridAnchor; columnSpacing: number } | null>(null)
    const gridRef = useRef<HTMLDivElement | null>(null)
    const bodyRef = useCallback(
        (node: HTMLDivElement | null) => {
            bodyEl.current = node
            measureCard(node)
        },
        [measureCard],
    )

    useEffect(() => {
        const body = bodyEl.current
        const stageEl = body?.querySelector('[data-pf-stage]')
        const card = body?.parentElement
        const gridEl = gridRef.current
        if (!body || !stageEl || !card || !gridEl || typeof ResizeObserver === 'undefined') return
        // One DOM snapshot per measurement: the stage position, the grid position and the layout numbers the
        // card publishes as data attributes, so they can never describe different layouts. Measured against the
        // grid element itself, so Card borders or padding cannot offset it.
        const measure = () => {
            const ds = (stageEl as HTMLElement).dataset
            const busY = Number(ds.pfBusY)
            const centerX = Number(ds.pfCenterX)
            const columnSpacing = Number(ds.pfColumnSpacing)
            if (![busY, centerX, columnSpacing].every(Number.isFinite)) return
            const s = stageEl.getBoundingClientRect()
            const g = gridEl.getBoundingClientRect()
            const zoom = uiZoomOf(gridEl)
            const next = {
                anchor: { x: (s.left - g.left) / zoom + centerX, y: (s.top - g.top) / zoom + busY },
                columnSpacing,
            }
            setGridState((prev) =>
                prev &&
                prev.anchor.x === next.anchor.x &&
                prev.anchor.y === next.anchor.y &&
                prev.columnSpacing === next.columnSpacing
                    ? prev
                    : next,
            )
        }
        const observer = new ResizeObserver(measure)
        for (const el of [card, body, stageEl, gridEl]) observer.observe(el)
        const mutations = new MutationObserver(measure)
        mutations.observe(stageEl, { attributes: true })
        window.addEventListener('resize', measure)
        return () => {
            observer.disconnect()
            mutations.disconnect()
            window.removeEventListener('resize', measure)
        }
    }, [])

    const padX = powerFlowPadX(bodyWidth)
    const segment = (active: boolean) =>
        `px-2.5 py-1 rounded-md transition-all ${
            active ? 'bg-accent text-on-accent font-semibold' : 'text-muted hover:text-text'
        }`

    return (
        <Card className="relative overflow-hidden">
            <PowerFlowGrid anchor={gridState?.anchor} columnSpacing={gridState?.columnSpacing} rootRef={gridRef} />
            <div
                className="relative z-10 flex min-h-6 items-center justify-between gap-2 pb-0 pt-3"
                // line up with the schematic's modules
                style={{ paddingLeft: padX, paddingRight: padX }}
            >
                <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.14em] text-text">
                    <div className="grid h-5 w-5 place-items-center rounded-md bg-good/10 text-good">
                        <Zap className="h-3 w-3" />
                    </div>
                    <span>Power Flow</span>
                </div>
                <div
                    role="group"
                    aria-label="Power flow view"
                    className="flex items-center bg-surface-elevated rounded-lg p-0.5 text-[10px] font-medium border border-line/20"
                >
                    <button
                        type="button"
                        aria-pressed={!forecastView}
                        onClick={forecastView ? toggleForecast : undefined}
                        className={segment(!forecastView)}
                    >
                        LIVE
                    </button>
                    <button
                        type="button"
                        aria-pressed={forecastView}
                        onClick={forecastView ? undefined : toggleForecast}
                        className={segment(forecastView)}
                    >
                        VS FCST
                    </button>
                </div>
            </div>
            {/* not positioned: the schematic's ambient wash then spans the whole Card */}
            <div ref={bodyRef} className="w-full">
                <PowerFlowCard
                    data={data}
                    systemConfig={systemConfig}
                    forecastView={forecastView}
                    onToggleForecast={toggleForecast}
                />
            </div>
        </Card>
    )
}
