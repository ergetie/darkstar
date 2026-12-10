import { useCallback, useRef, useState } from 'react'
import { layoutSize } from './uiZoom'

/** Width and height in pixels of the element the returned ref is attached to, kept current with a ResizeObserver. */
export function useElementSize<T extends HTMLElement>(): [(node: T | null) => void, { width: number; height: number }] {
    const [size, setSize] = useState({ width: 0, height: 0 })
    const observer = useRef<ResizeObserver | null>(null)
    const ref = useCallback((node: T | null) => {
        observer.current?.disconnect()
        observer.current = null
        if (!node) return
        setSize(layoutSize(node))
        if (typeof ResizeObserver === 'undefined') return
        observer.current = new ResizeObserver((entries) => {
            const entry = entries[entries.length - 1]
            if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height })
        })
        observer.current.observe(node)
    }, [])
    return [ref, size]
}
