import { describe, expect, it } from 'vitest'
import type { LoadBalancerStatusResponse } from './api'
import { inheritReceived, markReceived, sampleAgeSeconds, staleAfterSeconds, statusAgeSeconds } from './statusAge'

const SERVER_NOW = Date.parse('2026-12-09T12:00:00Z')

const status = (over: Partial<LoadBalancerStatusResponse> = {}): LoadBalancerStatusResponse => ({
    enabled: true,
    state: 'idle',
    reason: '',
    main_fuse_a: 20,
    phase_current_a: {},
    phase_headroom_a: {},
    ev: [],
    shed: [],
    server_now: new Date(SERVER_NOW).toISOString(),
    heat_sampled_at: new Date(SERVER_NOW - 4_000).toISOString(),
    ...over,
})

describe('statusAge', () => {
    it('ages a sample as its age when sent plus the time since arrival', () => {
        const s = markReceived(status(), 1_000_000)
        expect(sampleAgeSeconds(s, s.heat_sampled_at, 1_000_000)).toBe(4)
        expect(sampleAgeSeconds(s, s.heat_sampled_at, 1_010_000)).toBe(14)
    })

    it('does not depend on how far the browser clock is from the server clock', () => {
        // Same status, same 10 s since arrival: a browser clock hours off (or a day behind) changes nothing.
        for (const skewMs of [0, 3 * 3_600_000, -26 * 3_600_000, 90_000]) {
            const arrival = SERVER_NOW + skewMs
            const s = markReceived(status(), arrival)
            expect(statusAgeSeconds(s, arrival + 10_000)).toBe(14)
        }
    })

    it('shows an old replayed status (snapshot of a stalled executor) as old, not fresh', () => {
        // Snapshot sent now, but the sample is 5 minutes old.
        const s = markReceived(status({ heat_sampled_at: new Date(SERVER_NOW - 300_000).toISOString() }), 5_000)
        expect(statusAgeSeconds(s, 5_000)).toBe(300)
        expect(statusAgeSeconds(s, 5_000)).toBeGreaterThan(staleAfterSeconds(15))
    })

    it('treats a status without server_now as sampled on arrival', () => {
        const s = markReceived(status({ server_now: undefined }), 2_000)
        expect(sampleAgeSeconds(s, s.heat_sampled_at, 7_000)).toBe(5)
    })

    it('has no age for a missing sample time; the feed age falls back to the arrival', () => {
        const s = markReceived(status({ heat_sampled_at: null, server_now: undefined }), 2_000)
        expect(sampleAgeSeconds(s, null, 9_000)).toBeNull()
        expect(statusAgeSeconds(s, 9_000)).toBe(7)
    })

    it('uses the first point sample when the top level has none', () => {
        const s = markReceived(
            status({
                heat_sampled_at: null,
                points: [
                    {
                        id: 'a',
                        name: 'A',
                        position: 'grid',
                        rating_a: 20,
                        phase_current_a: {},
                        phase_headroom_a: {},
                        heat_sampled_at: new Date(SERVER_NOW - 8_000).toISOString(),
                    },
                ],
            }),
            0,
        )
        expect(statusAgeSeconds(s, 2_000)).toBe(10)
    })

    it('a derived copy ages like its source', () => {
        const source = markReceived(status(), 1_000)
        const copy = inheritReceived(source, { ...source, reason: 'live' })
        expect(statusAgeSeconds(copy, 6_000)).toBe(statusAgeSeconds(source, 6_000))
    })

    it('keeps the stale window: max(3 ticks, 15 s)', () => {
        expect(staleAfterSeconds(15)).toBe(45)
        expect(staleAfterSeconds(5)).toBe(15)
        expect(staleAfterSeconds(1)).toBe(15)
        expect(staleAfterSeconds(undefined)).toBe(900)
    })
})
