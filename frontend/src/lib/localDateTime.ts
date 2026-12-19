/**
 * Local wall-clock datetimes as `YYYY-MM-DDTHH:MM` strings (the format of
 * `<input type="datetime-local">` and of the vacation window in config).
 *
 * All arithmetic works on the calendar components, never on UTC instants, so
 * "+7 days" at 23:30 is exactly seven local days later on every day of the
 * year (DST included) and never shifts through `toISOString()`.
 */

const LOCAL_DATETIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/
const MS_PER_DAY = 86_400_000

const pad = (n: number, width = 2): string => String(n).padStart(width, '0')

interface Parts {
    year: number
    month: number
    day: number
    hour: number
    minute: number
}

function parse(value: string): Parts | null {
    const m = LOCAL_DATETIME.exec(value)
    if (!m) return null
    const [year, month, day, hour, minute] = m.slice(1).map(Number)
    // Reject impossible dates such as 2026-02-31 by round-tripping through UTC components.
    const check = new Date(Date.UTC(year, month - 1, day, hour, minute))
    if (
        check.getUTCFullYear() !== year ||
        check.getUTCMonth() !== month - 1 ||
        check.getUTCDate() !== day ||
        check.getUTCHours() !== hour ||
        check.getUTCMinutes() !== minute
    )
        return null
    return { year, month, day, hour, minute }
}

function fromUtcMs(ms: number): string {
    const d = new Date(ms)
    return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
}

function toUtcMs(parts: Parts): number {
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute)
}

/** Browser-local `YYYY-MM-DDTHH:MM` of a Date. */
export function formatLocalDateTime(date: Date): string {
    return `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** `YYYY-MM-DDTHH:MM` of an instant in an IANA time zone (falls back to the browser zone). */
export function formatInTimeZone(date: Date, timeZone?: string | null): string {
    if (!timeZone) return formatLocalDateTime(date)
    try {
        const parts = new Intl.DateTimeFormat('en-CA', {
            timeZone,
            hourCycle: 'h23',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
        }).formatToParts(date)
        const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
        return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`
    } catch {
        return formatLocalDateTime(date)
    }
}

/** Add whole local calendar days, keeping the wall-clock time. Invalid input is returned unchanged. */
export function addLocalDays(value: string, days: number): string {
    const parts = parse(value)
    if (!parts) return value
    return fromUtcMs(toUtcMs(parts) + days * MS_PER_DAY)
}

/** Calendar days from `start` to `end` (fractional); null when either is invalid. */
export function localDaysBetween(start: string, end: string): number | null {
    const a = parse(start)
    const b = parse(end)
    if (!a || !b) return null
    return (toUtcMs(b) - toUtcMs(a)) / MS_PER_DAY
}

/** True when both values are valid and `end` is strictly after `start`. */
export function isEndAfterStart(start: string, end: string): boolean {
    const days = localDaysBetween(start, end)
    return days !== null && days > 0
}

/** `2026-12-24T18:00` -> `2026-12-24 18:00` for display. */
export function displayLocalDateTime(value: string): string {
    return value.replace('T', ' ')
}
