import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'

// socket.ts drives a real socket.io Manager on import; replace it with a
// minimal fake emitter so tests can fire connect/disconnect without a network.
vi.mock('socket.io-client', () => {
    class FakeEmitter {
        private listeners: Record<string, Array<(...args: unknown[]) => void>> = {}
        on(event: string, cb: (...args: unknown[]) => void) {
            ;(this.listeners[event] ??= []).push(cb)
            return this
        }
        off() {
            return this
        }
        onAny() {
            return this
        }
        connect() {
            return this
        }
        emit(event: string, ...args: unknown[]) {
            ;(this.listeners[event] || []).forEach((cb) => cb(...args))
        }
    }
    class FakeManager extends FakeEmitter {
        engine = { on: () => {} }
        socket() {
            return new FakeEmitter()
        }
        open(cb?: (err?: Error) => void) {
            cb?.()
        }
    }
    return { Manager: FakeManager }
})

import { getSocket } from './socket'
import { useSocket, useSocketStatus } from './hooks'

describe('useSocketStatus', () => {
    beforeEach(() => {
        vi.useFakeTimers()
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it('reflects connect/disconnect events from the socket', () => {
        const socket = getSocket()
        const { result } = renderHook(() => useSocketStatus())

        act(() => {
            socket.emit('connect')
        })
        expect(result.current).toBe('connected')

        act(() => {
            socket.emit('disconnect', 'transport close')
        })
        expect(result.current).toBe('connecting')
    })

    it('escalates to offline after 10 seconds in connecting', () => {
        const socket = getSocket()
        const { result } = renderHook(() => useSocketStatus())

        act(() => {
            socket.emit('connect')
        })
        expect(result.current).toBe('connected')

        act(() => {
            socket.emit('disconnect', 'transport close')
        })
        expect(result.current).toBe('connecting')

        act(() => {
            vi.advanceTimersByTime(10_001)
        })
        expect(result.current).toBe('offline')
    })

    it('does not escalate when reconnect happens within 10 seconds', () => {
        const socket = getSocket()
        const { result } = renderHook(() => useSocketStatus())

        act(() => {
            socket.emit('connect')
        })
        act(() => {
            socket.emit('disconnect', 'transport close')
        })
        expect(result.current).toBe('connecting')

        act(() => {
            vi.advanceTimersByTime(5_000)
            socket.emit('connect')
        })
        expect(result.current).toBe('connected')

        act(() => {
            vi.advanceTimersByTime(10_000)
        })
        expect(result.current).toBe('connected')
    })

    it('clears the escalation timer on connect so no stale offline transition fires', () => {
        const socket = getSocket()
        const { result } = renderHook(() => useSocketStatus())

        act(() => {
            socket.emit('connect')
        })
        act(() => {
            socket.emit('disconnect', 'transport close')
        })

        act(() => {
            vi.advanceTimersByTime(5_000)
            socket.emit('connect')
        })
        expect(result.current).toBe('connected')

        act(() => {
            vi.advanceTimersByTime(10_000)
        })
        expect(result.current).toBe('connected')
    })
})

describe('useSocket snapshot on subscribe', () => {
    const snapshotRequests = () => {
        const requests: unknown[] = []
        getSocket().on('request_snapshot', (payload: unknown) => requests.push(payload))
        return requests
    }

    beforeEach(() => {
        vi.useFakeTimers()
        ;(getSocket() as unknown as { connected: boolean }).connected = true
    })

    afterEach(() => {
        vi.useRealTimers()
    })

    it('asks for the current state when a live_metrics listener starts late', () => {
        const requests = snapshotRequests()
        renderHook(() => useSocket('live_metrics', () => undefined))
        expect(requests).toHaveLength(0) // coalesced, not sent synchronously

        act(() => {
            vi.advanceTimersByTime(60)
        })
        expect(requests).toEqual([{ events: ['live_metrics'] }])
    })

    it('merges listeners that mount together into one request', () => {
        const requests = snapshotRequests()
        renderHook(() => {
            useSocket('live_metrics', () => undefined)
            useSocket('live_metrics', () => undefined)
            useSocket('executor_status', () => undefined)
            useSocket('executor_status', () => undefined)
        })
        act(() => {
            vi.advanceTimersByTime(60)
        })

        expect(requests).toHaveLength(1)
        expect((requests[0] as { events: string[] }).events.sort()).toEqual(['executor_status', 'live_metrics'])
    })

    it('does not ask for events the server cannot replay', () => {
        const requests = snapshotRequests()
        renderHook(() => useSocket('schedule_updated', () => undefined))
        act(() => {
            vi.advanceTimersByTime(60)
        })
        expect(requests).toHaveLength(0)
    })

    it('leaves a not-yet-connected socket to the server connect snapshot', () => {
        ;(getSocket() as unknown as { connected: boolean }).connected = false
        const requests = snapshotRequests()
        renderHook(() => useSocket('live_metrics', () => undefined))
        act(() => {
            vi.advanceTimersByTime(60)
        })
        expect(requests).toHaveLength(0)
    })
})
