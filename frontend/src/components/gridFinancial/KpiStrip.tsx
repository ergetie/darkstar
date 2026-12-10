import type { CostSeriesResponse } from '../../lib/api'
import {
    LED_CELLS,
    comparisonUnavailableSentence,
    comparisonUnavailableText,
    ledCells,
    partialCoveragePercent,
    savingsChipText,
    signedNet,
    signedSaving,
    usableComparison,
    type LedCell,
} from '../../lib/gridFinancial'
import CornerFrame from './CornerFrame'

interface Props {
    loading: boolean
    moneyUnit: string
    netCost: number | null
    netCostInclWear: number | null
    importKwh: number | null
    exportKwh: number | null
    series: CostSeriesResponse | null
    seriesError: boolean
}

const TONE_CLASS = { good: 'text-good', bad: 'text-bad', muted: 'text-muted' } as const

const LED_CLASS: Record<LedCell, string> = {
    import: 'bg-bad/85',
    export: 'bg-good',
    off: 'bg-lb-cell-off shadow-[inset_0_1px_1px_rgb(0_0_0/0.18)]',
}

function Label({ text, unit }: { text: string; unit?: string }) {
    return (
        <div className="flex items-baseline justify-between gap-1 text-[9px] uppercase tracking-widest text-muted">
            <span className="truncate">{text}</span>
            {unit ? <span className="shrink-0 normal-case tracking-normal">{unit}</span> : null}
        </div>
    )
}

/** Net cost, saving versus grid-only and energy flow, in one corner-ticked strip. */
export default function KpiStrip({
    loading,
    moneyUnit,
    netCost,
    netCostInclWear,
    importKwh,
    exportKwh,
    series,
    seriesError,
}: Props) {
    const dim = loading ? 'opacity-50' : ''
    const net = netCost != null ? signedNet(netCost) : null
    const wear = netCostInclWear != null ? signedNet(netCostInclWear) : null
    const gridOnly = series?.grid_only_comparison
    const comparison = usableComparison(series)
    const saving = comparison ? signedSaving(comparison.saving_sek) : null
    const chip = comparison ? savingsChipText(comparison) : null
    const chipTone = comparison && comparison.saving_sek < 0 ? 'bad' : 'good'
    const coverage = partialCoveragePercent(comparison)
    const unavailable = comparison || loading ? null : comparisonUnavailableText(gridOnly, seriesError)
    const unavailableTitle =
        gridOnly && (gridOnly.status === 'no_data' || gridOnly.status === 'unavailable')
            ? comparisonUnavailableSentence(gridOnly)
            : undefined
    const cells = ledCells(importKwh, exportKwh)
    const lit = cells.filter((cell) => cell === 'import').length
    const ledLabel = `Import ${importKwh != null ? importKwh.toFixed(1) : 'unknown'} kWh, export ${exportKwh != null ? exportKwh.toFixed(1) : 'unknown'} kWh: ${lit} of ${LED_CELLS} cells import`
    const netText = net ? `${net.sign}${net.text}` : '—'
    const savingText = comparison && saving ? `${saving.sign}${Math.abs(comparison.saving_sek).toFixed(2)}` : '—'

    return (
        <CornerFrame className="px-3 py-2.5" testId="gf-kpi-strip">
            <div className="grid grid-cols-3 items-stretch gap-2">
                <div className="min-w-0">
                    <Label text="Net cost" unit={moneyUnit} />
                    <div
                        className={`mt-0.5 whitespace-nowrap font-bold tabular-nums tracking-tight ${
                            netText.length > 8 ? 'text-[12px]' : 'text-[15px] sm:text-[17px]'
                        } ${net ? TONE_CLASS[net.tone] : 'text-muted'} ${dim}`}
                        data-testid="kpi-net-cost"
                    >
                        {netText}
                    </div>
                    <div className={`truncate text-[9px] tabular-nums text-muted ${dim}`} data-testid="kpi-incl-wear">
                        {wear ? `${wear.sign}${wear.text} incl. wear` : ' '}
                    </div>
                </div>

                <div className="min-w-0 border-l border-line pl-2">
                    <Label text="DS vs grid" unit={comparison ? moneyUnit : undefined} />
                    <div
                        className={`mt-0.5 whitespace-nowrap font-bold tabular-nums tracking-tight ${
                            savingText.length > 8 ? 'text-[12px]' : 'text-[14px] sm:text-[15px]'
                        } ${saving ? TONE_CLASS[saving.tone] : 'text-muted'} ${dim}`}
                        data-testid="kpi-ds-delta"
                    >
                        {savingText}
                    </div>
                    {comparison ? (
                        <div className={`mt-0.5 flex flex-col items-start gap-0.5 ${dim}`}>
                            {chip && (
                                <span
                                    data-testid="kpi-savings-chip"
                                    className={`inline-block max-w-full truncate rounded border px-1.5 text-[8.5px] font-semibold ${
                                        chipTone === 'bad'
                                            ? 'border-bad/30 bg-bad/10 text-bad'
                                            : 'border-good/30 bg-good/10 text-good'
                                    }`}
                                >
                                    {chip}
                                </span>
                            )}
                            {coverage != null && (
                                <span
                                    data-testid="kpi-coverage"
                                    title="Share of the period's slots included in the comparison"
                                    className="max-w-full truncate text-[8.5px] tabular-nums text-warn"
                                >
                                    {coverage}% covered
                                </span>
                            )}
                        </div>
                    ) : (
                        <div
                            className={`mt-0.5 truncate text-[8.5px] text-muted ${dim}`}
                            title={unavailableTitle}
                            data-testid="kpi-unavailable"
                        >
                            {unavailable ?? ' '}
                        </div>
                    )}
                </div>

                <div className="min-w-0 border-l border-line pl-2">
                    <Label text="Flow" unit="kWh" />
                    <div
                        className={`mt-0.5 flex items-center justify-between text-[10.5px] font-semibold tabular-nums sm:text-[11px] ${dim}`}
                    >
                        <span className="text-bad" data-testid="kpi-import">
                            <span className="text-[9px]">↓</span>
                            {importKwh != null ? importKwh.toFixed(1) : '—'}
                        </span>
                        <span className="text-good" data-testid="kpi-export">
                            <span className="text-[9px]">↑</span>
                            {exportKwh != null ? exportKwh.toFixed(1) : '—'}
                        </span>
                    </div>
                    <div
                        role="img"
                        aria-label={ledLabel}
                        title={ledLabel}
                        className={`mt-1.5 flex items-center gap-[2px] ${dim}`}
                        data-testid="kpi-led-bar"
                    >
                        {cells.map((cell, index) => (
                            <span
                                key={index}
                                data-cell={cell}
                                className={`h-1.5 flex-1 rounded-[1px] ${LED_CLASS[cell]}`}
                            />
                        ))}
                    </div>
                </div>
            </div>
        </CornerFrame>
    )
}
