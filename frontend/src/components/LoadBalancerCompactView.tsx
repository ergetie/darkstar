import { statusPoints, usePointStale } from './useFuseStatus'
import { FuseRadar, FuseRadarCallout } from './FuseRadar'
import { RichChipView } from './GiveWayStrip'
import { Link } from 'react-router-dom'
import { BADGE_CLASS, DEFAULT_SAFETY_PERCENT, DEFAULT_TARGET_PERCENT, fuseBadge, readingsOf } from '../lib/fuseRadar'
import { compactChips } from '../lib/loadBalancerPanel'
import type { LoadBalancerPointStatus, LoadBalancerStatusResponse } from '../lib/api'

function PointRadar({
    point,
    stale,
    targetPercent,
    enabled,
    compact,
}: {
    point: LoadBalancerPointStatus
    stale: boolean
    targetPercent: number
    enabled: boolean
    compact: boolean
}) {
    const rating = point.rating_a ?? 0
    const hasHeat = enabled && point.phase_heat_percent != null
    const readings = readingsOf(point).map((r) => (hasHeat ? r : { ...r, heat: null }))
    const safety = point.fuse_safety_percent ?? DEFAULT_SAFETY_PERCENT
    const name = point.name || point.id
    return (
        <div
            data-testid={`lb-compact-point-${point.id}`}
            className="flex min-h-0 min-w-0 flex-col items-center justify-center"
        >
            <div className="text-xs font-bold uppercase tracking-wide text-text">
                {name}
                {rating > 0 && <span className="font-medium text-muted"> · {rating} A</span>}
            </div>
            <FuseRadar
                name={name}
                ratingA={rating}
                readings={readings}
                targetPercent={targetPercent}
                safetyPercent={safety}
                stale={stale}
                className={`my-1 block min-h-0 w-full shrink ${compact ? 'max-w-[150px]' : 'max-w-[220px]'}`}
            />
            <FuseRadarCallout
                ratingA={rating}
                readings={readings}
                targetPercent={targetPercent}
                safetyPercent={safety}
                stale={stale}
            />
        </div>
    )
}

export default function LoadBalancerCompactView({ status }: { status: LoadBalancerStatusResponse | null }) {
    const staleById = usePointStale(status)
    const stale = Object.values(staleById).some(Boolean)
    if (!status) {
        return <div className="p-4 text-xs text-muted animate-pulse">Loading load balancer status…</div>
    }

    const points = statusPoints(status)
    const compact = points.length > 2
    const badge = fuseBadge(status, points, stale)
    const chips = compactChips(status)
    const reason = status.reason.replace(/(?:^|;\s*)Fuse heat:.*$/, '').trim()
    const heatSummary = points
        .map(
            (p) =>
                `${p.name || p.id}: ${[1, 2, 3].map((n) => `L${n} ${Math.round(p.phase_heat_percent?.[n] ?? 0)}%`).join(', ')}`,
        )
        .join('; ')

    return (
        <section aria-label="Fuse protection" className="flex h-full w-full flex-col overflow-hidden text-[11px]">
            <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-line/20 px-3">
                <div className="flex min-w-0 items-center gap-2">
                    <span className="text-xs font-bold uppercase tracking-wider text-text">Fuse protection</span>
                    <span
                        data-testid="fuse-badge"
                        title={reason || undefined}
                        className={`rounded-md px-2 py-0.5 text-xs font-bold uppercase tracking-wide ${BADGE_CLASS[badge.tone]}`}
                    >
                        {badge.label}
                    </span>
                </div>
                <Link to="/executor" className="shrink-0 text-xs font-semibold text-accent hover:underline">
                    Details →
                </Link>
            </div>

            <div
                className={`grid min-h-0 flex-1 gap-x-2 px-2 pt-2 ${compact ? 'grid-cols-2 grid-rows-2' : points.length === 2 ? 'grid-cols-2' : 'grid-cols-1'}`}
            >
                {points.map((point) => (
                    <PointRadar
                        key={point.id}
                        point={point}
                        stale={Boolean(staleById[point.id])}
                        targetPercent={status.target_margin_percent ?? DEFAULT_TARGET_PERCENT}
                        enabled={status.enabled}
                        compact={compact}
                    />
                ))}
            </div>

            <p className="sr-only">
                {reason ? `${reason}. ` : ''}Estimated fuse heat — {heatSummary}
            </p>

            <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1.5 border-t border-line/20 px-3 py-1.5">
                {chips.length === 0 ? (
                    <span className="text-xs text-muted">No controlled loads</span>
                ) : (
                    chips.map((chip) => <RichChipView key={chip.key} chip={chip} compact />)
                )}
            </div>
        </section>
    )
}
