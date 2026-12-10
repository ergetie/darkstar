import { useEffect, useState } from 'react'
import { Api, type LoadBalancerStatusResponse } from './api'
import { useLiveFusePhases } from './fuseLivePhases'
import { useSocket } from './hooks'
import { markReceived } from './statusAge'
import { useStaleSelfHeal } from './useStaleSelfHeal'

/** The balancer counts as present only when it is enabled and not reporting 'disabled'. */
export function isLoadBalancerAvailable(status: LoadBalancerStatusResponse | null): boolean {
    return !!status?.enabled && status.state !== 'disabled'
}

/**
 * The Dashboard's one load-balancer feed: an initial REST read, `live_metrics` pushes, and a REST
 * self-heal while the feed is stale. `status` is the plain status (EV chargers); `liveStatus` has the
 * live phase currents laid over it (fuse view). `available` tells the layout whether the card exists.
 */
export function useLoadBalancerStatus(): {
    status: LoadBalancerStatusResponse | null
    liveStatus: LoadBalancerStatusResponse | null
    available: boolean
} {
    const [status, setStatus] = useState<LoadBalancerStatusResponse | null>(null)

    // Registered before this hook's own live_metrics listener (the last one registered).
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
        // Deltas without the key (power flow values, ...) leave the status alone.
        if (payload.load_balancing) setStatus(markReceived(payload.load_balancing))
    })

    return { status, liveStatus, available: isLoadBalancerAvailable(status) }
}
