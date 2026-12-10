import { Shield } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { powerFlowPadX } from '../lib/powerFlowGeometry'
import { useElementWidth } from '../lib/useElementWidth'
import Card from './Card'
import FuseStatusChip from './FuseStatusChip'
import LoadBalancerCompactView from './LoadBalancerCompactView'
import LoadBalancerDetailsDrawer from './LoadBalancerDetailsDrawer'
import type { LoadBalancerStatusResponse } from '../lib/api'

/**
 * Dashboard card of the fuse protection. Header as on the Power Flow card (icon tile, tracked uppercase title)
 * with the state chip on the right; the protection points sit directly below it and the footer is pinned to the
 * bottom, so a card that is taller than its content leaves its gap between points and footer.
 */
export default function LoadBalancerCard({
    status,
    className = '',
}: {
    /** Live status from useLoadBalancerStatus. */
    status: LoadBalancerStatusResponse | null
    className?: string
}) {
    const [ref, width] = useElementWidth<HTMLDivElement>()
    // Same horizontal inset as the Power Flow card's header and modules.
    const padX = powerFlowPadX(width)
    const [detailsOpen, setDetailsOpen] = useState(false)
    const opener = useRef<HTMLElement | null>(null)
    const closeDetails = useCallback(() => setDetailsOpen(false), [])
    // After the commit: the opener sits in the card content, which is inert (unfocusable) while the drawer is open.
    useEffect(() => {
        if (detailsOpen) return
        opener.current?.focus()
        opener.current = null
    }, [detailsOpen])
    return (
        <Card className={`relative flex flex-col ${className}`}>
            <div ref={ref} className="flex min-h-0 flex-1 flex-col" inert={detailsOpen}>
                <div
                    className="flex min-h-6 items-center justify-between gap-2 pt-3"
                    style={{ paddingLeft: padX, paddingRight: padX }}
                >
                    <div className="flex items-center gap-2 text-[10px] font-bold uppercase tracking-[0.14em] text-text">
                        <div className="grid h-5 w-5 place-items-center rounded-md bg-lb-led/10 text-lb-led">
                            <Shield className="h-3 w-3" />
                        </div>
                        <span>Load Balancer</span>
                    </div>
                    <FuseStatusChip status={status} outlined />
                </div>
                <LoadBalancerCompactView
                    status={status}
                    onOpenDetails={(trigger) => {
                        opener.current = trigger
                        setDetailsOpen(true)
                    }}
                />
            </div>
            <LoadBalancerDetailsDrawer open={detailsOpen} onClose={closeDetails} status={status} />
        </Card>
    )
}
