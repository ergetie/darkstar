import { usePointStale, statusPoints } from './useFuseStatus'
import { BADGE_CLASS, fuseBadge } from '../lib/fuseRadar'
import type { LoadBalancerStatusResponse } from '../lib/api'

/** Balancer state chip (NOMINAL, RELIEVING, ...) shown in the Dashboard tab row of the Load Balancer tab. */
export default function FuseStatusChip({
    status,
    insetPx = 0,
}: {
    status: LoadBalancerStatusResponse | null
    /** Extra left margin (may be negative) to line the chip up with the sections below. */
    insetPx?: number
}) {
    const staleById = usePointStale(status)
    if (!status) return null
    const stale = Object.values(staleById).some(Boolean)
    const badge = fuseBadge(status, statusPoints(status), stale)
    const reason = status.reason.replace(/(?:^|;\s*)Fuse heat:.*$/, '').trim()
    return (
        <span
            role="status"
            aria-label="Fuse protection status"
            data-testid="fuse-badge"
            title={reason || undefined}
            style={{ marginLeft: insetPx }}
            className={`rounded-[3px] px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wider ${BADGE_CLASS[badge.tone]}`}
        >
            {badge.label}
        </span>
    )
}
