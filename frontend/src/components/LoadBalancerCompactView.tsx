import { statusPoints, usePointStale } from './useFuseStatus'
import { FuseChipRow, FusePointTelemetry } from './FuseTelemetry'
import { Link } from 'react-router-dom'
import { DEFAULT_TARGET_PERCENT } from '../lib/fuseRadar'
import { compactChips } from '../lib/loadBalancerPanel'
import { powerFlowPadX } from '../lib/powerFlowGeometry'
import { useElementWidth } from '../lib/useElementWidth'
import type { LoadBalancerStatusResponse } from '../lib/api'

/** Dashboard body of the fuse protection tab (the status chip lives in the tab row, see FuseStatusChip). */
export default function LoadBalancerCompactView({ status }: { status: LoadBalancerStatusResponse | null }) {
    const staleById = usePointStale(status)
    const [ref, width] = useElementWidth<HTMLDivElement>()
    if (!status) {
        return <div className="p-4 font-mono text-xs text-muted animate-pulse">Loading load balancer status…</div>
    }

    const points = statusPoints(status)
    const grid = points.length > 2
    const chips = compactChips(status)
    const reason = status.reason.replace(/(?:^|;\s*)Fuse heat:.*$/, '').trim()
    const heatSummary = points
        .map(
            (p) =>
                `${p.name || p.id}: ${[1, 2, 3].map((n) => `L${n} ${Math.round(p.phase_heat_percent?.[n] ?? 0)}%`).join(', ')}`,
        )
        .join('; ')
    const cols = grid ? 2 : 1
    const rows = Math.ceil(points.length / cols)
    // Same horizontal inset as the Flow tab's modules.
    const padX = powerFlowPadX(width)

    return (
        <section
            ref={ref}
            aria-label="Fuse protection"
            className="flex w-full flex-col pb-2 pt-3 font-mono"
            style={{ paddingLeft: padX, paddingRight: padX }}
        >
            <div className={`grid min-h-0 flex-1 auto-rows-fr ${grid ? 'grid-cols-2' : 'grid-cols-1'}`}>
                {points.map((point, i) => {
                    const lastRow = Math.floor(i / cols) === rows - 1
                    const border = [
                        lastRow ? '' : 'border-b border-line/20',
                        grid && i % 2 === 0 && i < points.length - 1 ? 'border-r border-line/20 pr-3' : '',
                        grid && i % 2 === 1 ? 'pl-3' : '',
                    ].join(' ')
                    return (
                        <div key={point.id} className={`flex min-h-0 items-center ${border}`}>
                            <FusePointTelemetry
                                testId={`lb-compact-point-${point.id}`}
                                point={point}
                                stale={Boolean(staleById[point.id])}
                                targetPercent={status.target_margin_percent ?? DEFAULT_TARGET_PERCENT}
                                enabled={status.enabled}
                                density={points.length > 1 ? 'compact' : 'normal'}
                                className="w-full"
                            />
                        </div>
                    )
                })}
            </div>

            <p className="sr-only">
                {reason ? `${reason}. ` : ''}Estimated fuse heat — {heatSummary}
            </p>

            <div className="mt-2 flex min-h-8 shrink-0 items-center justify-between gap-3 border-t border-line/20 pt-2">
                <FuseChipRow chips={chips} compact />
                <Link
                    to="/executor"
                    className="shrink-0 font-mono text-[11px] font-bold uppercase tracking-wider text-accent hover:underline"
                >
                    Details →
                </Link>
            </div>
        </section>
    )
}
