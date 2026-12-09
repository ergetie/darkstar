/** 24 h clock label in the given zone; includes the date for ranges over a day. */
export function formatHistoryTime(ms: number, timeZone: string, withDate: boolean): string {
    const parts = new Intl.DateTimeFormat('en-GB', {
        timeZone,
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
        ...(withDate ? { day: '2-digit', month: 'short' } : {}),
    }).format(new Date(ms))
    return parts
}
