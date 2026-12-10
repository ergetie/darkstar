import { useCallback, useEffect, useRef, useState } from 'react'
import { LED_GAP_PX, LED_PITCH_PX, ledPitchVars, ledTotalForWidth } from '../../lib/ledGrid'
import { useLedFit } from '../../lib/useLedAlignedGrid'
import {
    MAX_TARGET_SOC,
    MIN_TARGET_SOC,
    TARGET_STEP,
    clampTarget,
    fractionToTarget,
    percentToCells,
} from '../../lib/evGoal'

const CELLS = 20
/** Keyboard steps are saved this long after the last key press, so holding an arrow key saves once. */
export const KEY_COMMIT_DELAY_MS = 700
/** Target assumed as the starting point of the first key press when no goal is set. */
const KEY_START_TARGET = 75

const EV = 'rgb(var(--color-pf-ev))'

/**
 * LED bar of the EV card, 20 cells or more (whole LEDs that fit the width): lit cells are the car's state of charge,
 * the outlined cell is the charge target. Goal values keep their 5 % steps whatever the length. Drag or click to
 * set the target; it is saved on release only (keyboard: shortly after the last step). An ARIA slider, so arrow
 * keys step by 5, Home/End jump to the limits.
 */
export default function EvTargetBar({
    value,
    lit,
    litPercent,
    dim = false,
    disabled = false,
    label,
    onPreview,
    onCommit,
}: {
    /** Saved target in percent, null without a goal. */
    value: number | null
    /** Lit cells of a 20-cell bar (the car's state of charge); used when `litPercent` is absent. */
    lit: number
    /** State of charge in percent (0..100); lights round(percent / 100 x cells) cells on any bar length. */
    litPercent?: number | null
    /** Dim the lit cells (state of charge unavailable or stale). */
    dim?: boolean
    disabled?: boolean
    label: string
    /** The value while it is being changed (null when the change ended). */
    onPreview?: (value: number | null) => void
    /** Called once per gesture with the final value. */
    onCommit: (value: number) => void
}) {
    const [pending, setPending] = useState<number | null>(null)
    const pendingRef = useRef<number | null>(null)
    const dragging = useRef(false)
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
    // Standard LED grid (lib/ledGrid.ts); on a bar too narrow for it the largest whole-pixel pitch that fits.
    const [fitRef, { pitch: fitted, width }] = useLedFit<HTMLDivElement>(CELLS)
    // Grows in whole LEDs with the width (never below 20; unmeasured = 20).
    const total = ledTotalForWidth(width, CELLS)
    const pitchVars = ledPitchVars(fitted > 0 ? fitted : LED_PITCH_PX)
    const barRef = useRef<HTMLDivElement>(null)
    const setBarRef = useCallback(
        (node: HTMLDivElement | null) => {
            barRef.current = node
            fitRef(node)
        },
        [fitRef],
    )
    const gridRef = useRef<HTMLDivElement>(null)
    const valueRef = useRef(value)
    const onCommitRef = useRef(onCommit)
    const onPreviewRef = useRef(onPreview)
    useEffect(() => {
        valueRef.current = value
        onCommitRef.current = onCommit
        onPreviewRef.current = onPreview
    })

    const setDraft = useCallback((next: number | null) => {
        pendingRef.current = next
        setPending(next)
        onPreviewRef.current?.(next)
    }, [])

    const clearTimer = () => {
        if (timer.current) clearTimeout(timer.current)
        timer.current = null
    }
    useEffect(() => clearTimer, [])

    const commit = useCallback(() => {
        clearTimer()
        const next = pendingRef.current
        setDraft(null)
        if (next === null || next === valueRef.current) return
        onCommitRef.current(next)
    }, [setDraft])

    const fromClientX = (clientX: number): number | null => {
        // The LED row (whole-pixel cells) when laid out, else the full bar.
        const gridRect = gridRef.current?.getBoundingClientRect()
        const rect = gridRect && gridRect.width > 0 ? gridRect : barRef.current?.getBoundingClientRect()
        if (!rect || rect.width <= 0) return null
        return fractionToTarget((clientX - rect.left) / rect.width)
    }

    const shown = pending ?? value
    const targetCell = shown != null ? percentToCells(shown, total) - 1 : -1
    const litCells = litPercent != null ? percentToCells(litPercent, total) : Math.round((lit / CELLS) * total)

    const onKeyDown = (e: React.KeyboardEvent) => {
        if (disabled) return
        const base = pendingRef.current ?? valueRef.current ?? KEY_START_TARGET
        let next: number
        switch (e.key) {
            case 'ArrowRight':
            case 'ArrowUp':
                next = base + TARGET_STEP
                break
            case 'ArrowLeft':
            case 'ArrowDown':
                next = base - TARGET_STEP
                break
            case 'Home':
                next = MIN_TARGET_SOC
                break
            case 'End':
                next = MAX_TARGET_SOC
                break
            default:
                return
        }
        e.preventDefault()
        setDraft(clampTarget(next))
        clearTimer()
        timer.current = setTimeout(commit, KEY_COMMIT_DELAY_MS)
    }

    return (
        <div
            ref={setBarRef}
            role="slider"
            tabIndex={disabled ? -1 : 0}
            aria-label={label}
            aria-orientation="horizontal"
            aria-valuemin={MIN_TARGET_SOC}
            aria-valuemax={MAX_TARGET_SOC}
            aria-valuenow={shown ?? MIN_TARGET_SOC}
            aria-valuetext={shown != null ? `${shown}%` : 'No target set'}
            aria-disabled={disabled || undefined}
            data-testid="ev-target-bar"
            data-lit={litCells}
            className={`-my-1 touch-none select-none rounded-[3px] py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                disabled ? 'cursor-progress' : 'cursor-ew-resize'
            }`}
            onKeyDown={onKeyDown}
            onBlur={() => pendingRef.current !== null && !dragging.current && commit()}
            onPointerDown={(e) => {
                if (disabled || e.button !== 0) return
                const next = fromClientX(e.clientX)
                if (next === null) return
                dragging.current = true
                e.currentTarget.setPointerCapture?.(e.pointerId)
                clearTimer()
                setDraft(next)
            }}
            onPointerMove={(e) => {
                if (!dragging.current) return
                const next = fromClientX(e.clientX)
                if (next !== null && next !== pendingRef.current) setDraft(next)
            }}
            onPointerUp={() => {
                if (!dragging.current) return
                dragging.current = false
                commit()
            }}
            onPointerCancel={() => {
                if (!dragging.current) return
                dragging.current = false
                setDraft(null)
            }}
        >
            <div
                ref={gridRef}
                data-led-grid
                className="grid w-fit"
                style={{
                    ...pitchVars,
                    gridTemplateColumns: `repeat(${total}, var(--led-cell))`,
                    gap: LED_GAP_PX,
                }}
            >
                {Array.from({ length: total }, (_, i) => {
                    const isTarget = i === targetCell
                    const state = i < litCells ? 'lit' : shown != null && i < targetCell ? 'plan' : 'off'
                    return (
                        <span
                            key={i}
                            data-state={state}
                            data-target={isTarget ? 'true' : undefined}
                            className={`aspect-square rounded-[2px] ${
                                state === 'lit'
                                    ? `pf-led-lit shadow-[inset_0_1px_0_rgb(255_255_255/0.35)] ${dim ? 'opacity-60' : ''}`
                                    : state === 'plan'
                                      ? 'bg-[rgb(var(--color-pf-ev)/0.28)]'
                                      : 'bg-lb-cell-off shadow-[inset_0_1px_1px_rgb(0_0_0/0.18)]'
                            }`}
                            style={{
                                ...(state === 'lit' ? { background: EV } : undefined),
                                ['--pf-led-glow' as string]: `rgb(var(--color-pf-ev) / ${isTarget ? 0.7 : 0.5})`,
                                ...(isTarget ? { outline: `1.5px solid ${EV}`, outlineOffset: 0 } : undefined),
                            }}
                        />
                    )
                })}
            </div>
        </div>
    )
}
