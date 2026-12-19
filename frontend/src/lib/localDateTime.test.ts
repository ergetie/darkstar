import { describe, expect, it } from 'vitest'
import {
    addLocalDays,
    displayLocalDateTime,
    formatInTimeZone,
    formatLocalDateTime,
    isEndAfterStart,
    localDaysBetween,
} from './localDateTime'

describe('localDateTime', () => {
    it('formats a Date in browser-local components without UTC shifting', () => {
        expect(formatLocalDateTime(new Date(2026, 11, 24, 23, 30))).toBe('2026-12-24T23:30')
        expect(formatLocalDateTime(new Date(2026, 0, 1, 0, 5))).toBe('2026-01-01T00:05')
    })

    it('adds seven local days at 23:30 without a UTC day shift', () => {
        expect(addLocalDays('2026-12-24T23:30', 7)).toBe('2026-12-31T23:30')
        expect(addLocalDays('2026-12-28T23:30', 7)).toBe('2027-01-04T23:30')
    })

    it('keeps the wall-clock time across DST changes', () => {
        // Europe/Stockholm springs forward on 2027-03-28 and falls back on 2026-10-25.
        expect(addLocalDays('2027-03-25T23:30', 7)).toBe('2027-04-01T23:30')
        expect(addLocalDays('2026-10-22T23:30', 7)).toBe('2026-10-29T23:30')
        expect(addLocalDays('2027-02-26T08:00', 3)).toBe('2027-03-01T08:00')
    })

    it('returns invalid input unchanged', () => {
        expect(addLocalDays('', 3)).toBe('')
        expect(addLocalDays('2026-02-31T10:00', 3)).toBe('2026-02-31T10:00')
    })

    it('measures days between and validates ordering', () => {
        expect(localDaysBetween('2026-12-20T08:00', '2026-12-30T08:00')).toBe(10)
        expect(localDaysBetween('2026-12-20T08:00', '')).toBeNull()
        expect(isEndAfterStart('2026-12-20T08:00', '2026-12-20T08:01')).toBe(true)
        expect(isEndAfterStart('2026-12-20T08:00', '2026-12-20T08:00')).toBe(false)
        expect(isEndAfterStart('2026-12-20T08:00', '')).toBe(false)
    })

    it('formats an instant in the given zone', () => {
        // 22:30Z on 24 Dec is 23:30 in Stockholm (UTC+1).
        const instant = new Date(Date.UTC(2026, 11, 24, 22, 30))
        expect(formatInTimeZone(instant, 'Europe/Stockholm')).toBe('2026-12-24T23:30')
        expect(formatInTimeZone(instant, 'UTC')).toBe('2026-12-24T22:30')
        expect(formatInTimeZone(instant, 'Not/AZone')).toBe(formatLocalDateTime(instant))
    })

    it('displays with a space', () => {
        expect(displayLocalDateTime('2026-12-24T18:00')).toBe('2026-12-24 18:00')
    })
})
