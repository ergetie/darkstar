# wide-screen-content-zoom Specification

## Purpose

The wide-screen content zoom: when the page area is scaled, why the factor is 1.2, how the dashboard width follows, and how code that measures elements or pointers inside it stays correct.

## Requirements

### Requirement: Page content is zoomed 1.2x on wide viewports
On viewports of 1824 px or wider the page area next to the sidebar (`.app-zoom`) SHALL be zoomed by `--ui-zoom` = 1.2. The sidebar SHALL NOT be zoomed, and the page area's left padding SHALL be 96 px divided by the zoom so it clears the sidebar rail exactly. Below 1824 px `--ui-zoom` SHALL be 1 and nothing SHALL change. The zoom of 1.2 is chosen so that the 15 px LED pitch renders as exactly 18 device pixels. `UI_ZOOM` and `UI_ZOOM_MIN_VIEWPORT` in `lib/uiZoom.ts` SHALL equal the CSS values.

#### Scenario: Wide viewport
- **WHEN** the viewport is 1920 px wide
- **THEN** the page content next to the sidebar renders 1.2 times larger and the sidebar keeps its size

#### Scenario: Normal viewport
- **WHEN** the viewport is narrower than 1824 px
- **THEN** `--ui-zoom` is 1 and the layout is as without the zoom

#### Scenario: LED grid stays on whole pixels
- **WHEN** the zoom is active
- **THEN** the 15 px LED pitch is 18 device pixels and the blueprint grid lines stay in the LED gaps

### Requirement: Dashboard maximum width grows with the zoom
The dashboard page SHALL be at most `--page-max` wide: 1400 px normally and 1700 px while the zoom is active, so very wide windows are not mostly margin.

#### Scenario: Zoomed dashboard
- **WHEN** the viewport is 2560 px wide
- **THEN** the dashboard content is at most 1700 layout pixels wide

#### Scenario: Unzoomed dashboard
- **WHEN** the viewport is 1600 px wide
- **THEN** the dashboard content is at most 1400 px wide

### Requirement: Measurement inside the zoom uses layout pixels
Inside the zoomed area `getBoundingClientRect()` and pointer positions are in screen pixels while CSS lengths, `offsetWidth` and ResizeObserver sizes are in layout pixels. Code that combines a measured rectangle with a CSS length SHALL divide the rectangle by `uiZoomOf(element)` (`layoutSize` for sizes); pointer-against-rectangle fractions need no correction.

#### Scenario: Element size
- **WHEN** an element is 600 screen pixels wide under a zoom of 1.2
- **THEN** its measured width for layout purposes is 500

#### Scenario: Chart hover
- **WHEN** the pointer is over a chart inside the zoomed area
- **THEN** the chart's hover, tooltip and drag positions match the pointer

#### Scenario: Full-height page
- **WHEN** a page is sized `100vh` inside the zoomed area
- **THEN** it uses `100vh / var(--ui-zoom)` and fills the window exactly

#### Scenario: Outside the zoom
- **WHEN** an element is portalled to the body
- **THEN** its zoom factor is 1

#### Scenario: Zoom off
- **WHEN** the zoom is not active
- **THEN** `uiZoomOf` returns 1 and no correction is applied

#### Scenario: Fixed tooltip
- **WHEN** a fixed-position tooltip is placed from a measured rectangle
- **THEN** its coordinates are the rectangle divided by the zoom
