import { describe, expect, it } from 'vitest'
import { formatHistoryTime } from './protectionHistory'

describe('formatHistoryTime', () => {
    it('formats 24 h clock times in the given zone', () => {
        expect(formatHistoryTime(Date.parse('2026-01-01T13:05:00Z'), 'Europe/Stockholm', false)).toBe('14:05')
        expect(formatHistoryTime(Date.parse('2026-01-01T23:30:00Z'), 'UTC', false)).toBe('23:30')
        expect(formatHistoryTime(Date.parse('2026-01-01T23:30:00Z'), 'UTC', true)).toContain('Jan')
    })
})
