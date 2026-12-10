import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { getDefaultDatesForPeriod, isValidDateRange, type PeriodSel } from '../../lib/gridFinancial'

export type PresetPeriod = Exclude<PeriodSel, 'custom'>

const OPTIONS: { key: PresetPeriod; label: string; hint: string }[] = [
    { key: 'today', label: 'Today', hint: '24h' },
    { key: 'yesterday', label: 'Yesterday', hint: '-1d' },
    { key: 'week', label: 'Last 7 Days', hint: '7d' },
    { key: 'month', label: 'Last 30 Days', hint: '30d' },
]

interface Props {
    period: PeriodSel
    /** Text of the button for the applied period. */
    label: string
    /** Applied custom range, used to prefill the picker while Custom is active. */
    customStart: string
    customEnd: string
    /** Last preset period, whose dates prefill the picker when Custom was not active. */
    basePeriod: PeriodSel
    onSelect: (period: PresetPeriod) => void
    onApplyCustom: (start: string, end: string) => void
}

const INPUT_CLASS =
    'w-full rounded border border-line bg-surface2 px-2 py-1 text-[10px] text-text focus:border-accent focus:outline-none dark:[color-scheme:dark]'

/**
 * Timeframe dropdown of the Grid & Financial card. Anchors to the nearest positioned ancestor (the card
 * header) so a narrow card never clips it. Custom Range opens an inline picker; nothing is applied
 * until Apply.
 */
export default function TimeframeMenu({
    period,
    label,
    customStart,
    customEnd,
    basePeriod,
    onSelect,
    onApplyCustom,
}: Props) {
    const [open, setOpen] = useState(false)
    const [customOpen, setCustomOpen] = useState(false)
    const [start, setStart] = useState('')
    const [end, setEnd] = useState('')
    const [error, setError] = useState<string | null>(null)
    const rootRef = useRef<HTMLDivElement>(null)
    const buttonRef = useRef<HTMLButtonElement>(null)
    const menuId = useId()

    const close = useCallback(() => {
        setOpen(false)
        setCustomOpen(false)
        setError(null)
    }, [])

    useEffect(() => {
        if (!open) return
        const onPointer = (e: PointerEvent) => {
            if (!rootRef.current?.contains(e.target as Node)) close()
        }
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return
            close()
            buttonRef.current?.focus()
        }
        document.addEventListener('pointerdown', onPointer)
        document.addEventListener('keydown', onKey)
        return () => {
            document.removeEventListener('pointerdown', onPointer)
            document.removeEventListener('keydown', onKey)
        }
    }, [open, close])

    const toggleCustom = () => {
        if (!customOpen) {
            const defaults =
                period === 'custom' ? { start: customStart, end: customEnd } : getDefaultDatesForPeriod(basePeriod)
            setStart(defaults.start)
            setEnd(defaults.end)
            setError(null)
        }
        setCustomOpen((value) => !value)
    }

    const apply = () => {
        if (!isValidDateRange(start, end)) {
            setError('End date must be on or after start date')
            return
        }
        setError(null)
        onApplyCustom(start, end)
        close()
    }

    const optionClass = (active: boolean) =>
        `flex w-full items-center justify-between px-3 py-1.5 text-left text-[11px] hover:bg-surface2 focus-visible:bg-surface2 focus-visible:outline-none ${
            active ? 'font-semibold text-accent-ink' : 'text-text'
        }`

    return (
        <div ref={rootRef}>
            <button
                ref={buttonRef}
                type="button"
                aria-haspopup="true"
                aria-expanded={open}
                aria-controls={menuId}
                aria-label={`Timeframe: ${label}`}
                onClick={() => (open ? close() : setOpen(true))}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-surface2 px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-accent-ink transition-colors hover:border-muted"
            >
                <span>{label}</span>
                <ChevronDown className="h-2.5 w-2.5 text-muted" aria-hidden />
            </button>
            {open && (
                <div
                    id={menuId}
                    className="absolute left-0 top-full z-30 mt-1.5 w-52 max-w-full rounded-lg border border-line bg-surface-elevated py-1 shadow-float"
                >
                    {OPTIONS.map((option) => (
                        <button
                            key={option.key}
                            type="button"
                            aria-current={period === option.key ? 'true' : undefined}
                            className={optionClass(period === option.key)}
                            onClick={() => {
                                close()
                                buttonRef.current?.focus()
                                onSelect(option.key)
                            }}
                        >
                            <span>{option.label}</span>
                            <span aria-hidden className="text-[9px] opacity-60">
                                {option.hint}
                            </span>
                        </button>
                    ))}
                    <div className="mt-1 border-t border-line pt-1">
                        <button
                            type="button"
                            aria-expanded={customOpen}
                            aria-current={period === 'custom' ? 'true' : undefined}
                            className={optionClass(period === 'custom')}
                            onClick={toggleCustom}
                        >
                            <span>Custom Range</span>
                            <span aria-hidden className="text-[9px] opacity-60">
                                {customOpen ? '▴' : '▾'}
                            </span>
                        </button>
                        {customOpen && (
                            <div className="space-y-2 border-t border-line bg-surface2/50 px-2.5 pb-2 pt-1.5">
                                <label className="flex flex-col gap-0.5">
                                    <span className="text-[9px] uppercase tracking-wider text-muted">Start Date</span>
                                    <input
                                        type="date"
                                        value={start}
                                        onChange={(e) => {
                                            setStart(e.target.value)
                                            setError(null)
                                        }}
                                        className={INPUT_CLASS}
                                    />
                                </label>
                                <label className="flex flex-col gap-0.5">
                                    <span className="text-[9px] uppercase tracking-wider text-muted">End Date</span>
                                    <input
                                        type="date"
                                        value={end}
                                        onChange={(e) => {
                                            setEnd(e.target.value)
                                            setError(null)
                                        }}
                                        className={INPUT_CLASS}
                                    />
                                </label>
                                {error && (
                                    <div role="alert" className="text-[9px] text-bad">
                                        {error}
                                    </div>
                                )}
                                <button
                                    type="button"
                                    onClick={apply}
                                    className="w-full rounded-md bg-accent py-1.5 text-[10px] font-bold uppercase tracking-wider text-on-accent transition-colors hover:bg-accent2"
                                >
                                    Apply Range
                                </button>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    )
}
