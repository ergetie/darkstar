import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import EvTargetBar, { KEY_COMMIT_DELAY_MS } from './EvTargetBar'
import { fractionToTarget, percentToCells } from '../../lib/evGoal'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

function setup(value: number | null = 80) {
    const onCommit = vi.fn()
    const onPreview = vi.fn()
    render(<EvTargetBar value={value} lit={9} label="Target" onCommit={onCommit} onPreview={onPreview} />)
    return { slider: screen.getByRole('slider'), onCommit, onPreview }
}

describe('EvTargetBar keyboard', () => {
    it('exposes slider semantics', () => {
        const { slider } = setup(80)
        expect(slider).toHaveAttribute('aria-valuemin', '10')
        expect(slider).toHaveAttribute('aria-valuemax', '100')
        expect(slider).toHaveAttribute('aria-valuenow', '80')
        expect(slider).toHaveAttribute('aria-valuetext', '80%')
    })

    it('steps by 5, previews each step and saves once after the debounce', () => {
        const { slider, onCommit, onPreview } = setup(80)
        fireEvent.keyDown(slider, { key: 'ArrowRight' })
        fireEvent.keyDown(slider, { key: 'ArrowUp' })
        expect(slider).toHaveAttribute('aria-valuenow', '90')
        expect(onPreview).toHaveBeenLastCalledWith(90)
        expect(onCommit).not.toHaveBeenCalled()
        act(() => {
            vi.advanceTimersByTime(KEY_COMMIT_DELAY_MS - 1)
        })
        expect(onCommit).not.toHaveBeenCalled()
        act(() => {
            vi.advanceTimersByTime(2)
        })
        expect(onCommit).toHaveBeenCalledTimes(1)
        expect(onCommit).toHaveBeenCalledWith(90)
    })

    it('steps down, clamps at 10 and 100, and jumps with Home and End', () => {
        const { slider, onCommit } = setup(15)
        fireEvent.keyDown(slider, { key: 'ArrowLeft' })
        fireEvent.keyDown(slider, { key: 'ArrowDown' })
        expect(slider).toHaveAttribute('aria-valuenow', '10')
        fireEvent.keyDown(slider, { key: 'End' })
        expect(slider).toHaveAttribute('aria-valuenow', '100')
        fireEvent.keyDown(slider, { key: 'ArrowRight' })
        expect(slider).toHaveAttribute('aria-valuenow', '100')
        fireEvent.keyDown(slider, { key: 'Home' })
        expect(slider).toHaveAttribute('aria-valuenow', '10')
        act(() => {
            vi.advanceTimersByTime(KEY_COMMIT_DELAY_MS)
        })
        expect(onCommit).toHaveBeenCalledTimes(1)
        expect(onCommit).toHaveBeenCalledWith(10)
    })

    it('does not save when the value ends up unchanged', () => {
        const { slider, onCommit } = setup(80)
        fireEvent.keyDown(slider, { key: 'ArrowRight' })
        fireEvent.keyDown(slider, { key: 'ArrowLeft' })
        act(() => {
            vi.advanceTimersByTime(KEY_COMMIT_DELAY_MS)
        })
        expect(onCommit).not.toHaveBeenCalled()
    })

    it('ignores other keys', () => {
        const { slider, onPreview } = setup(80)
        fireEvent.keyDown(slider, { key: 'a' })
        expect(onPreview).not.toHaveBeenCalled()
    })

    it('starts from a sensible value when no target is set', () => {
        const { slider } = setup(null)
        expect(slider).toHaveAttribute('aria-valuetext', 'No target set')
        fireEvent.keyDown(slider, { key: 'ArrowRight' })
        expect(slider).toHaveAttribute('aria-valuenow', '80')
    })
})

describe('EvTargetBar standard LED grid', () => {
    const rect = (width: number) =>
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
            width,
            height: 20,
            x: 0,
            y: 0,
            top: 0,
            left: 0,
            right: width,
            bottom: 20,
            toJSON: () => ({}),
        })
    afterEach(() => vi.restoreAllMocks())

    const row = () => screen.getByRole('slider').querySelector<HTMLElement>('[data-led-grid]')!

    it('uses 20 cells of the standard size and gap, without overriding the pitch when unmeasured or wide', () => {
        setup()
        expect(row().style.gridTemplateColumns).toBe('repeat(20, var(--led-cell))')
        expect(row().style.gap).toBe('3px')
        expect(row().style.getPropertyValue('--led-pitch')).toBe('')
    })

    it('keeps the standard pitch from 297 px', () => {
        rect(297)
        setup()
        expect(row().style.getPropertyValue('--led-pitch')).toBe('')
    })

    it('falls back to the largest whole-pixel pitch below 297 px', () => {
        rect(296)
        setup()
        expect(row().style.getPropertyValue('--led-pitch')).toBe('14px')
        expect(row().style.getPropertyValue('--led-cell')).toBe('11px')
    })
})

describe('EvTargetBar growing bar', () => {
    const rect = (width: number) =>
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
            width,
            height: 20,
            x: 0,
            y: 0,
            top: 0,
            left: 0,
            right: width,
            bottom: 20,
            toJSON: () => ({}),
        })
    afterEach(() => vi.restoreAllMocks())
    const cells = () => Array.from(screen.getByRole('slider').querySelectorAll('[data-state]'))

    it('maps percent to cells by rounding and a pointer to the unchanged 5 % steps', () => {
        expect(percentToCells(80, 20)).toBe(16)
        expect(percentToCells(80, 40)).toBe(32)
        expect(percentToCells(55, 33)).toBe(18)
        expect(percentToCells(100, 33)).toBe(33)
        expect(fractionToTarget(0.5)).toBe(50)
        expect(fractionToTarget(0.51)).toBe(55)
        expect(fractionToTarget(0)).toBe(10)
        expect(fractionToTarget(1)).toBe(100)
    })

    it('grows in whole cells with the width and scales lit and target cells', () => {
        rect(600) // floor(603 / 15) = 40
        render(<EvTargetBar value={80} lit={9} litPercent={45} label="Target" onCommit={vi.fn()} />)
        expect(cells()).toHaveLength(40)
        expect(
            screen.getByRole('slider').querySelector<HTMLElement>('[data-led-grid]')!.style.gridTemplateColumns,
        ).toBe('repeat(40, var(--led-cell))')
        expect(cells().filter((c) => c.getAttribute('data-state') === 'lit')).toHaveLength(18)
        expect(cells().findIndex((c) => c.getAttribute('data-target') === 'true')).toBe(31)
        expect(screen.getByRole('slider')).toHaveAttribute('data-lit', '18')
    })

    it('sets the goal from a click on a long bar in 5 % steps', () => {
        rect(600)
        const onCommit = vi.fn()
        render(<EvTargetBar value={80} lit={9} label="Target" onCommit={onCommit} />)
        const bar = screen.getByRole('slider')
        fireEvent.pointerDown(bar, { clientX: 301, button: 0 }) // just past the middle -> 55
        fireEvent.pointerUp(bar)
        expect(onCommit).toHaveBeenCalledWith(55)
    })
})
