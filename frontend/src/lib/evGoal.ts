import type { EVChargerState } from './api'

/** Charge-goal helpers of the dashboard EV card (pure, tested directly). */

/** Format a Date as a local (not UTC) YYYY-MM-DD string — never use
 * toISOString().slice(0, 10) for calendar logic, it shifts across midnight
 * in timezones behind/ahead of UTC. */
export function toLocalISODate(d: Date): string {
    const year = d.getFullYear()
    const month = String(d.getMonth() + 1).padStart(2, '0')
    const day = String(d.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
}

/** Parse a YYYY-MM-DD string as a local date — never use `new Date("YYYY-MM-DD")`
 * for calendar logic, it parses as UTC midnight and can shift a day in local time. */
export function parseLocalISODate(dateStr: string): Date {
    const [year, month, day] = dateStr.split('-').map(Number)
    return new Date(year, (month || 1) - 1, day || 1)
}

export function tomorrowLocalISODate(): string {
    const tomorrow = new Date()
    tomorrow.setDate(tomorrow.getDate() + 1)
    return toLocalISODate(tomorrow)
}

export type EvRepeat = 'daily' | 'weekdays' | 'weekends' | 'every_n_days' | 'none'

export const REPEAT_OPTIONS: { value: EvRepeat; label: string }[] = [
    { value: 'none', label: 'Once' },
    { value: 'daily', label: 'Daily' },
    { value: 'weekdays', label: 'Weekdays' },
    { value: 'weekends', label: 'Weekends' },
    { value: 'every_n_days', label: 'Every N days' },
]

export const DEFAULT_READY_BY = '07:00'
export const DEFAULT_TARGET_SOC = 80
export const MIN_TARGET_SOC = 10
export const MAX_TARGET_SOC = 100
export const TARGET_STEP = 5
export const MIN_N_DAYS = 2
export const MAX_N_DAYS = 7

/** Whole goal as the schedule endpoint takes it: a target always needs ready_by and repeat. */
export type EvGoal = {
    target: number
    readyBy: string
    repeat: EvRepeat
    readyByDate: string
    nDays: number
    keepOn: boolean
}

/** "HH:MM" of today at the given local time, or null when malformed. */
function atTime(now: Date, hhmm: string): Date | null {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm)
    if (!m) return null
    const d = new Date(now)
    d.setHours(Number(m[1]), Number(m[2]), 0, 0)
    return d
}

/** Deadline date for a one-off goal: today when the time is still ahead, else tomorrow (local time). */
export function defaultReadyByDate(now: Date = new Date(), readyBy: string = DEFAULT_READY_BY): string {
    const at = atTime(now, readyBy)
    if (at && at.getTime() > now.getTime()) return toLocalISODate(now)
    const tomorrow = new Date(now)
    tomorrow.setDate(tomorrow.getDate() + 1)
    return toLocalISODate(tomorrow)
}

/** True when a one-off goal's date + time still lie ahead (the backend rejects anything else with a 422). */
export function isFutureDeadline(date: string, readyBy: string, now: Date = new Date()): boolean {
    const at = atTime(parseLocalISODate(date), readyBy)
    return at !== null && /^\d{4}-\d{2}-\d{2}$/.test(date) && at.getTime() > now.getTime()
}

/** Default goal for a charger without one: ready by 07:00, once. */
export function defaultGoal(target: number, now: Date = new Date()): EvGoal {
    return {
        target,
        readyBy: DEFAULT_READY_BY,
        repeat: 'none',
        readyByDate: defaultReadyByDate(now, DEFAULT_READY_BY),
        nDays: MIN_N_DAYS,
        keepOn: false,
    }
}

/** The charger's goal with defaults for every field the server reports as null. */
export function goalFromCharger(charger: EVChargerState, now: Date = new Date()): EvGoal {
    const base = defaultGoal(charger.target_soc_percent ?? DEFAULT_TARGET_SOC, now)
    if (charger.target_soc_percent == null) return base
    return {
        target: charger.target_soc_percent,
        readyBy: charger.ready_by ?? DEFAULT_READY_BY,
        repeat: (charger.repeat as EvRepeat | null) ?? 'daily',
        readyByDate: charger.ready_by_date ?? base.readyByDate,
        nDays: charger.n_days ?? MIN_N_DAYS,
        keepOn: charger.keep_on_after_target ?? false,
    }
}

/**
 * A one-off goal whose deadline has passed (the saved date is stale) gets the next 07:00-style deadline instead,
 * so a new target is never rejected for an old date. Other goals are returned unchanged.
 */
export function withFutureDeadline(goal: EvGoal, now: Date = new Date()): EvGoal {
    if (goal.repeat !== 'none' || isFutureDeadline(goal.readyByDate, goal.readyBy, now)) return goal
    return { ...goal, readyByDate: defaultReadyByDate(now, goal.readyBy) }
}

export function scheduleBody(goal: EvGoal) {
    return {
        target_soc_percent: goal.target,
        ready_by: goal.readyBy,
        repeat: goal.repeat,
        ready_by_date: goal.repeat === 'none' ? goal.readyByDate : null,
        n_days: goal.repeat === 'every_n_days' ? goal.nDays : null,
        keep_on_after_target: goal.keepOn,
    }
}

export function repeatLabel(goal: Pick<EvGoal, 'repeat' | 'nDays'>): string {
    if (goal.repeat === 'every_n_days') return `Every ${goal.nDays} days`
    return REPEAT_OPTIONS.find((o) => o.value === goal.repeat)?.label ?? goal.repeat
}

export function clampTarget(value: number): number {
    const stepped = Math.round(value / TARGET_STEP) * TARGET_STEP
    return Math.max(MIN_TARGET_SOC, Math.min(MAX_TARGET_SOC, stepped))
}

/** Steps of the goal scale (100 / TARGET_STEP). */
const GOAL_STEPS = 100 / TARGET_STEP

/** Cells of a bar `total` cells long for a percentage (0..100): round(percent / 100 x total), clamped. */
export function percentToCells(percent: number, total: number): number {
    return Math.max(0, Math.min(total, Math.round((percent / 100) * total)))
}

/**
 * Goal value (a multiple of TARGET_STEP) for a pointer at `fraction` (0..1) of the bar: ceil(fraction x 20) x 5, the
 * same on any bar length (the goal resolution never changes, only the display gets finer). The outlined target cell
 * is round(value / 100 x cells) - 1 (see percentToCells), i.e. the last cell of that step's span.
 */
export function fractionToTarget(fraction: number): number {
    return clampTarget(Math.ceil(Math.max(0, Math.min(1, fraction)) * GOAL_STEPS) * TARGET_STEP)
}
