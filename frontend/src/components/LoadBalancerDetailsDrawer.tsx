import { useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import type { LoadBalancerStatusResponse } from '../lib/api'
import { useLoadHistory } from '../lib/useLoadHistory'
import LoadHistoryStrip from './LoadHistoryStrip'
import { statusPoints } from './useFuseStatus'

/** Window of the history strips. */
export const DETAILS_HISTORY_HOURS = 1

/**
 * Slide-up details of the Load Balancer card (same pattern as the Grid & Financial audit drawer; the card clips it):
 * the last hour of every protection point and a link to the Executor page. History is only fetched while open.
 */
export default function LoadBalancerDetailsDrawer({
    open,
    onClose,
    status,
}: {
    open: boolean
    onClose: () => void
    status: LoadBalancerStatusResponse | null
}) {
    const closeRef = useRef<HTMLButtonElement>(null)
    const { history, fetchedAt } = useLoadHistory(open && status?.enabled === true, DETAILS_HISTORY_HOURS)
    const points = status ? statusPoints(status) : []

    useEffect(() => {
        if (open) closeRef.current?.focus()
    }, [open])

    useEffect(() => {
        if (!open) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') onClose()
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
    }, [open, onClose])

    return (
        <div className="pointer-events-none absolute inset-0 z-40 overflow-hidden rounded-[inherit]">
            <div
                role="dialog"
                aria-label="Load balancer details"
                aria-hidden={!open}
                inert={!open}
                data-open={open}
                data-testid="lb-details-drawer"
                className="gf-drawer pointer-events-auto absolute inset-0 flex flex-col bg-surface p-3.5 font-mono sm:p-4"
            >
                <div className="flex items-center justify-between gap-2 border-b border-line pb-2.5">
                    <div className="flex min-w-0 items-center gap-2">
                        <span className="rounded border border-accent/40 bg-accent/15 px-1.5 py-0.5 text-[9px] font-bold tracking-widest text-accent-ink">
                            DETAILS
                        </span>
                        <span className="truncate text-xs font-semibold tracking-wide text-text">
                            LAST {DETAILS_HISTORY_HOURS} HOUR{DETAILS_HISTORY_HOURS === 1 ? '' : 'S'}
                        </span>
                    </div>
                    <button
                        ref={closeRef}
                        type="button"
                        onClick={onClose}
                        className="shrink-0 rounded-md border border-line bg-surface2 px-2 py-1 text-[10px] text-text hover:border-muted"
                    >
                        ESC / CLOSE ✕
                    </button>
                </div>

                <div className="flex min-h-0 flex-1 flex-col overflow-y-auto py-2.5">
                    <LoadHistoryStrip
                        points={points}
                        history={history}
                        nowMs={fetchedAt}
                        hours={DETAILS_HISTORY_HOURS}
                        columns={1}
                        grid={false}
                    />
                </div>

                <div className="flex justify-end border-t border-line pt-2.5">
                    <Link
                        to="/executor"
                        className="rounded px-1 py-0.5 text-[11px] font-bold uppercase tracking-wider text-accent-ink hover:underline"
                    >
                        Open executor →
                    </Link>
                </div>
            </div>
        </div>
    )
}
