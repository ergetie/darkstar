import type { ReactNode } from 'react'
import { BatteryCharging } from 'lucide-react'

export type ChipTone = 'good' | 'warn' | 'bad' | 'water' | 'accent' | 'muted'

const TONE_CLASS: Record<ChipTone, string> = {
    good: 'text-good',
    warn: 'text-warn',
    bad: 'text-bad',
    water: 'text-water',
    accent: 'text-accent-ink',
    muted: 'text-muted',
}

/** Outlined state chip of the card header (coloured text on a hairline outline, as on the other dashboard cards). */
export function EvChip({
    label,
    tone,
    icon,
    testId,
}: {
    label: string
    tone: ChipTone
    icon?: ReactNode
    testId?: string
}) {
    return (
        <span
            role="status"
            data-testid={testId}
            title={label}
            style={{ borderColor: 'color-mix(in srgb, currentColor 35%, transparent)' }}
            className={`inline-flex min-w-0 items-center gap-1 rounded-[4px] border px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-[0.12em] ${TONE_CLASS[tone]}`}
        >
            {icon}
            <span className="truncate">{label.toUpperCase()}</span>
        </span>
    )
}

/** Header of the EV card: icon tile, tracked uppercase title, state chips on the right. */
export default function EvHeader({ title, children }: { title: string; children?: ReactNode }) {
    return (
        <div className="flex min-h-6 flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <div className="flex min-w-0 items-center gap-2 text-[10px] font-bold uppercase tracking-[0.14em] text-text">
                <div className="grid h-5 w-5 shrink-0 place-items-center rounded-md bg-[rgb(var(--color-pf-ev)/0.12)] text-[rgb(var(--color-pf-ev))]">
                    <BatteryCharging className="h-3 w-3" />
                </div>
                <span className="truncate">{title}</span>
            </div>
            {children && <div className="flex min-w-0 items-center gap-1.5">{children}</div>}
        </div>
    )
}
