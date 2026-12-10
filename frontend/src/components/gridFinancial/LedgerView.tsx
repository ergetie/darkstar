import type { RangeData } from '../../lib/gridFinancial'

interface Props {
    range: RangeData | null
    loading: boolean
    money: (value: number, digits?: number) => string
}

type Row = {
    key: string
    label: string
    title?: string
    note?: string
    value: string
    tone: 'text-bad' | 'text-good' | 'text-muted'
}

function rowsOf(range: RangeData | null, money: Props['money']): Row[] {
    const amount = (sign: '-' | '+', value: number | undefined) =>
        value === undefined ? '—' : `${sign}${money(value, 1)}`
    return [
        {
            key: 'import',
            label: 'Grid Import',
            value: amount('-', range?.import_cost_sek),
            tone: 'text-bad',
        },
        {
            key: 'fees',
            label: 'Fixed fees',
            title: 'Grid subscription and supplier yearly fee incl. VAT, prorated per day. Included in Net.',
            value: amount('-', range?.fixed_fees_sek),
            tone: 'text-bad',
        },
        {
            key: 'export',
            label: 'Export Rev',
            value: amount('+', range?.export_revenue_sek),
            tone: 'text-good',
        },
        {
            key: 'charge',
            label: 'Battery Charge',
            title: 'Informational only. Battery charging costs are already included in Grid Import above and are not deducted again.',
            note: 'incl. in import',
            value: amount('-', range?.grid_charge_cost_sek),
            tone: 'text-muted',
        },
        {
            key: 'wear',
            label: 'Battery Wear',
            value: amount('-', range?.battery_wear_cost_sek),
            tone: 'text-bad',
        },
    ]
}

/** The period's money lines, always shown under the chart and spread over the space left. */
export default function LedgerView({ range, loading, money }: Props) {
    return (
        <div
            className={`flex flex-1 flex-col px-0.5 text-[11px] ${loading ? 'opacity-50' : ''}`}
            data-testid="gf-ledger"
        >
            {rowsOf(range, money).map((row) => (
                <div
                    key={row.key}
                    className="flex min-h-[22px] flex-1 items-center justify-between gap-2 border-b border-line/50 last:border-0"
                >
                    <span className="flex min-w-0 items-baseline gap-1.5 text-muted">
                        <span className={`truncate ${row.title ? 'cursor-help' : ''}`} title={row.title}>
                            {row.label}
                        </span>
                        {row.note && <span className="shrink-0 text-[9px] text-muted/70">{row.note}</span>}
                    </span>
                    <span className={`${row.tone} whitespace-nowrap font-semibold tabular-nums`}>{row.value}</span>
                </div>
            ))}
        </div>
    )
}
