import type { CSSProperties, ReactNode, Ref } from 'react'

const TICKS = [
    '-left-px -top-px border-l-[1.5px] border-t-[1.5px]',
    '-right-px -top-px border-r-[1.5px] border-t-[1.5px]',
    '-bottom-px -left-px border-b-[1.5px] border-l-[1.5px]',
    '-bottom-px -right-px border-b-[1.5px] border-r-[1.5px]',
]

/** Corner-ticked technical frame over a faint blueprint grid (same bracket tone as the load balancer). */
export default function CornerFrame({
    className = '',
    children,
    testId,
    style,
    frameRef,
    grid = false,
}: {
    className?: string
    children: ReactNode
    testId?: string
    /** Inline style, e.g. a blueprint grid aligned to an LED row (useLedAlignedGrid). */
    style?: CSSProperties
    frameRef?: Ref<HTMLDivElement>
    /** Paint the faint blueprint grid inside the frame. Off by default (brackets and hairline border only); only LED
     * frames whose grid is aligned to the cells (useLedAlignedGrid) turn it on. */
    grid?: boolean
}) {
    return (
        <div
            ref={frameRef}
            className={`${grid ? 'gf-blueprint ' : ''}relative border border-line/60 bg-canvas/40 ${className}`}
            data-testid={testId}
            style={style}
        >
            {TICKS.map((tick) => (
                <span
                    key={tick}
                    aria-hidden
                    className={`pointer-events-none absolute z-[2] h-2 w-2 border-lb-bracket ${tick}`}
                />
            ))}
            {children}
        </div>
    )
}
