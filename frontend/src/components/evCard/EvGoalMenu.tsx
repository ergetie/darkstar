import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ChevronDown, Info, Sun, Trash2 } from 'lucide-react'
import {
    MAX_N_DAYS,
    MAX_TARGET_SOC,
    MIN_N_DAYS,
    MIN_TARGET_SOC,
    REPEAT_OPTIONS,
    TARGET_STEP,
    clampTarget,
    isFutureDeadline,
    repeatLabel,
    withFutureDeadline,
    type EvGoal,
} from '../../lib/evGoal'

export const EXCESS_PV_SETTINGS_PATH = '/settings?tab=advanced&field=executor.excess_pv.priority'

const INPUT_CLASS =
    'rounded border border-line bg-surface2 px-2 py-1 text-[10px] text-text focus:border-accent focus:outline-none dark:[color-scheme:dark]'

const STEP_BUTTON =
    'grid h-5 w-5 place-items-center rounded border border-line text-[11px] font-bold text-text hover:border-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-40'

/** `true`: this charger is in the excess-PV priority list; `false`: it is not; `null`: config not loaded yet. */
export type SurplusState = boolean | null

/**
 * Goal pill of the EV card ("BY 07:00 · ONCE" / "SET GOAL") with its dropdown: target, ready-by, repeat,
 * keep-on, the surplus-PV status and the clear action. Edits stay in a draft until Save goal. Escape or a click
 * outside closes it and focus returns to the pill.
 */
export default function EvGoalMenu({
    goal,
    hasGoal,
    chargerType,
    surplus,
    target,
    saving,
    onSave,
    onClear,
}: {
    /** The saved goal (defaults filled in when there is none). */
    goal: EvGoal
    hasGoal: boolean
    chargerType: 'current' | 'binary'
    surplus: SurplusState
    /** Target currently shown on the bar (a pending drag or a saved value), seeds the draft. */
    target: number | null
    saving: boolean
    onSave: (goal: EvGoal) => void
    onClear: () => void
}) {
    const [open, setOpen] = useState(false)
    const [draft, setDraft] = useState<EvGoal>(goal)
    const [error, setError] = useState<string | null>(null)
    const rootRef = useRef<HTMLDivElement>(null)
    const buttonRef = useRef<HTMLButtonElement>(null)
    const firstFieldRef = useRef<HTMLInputElement>(null)
    const menuId = useId()

    const close = useCallback(() => {
        setOpen(false)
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
        firstFieldRef.current?.focus()
        return () => {
            document.removeEventListener('pointerdown', onPointer)
            document.removeEventListener('keydown', onKey)
        }
    }, [open, close])

    const toggle = () => {
        if (open) return close()
        setDraft(withFutureDeadline({ ...goal, target: target ?? goal.target }))
        setError(null)
        setOpen(true)
    }

    const save = () => {
        if (draft.repeat === 'none' && !isFutureDeadline(draft.readyByDate, draft.readyBy)) {
            setError('A one-off goal needs a deadline in the future')
            return
        }
        if (!/^\d{2}:\d{2}$/.test(draft.readyBy)) {
            setError('Pick a ready-by time')
            return
        }
        close()
        buttonRef.current?.focus()
        onSave(draft)
    }

    const pillText = hasGoal ? `By ${goal.readyBy} · ${repeatLabel(goal)}` : 'Set goal'
    const pillTitle = hasGoal
        ? `Charge goal: ready by ${goal.readyBy}, ${repeatLabel(goal).toLowerCase()}${goal.repeat === 'none' ? ` on ${goal.readyByDate}` : ''}`
        : 'Set a charge goal'
    const set = (patch: Partial<EvGoal>) => {
        setDraft((d) => ({ ...d, ...patch }))
        setError(null)
    }

    return (
        <div ref={rootRef} className="relative min-w-0">
            <button
                ref={buttonRef}
                type="button"
                aria-haspopup="dialog"
                aria-expanded={open}
                aria-controls={open ? menuId : undefined}
                aria-label={pillTitle}
                title={pillTitle}
                data-testid="ev-goal-pill"
                onClick={toggle}
                className="inline-flex max-w-full items-center gap-1 rounded-md border border-[rgb(var(--color-pf-ev)/0.4)] bg-surface2 px-2 py-1 font-mono text-[10px] font-bold uppercase tracking-wider text-[rgb(var(--color-pf-ev))] transition-colors hover:border-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
                <span className="truncate">{pillText}</span>
                <ChevronDown className="h-2.5 w-2.5 shrink-0 text-muted" aria-hidden />
            </button>
            {open && (
                <div
                    id={menuId}
                    role="dialog"
                    aria-label="Charge goal"
                    data-testid="ev-goal-menu"
                    className="absolute right-0 top-full z-30 mt-1.5 w-64 max-w-[calc(100vw-2rem)] space-y-2.5 rounded-lg border border-line bg-surface-elevated p-3 font-mono shadow-float"
                >
                    <div className="text-[9px] font-bold uppercase tracking-[0.14em] text-muted">Charge goal</div>

                    <div className="flex items-center justify-between text-[10px]">
                        <span className="text-muted">Target</span>
                        <span className="flex items-center gap-1.5">
                            <button
                                type="button"
                                aria-label="Lower target"
                                className={STEP_BUTTON}
                                disabled={draft.target <= MIN_TARGET_SOC}
                                onClick={() => set({ target: clampTarget(draft.target - TARGET_STEP) })}
                            >
                                −
                            </button>
                            <span
                                data-testid="ev-goal-target"
                                className="w-9 text-center font-bold text-[rgb(var(--color-pf-ev))]"
                            >
                                {draft.target}%
                            </span>
                            <button
                                type="button"
                                aria-label="Raise target"
                                className={STEP_BUTTON}
                                disabled={draft.target >= MAX_TARGET_SOC}
                                onClick={() => set({ target: clampTarget(draft.target + TARGET_STEP) })}
                            >
                                +
                            </button>
                        </span>
                    </div>

                    <label className="flex items-center justify-between text-[10px]">
                        <span className="text-muted">Ready by</span>
                        <input
                            ref={firstFieldRef}
                            type="time"
                            value={draft.readyBy}
                            onChange={(e) => set({ readyBy: e.target.value })}
                            className={INPUT_CLASS}
                        />
                    </label>

                    <div className="space-y-1">
                        <div className="text-[10px] text-muted" id={`${menuId}-repeat`}>
                            Repeat
                        </div>
                        <div role="radiogroup" aria-labelledby={`${menuId}-repeat`} className="flex flex-wrap gap-1">
                            {REPEAT_OPTIONS.map((option) => {
                                const active = draft.repeat === option.value
                                return (
                                    <button
                                        key={option.value}
                                        type="button"
                                        role="radio"
                                        aria-checked={active}
                                        onClick={() => set({ repeat: option.value })}
                                        className={`rounded border px-1.5 py-0.5 text-[10px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${
                                            active
                                                ? 'border-[rgb(var(--color-pf-ev))] bg-[rgb(var(--color-pf-ev)/0.1)] font-bold text-[rgb(var(--color-pf-ev))]'
                                                : 'border-line text-muted hover:border-muted hover:text-text'
                                        }`}
                                    >
                                        {option.label}
                                    </button>
                                )
                            })}
                        </div>
                    </div>

                    {draft.repeat === 'none' && (
                        <label className="flex items-center justify-between text-[10px]">
                            <span className="text-muted">Date</span>
                            <input
                                type="date"
                                value={draft.readyByDate}
                                onChange={(e) => set({ readyByDate: e.target.value })}
                                className={INPUT_CLASS}
                            />
                        </label>
                    )}
                    {draft.repeat === 'every_n_days' && (
                        <label className="flex items-center justify-between text-[10px]">
                            <span className="text-muted">Every</span>
                            <span className="flex items-center gap-1.5">
                                <select
                                    value={draft.nDays}
                                    onChange={(e) => set({ nDays: Number(e.target.value) })}
                                    className={INPUT_CLASS}
                                >
                                    {Array.from({ length: MAX_N_DAYS - MIN_N_DAYS + 1 }, (_, i) => MIN_N_DAYS + i).map(
                                        (n) => (
                                            <option key={n} value={n}>
                                                {n}
                                            </option>
                                        ),
                                    )}
                                </select>
                                <span className="text-muted">days</span>
                            </span>
                        </label>
                    )}

                    <div
                        className="flex items-center justify-between gap-2 text-[10px]"
                        data-testid="ev-keep-on-toggle"
                    >
                        <span id={`${menuId}-keep`} className="text-text">
                            Keep charger on after target
                        </span>
                        <button
                            type="button"
                            role="switch"
                            aria-checked={draft.keepOn}
                            aria-labelledby={`${menuId}-keep`}
                            onClick={() => set({ keepOn: !draft.keepOn })}
                            className={`relative h-4 w-7 shrink-0 rounded-full border transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${
                                draft.keepOn ? 'border-good bg-good/30' : 'border-line bg-surface2'
                            }`}
                        >
                            <span
                                aria-hidden
                                className={`absolute top-px h-3 w-3 rounded-full transition-all ${
                                    draft.keepOn ? 'left-3.5 bg-good' : 'left-px bg-muted'
                                }`}
                            />
                        </button>
                    </div>

                    <div
                        data-testid="ev-surplus-pv"
                        data-state={
                            chargerType !== 'current' ? 'binary' : surplus === null ? 'unknown' : surplus ? 'on' : 'off'
                        }
                        className="flex items-start gap-1.5 border-t border-line pt-2 text-[10px]"
                    >
                        {chargerType !== 'current' ? (
                            <>
                                <Info className="mt-px h-3 w-3 shrink-0 text-muted" aria-hidden />
                                <span className="text-muted">
                                    Surplus PV: binary chargers can't absorb surplus — set up a current-type charger to
                                    use free PV.
                                </span>
                            </>
                        ) : surplus === null ? (
                            <>
                                <Sun className="mt-px h-3 w-3 shrink-0 text-muted" aria-hidden />
                                <span className="text-muted">Surplus PV: status unavailable</span>
                            </>
                        ) : surplus ? (
                            <>
                                <Sun className="mt-px h-3 w-3 shrink-0 text-good" aria-hidden />
                                <span className="text-good">
                                    Surplus PV on — charges from surplus PV when available
                                </span>
                            </>
                        ) : (
                            <>
                                <Sun className="mt-px h-3 w-3 shrink-0 text-warn" aria-hidden />
                                <span className="text-warn">
                                    Surplus PV off —{' '}
                                    <Link
                                        to={EXCESS_PV_SETTINGS_PATH}
                                        onClick={close}
                                        className="font-semibold text-accent-ink hover:underline"
                                    >
                                        add this charger to Excess PV priority
                                    </Link>
                                </span>
                            </>
                        )}
                    </div>

                    {error && (
                        <div role="alert" className="text-[10px] text-bad">
                            {error}
                        </div>
                    )}

                    <div className="flex gap-2">
                        {hasGoal && (
                            <button
                                type="button"
                                onClick={() => {
                                    close()
                                    buttonRef.current?.focus()
                                    onClear()
                                }}
                                className="flex flex-1 items-center justify-center gap-1 rounded-md border border-line py-1.5 text-[10px] font-bold uppercase tracking-wider text-bad hover:border-bad/50"
                            >
                                <Trash2 className="h-3 w-3" aria-hidden />
                                Clear goal
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={save}
                            disabled={saving}
                            className="flex-[1.4] rounded-md bg-accent py-1.5 text-[10px] font-bold uppercase tracking-wider text-on-accent transition-colors hover:bg-accent2 disabled:opacity-60"
                        >
                            Save goal
                        </button>
                    </div>
                </div>
            )}
        </div>
    )
}
