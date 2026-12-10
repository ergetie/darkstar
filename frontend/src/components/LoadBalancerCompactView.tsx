import { statusPoints, usePointStale } from './useFuseStatus'
import { FuseChipRow, FusePointTelemetry } from './FuseTelemetry'
import CornerFrame from './gridFinancial/CornerFrame'
import { useLedAlignedGrid } from '../lib/useLedAlignedGrid'
import type { ReactNode } from 'react'
import { DEFAULT_TARGET_PERCENT } from '../lib/fuseRadar'
import { compactChips } from '../lib/loadBalancerPanel'
import { powerFlowPadX } from '../lib/powerFlowGeometry'
import { useElementWidth } from '../lib/useElementWidth'
import type { LoadBalancerStatusResponse } from '../lib/api'

/** Corner frame of one point whose blueprint grid follows the point's LED rows (horizontally and vertically). */
function PointFrame({ children }: { children: ReactNode }) {
    const [frameRef, frameStyle] = useLedAlignedGrid<HTMLDivElement>()
    return (
        <CornerFrame className="px-2.5 py-2" grid frameRef={frameRef} style={frameStyle}>
            {children}
        </CornerFrame>
    )
}

/**
 * Dashboard body of the Load Balancer card (header and status chip live in LoadBalancerCard): the points are stacked
 * at the top, one column at the full card width; the footer with the device chips and the Details button that opens
 * the card's details drawer is pinned to the bottom.
 */
export default function LoadBalancerCompactView({
    status,
    onOpenDetails,
}: {
    status: LoadBalancerStatusResponse | null
    /** Opens the details drawer; gets the button so focus can return to it. */
    onOpenDetails: (trigger: HTMLElement) => void
}) {
    const staleById = usePointStale(status)
    const [ref, width] = useElementWidth<HTMLDivElement>()
    if (!status) {
        return <div className="p-4 font-mono text-xs text-muted animate-pulse">Loading load balancer status…</div>
    }

    const points = statusPoints(status)
    const chips = compactChips(status)
    const reason = status.reason.replace(/(?:^|;\s*)Fuse heat:.*$/, '').trim()
    const heatSummary = points
        .map(
            (p) =>
                `${p.name || p.id}: ${[1, 2, 3].map((n) => `L${n} ${Math.round(p.phase_heat_percent?.[n] ?? 0)}%`).join(', ')}`,
        )
        .join('; ')
    // Same horizontal inset as the Power Flow card's modules.
    const padX = powerFlowPadX(width)

    return (
        <section
            ref={ref}
            aria-label="Fuse protection"
            className="flex min-h-0 w-full flex-1 flex-col gap-3 pb-3 pt-3 font-mono"
            style={{ paddingLeft: padX, paddingRight: padX }}
        >
            <div data-testid="lb-compact-points" className="flex flex-col gap-4">
                {points.map((point) => (
                    <PointFrame key={point.id}>
                        <FusePointTelemetry
                            testId={`lb-compact-point-${point.id}`}
                            point={point}
                            stale={Boolean(staleById[point.id])}
                            targetPercent={status.target_margin_percent ?? DEFAULT_TARGET_PERCENT}
                            enabled={status.enabled}
                            density="compact"
                            bare
                        />
                    </PointFrame>
                ))}
            </div>

            <p className="sr-only">
                {reason ? `${reason}. ` : ''}Estimated fuse heat — {heatSummary}
            </p>

            <div className="mt-auto flex min-h-8 shrink-0 items-center justify-between gap-3 border-t border-line pt-2.5">
                <FuseChipRow chips={chips} compact />
                <button
                    type="button"
                    onClick={(e) => onOpenDetails(e.currentTarget)}
                    className="shrink-0 rounded px-1 py-0.5 font-mono text-[11px] font-bold uppercase tracking-wider text-accent-ink hover:underline"
                >
                    Details →
                </button>
            </div>
        </section>
    )
}
