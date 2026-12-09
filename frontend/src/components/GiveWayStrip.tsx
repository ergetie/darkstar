import { useEffect, useId, useRef, useState } from 'react'
import { PHASE_COLORS, type DeviceChip } from '../lib/fuseRadar'
import { richChips, type RichChip } from '../lib/loadBalancerPanel'
import type { GiveWayOrderEntry, LoadBalancerStatusResponse } from '../lib/api'

/** One controlled device as a compact chip (Dashboard); cut, paused or shed devices are highlighted gold. */
export function DeviceChipView({ chip, numbered = false }: { chip: DeviceChip; numbered?: boolean }) {
    return (
        <span
            data-testid="device-chip"
            data-cut={chip.cut ? 'true' : undefined}
            title={chip.title}
            className={`inline-flex max-w-full items-center gap-1 whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium uppercase tracking-wide ${
                chip.cut ? 'bg-radar-gold/10 text-radar-gold' : 'bg-text/5 text-muted'
            }`}
        >
            {numbered && chip.rank !== null && <span className="opacity-70">{chip.rank} ·</span>}
            <span className="truncate">{chip.name}</span>
            <span>· {chip.state}</span>
        </span>
    )
}

/** Rich chip with its reason in a popover: hover, keyboard focus and tap (click) all open it. */
export function RichChipView({ chip, compact = false }: { chip: RichChip; compact?: boolean }) {
    const id = useId()
    const wrapper = useRef<HTMLSpanElement>(null)
    // Focus caused by a pointer (click, tap) must not stick the popover open; keyboard focus does.
    const pointerFocus = useRef(false)
    const [hovered, setHovered] = useState(false)
    const [focused, setFocused] = useState(false)
    const [pinned, setPinned] = useState(false)
    const open = hovered || focused || pinned

    useEffect(() => {
        if (!open) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                setPinned(false)
                setHovered(false)
                setFocused(false)
            }
        }
        const onDown = (e: PointerEvent) => {
            if (!wrapper.current?.contains(e.target as Node)) setPinned(false)
        }
        document.addEventListener('keydown', onKey)
        document.addEventListener('pointerdown', onDown)
        return () => {
            document.removeEventListener('keydown', onKey)
            document.removeEventListener('pointerdown', onDown)
        }
    }, [open])

    return (
        <span
            ref={wrapper}
            className={`relative inline-flex max-w-full ${chip.cut && !compact ? 'max-sm:order-first' : ''}`}
            onPointerEnter={(e) => e.pointerType === 'mouse' && setHovered(true)}
            onPointerLeave={(e) => e.pointerType === 'mouse' && setHovered(false)}
        >
            <button
                type="button"
                data-testid="device-chip"
                data-cut={chip.cut ? 'true' : undefined}
                aria-describedby={open ? id : undefined}
                aria-expanded={open}
                onClick={() => setPinned((p) => !p)}
                onPointerDown={() => {
                    pointerFocus.current = true
                }}
                onFocus={() => {
                    setFocused(!pointerFocus.current)
                    pointerFocus.current = false
                }}
                onBlur={() => setFocused(false)}
                className={`flex max-w-full items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs tracking-wide focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent ${
                    chip.cut
                        ? 'bg-radar-gold/10 text-radar-gold outline outline-1 outline-radar-gold/35'
                        : 'bg-text/5 text-text'
                }`}
            >
                {!compact && chip.rank !== null && <span className="text-muted">{chip.rank}</span>}
                <span className="font-semibold uppercase">{chip.name}</span>
                <span className={chip.cut ? '' : 'font-mono'}>{chip.main}</span>
                {chip.detail && <span className="font-mono text-muted">{chip.detail}</span>}
                {chip.tag && (
                    <span
                        data-testid="chip-tag"
                        className="rounded px-1 text-[10px] font-extrabold"
                        style={{
                            color: PHASE_COLORS[(chip.tagPhase ?? 1) - 1],
                            backgroundColor: `color-mix(in srgb, ${PHASE_COLORS[(chip.tagPhase ?? 1) - 1]} 15%, transparent)`,
                        }}
                    >
                        {chip.tag}
                    </span>
                )}
            </button>
            {open && (
                <span
                    id={id}
                    role="tooltip"
                    data-testid="chip-popover"
                    className={`absolute bottom-full left-0 z-30 mb-2 w-72 max-w-[80vw] whitespace-normal rounded-lg border bg-surface p-2.5 text-xs font-normal normal-case leading-relaxed tracking-normal text-text shadow-float ${
                        chip.cut ? 'border-radar-gold/40' : 'border-line/40'
                    }`}
                >
                    {chip.reason}
                </span>
            )}
        </span>
    )
}

/** Controlled loads in give-way order (first gives way first), shown at the bottom of the load balancer panel. */
export default function GiveWayStrip({
    status,
    order,
}: {
    status: LoadBalancerStatusResponse
    order?: GiveWayOrderEntry[] | null
}) {
    const chips = richChips(status, order)
    return (
        <div role="region" aria-label="Controlled loads" className="flex flex-wrap items-center gap-ds-2">
            <span className="text-xs font-bold uppercase tracking-wider text-muted max-sm:basis-full max-sm:[order:-10000]">
                Give-way
            </span>
            {chips.length === 0 ? (
                <span className="text-sm text-muted">No controlled loads.</span>
            ) : (
                chips.map((chip) => <RichChipView key={chip.key} chip={chip} />)
            )}
        </div>
    )
}
