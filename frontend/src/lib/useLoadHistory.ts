import { useEffect, useState } from 'react'
import { Api, type ProtectionHistoryResponse } from './api'

const REFRESH_MS = 60_000

/**
 * Protection point history of the last `hours` (the Executor page's endpoint), refetched every minute while
 * `enabled`. `fetchedAt` (ms) is the right edge of a time axis. Failures keep the previous data.
 */
export function useLoadHistory(
    enabled: boolean,
    hours: number,
): { history: ProtectionHistoryResponse | null; fetchedAt: number } {
    const [state, setState] = useState<{ history: ProtectionHistoryResponse | null; fetchedAt: number }>({
        history: null,
        fetchedAt: 0,
    })
    useEffect(() => {
        if (!enabled) return
        let alive = true
        const load = () =>
            Api.executor
                .loadBalancerHistory(hours)
                .then((history) => {
                    if (alive) setState({ history, fetchedAt: Date.now() })
                })
                .catch(() => undefined)
        void load()
        const timer = setInterval(() => void load(), REFRESH_MS)
        return () => {
            alive = false
            clearInterval(timer)
        }
    }, [enabled, hours])
    return state
}
