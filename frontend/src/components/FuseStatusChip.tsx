import { usePointStale, statusPoints } from './useFuseStatus'
import { BADGE_CLASS, fuseBadge } from '../lib/fuseRadar'
import type { LoadBalancerStatusResponse } from '../lib/api'

/** Balancer state chip (NOMINAL, RELIEVING, ...) shown in the header of the Dashboard Load Balancer card. */
export default function FuseStatusChip({
    status,
    insetPx = 0,
    outlined = false,
}: {
    status: LoadBalancerStatusResponse | null
    /** Extra left margin (may be negative) to line the chip up with the sections below. */
    insetPx?: number
    /** Card-header style: coloured text on a hairline outline instead of a tinted fill. */
    outlined?: boolean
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
            style={{
                marginLeft: insetPx,
                ...(outlined ? { borderColor: 'color-mix(in srgb, currentColor 35%, transparent)' } : undefined),
            }}
            className={`rounded-[4px] px-1.5 py-0.5 font-mono font-bold uppercase ${
                outlined
                    ? `border text-[9px] tracking-[0.12em] ${BADGE_CLASS[badge.tone].replace(/\s*bg-\S+/, '')}`
                    : `text-[10px] tracking-wider ${BADGE_CLASS[badge.tone]}`
            }`}
        >
            {badge.label}
        </span>
    )
}
