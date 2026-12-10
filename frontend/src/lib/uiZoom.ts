/**
 * Wide-screen content zoom (index.css, `.app-zoom`): the page area next to the sidebar is CSS-zoomed on large
 * viewports. Inside it, `getBoundingClientRect()` and pointer coordinates are in zoomed (screen) pixels while CSS
 * lengths, `offsetWidth` and ResizeObserver sizes stay in unzoomed layout pixels, so any code that mixes a measured
 * rect with a CSS length divides the rect by `uiZoomOf(element)`. Pure rect-vs-rect or pointer-vs-rect fractions
 * (hit testing on a bar) need nothing. Elements portalled to <body> are outside the zoom and measure at 1.
 *
 * UI_ZOOM and UI_ZOOM_MIN_VIEWPORT mirror `--ui-zoom` and the media query next to `.app-zoom` in index.css.
 */
export const UI_ZOOM = 1.2
export const UI_ZOOM_MIN_VIEWPORT = 1824

/** Current zoom factor applying to `el`'s subtree: 1 outside `.app-zoom` or when the zoom is off. */
export function uiZoomOf(el: Element | null | undefined): number {
    if (!el || typeof document === 'undefined' || !el.closest('.app-zoom')) return 1
    const value = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-zoom'))
    return value > 0 ? value : 1
}

/** Unzoomed (layout pixel) size of an element's border box, from its measured rect. */
export function layoutSize(el: Element): { width: number; height: number } {
    const rect = el.getBoundingClientRect()
    const zoom = uiZoomOf(el)
    return { width: rect.width / zoom, height: rect.height / zoom }
}
