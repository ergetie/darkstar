import { describe, expect, it } from 'vitest'
import {
    clampTarget,
    defaultGoal,
    defaultReadyByDate,
    goalFromCharger,
    isFutureDeadline,
    repeatLabel,
    scheduleBody,
    withFutureDeadline,
} from './evGoal'
import type { EVChargerState } from './api'

describe('defaultReadyByDate', () => {
    it('is today while 07:00 is still ahead', () => {
        expect(defaultReadyByDate(new Date(2026, 11, 11, 6, 59))).toBe('2026-12-11')
    })
    it('is tomorrow at or after 07:00', () => {
        expect(defaultReadyByDate(new Date(2026, 11, 11, 7, 0))).toBe('2026-12-12')
        expect(defaultReadyByDate(new Date(2026, 11, 11, 23, 30))).toBe('2026-12-12')
    })
    it('rolls over a month boundary in local time', () => {
        expect(defaultReadyByDate(new Date(2026, 11, 31, 20, 0))).toBe('2027-01-01')
    })
})

describe('isFutureDeadline', () => {
    const now = new Date(2026, 11, 11, 12, 0)
    it('accepts a later time today and later days, rejects the past', () => {
        expect(isFutureDeadline('2026-12-11', '12:30', now)).toBe(true)
        expect(isFutureDeadline('2026-12-11', '11:59', now)).toBe(false)
        expect(isFutureDeadline('2026-12-12', '07:00', now)).toBe(true)
        expect(isFutureDeadline('', '07:00', now)).toBe(false)
    })
})

describe('withFutureDeadline', () => {
    const now = new Date(2026, 11, 11, 20, 0)
    it('refreshes a stale one-off date and leaves other goals alone', () => {
        const stale = { ...defaultGoal(80, now), readyByDate: '2026-09-26' }
        expect(withFutureDeadline(stale, now).readyByDate).toBe('2026-12-12')
        const future = { ...stale, readyByDate: '2026-12-20' }
        expect(withFutureDeadline(future, now)).toBe(future)
        const daily = { ...stale, repeat: 'daily' as const }
        expect(withFutureDeadline(daily, now)).toBe(daily)
    })
})

describe('goal building', () => {
    it('defaults a new goal to 07:00 once and sends only the fields its repeat needs', () => {
        const goal = defaultGoal(60, new Date(2026, 11, 11, 20, 0))
        expect(scheduleBody(goal)).toEqual({
            target_soc_percent: 60,
            ready_by: '07:00',
            repeat: 'none',
            ready_by_date: '2026-12-12',
            n_days: null,
            keep_on_after_target: false,
        })
        expect(scheduleBody({ ...goal, repeat: 'every_n_days', nDays: 3 })).toMatchObject({
            ready_by_date: null,
            n_days: 3,
        })
    })

    it('fills defaults for null server fields', () => {
        const goal = goalFromCharger({
            target_soc_percent: 70,
            ready_by: null,
            repeat: null,
            ready_by_date: null,
            n_days: null,
            keep_on_after_target: false,
        } as unknown as EVChargerState)
        expect(goal).toMatchObject({ target: 70, readyBy: '07:00', repeat: 'daily', nDays: 2 })
    })

    it('labels repeats', () => {
        expect(repeatLabel({ repeat: 'none', nDays: 2 })).toBe('Once')
        expect(repeatLabel({ repeat: 'every_n_days', nDays: 4 })).toBe('Every 4 days')
    })

    it('clamps targets to 5 % steps between 10 and 100', () => {
        expect(clampTarget(3)).toBe(10)
        expect(clampTarget(47)).toBe(45)
        expect(clampTarget(130)).toBe(100)
    })
})
