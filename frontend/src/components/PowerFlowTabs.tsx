import { useCallback, useEffect, useRef, useState } from 'react'
import { computePowerFlowLayout, powerFlowPadX } from '../lib/powerFlowGeometry'
import { FUSE_CORNER_OUTSET } from '../lib/fuseTelemetry'
import { useElementHeight, useElementWidth } from '../lib/useElementWidth'
import Card from './Card'
import PowerFlowCard from './PowerFlowCard'
import PowerFlowGrid, { type GridAnchor } from './PowerFlowGrid'
import LoadBalancerCompactView from './LoadBalancerCompactView'
import FuseStatusChip from './FuseStatusChip'
import { Api, type ConfigResponse, type LoadBalancerStatusResponse } from '../lib/api'
import type { PowerFlowData } from './PowerFlowRegistry'
import { useLiveFusePhases } from '../lib/fuseLivePhases'
import { useSocket } from '../lib/hooks'
import { markReceived } from '../lib/statusAge'
import { useStaleSelfHeal } from '../lib/useStaleSelfHeal'

const INTERVENING_STATES = new Set(['throttling', 'shedding', 'stale_fallback'])

interface PowerFlowTabsProps {
    data: PowerFlowData
    systemConfig?: ConfigResponse | null
}

type Tab = 'flow' | 'lb'

export default function PowerFlowTabs({ data, systemConfig }: PowerFlowTabsProps) {
    const [status, setStatus] = useState<LoadBalancerStatusResponse | null>(null)
    const [activeTab, setActiveTab] = useState<Tab>(() => {
        try {
            const val = localStorage.getItem('darkstar-powerflow-tab')
            if (val === 'lb' || val === 'flow') return val
        } catch (e) {
            console.error('Failed to read active tab from localStorage', e)
        }
        return 'flow'
    })
    const prevStateRef = useRef<string | null>(null)
    // The Flow view's height is fixed by its width; both tabs reserve it so the card never resizes on toggle.
    const [measureBody, bodyWidth] = useElementWidth<HTMLDivElement>()
    const [measureBodyHeight, bodyMeasuredHeight] = useElementHeight<HTMLDivElement>()
    const bodyEl = useRef<HTMLDivElement | null>(null)
    const bodyRef = useCallback(
        (node: HTMLDivElement | null) => {
            bodyEl.current = node
            measureBody(node)
            measureBodyHeight(node)
        },
        [measureBody, measureBodyHeight],
    )
    const flowHeight = computePowerFlowLayout(bodyWidth, [], []).height
    // The Load Balancer view is always mounted (hidden on the Flow tab) so its natural height is known;
    // both tabs reserve max(flow, load balancer) and the card never resizes on toggle.
    const [lbRef, lbHeight] = useElementHeight<HTMLDivElement>()
    // Whole pixels only: a fractional height would put the schematic on half pixels, off the backdrop grid.
    const bodyHeight = Math.max(flowHeight, Math.ceil(lbHeight))
    const stageTop = Math.max(0, Math.floor((bodyMeasuredHeight - flowHeight) / 2))
    // Backdrop grid: aligned to the schematic's bus line and middle column, in Card coordinates.
    const [gridState, setGridState] = useState<{ anchor: GridAnchor; columnSpacing: number } | null>(null)
    const gridRef = useRef<HTMLDivElement | null>(null)

    // Registered before this card's own live_metrics listener (the last one registered).
    const liveStatus = useLiveFusePhases(status)
    // Stale feed: re-read the status over REST (no-op while fresh; offline stays visible).
    useStaleSelfHeal(status, () => {
        Api.executor
            .loadBalancerStatus()
            .then((s) => setStatus(markReceived(s)))
            .catch((err) => console.error('Failed to refresh load balancer status', err))
    })

    useEffect(() => {
        let active = true
        Api.executor
            .loadBalancerStatus()
            .then((s) => {
                if (active) setStatus(markReceived(s))
            })
            .catch((err) => console.error('Failed to fetch load balancer status', err))
        return () => {
            active = false
        }
    }, [])

    useSocket('live_metrics', (data: unknown) => {
        const payload = data as { load_balancing?: LoadBalancerStatusResponse }
        if (payload.load_balancing) setStatus(markReceived(payload.load_balancing))
    })

    const lbAvailable = !!status?.enabled && status.state !== 'disabled'
    const effectiveTab: Tab = lbAvailable ? activeTab : 'flow'

    // Auto-switch to the Load Balancer tab once per intervention episode: only on
    // the edge from a non-intervening to an intervening state, never re-forced
    // while already intervening or after the user has switched away mid-episode.
    useEffect(() => {
        if (!status) return
        const prev = prevStateRef.current
        const curr = status.state
        if (prev !== null && !INTERVENING_STATES.has(prev) && INTERVENING_STATES.has(curr)) {
            setActiveTab('lb')
        }
        prevStateRef.current = curr
    }, [status])

    const handleTabChange = (tab: Tab) => {
        setActiveTab(tab)
        try {
            localStorage.setItem('darkstar-powerflow-tab', tab)
        } catch (e) {
            console.error('Failed to save active tab to localStorage', e)
        }
    }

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
            const next = { anchor: { x: s.left - g.left + centerX, y: s.top - g.top + busY }, columnSpacing }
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
    }, [effectiveTab, bodyHeight, stageTop, lbAvailable])

    const showWarningDot = !!status && INTERVENING_STATES.has(status.state) && effectiveTab !== 'lb'

    return (
        <Card className="relative h-full flex flex-col overflow-hidden">
            {effectiveTab === 'flow' && (
                <PowerFlowGrid anchor={gridState?.anchor} columnSpacing={gridState?.columnSpacing} rootRef={gridRef} />
            )}
            {lbAvailable && (
                <div
                    className={`relative z-10 flex items-center gap-2 p-2 pb-0 ${effectiveTab === 'lb' ? 'justify-between' : 'justify-end'}`}
                >
                    {effectiveTab === 'lb' && (
                        <FuseStatusChip
                            status={liveStatus}
                            // line up with the corner brackets of the sections below (the row has 8 px padding)
                            insetPx={powerFlowPadX(bodyWidth) - FUSE_CORNER_OUTSET - 8}
                        />
                    )}
                    <div className="flex items-center bg-surface-elevated rounded-lg p-0.5 text-[10px] font-medium border border-line/20">
                        <button
                            onClick={() => handleTabChange('flow')}
                            className={`px-2 py-1 rounded-md transition-all ${
                                effectiveTab === 'flow'
                                    ? 'bg-accent text-surface-elevated font-semibold'
                                    : 'text-muted hover:text-text'
                            }`}
                        >
                            Flow
                        </button>
                        <button
                            onClick={() => handleTabChange('lb')}
                            className={`relative px-2 py-1 rounded-md transition-all ${
                                effectiveTab === 'lb'
                                    ? 'bg-accent text-surface-elevated font-semibold'
                                    : 'text-muted hover:text-text'
                            }`}
                        >
                            Load Balancer
                            {showWarningDot && (
                                <span className="absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-bad" />
                            )}
                        </button>
                    </div>
                </div>
            )}
            <div
                ref={bodyRef}
                className={`flex min-h-0 flex-1 items-start justify-center ${effectiveTab === 'lb' ? 'relative' : ''}`}
                style={{ minHeight: bodyHeight }}
            >
                {effectiveTab === 'flow' && (
                    <div className="w-full" style={{ marginTop: stageTop }}>
                        <PowerFlowCard data={data} systemConfig={systemConfig} />
                    </div>
                )}
                {lbAvailable && (
                    <div
                        ref={lbRef}
                        aria-hidden={effectiveTab === 'lb' ? undefined : true}
                        className={`absolute inset-x-0 z-10 ${
                            effectiveTab === 'lb' ? 'top-1/2 -translate-y-1/2' : 'invisible top-0 pointer-events-none'
                        }`}
                    >
                        <LoadBalancerCompactView status={liveStatus} />
                    </div>
                )}
            </div>
        </Card>
    )
}
