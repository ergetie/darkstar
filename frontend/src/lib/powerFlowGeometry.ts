import type { ConfigResponse } from './api'
import type { PowerFlowData } from '../components/PowerFlowRegistry'
import type { EvNodeView } from '../components/evNodeView'

export const LED_CELLS = 16

export type LayoutMode = 'wide' | 'bento' | 'compact'
export type SourceTone = 'solar' | 'battery' | 'grid'
export type ModuleId = 'solar' | 'battery' | 'grid' | 'house' | 'water' | 'ev'

export interface FlowPairInput {
    src: { id: string; kw: number }
    load: { id: string; kw: number }
    kw: number
}

export interface ModuleBox {
    id: string
    row: 'top' | 'bot'
    x: number
    y: number
    width: number
    height: number
    cx: number
    midY: number
}

export interface PowerFlowLayout {
    mode: LayoutMode
    width: number
    height: number
    padX: number
    padY: number
    colGap: number
    modW: number
    modH: number
    busGap: number
    cornerR: number
    bracketW: number
    bracketR: number
    row1Top: number
    row1Bottom: number
    row1Mid: number
    busY: number
    row2Top: number
    row2Bottom: number
    row2Mid: number
    topBoxes: ModuleBox[]
    botBoxes: ModuleBox[]
    byId: Record<string, ModuleBox>
}

export interface BusRun {
    x1: number
    x2: number
    dir: 'left' | 'right'
    tone: SourceTone
    kw: number
}

export interface FlowRoute {
    key: string
    srcId: string
    loadId: string
    tone: SourceTone
    kw: number
    pathD: string
    isVertical: boolean
}

export interface ConduitGraph {
    busRuns: BusRun[]
    conduitsByTone: Partial<Record<SourceTone, string>>
    flowRoutes: FlowRoute[]
    activeNodeIds: Set<string>
    dominantSourceId: SourceTone | null
    /** Stems drawn as active conduits, keyed `top:<x>` / `bot:<x>` (the idle base skips them). */
    activeStems: Set<string>
    /** Column x of every junction drawn as a chamfered corner (the idle bus is trimmed there). */
    cornerXs: Set<number>
    /** Chamfer size (px per axis). */
    chamfer: number
}

export interface LedBarState {
    litCells: number
    fractionalFill: number
    showMarker: boolean
    dimmed: boolean
}

export interface ModuleDisplay {
    id: ModuleId
    titleLeft: string
    titleSep: string
    titleRight: string
    kwText: string
    secondaryValue: string
    statusLeft: string
    statusSep: string
    statusRight: string
    isGridStandby: boolean
    isActive: boolean
    dimmed: boolean
}

const MODE_PRESETS: Record<
    LayoutMode,
    {
        padX: number
        padY: number
        colGap: number
        modH: number
        busGap: number
        cornerR: number
        bracketW: number
        bracketR: number
    }
> = {
    wide: { padX: 28, padY: 20, colGap: 32, modH: 102, busGap: 76, cornerR: 13, bracketW: 11, bracketR: 8 },
    bento: { padX: 18, padY: 14, colGap: 18, modH: 82, busGap: 58, cornerR: 10, bracketW: 8, bracketR: 6 },
    compact: { padX: 10, padY: 10, colGap: 12, modH: 80, busGap: 46, cornerR: 8, bracketW: 6, bracketR: 5 },
}

/** Horizontal inset (px) of the power-flow modules from the card edge at a measured width (0: not measured yet). */
export function powerFlowPadX(containerWidth: number): number {
    const width = containerWidth > 0 ? Math.round(containerWidth) : 460
    return MODE_PRESETS[width >= 600 ? 'wide' : width >= 400 ? 'bento' : 'compact'].padX
}

/** A node counts as active (and shows its kW) above this power. */
export const FLOW_ACTIVE_KW = 0.05
/**
 * Floor for one source->load share. It sits below FLOW_ACTIVE_KW so that the share of every active node is
 * drawn: a node shown as active must never be left without its conduit.
 */
const FLOW_THRESHOLD_KW = FLOW_ACTIVE_KW / 5
const SOURCE_TONES: SourceTone[] = ['solar', 'battery', 'grid']

function isSourceTone(id: string): id is SourceTone {
    return id === 'solar' || id === 'battery' || id === 'grid'
}

/**
 * Compute responsive module boxes and central bus Y in exact 1:1 CSS pixels
 * for the measured container width.
 */
export function computePowerFlowLayout(
    containerWidth: number,
    topIds: readonly string[],
    botIds: readonly string[],
): PowerFlowLayout {
    const width = containerWidth > 0 ? Math.round(containerWidth) : 460
    const mode: LayoutMode = width >= 600 ? 'wide' : width >= 400 ? 'bento' : 'compact'
    const preset = MODE_PRESETS[mode]
    const innerW = Math.max(180, width - 2 * preset.padX)
    const basisCols = Math.max(3, topIds.length, botIds.length)
    // Whole-pixel geometry: an even module width and gap put every column centre, stem and the column
    // spacing on integer pixels, so the backdrop grid can hit them exactly. Spare pixels centre the row.
    const modW = Math.max(54, 2 * Math.floor((innerW - (basisCols - 1) * preset.colGap) / basisCols / 2))
    const rowInset = Math.floor(Math.max(0, innerW - (basisCols * modW + (basisCols - 1) * preset.colGap)) / 2)

    const row1Top = preset.padY
    const row1Bottom = row1Top + preset.modH
    const row1Mid = row1Top + preset.modH / 2
    const busY = row1Bottom + preset.busGap / 2
    const row2Top = row1Bottom + preset.busGap
    const row2Bottom = row2Top + preset.modH
    const row2Mid = row2Top + preset.modH / 2
    const height = row2Bottom + preset.padY

    const layoutRow = (ids: readonly string[], row: 'top' | 'bot', y: number): ModuleBox[] => {
        const count = ids.length
        if (count === 0) return []
        const midY = y + preset.modH / 2
        return ids.map((id, idx) => {
            let x: number
            if (count === basisCols) {
                x = preset.padX + rowInset + idx * (modW + preset.colGap)
            } else {
                const rawCx = preset.padX + (innerW * (idx + 0.5)) / count
                const minCx = preset.padX + modW / 2
                const maxCx = width - preset.padX - modW / 2
                const cx = Math.round(Math.min(Math.max(rawCx, minCx), Math.max(minCx, maxCx)))
                x = cx - modW / 2
            }
            return {
                id,
                row,
                x,
                y,
                width: modW,
                height: preset.modH,
                cx: x + modW / 2,
                midY,
            }
        })
    }

    const topBoxes = layoutRow(topIds, 'top', row1Top)
    const botBoxes = layoutRow(botIds, 'bot', row2Top)
    const byId: Record<string, ModuleBox> = {}
    for (const box of topBoxes) byId[box.id] = box
    for (const box of botBoxes) byId[box.id] = box

    return {
        mode,
        width,
        height,
        ...preset,
        modW,
        row1Top,
        row1Bottom,
        row1Mid,
        busY,
        row2Top,
        row2Bottom,
        row2Mid,
        topBoxes,
        botBoxes,
        byId,
    }
}

function pickDominantTone(scores: Record<SourceTone, number>): SourceTone {
    let best: SourceTone = 'battery'
    let bestKw = -1
    for (const tone of SOURCE_TONES) {
        if (scores[tone] > bestKw) {
            bestKw = scores[tone]
            best = tone
        }
    }
    return best
}

interface IntervalFlow {
    k: number
    x1: number
    x2: number
    dir: 'left' | 'right'
    tone: SourceTone
    kw: number
}

/**
 * Resolve active directional bus runs, non-overlapping conduit paths (45 degree chamfered corners)
 * grouped by source tone, and flow marker routes from active flow pairs.
 */
export function computeConduitGraph(
    pairs: readonly FlowPairInput[],
    _topIds: readonly string[],
    _botIds: readonly string[],
    layout: PowerFlowLayout,
): ConduitGraph {
    const allBoxes = [...layout.topBoxes, ...layout.botBoxes]
    const xs: number[] = []
    for (const box of allBoxes) {
        if (!xs.some((existing) => Math.abs(existing - box.cx) < 0.5)) {
            xs.push(box.cx)
        }
    }
    xs.sort((a, b) => a - b)

    const colIndexForX = (x: number): number => xs.findIndex((candidate) => Math.abs(candidate - x) < 0.5)

    const minDx = xs.length > 1 ? Math.min(...xs.slice(1).map((x, i) => x - xs[i])) : layout.cornerR * 2
    const r = Math.min(layout.cornerR, Math.max(4, minDx * 0.42), layout.busGap * 0.42)
    const busY = layout.busY

    const rightKw = new Array<number>(Math.max(0, xs.length - 1)).fill(0)
    const leftKw = new Array<number>(Math.max(0, xs.length - 1)).fill(0)
    const rightToneKw: Record<SourceTone, number>[] = Array.from({ length: Math.max(0, xs.length - 1) }, () => ({
        solar: 0,
        battery: 0,
        grid: 0,
    }))
    const leftToneKw: Record<SourceTone, number>[] = Array.from({ length: Math.max(0, xs.length - 1) }, () => ({
        solar: 0,
        battery: 0,
        grid: 0,
    }))

    const activeNodeIds = new Set<string>()
    const sourceTotals: Record<SourceTone, number> = { solar: 0, battery: 0, grid: 0 }
    const directVerticalByCol = new Map<number, { kw: number; tones: Record<SourceTone, number> }>()
    const nodeSourceKwById = new Map<string, Record<SourceTone, number>>()
    const nodeIsSource = new Set<string>()
    const nodeIsLoad = new Set<string>()

    const addNodeTone = (nodeId: string, tone: SourceTone, kw: number) => {
        let entry = nodeSourceKwById.get(nodeId)
        if (!entry) {
            entry = { solar: 0, battery: 0, grid: 0 }
            nodeSourceKwById.set(nodeId, entry)
        }
        entry[tone] += kw
    }

    for (const pair of pairs) {
        if (pair.kw < FLOW_THRESHOLD_KW) continue
        const sBox = layout.byId[pair.src.id]
        const lBox = layout.byId[pair.load.id]
        if (!sBox || !lBox) continue

        const tone: SourceTone = isSourceTone(pair.src.id) ? pair.src.id : 'battery'
        activeNodeIds.add(pair.src.id)
        activeNodeIds.add(pair.load.id)
        nodeIsSource.add(pair.src.id)
        nodeIsLoad.add(pair.load.id)
        sourceTotals[tone] += pair.kw
        addNodeTone(pair.src.id, tone, pair.kw)
        addNodeTone(pair.load.id, tone, pair.kw)

        const sIdx = colIndexForX(sBox.cx)
        const lIdx = colIndexForX(lBox.cx)
        if (sIdx < 0 || lIdx < 0) continue

        if (sIdx === lIdx) {
            const entry = directVerticalByCol.get(sIdx) ?? { kw: 0, tones: { solar: 0, battery: 0, grid: 0 } }
            entry.kw += pair.kw
            entry.tones[tone] += pair.kw
            directVerticalByCol.set(sIdx, entry)
        } else if (lIdx > sIdx) {
            for (let k = sIdx; k < lIdx; k++) {
                rightKw[k] += pair.kw
                rightToneKw[k][tone] += pair.kw
            }
        } else {
            for (let k = lIdx; k < sIdx; k++) {
                leftKw[k] += pair.kw
                leftToneKw[k][tone] += pair.kw
            }
        }
    }

    const dominantSourceId: SourceTone | null = SOURCE_TONES.some((t) => sourceTotals[t] > 0)
        ? pickDominantTone(sourceTotals)
        : null

    const intervals: (IntervalFlow | null)[] = rightKw.map((rk, k) => {
        const net = rk - leftKw[k]
        if (Math.abs(net) < FLOW_THRESHOLD_KW) return null
        const dir: 'left' | 'right' = net > 0 ? 'right' : 'left'
        const toneScores = dir === 'right' ? rightToneKw[k] : leftToneKw[k]
        return {
            k,
            x1: xs[k],
            x2: xs[k + 1],
            dir,
            tone: pickDominantTone(toneScores),
            kw: Math.abs(net),
        }
    })

    // Group column boxes by column index for stem & junction lookup
    const topByCol = new Map<number, ModuleBox>()
    const botByCol = new Map<number, ModuleBox>()
    for (const box of layout.topBoxes) {
        const idx = colIndexForX(box.cx)
        if (idx >= 0) topByCol.set(idx, box)
    }
    for (const box of layout.botBoxes) {
        const idx = colIndexForX(box.cx)
        if (idx >= 0) botByCol.set(idx, box)
    }

    // If opposing bus flows cancelled completely at a column that has both an active top
    // source and active bottom load with no adjacent horizontal flow, keep a direct vertical link.
    for (let i = 0; i < xs.length; i++) {
        const topBox = topByCol.get(i)
        const botBox = botByCol.get(i)
        if (!topBox || !botBox) continue
        const leftInt = i > 0 ? intervals[i - 1] : null
        const rightInt = i < intervals.length ? intervals[i] : null
        if (!leftInt && !rightInt && activeNodeIds.has(topBox.id) && activeNodeIds.has(botBox.id)) {
            if (!directVerticalByCol.has(i)) {
                const tones = nodeSourceKwById.get(topBox.id) ?? { solar: 0, battery: 0, grid: 0 }
                const kw = SOURCE_TONES.reduce((sum, t) => sum + tones[t], 0)
                if (kw >= FLOW_THRESHOLD_KW) {
                    directVerticalByCol.set(i, { kw, tones })
                }
            }
        }
    }

    // Build merged directional bus runs for SCADA chevron placement and straight spans
    interface RawRun {
        startCol: number
        endCol: number
        x1: number
        x2: number
        dir: 'left' | 'right'
        tone: SourceTone
        kw: number
    }

    const rawRuns: RawRun[] = []
    for (const interval of intervals) {
        if (!interval) continue
        const prev = rawRuns[rawRuns.length - 1]
        if (prev && prev.endCol === interval.k && prev.dir === interval.dir && prev.tone === interval.tone) {
            prev.endCol = interval.k + 1
            prev.x2 = interval.x2
            prev.kw = Math.max(prev.kw, interval.kw)
        } else {
            rawRuns.push({
                startCol: interval.k,
                endCol: interval.k + 1,
                x1: interval.x1,
                x2: interval.x2,
                dir: interval.dir,
                tone: interval.tone,
                kw: interval.kw,
            })
        }
    }

    const segmentsByTone: Record<SourceTone, string[]> = { solar: [], battery: [], grid: [] }
    const pushSeg = (tone: SourceTone, d: string) => {
        segmentsByTone[tone].push(d)
    }

    // 1. Which stems exist and where the conduit really turns a single corner.
    //    Arms meeting at a junction (x, busY): top stem, bottom stem, left bus interval, right bus interval.
    //    Exactly one vertical + one horizontal arm is a corner (45 degree chamfer); every other combination
    //    (T, cross, pass-through) is drawn plain, so a stem feeding both ways never gets a triangle.
    interface StemInfo {
        tone: SourceTone
    }
    const topStem = new Map<number, StemInfo>()
    const botStem = new Map<number, StemInfo>()
    for (let i = 0; i < xs.length; i++) {
        const leftInt = i > 0 ? intervals[i - 1] : null
        const rightInt = i < intervals.length ? intervals[i] : null
        const topBox = topByCol.get(i)
        const botBox = botByCol.get(i)
        const connectsVert = (directVerticalByCol.get(i)?.kw ?? 0) >= FLOW_THRESHOLD_KW
        const noTones = { solar: 0, battery: 0, grid: 0 }

        if (topBox && activeNodeIds.has(topBox.id)) {
            const topSource = nodeIsSource.has(topBox.id)
            const topLoad = nodeIsLoad.has(topBox.id)
            const connectsLeft =
                leftInt != null && ((topSource && leftInt.dir === 'left') || (topLoad && leftInt.dir === 'right'))
            const connectsRight =
                rightInt != null && ((topSource && rightInt.dir === 'right') || (topLoad && rightInt.dir === 'left'))
            if (connectsLeft || connectsRight || connectsVert) {
                topStem.set(i, { tone: pickDominantTone(nodeSourceKwById.get(topBox.id) ?? noTones) })
            }
        }
        if (botBox && activeNodeIds.has(botBox.id)) {
            const botLoad = nodeIsLoad.has(botBox.id)
            const connectsLeft = leftInt != null && botLoad && leftInt.dir === 'right'
            const connectsRight = rightInt != null && botLoad && rightInt.dir === 'left'
            if (connectsLeft || connectsRight || connectsVert) {
                botStem.set(i, { tone: pickDominantTone(nodeSourceKwById.get(botBox.id) ?? noTones) })
            }
        }
    }

    /** Column index -> the corner of its junction (absent for T, cross and pass-through junctions). */
    const corners = new Map<number, { side: 'top' | 'bot'; dir: 'left' | 'right' }>()
    for (let i = 0; i < xs.length; i++) {
        const vertical = [topStem.has(i) ? 'top' : null, botStem.has(i) ? 'bot' : null].filter(
            (v): v is 'top' | 'bot' => v !== null,
        )
        const horizontal = [
            i > 0 && intervals[i - 1] ? 'left' : null,
            i < intervals.length && intervals[i] ? 'right' : null,
        ].filter((h): h is 'left' | 'right' => h !== null)
        if (vertical.length === 1 && horizontal.length === 1) {
            corners.set(i, { side: vertical[0], dir: horizontal[0] })
        }
    }

    // 2. Draw every stem and bus interval up to the exact junction point (or its chamfer), so conduits that
    //    meet join without a gap.
    for (let i = 0; i < xs.length; i++) {
        const x = xs[i]
        const corner = corners.get(i)
        const top = topStem.get(i)
        const bot = botStem.get(i)
        const topEnd = corner?.side === 'top' ? busY - r : busY
        const botEnd = corner?.side === 'bot' ? busY + r : busY
        if (top) pushSeg(top.tone, `M ${x} ${layout.row1Bottom} L ${x} ${topEnd}`)
        if (bot) pushSeg(bot.tone, `M ${x} ${botEnd} L ${x} ${layout.row2Top}`)
        if (corner) {
            const interval = corner.dir === 'left' ? intervals[i - 1] : intervals[i]
            if (interval) {
                const hx = corner.dir === 'left' ? x - r : x + r
                const vy = corner.side === 'top' ? busY - r : busY + r
                pushSeg(interval.tone, `M ${hx} ${busY} L ${x} ${vy}`)
            }
        }
    }
    for (const interval of intervals) {
        if (!interval) continue
        const startCorner = corners.get(interval.k)
        const endCorner = corners.get(interval.k + 1)
        const start = startCorner?.dir === 'right' ? interval.x1 + r : interval.x1
        const end = endCorner?.dir === 'left' ? interval.x2 - r : interval.x2
        if (end - start > 0.5) pushSeg(interval.tone, `M ${start} ${busY} L ${end} ${busY}`)
    }

    const busRuns: BusRun[] = rawRuns.map((run) => ({
        x1: run.x1,
        x2: run.x2,
        dir: run.dir,
        tone: run.tone,
        kw: run.kw,
    }))

    // 3. Build smooth rounded FlowRoute paths for animated dots strictly on active conduits
    const flowRoutes: FlowRoute[] = []
    const emittedDirectCols = new Set<number>()

    for (const pair of pairs) {
        if (pair.kw < FLOW_THRESHOLD_KW) continue
        const sBox = layout.byId[pair.src.id]
        const lBox = layout.byId[pair.load.id]
        if (!sBox || !lBox) continue

        const sIdx = colIndexForX(sBox.cx)
        const lIdx = colIndexForX(lBox.cx)
        if (sIdx < 0 || lIdx < 0) continue

        const tone: SourceTone = isSourceTone(pair.src.id) ? pair.src.id : 'battery'

        if (sIdx === lIdx) {
            const x = sBox.cx
            flowRoutes.push({
                key: `${pair.src.id}-${pair.load.id}`,
                srcId: pair.src.id,
                loadId: pair.load.id,
                tone,
                kw: pair.kw,
                pathD: `M ${x} ${layout.row1Bottom} L ${x} ${layout.row2Top}`,
                isVertical: true,
            })
            emittedDirectCols.add(sIdx)
            continue
        }

        const goRight = lIdx > sIdx
        const pairDir: 'left' | 'right' = goRight ? 'right' : 'left'
        const startInt = Math.min(sIdx, lIdx)
        const endInt = Math.max(sIdx, lIdx)
        let activeAlongAll = true
        for (let k = startInt; k < endInt; k++) {
            const interval = intervals[k]
            if (!interval || interval.dir !== pairDir) {
                activeAlongAll = false
                break
            }
        }
        if (!activeAlongAll) continue

        const sx = sBox.cx
        const lx = lBox.cx
        const sExitY = sBox.row === 'top' ? layout.row1Bottom : layout.row2Top
        const lExitY = lBox.row === 'top' ? layout.row1Bottom : layout.row2Top
        // A chamfer only where the drawn conduit really turns a single corner; a T-junction stays square.
        const sChamfer = corners.has(sIdx)
        const lChamfer = corners.has(lIdx)
        const sBusEdgeY = sChamfer ? (sBox.row === 'top' ? busY - r : busY + r) : busY
        const lBusEdgeY = lChamfer ? (lBox.row === 'top' ? busY - r : busY + r) : busY
        const xAfterFirstCorner = sChamfer ? (goRight ? sx + r : sx - r) : sx
        const xBeforeSecondCorner = lChamfer ? (goRight ? lx - r : lx + r) : lx

        const pathD = [
            `M ${sx} ${sExitY}`,
            `L ${sx} ${sBusEdgeY}`,
            `L ${xAfterFirstCorner} ${busY}`,
            `L ${xBeforeSecondCorner} ${busY}`,
            `L ${lx} ${lBusEdgeY}`,
            `L ${lx} ${lExitY}`,
        ].join(' ')

        flowRoutes.push({
            key: `${pair.src.id}-${pair.load.id}`,
            srcId: pair.src.id,
            loadId: pair.load.id,
            tone,
            kw: pair.kw,
            pathD,
            isVertical: false,
        })
    }

    // Emit direct vertical routes created by Kirchhoff cancellation across opposing horizontal flows
    for (const [colIdx, entry] of directVerticalByCol.entries()) {
        if (emittedDirectCols.has(colIdx) || entry.kw < FLOW_THRESHOLD_KW) continue
        const topBox = topByCol.get(colIdx)
        const botBox = botByCol.get(colIdx)
        if (!topBox || !botBox) continue
        const x = xs[colIdx]
        flowRoutes.push({
            key: `${topBox.id}-${botBox.id}`,
            srcId: topBox.id,
            loadId: botBox.id,
            tone: pickDominantTone(entry.tones),
            kw: entry.kw,
            pathD: `M ${x} ${layout.row1Bottom} L ${x} ${layout.row2Top}`,
            isVertical: true,
        })
    }

    const conduitsByTone: Partial<Record<SourceTone, string>> = {}
    for (const tone of SOURCE_TONES) {
        if (segmentsByTone[tone].length > 0) {
            conduitsByTone[tone] = segmentsByTone[tone].join(' ')
        }
    }

    return {
        busRuns,
        conduitsByTone,
        flowRoutes,
        activeNodeIds,
        dominantSourceId,
        activeStems: new Set([
            ...[...topStem.keys()].map((i) => `top:${xs[i]}`),
            ...[...botStem.keys()].map((i) => `bot:${xs[i]}`),
        ]),
        cornerXs: new Set([...corners.keys()].map((i) => xs[i])),
        chamfer: r,
    }
}

function getRatedPowerKw(id: Exclude<ModuleId, 'battery'>, systemConfig?: ConfigResponse | null): number {
    const cfg = systemConfig ?? undefined
    const nominalV = cfg?.system?.grid?.nominal_voltage_v ?? 230

    switch (id) {
        case 'solar': {
            const arraySum = (cfg?.system?.solar_arrays ?? []).reduce((sum, a) => sum + (Number(a.kwp) || 0), 0)
            if (arraySum > 0) return arraySum
            const single = Number(cfg?.system?.solar_array?.kwp) || 0
            if (single > 0) return single
            const inverter = cfg?.system?.inverter as { max_dc_input_kw?: number; max_ac_power_kw?: number } | undefined
            const maxDc = Number(inverter?.max_dc_input_kw) || 0
            if (maxDc > 0) return maxDc
            return 6
        }
        case 'grid': {
            const maxPower = Number(cfg?.system?.grid?.max_power_kw) || 0
            if (maxPower > 0) return maxPower
            const fuseA = Number(cfg?.system?.grid?.main_fuse_a) || 0
            if (fuseA > 0) return (3 * fuseA * nominalV) / 1000
            return 8
        }
        case 'house':
            return 6
        case 'water': {
            const heaters = (cfg?.water_heaters ?? []).filter((h) => h.enabled !== false)
            const total = heaters.reduce((sum, h) => sum + (Number(h.power_kw) || 0), 0)
            return total > 0 ? total : 3
        }
        case 'ev': {
            const chargers = (cfg?.ev_chargers ?? []).filter((c) => c.enabled !== false)
            const total = chargers.reduce((sum, c) => {
                if (c.type === 'current' && (Number(c.max_current_a) || 0) > 0) {
                    const phaseCount = Array.isArray(c.phases) && c.phases.length > 0 ? c.phases.length : 3
                    return sum + (Number(c.max_current_a) * phaseCount * nominalV) / 1000
                }
                return sum + (Number(c.rated_power_kw) || 0)
            }, 0)
            return total > 0 ? total : 11
        }
    }
}

/**
 * Compute discrete 16-cell LED bar state for a module.
 * Battery maps live SoC % (with fractional boundary cell + marker); power nodes scale live kW against rated kW.
 */
export function computeLedBar(id: ModuleId, data: PowerFlowData, systemConfig?: ConfigResponse | null): LedBarState {
    if (id === 'battery') {
        const rawSoc = Number.isFinite(data.battery.soc) ? data.battery.soc : 0
        const soc = Math.max(0, Math.min(100, rawSoc))
        const exact = (soc / 100) * LED_CELLS
        const litCells = Math.floor(exact)
        const rawFrac = exact - litCells
        const fractionalFill = litCells < LED_CELLS && rawFrac >= 0.04 ? rawFrac : 0
        const showMarker = exact > 0 && exact < LED_CELLS
        return { litCells, fractionalFill, showMarker, dimmed: false }
    }

    const absKw =
        id === 'solar'
            ? Math.max(0, data.solar.kw)
            : id === 'grid'
              ? Math.abs(data.grid.kw)
              : id === 'house'
                ? Math.max(0, data.house.kw)
                : id === 'water'
                  ? Math.max(0, data.water.kw)
                  : Math.max(0, data.ev?.kw ?? 0)

    if (absKw <= FLOW_ACTIVE_KW) {
        return { litCells: 0, fractionalFill: 0, showMarker: false, dimmed: true }
    }

    const maxKw = getRatedPowerKw(id, systemConfig)
    const litCells = Math.max(1, Math.min(LED_CELLS, Math.round((absKw / maxKw) * LED_CELLS)))
    return { litCells, fractionalFill: 0, showMarker: false, dimmed: false }
}

/**
 * Derive truthful module header, metrics, and status strings adapted to layout density.
 */
export function deriveModuleDisplay(
    id: ModuleId,
    data: PowerFlowData,
    evView: EvNodeView | null,
    mode: LayoutMode,
): ModuleDisplay {
    const compact = mode === 'compact'

    switch (id) {
        case 'solar': {
            const kw = Math.max(0, data.solar.kw)
            const isActive = kw > FLOW_ACTIVE_KW
            return {
                id,
                titleLeft: 'SOLAR',
                titleSep: '//',
                titleRight: compact ? 'PV' : 'PV_01',
                kwText: kw.toFixed(1),
                secondaryValue: data.solar.todayKwh != null ? `${data.solar.todayKwh.toFixed(1)} kWh` : '',
                statusLeft: isActive ? 'ACTIVE' : 'IDLE',
                statusSep: '//',
                statusRight: isActive ? 'PV_GEN' : 'STANDBY',
                isGridStandby: false,
                isActive,
                dimmed: !isActive,
            }
        }
        case 'battery': {
            const raw = data.battery.kw
            const kw = Math.abs(raw)
            const discharging = raw > FLOW_ACTIVE_KW
            const charging = raw < -FLOW_ACTIVE_KW
            const isActive = discharging || charging
            const soc = Math.max(0, Math.min(100, Number.isFinite(data.battery.soc) ? data.battery.soc : 0))

            return {
                id,
                titleLeft: discharging ? 'DISCHG' : charging ? 'CHARGE' : 'STANDBY',
                titleSep: '//',
                titleRight: isActive && mode === 'wide' ? 'BATTERY' : 'BATT',
                kwText: kw.toFixed(1),
                secondaryValue: `${soc.toFixed(0)}%`,
                statusLeft: discharging
                    ? mode === 'wide'
                        ? 'DISCHARGING'
                        : 'DISCHG'
                    : charging
                      ? mode === 'wide'
                          ? 'CHARGING'
                          : 'CHARGE'
                      : 'IDLE',
                statusSep: '•',
                statusRight: isActive ? `${kw.toFixed(1)} kW` : 'STANDBY',
                isGridStandby: false,
                isActive,
                dimmed: false,
            }
        }
        case 'grid': {
            const raw = data.grid.kw
            const kw = Math.abs(raw)
            const importing = raw > FLOW_ACTIVE_KW
            const exporting = raw < -FLOW_ACTIVE_KW
            const isActive = importing || exporting
            const kwh = exporting ? data.grid.exportKwh : data.grid.importKwh

            return {
                id,
                titleLeft: importing ? 'IMPORT' : exporting ? 'EXPORT' : 'GRID',
                titleSep: '//',
                titleRight: isActive ? 'GRID' : 'UTILITY',
                kwText: kw.toFixed(1),
                secondaryValue: kwh != null && kwh > 0 ? `${kwh.toFixed(1)} kWh` : '',
                statusLeft: importing
                    ? compact
                        ? 'IMPORT'
                        : 'IMPORTING'
                    : exporting
                      ? compact
                          ? 'EXPORT'
                          : 'EXPORTING'
                      : 'OK',
                statusSep: '•',
                statusRight: isActive ? `${kw.toFixed(1)} kW` : 'STANDBY',
                isGridStandby: !isActive,
                isActive,
                dimmed: !isActive,
            }
        }
        case 'house': {
            const kw = Math.max(0, data.house.kw)
            const isActive = kw > FLOW_ACTIVE_KW
            return {
                id,
                titleLeft: 'HOUSE',
                titleSep: '//',
                titleRight: 'LOAD',
                kwText: kw.toFixed(1),
                secondaryValue: data.house.todayKwh != null ? `${data.house.todayKwh.toFixed(1)} kWh` : '',
                statusLeft: isActive ? 'ACTIVE' : 'IDLE',
                statusSep: '•',
                statusRight: isActive ? (compact ? 'LOAD' : 'BASE LOAD') : 'NO LOAD',
                isGridStandby: false,
                isActive,
                dimmed: !isActive,
            }
        }
        case 'water': {
            const kw = Math.max(0, data.water.kw)
            const isActive = kw > FLOW_ACTIVE_KW
            return {
                id,
                titleLeft: 'WATER',
                titleSep: '//',
                titleRight: 'HEATER',
                kwText: kw.toFixed(1),
                secondaryValue:
                    data.water.todayKwh != null && data.water.todayKwh > 0
                        ? `${data.water.todayKwh.toFixed(1)} kWh`
                        : '',
                statusLeft: isActive ? (compact ? 'HEAT' : 'HEATING') : 'OFF',
                statusSep: isActive ? '•' : '//',
                statusRight: isActive ? `${kw.toFixed(1)} kW` : 'STANDBY',
                isGridStandby: false,
                isActive,
                dimmed: !isActive,
            }
        }
        case 'ev': {
            const kw = Math.max(0, data.ev?.kw ?? 0)
            const isActive = kw > FLOW_ACTIVE_KW
            const evConnected = evView != null && evView.state !== 'unplugged'

            let statusLeft = 'STANDBY'
            let statusRight = 'IDLE'
            if (evView?.state === 'charging' || (isActive && !evView)) {
                statusLeft = compact ? 'CHARGE' : 'CHARGING'
                statusRight = `${kw.toFixed(1)} kW`
            } else if (evView?.state === 'plugged') {
                statusLeft = 'STANDBY'
                statusRight = compact ? 'PLUG' : 'CONNECTED'
            } else if (evView?.state === 'unplugged') {
                statusLeft = 'IDLE'
                statusRight = compact ? 'AWAY' : 'UNPLUGGED'
            }

            return {
                id,
                titleLeft: 'EV',
                titleSep: '//',
                titleRight: 'CHARGER',
                kwText: kw.toFixed(1),
                secondaryValue: evView?.text ?? '',
                statusLeft,
                statusSep: '•',
                statusRight,
                isGridStandby: false,
                isActive,
                dimmed: !isActive && !evConnected,
            }
        }
    }
}
