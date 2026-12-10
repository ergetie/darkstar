import { Loader2 } from 'lucide-react'
import Card from './Card'
import EVChargerCard from './EVChargingCard'
import EvHeader from './evCard/EvHeader'
import { useEvChargers } from '../lib/useEvChargers'
import { powerFlowPadX } from '../lib/powerFlowGeometry'
import { useElementWidth } from '../lib/useElementWidth'
import type { ConfigResponse, LoadBalancerStatusResponse } from '../lib/api'

/**
 * Dashboard EV card: one charger section per visible charger, all in one card. It owns its charger list (the
 * Dashboard has another hook instance: the extra GET per event is cheap and keeps this card self-contained; the
 * reconnect refetch lives in the hook). The load-balancer status comes from the Dashboard's one feed.
 */
export default function EvCard({
    config,
    loadBalancing,
    className = '',
}: {
    config: ConfigResponse | null
    loadBalancing: LoadBalancerStatusResponse | null
    className?: string
}) {
    const { chargers, loading, error, refresh } = useEvChargers(true)
    const visibleChargers = chargers.filter((c) => !c.externally_controlled)
    const [measure, width] = useElementWidth<HTMLDivElement>()
    const padX = powerFlowPadX(width)

    let message: { text: string; className: string; loading?: boolean } | null = null
    if (loading && chargers.length === 0) {
        message = { text: 'Loading chargers…', className: 'text-muted', loading: true }
    } else if (error && visibleChargers.length === 0) {
        message = { text: error, className: 'text-bad' }
    } else if (visibleChargers.length === 0) {
        message = { text: 'No EV chargers enabled or configured.', className: 'text-muted' }
    }

    return (
        <Card className={`flex flex-col ${className}`}>
            {message ? (
                <div ref={measure} className="flex flex-col gap-4 pb-4 pt-3" style={{ paddingInline: padX }}>
                    <EvHeader title="EV Charging" />
                    <div
                        className={`flex items-center justify-center gap-2 py-4 font-mono text-xs ${message.className}`}
                    >
                        {message.loading && <Loader2 className="h-4 w-4 animate-spin text-accent" />}
                        <span>{message.text}</span>
                    </div>
                </div>
            ) : (
                <div className="flex min-h-0 flex-1 flex-col divide-y divide-line">
                    {visibleChargers.map((charger) => (
                        <EVChargerCard
                            key={charger.id}
                            title={visibleChargers.length > 1 ? charger.name : undefined}
                            charger={charger}
                            config={config}
                            loadBalancing={loadBalancing}
                            onRefresh={refresh}
                        />
                    ))}
                </div>
            )}
        </Card>
    )
}
