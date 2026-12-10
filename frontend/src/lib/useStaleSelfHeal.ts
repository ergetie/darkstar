import { useEffect, useRef, useState } from 'react'
import type { LoadBalancerStatusResponse } from './api'
import { getConnectionState, subscribeConnection } from './socket'
import { staleAfterSeconds, statusAgeSeconds } from './statusAge'

/** Minimum gap between REST refetches while the feed stays stale. */
export const SELF_HEAL_INTERVAL_MS = 15_000

/** True once the socket has been disconnected long enough to count as offline (see socket.ts). */
export function useSocketOffline(): boolean {
    const [offline, setOffline] = useState(() => getConnectionState() === 'offline')
    useEffect(() => {
        const unsubscribe = subscribeConnection((state) => setOffline(state === 'offline'))
        return () => {
            unsubscribe()
        }
    }, [])
    return offline
}

/**
 * Staleness of the load-balancer feed, with a REST self-heal.
 *
 * The feed is stale when the status is older than max(3 ticks, 15 s) on the
 * backend clock, or when the socket is offline (never masked by a REST read).
 * While stale and connected, `refetch` runs once straight away and then at most
 * every SELF_HEAL_INTERVAL_MS until a fresh status arrives; the caller applies
 * the result through its normal receive path.
 */
export function useStaleSelfHeal(status: LoadBalancerStatusResponse | null, refetch: () => void): boolean {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
    }, [])
    const offline = useSocketOffline()
    const refetchRef = useRef(refetch)
    useEffect(() => {
        refetchRef.current = refetch
    }, [refetch])

    const ageStale =
        !!status && status.enabled && statusAgeSeconds(status, now) > staleAfterSeconds(status.tick_interval_s)
    const heal = ageStale && !offline
    useEffect(() => {
        if (!heal) return
        refetchRef.current()
        const timer = setInterval(() => refetchRef.current(), SELF_HEAL_INTERVAL_MS)
        return () => clearInterval(timer)
    }, [heal])

    return ageStale || (offline && !!status?.enabled)
}
