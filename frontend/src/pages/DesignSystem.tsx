/**
 * DesignSystem Page
 *
 * Visual reference for all design system components.
 * Uses actual CSS classes from index.css for live preview.
 */

import { useMemo, useState } from 'react'
import ThemeToggle from '../components/ThemeToggle'
import ChartCard from '../components/ChartCard'
import Select from '../components/ui/Select'
import Modal from '../components/ui/Modal'
import { Banner, Badge } from '../components/ui/Banner'
import Switch from '../components/ui/Switch'
import SocStepper from '../components/ui/SocStepper'
import QuickAction, { QuickActionChips, QuickActionSection } from '../components/ui/QuickAction'
import CostSeriesChart from '../components/CostSeriesChart'
import CornerFrame from '../components/gridFinancial/CornerFrame'
import GridFinancialView from '../components/gridFinancial/GridFinancialView'
import type { RangeData } from '../lib/gridFinancial'
import LoadBalancerCard from '../components/LoadBalancerCard'
import LoadBalancerPanel from '../components/LoadBalancerPanel'
import PowerFlowCard from '../components/PowerFlowCard'
import type { PowerFlowData } from '../components/PowerFlowRegistry'
import { panelFixtures } from '../lib/loadBalancerFixtures'
import type { ConfigResponse, GiveWayOrderEntry, LoadBalancerPointStatus, LoadBalancerStatusResponse } from '../lib/api'
import { displayTimeZone } from '../lib/timezone'
import type { CostSeriesResponse, GridOnlyComparison } from '../lib/api'
import { BatteryCharging, Flame } from 'lucide-react'
import { useToast } from '../lib/useToast'
import PriceOutlookLeds from '../components/PriceOutlookLeds'
import type { PriceOutlookDay } from '../lib/api'

/** Sample week for the price outlook showcase (prices in the configured unit). */
const DEMO_OUTLOOK_DAYS: PriceOutlookDay[] = (
    [
        [0.32, 'cheap'],
        [0.55, 'normal'],
        [0.88, 'expensive'],
        [1.2, 'expensive'],
        [0.74, 'normal'],
        [0.41, 'cheap'],
        [0.97, 'normal'],
    ] as const
).map(([p, level], i) => ({
    date: `2026-01-0${i + 5}`,
    day_label: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'][i],
    days_ahead: i,
    avg_spot_p50: p,
    avg_spot_p10: p * 0.8,
    avg_spot_p90: p * 1.3,
    min_hour_p50: p * 0.5,
    max_hour_p50: p * 1.6,
    level,
    confidence: 'high',
}))

/** Static balancer statuses for the fuse telemetry showcase. */
function telemetryPoint(
    id: string,
    name: string,
    rating: number,
    amps: number[],
    heat: number[],
    heatState: LoadBalancerPointStatus['phase_heat_state'],
): LoadBalancerPointStatus {
    return {
        id,
        name,
        position: id === 'grid' ? 'grid' : 'house',
        rating_a: rating,
        phase_current_a: { 1: amps[0], 2: amps[1], 3: amps[2] },
        phase_headroom_a: {},
        phase_heat_percent: { 1: heat[0], 2: heat[1], 3: heat[2] },
        phase_heat_state: heatState,
        fuse_safety_percent: 80,
        stale: false,
    }
}

function telemetryStatus(
    state: string,
    points: LoadBalancerPointStatus[],
    tesla: { setpoint_a: number; planned_target_a: number },
): LoadBalancerStatusResponse {
    return {
        enabled: true,
        state,
        reason: '',
        main_fuse_a: points[0].rating_a,
        phase_current_a: points[0].phase_current_a,
        phase_headroom_a: {},
        target_margin_percent: 85,
        tick_interval_s: 300,
        ev: [
            {
                charger_id: 'tesla',
                charger_name: 'Tesla',
                state: state === 'throttling' ? 'throttling' : 'idle',
                reason: '',
                ...tesla,
            },
        ],
        shed: [
            {
                load_id: 'Water',
                device_type: 'water_heater',
                shed: true,
                actively_shedding: false,
                reason: 'Planned off',
            },
        ],
        battery: { planned_w: 0, cap_w: 0, state: 'idle', reason: '', phases: [1, 2, 3] },
        points,
        worst_point: points[0].id,
    }
}

const TELEMETRY_STATES: { title: string; status: LoadBalancerStatusResponse }[] = [
    {
        title: 'Nominal',
        status: telemetryStatus(
            'idle',
            [
                telemetryPoint('grid', 'Grid', 16, [4.6, 5.1, 4.3], [5, 6, 4], { 1: 'cold', 2: 'cold', 3: 'cold' }),
                telemetryPoint('house', 'House', 20, [8.2, 7.8, 8.5], [9, 8, 10], { 1: 'cold', 2: 'cold', 3: 'cold' }),
            ],
            { setpoint_a: 10, planned_target_a: 10 },
        ),
    },
    {
        title: 'Overload + heat 50%',
        status: telemetryStatus(
            'idle',
            [
                telemetryPoint('grid', 'Grid', 16, [4.2, 17.5, 2.1], [4, 50, 2], {
                    1: 'cold',
                    2: 'heating',
                    3: 'cold',
                }),
                telemetryPoint('house', 'House', 20, [14.8, 7.2, 3.5], [18, 6, 3], { 1: 'cold', 2: 'cold', 3: 'cold' }),
            ],
            { setpoint_a: 10, planned_target_a: 10 },
        ),
    },
    {
        title: 'Relieving, heat 82%',
        status: telemetryStatus(
            'throttling',
            [
                telemetryPoint('grid', 'Grid', 16, [5.0, 17.8, 3.4], [8, 82, 5], {
                    1: 'cold',
                    2: 'holding',
                    3: 'cold',
                }),
                telemetryPoint('house', 'House', 20, [15.4, 7.6, 4.2], [26, 7, 4], { 1: 'cold', 2: 'cold', 3: 'cold' }),
            ],
            { setpoint_a: 10, planned_target_a: 16 },
        ),
    },
]

const PANEL_ORDER: GiveWayOrderEntry[] = [
    { kind: 'battery', id: '' },
    { kind: 'shed', id: 'Water' },
    { kind: 'charger', id: 'tesla' },
]

export default function DesignSystem() {
    const [historyNow] = useState(() => Date.now())
    const panels = useMemo(() => panelFixtures(historyNow), [historyNow])
    const [panelHours, setPanelHours] = useState(6)
    const { toast } = useToast()
    const [toggleActive, setToggleActive] = useState(false)
    const [stepperValue, setStepperValue] = useState(50)
    const [progressValue, setProgressValue] = useState(65)
    const [accordionOpen, setAccordionOpen] = useState(false)
    const [modalOpen, setModalOpen] = useState(false)
    const [searchValue, setSearchValue] = useState('')
    const costPoints = [
        {
            start: '2026-10-05T00:00:00+02:00',
            import_cost_sek: 4,
            export_revenue_sek: 0,
            net_cost_sek: 4,
            cumulative_net_cost_sek: 4,
        },
        {
            start: '2026-10-05T01:00:00+02:00',
            import_cost_sek: 1,
            export_revenue_sek: 2,
            net_cost_sek: -1,
            cumulative_net_cost_sek: 3,
        },
    ]
    const axis = {
        timezone: displayTimeZone(),
        start: '2026-10-05T00:00:00+02:00',
        end: '2026-10-06T00:00:00+02:00',
    }
    const baseGridPoints = [
        {
            start: '2026-10-05T00:00:00+02:00',
            end: '2026-10-05T01:00:00+02:00',
            import_cost_sek: 4,
            export_revenue_sek: 0,
            ds_electricity_cost_sek: 3,
            ds_wear_cost_sek: 0.5,
            grid_only_wear_cost_sek: 0,
            ds_cost_sek: 3.5,
            grid_only_cost_sek: 4.5,
            cumulative_ds_cost_sek: 3.5,
            cumulative_grid_only_cost_sek: 4.5,
        },
        {
            start: '2026-10-05T01:00:00+02:00',
            end: '2026-10-05T02:00:00+02:00',
            import_cost_sek: 1,
            export_revenue_sek: 2,
            ds_electricity_cost_sek: 4,
            ds_wear_cost_sek: 0.5,
            grid_only_wear_cost_sek: 0,
            ds_cost_sek: 4.5,
            grid_only_cost_sek: 5.5,
            cumulative_ds_cost_sek: 8,
            cumulative_grid_only_cost_sek: 10,
        },
    ]
    const completeComparison = (dsCost: number, gridCost: number): GridOnlyComparison => ({
        status: 'available',
        reason: 'complete_coverage',
        method_version: 'grid-only-bill-v1',
        coverage: {
            covered_slots: 8,
            total_slots: 8,
            excluded_slots: 0,
            water_unmeasured_slots: 0,
            water_unmeasured_hours: 0,
        },
        time_axis: axis,
        through: '2026-10-05T02:00:00+02:00',
        grid_only_cost_sek: gridCost,
        grid_only_wear_cost_sek: 0,
        ds_electricity_cost_sek: dsCost - 1,
        ds_wear_cost_sek: 1,
        ds_cost_sek: dsCost,
        saving_sek: gridCost - dsCost,
        points: [
            {
                ...baseGridPoints[0],
                import_cost_sek: dsCost / 2 - 0.5,
                export_revenue_sek: 0,
                ds_electricity_cost_sek: dsCost / 2 - 0.5,
                ds_wear_cost_sek: 0.5,
                grid_only_wear_cost_sek: 0,
                ds_cost_sek: dsCost / 2,
                grid_only_cost_sek: gridCost / 2,
                cumulative_ds_cost_sek: dsCost / 2,
                cumulative_grid_only_cost_sek: gridCost / 2,
            },
            {
                ...baseGridPoints[1],
                import_cost_sek: dsCost / 2 - 0.5,
                export_revenue_sek: 0,
                ds_electricity_cost_sek: dsCost / 2 - 0.5,
                ds_wear_cost_sek: 0.5,
                grid_only_wear_cost_sek: 0,
                ds_cost_sek: dsCost / 2,
                grid_only_cost_sek: gridCost / 2,
                cumulative_ds_cost_sek: dsCost,
                cumulative_grid_only_cost_sek: gridCost,
            },
        ],
        segments: [
            {
                start: '2026-10-05T00:00:00+02:00',
                end: '2026-10-05T02:00:00+02:00',
                points: Array.from({ length: 9 }, (_, index) => ({
                    at: `2026-10-05T${String(Math.floor(index / 4)).padStart(2, '0')}:${String((index % 4) * 15).padStart(2, '0')}:00+02:00`,
                    cumulative_ds_cost_sek: (dsCost * index) / 8,
                    cumulative_grid_only_cost_sek: (gridCost * index) / 8,
                })),
            },
        ],
    })
    const gapComparison: GridOnlyComparison = {
        status: 'partial',
        reason: 'partial_coverage',
        method_version: 'grid-only-bill-v1',
        coverage: {
            covered_slots: 3,
            total_slots: 4,
            excluded_slots: 1,
            water_unmeasured_slots: 0,
            water_unmeasured_hours: 0,
        },
        time_axis: axis,
        excluded_spans: [
            {
                start: '2026-10-05T00:15:00+02:00',
                end: '2026-10-05T00:30:00+02:00',
                slots: 1,
                reason: 'unknown_component',
                component: 'ev',
            },
        ],
        through: '2026-10-05T01:00:00+02:00',
        grid_only_cost_sek: 3,
        grid_only_wear_cost_sek: 0,
        ds_electricity_cost_sek: 1.5,
        ds_wear_cost_sek: 0.5,
        ds_cost_sek: 2,
        saving_sek: 1,
        points: [
            {
                start: '2026-10-05T00:00:00+02:00',
                end: '2026-10-05T01:00:00+02:00',
                import_cost_sek: 1.5,
                export_revenue_sek: 0,
                ds_cost_sek: 2,
                grid_only_cost_sek: 3,
                ds_electricity_cost_sek: 1.5,
                ds_wear_cost_sek: 0.5,
                grid_only_wear_cost_sek: 0,
                cumulative_ds_cost_sek: 2,
                cumulative_grid_only_cost_sek: 3,
            },
        ],
        segments: [
            {
                start: '2026-10-05T00:00:00+02:00',
                end: '2026-10-05T00:15:00+02:00',
                points: [
                    { at: '2026-10-05T00:00:00+02:00', cumulative_ds_cost_sek: 0, cumulative_grid_only_cost_sek: 0 },
                    { at: '2026-10-05T00:15:00+02:00', cumulative_ds_cost_sek: 1, cumulative_grid_only_cost_sek: 1.5 },
                ],
            },
            {
                start: '2026-10-05T00:30:00+02:00',
                end: '2026-10-05T01:00:00+02:00',
                points: [
                    { at: '2026-10-05T00:30:00+02:00', cumulative_ds_cost_sek: 1, cumulative_grid_only_cost_sek: 1.5 },
                    {
                        at: '2026-10-05T00:45:00+02:00',
                        cumulative_ds_cost_sek: 1.5,
                        cumulative_grid_only_cost_sek: 2.25,
                    },
                    { at: '2026-10-05T01:00:00+02:00', cumulative_ds_cost_sek: 2, cumulative_grid_only_cost_sek: 3 },
                ],
            },
        ],
    }
    const unavailableComparison: GridOnlyComparison = {
        status: 'unavailable',
        reason: 'no_usable_observations',
        method_version: 'grid-only-bill-v1',
        coverage: {
            covered_slots: 0,
            total_slots: 4,
            excluded_slots: 4,
            water_unmeasured_slots: 0,
            water_unmeasured_hours: 0,
        },
        time_axis: axis,
    }
    const fallBackComparison: GridOnlyComparison = {
        status: 'partial',
        reason: 'partial_coverage',
        method_version: 'grid-only-bill-v1',
        coverage: {
            covered_slots: 8,
            total_slots: 100,
            excluded_slots: 92,
            water_unmeasured_slots: 0,
            water_unmeasured_hours: 0,
        },
        time_axis: {
            timezone: displayTimeZone(),
            start: '2026-10-25T00:00:00+02:00',
            end: '2026-10-26T00:00:00+01:00',
        },
        through: '2026-10-25T03:00:00+01:00',
        grid_only_cost_sek: 10,
        grid_only_wear_cost_sek: 0,
        ds_electricity_cost_sek: 7,
        ds_wear_cost_sek: 1,
        ds_cost_sek: 8,
        saving_sek: 2,
        points: [
            {
                start: '2026-10-25T02:00:00+02:00',
                end: '2026-10-25T02:00:00+01:00',
                import_cost_sek: 3.5,
                export_revenue_sek: 0,
                ds_electricity_cost_sek: 3.5,
                ds_wear_cost_sek: 0.5,
                grid_only_wear_cost_sek: 0,
                ds_cost_sek: 4,
                grid_only_cost_sek: 5,
                cumulative_ds_cost_sek: 4,
                cumulative_grid_only_cost_sek: 5,
            },
            {
                start: '2026-10-25T02:00:00+01:00',
                end: '2026-10-25T03:00:00+01:00',
                import_cost_sek: 3.5,
                export_revenue_sek: 0,
                ds_electricity_cost_sek: 3.5,
                ds_wear_cost_sek: 0.5,
                grid_only_wear_cost_sek: 0,
                ds_cost_sek: 4,
                grid_only_cost_sek: 5,
                cumulative_ds_cost_sek: 8,
                cumulative_grid_only_cost_sek: 10,
            },
        ],
        segments: [
            {
                start: '2026-10-25T02:00:00+02:00',
                end: '2026-10-25T03:00:00+01:00',
                points: [
                    { at: '2026-10-25T02:00:00+02:00', cumulative_ds_cost_sek: 0, cumulative_grid_only_cost_sek: 0 },
                    { at: '2026-10-25T02:15:00+02:00', cumulative_ds_cost_sek: 1, cumulative_grid_only_cost_sek: 1.25 },
                    { at: '2026-10-25T02:30:00+02:00', cumulative_ds_cost_sek: 2, cumulative_grid_only_cost_sek: 2.5 },
                    { at: '2026-10-25T02:45:00+02:00', cumulative_ds_cost_sek: 3, cumulative_grid_only_cost_sek: 3.75 },
                    { at: '2026-10-25T02:00:00+01:00', cumulative_ds_cost_sek: 4, cumulative_grid_only_cost_sek: 5 },
                    { at: '2026-10-25T02:15:00+01:00', cumulative_ds_cost_sek: 5, cumulative_grid_only_cost_sek: 6.25 },
                    { at: '2026-10-25T02:30:00+01:00', cumulative_ds_cost_sek: 6, cumulative_grid_only_cost_sek: 7.5 },
                    { at: '2026-10-25T02:45:00+01:00', cumulative_ds_cost_sek: 7, cumulative_grid_only_cost_sek: 8.75 },
                    { at: '2026-10-25T03:00:00+01:00', cumulative_ds_cost_sek: 8, cumulative_grid_only_cost_sek: 10 },
                ],
            },
        ],
    }
    const partialComparison: GridOnlyComparison = {
        ...completeComparison(8, 10),
        partial_spans: [
            {
                start: '2026-10-05T00:30:00+02:00',
                end: '2026-10-05T01:30:00+02:00',
                slots: 4,
                reason: 'unmeasured_component',
                component: 'ev',
            },
        ],
    }
    const costChartFixtures: { label: string; comparison: GridOnlyComparison }[] = [
        { label: 'Complete · positive difference', comparison: completeComparison(8, 10) },
        { label: 'Complete · negative difference', comparison: completeComparison(10, 8) },
        { label: 'Partial · excluded span band', comparison: gapComparison },
        { label: 'Included · unmeasured device band', comparison: partialComparison },
        { label: 'Unavailable · no usable inputs', comparison: unavailableComparison },
        { label: 'Fall-back · repeated 02:00 offsets', comparison: fallBackComparison },
    ]

    const costSeriesFixture = (comparison: GridOnlyComparison): CostSeriesResponse => ({
        period: 'today',
        start_date: '2026-10-05',
        end_date: '2026-10-05',
        bucket: 'hour',
        points: costPoints,
        grid_only_comparison: comparison,
    })
    const rangeFixture: RangeData = {
        import_cost_sek: 148.9,
        avg_import_spot_sek_kwh: 1.86,
        avg_import_price_sek_kwh: 3.08,
        export_revenue_sek: 0.2,
        grid_charge_cost_sek: 83.5,
        fixed_fees_sek: 23.9,
        net_cost_sek: 172.6,
        battery_wear_cost_sek: 3,
        net_cost_incl_wear_sek: 175.6,
        grid_import_kwh: 48.4,
        grid_export_kwh: 0.1,
        battery_charge_kwh: 22.5,
        battery_discharge_kwh: 8,
        ev_charging_kwh: 12,
        ev_cost_sek: 18.4,
        ev_solar_share: 0.4,
        ev_unmeasured_slots: 0,
    }
    const noopSelect = () => undefined
    const cardView = (props: Partial<React.ComponentProps<typeof GridFinancialView>>) => (
        <GridFinancialView
            period="today"
            startDate=""
            endDate=""
            basePeriod="today"
            loading={false}
            fetchError={null}
            rangeData={rangeFixture}
            costSeries={costSeriesFixture(completeComparison(8, 10))}
            costSeriesError={false}
            benchmark={null}
            netCost={null}
            importKwh={null}
            exportKwh={null}
            hasEvCharger
            config={null}
            onSelectPreset={noopSelect}
            onApplyCustom={noopSelect}
            {...props}
        />
    )
    const gridFinancialFixtures: { label: string; view: React.ReactNode }[] = [
        { label: 'Paying · saving against grid-only', view: cardView({}) },
        {
            label: 'Earning · partial coverage',
            view: cardView({
                rangeData: {
                    ...rangeFixture,
                    net_cost_sek: -12.4,
                    net_cost_incl_wear_sek: -9.4,
                    ev_charging_kwh: 0,
                    ev_cost_sek: 0,
                    ev_unmeasured_slots: 6,
                },
                costSeries: costSeriesFixture(gapComparison),
            }),
        },
        {
            label: 'No comparison · no EV · loading',
            view: cardView({
                hasEvCharger: false,
                loading: true,
                rangeData: { ...rangeFixture, ev_charging_kwh: 0, ev_cost_sek: 0 },
                costSeries: costSeriesFixture(unavailableComparison),
            }),
        },
    ]

    return (
        <main className="mx-auto max-w-6xl px-6 py-10 space-y-12">
            {/* Header */}
            <header className="flex items-center justify-between">
                <div>
                    <h1 className="text-4xl font-bold text-text">Darkstar Design System</h1>
                    <p className="text-muted text-lg mt-2">Visual reference &amp; component showcase</p>
                </div>
                <ThemeToggle />
            </header>

            {/* Color Palette */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">Color Palette</h2>
                <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4">
                    {[
                        { name: 'Accent', var: '--color-accent', hex: '#FFCE59' },
                        { name: 'Good', var: '--color-good', hex: '#1FB256' },
                        { name: 'Warn', var: '--color-warn', hex: '#F59E0B' },
                        { name: 'Bad', var: '--color-bad', hex: '#F15132' },
                        { name: 'Water', var: '--color-water', hex: '#4EA8DE' },
                        { name: 'House', var: '--color-house', hex: '#A855F7' },
                        { name: 'Peak', var: '--color-peak', hex: '#EC4899' },
                        { name: 'Night', var: '--color-night', hex: '#06B6D4' },
                        { name: 'Grid', var: '--color-grid', hex: '#64748B' },
                        { name: 'Neutral', var: '--color-neutral', hex: '#989FA5' },
                        { name: 'AI', var: '--color-ai', hex: '#8B5CF6' },
                    ].map((color) => (
                        <div key={color.name} className="rounded-ds-md overflow-hidden shadow-float bg-surface">
                            <div className="h-16" style={{ backgroundColor: `rgb(var(${color.var}))` }} />
                            <div className="p-2">
                                <div className="text-sm font-medium text-text">{color.name}</div>
                                <div className="text-xs text-muted font-mono">{color.hex}</div>
                            </div>
                        </div>
                    ))}
                </div>

                <h3 className="text-lg font-medium text-text mt-6 mb-3">Surface Colors</h3>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    {[
                        { name: 'Canvas', var: '--color-canvas' },
                        { name: 'Surface', var: '--color-surface' },
                        { name: 'Surface2', var: '--color-surface2' },
                        { name: 'Line', var: '--color-line' },
                    ].map((color) => (
                        <div
                            key={color.name}
                            className="h-20 rounded-ds-md border border-line flex items-center justify-center"
                            style={{ backgroundColor: `rgb(var(${color.var}))` }}
                        >
                            <span className="text-sm font-medium text-text">{color.name}</span>
                        </div>
                    ))}
                </div>
            </section>

            {/* Typography */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">Typography</h2>
                <div className="space-y-3 bg-surface p-6 rounded-ds-lg">
                    <div className="text-4xl">text-4xl (28px) — Page Titles</div>
                    <div className="text-3xl">text-3xl (24px) — Section Headers</div>
                    <div className="text-2xl">text-2xl (18px) — Subsections</div>
                    <div className="text-xl">text-xl (16px) — Large Body</div>
                    <div className="text-lg">text-lg (14px) — Body Text</div>
                    <div className="text-md">text-md (13px) — Secondary</div>
                    <div className="text-base">text-base (12px) — Small Body</div>
                    <div className="text-sm">text-sm (11px) — Labels</div>
                    <div className="text-xs">text-xs (10px) — Micro</div>
                </div>
            </section>

            {/* Buttons */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">Buttons</h2>
                <div className="flex flex-wrap gap-4 items-center">
                    <button className="btn btn-primary">Primary</button>
                    <button className="btn btn-secondary">Secondary</button>
                    <button className="btn btn-danger">Danger</button>
                    <button className="btn btn-ghost">Ghost</button>
                    <button className="btn btn-primary btn-pill">Pill Primary</button>
                    <button className="btn btn-ghost btn-pill">Pill Ghost</button>
                </div>
                <div className="flex flex-wrap gap-4 items-center mt-4">
                    <button className="btn btn-primary" disabled>
                        Disabled Primary
                    </button>
                    <button className="btn btn-secondary" disabled>
                        Disabled Secondary
                    </button>
                    <button className="btn btn-ghost" disabled>
                        Disabled Ghost
                    </button>
                </div>
                <div className="mt-4">
                    <p className="text-sm text-muted mb-2">Dynamic color (using CSS custom property):</p>
                    <button
                        className="btn btn-pill btn-dynamic"
                        style={{ '--btn-bg': 'rgb(var(--color-water))', '--btn-text': '#fff' } as React.CSSProperties}
                    >
                        Custom Water Color
                    </button>
                </div>
            </section>

            {/* Banners */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">Banners / Alerts</h2>
                <div className="space-y-2">
                    <Banner variant="info">
                        <span>ℹ️</span>
                        <span>Info Banner — Neutral information message</span>
                    </Banner>
                    <Banner variant="success">
                        <span>✅</span>
                        <span>Success Banner — Action completed successfully</span>
                    </Banner>
                    <Banner variant="warning">
                        <span>⚠️</span>
                        <span>Warning Banner — Requires attention</span>
                    </Banner>
                    <Banner variant="error">
                        <span>❌</span>
                        <span>Error Banner — Critical issue detected</span>
                    </Banner>
                    <Banner variant="purple">
                        <span>👻</span>
                        <span>Purple Banner — Special mode (shadow mode)</span>
                    </Banner>
                </div>
            </section>

            {/* Badges */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">Badges</h2>
                <div className="flex flex-wrap gap-3 items-center">
                    <Badge variant="accent">Accent</Badge>
                    <Badge variant="good">Good</Badge>
                    <Badge variant="warn">Warning</Badge>
                    <Badge variant="bad">Error</Badge>
                    <Badge variant="muted">Muted</Badge>
                </div>
            </section>

            {/* Form Elements */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">Form Elements</h2>
                <div className="grid md:grid-cols-2 gap-6">
                    <div>
                        <label className="block text-sm text-muted mb-2">Text Input</label>
                        <input type="text" className="input" placeholder="Enter value..." />
                    </div>
                    <div>
                        <label className="block text-sm text-muted mb-2">Number Input</label>
                        <input type="number" className="input" placeholder="0" />
                    </div>
                    <div>
                        <label className="block text-sm text-muted mb-2">Toggle Switch</label>
                        <div className="flex items-center gap-3">
                            <Switch checked={toggleActive} onCheckedChange={setToggleActive} />
                            <span className="text-sm text-text">{toggleActive ? 'On' : 'Off'}</span>
                        </div>
                    </div>
                    <div>
                        <label className="block text-sm text-muted mb-2">
                            SoC Stepper (<code>.soc-stepper</code>) — ±15%, tap value to type
                        </label>
                        <div className="inline-flex items-center rounded px-1.5 py-1 bg-surface2/50 border border-line/50">
                            <SocStepper
                                value={stepperValue}
                                min={10}
                                max={100}
                                onChange={setStepperValue}
                                label="Example target"
                            />
                        </div>
                    </div>
                    <div>
                        <label className="block text-sm text-muted mb-2">
                            Quick Action (<code>.qa-btn</code> + <code>.qa-popover</code>) — tap to open settings
                        </label>
                        <div className="flex flex-wrap gap-2">
                            <QuickAction
                                label="Top Up"
                                icon={BatteryCharging}
                                tone="good"
                                title="Battery Top Up"
                                active={false}
                                value={`${stepperValue}%`}
                            >
                                {(close) => (
                                    <>
                                        <QuickActionSection label="Charge battery to">
                                            <QuickActionChips
                                                label="Example target"
                                                options={[40, 60, 80, 100].map((v) => ({ value: v, label: `${v}%` }))}
                                                value={stepperValue}
                                                onChange={setStepperValue}
                                            />
                                        </QuickActionSection>
                                        <button type="button" className="qa-submit" onClick={close}>
                                            Start
                                        </button>
                                    </>
                                )}
                            </QuickAction>
                            <QuickAction
                                label="Boost"
                                icon={Flame}
                                tone="water"
                                title="Water Heater Boost"
                                active
                                value="42:10"
                            >
                                {(close) => (
                                    <button type="button" className="qa-submit" data-variant="stop" onClick={close}>
                                        Stop Boost
                                    </button>
                                )}
                            </QuickAction>
                        </div>
                    </div>
                </div>
            </section>

            {/* Loading States */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">Loading States</h2>
                <div className="flex items-center gap-8">
                    <div>
                        <div className="text-sm text-muted mb-2">Spinner</div>
                        <div className="spinner" />
                    </div>
                    <div className="flex-1">
                        <div className="text-sm text-muted mb-2">Skeleton</div>
                        <div className="skeleton h-8 w-full" />
                    </div>
                    <div className="flex-1">
                        <div className="text-sm text-muted mb-2">Progress Bar ({progressValue}%)</div>
                        <div className="progress-bar">
                            <div className="progress-bar-fill" style={{ width: `${progressValue}%` }} />
                        </div>
                        <input
                            type="range"
                            min="0"
                            max="100"
                            value={progressValue}
                            onChange={(e) => setProgressValue(Number(e.target.value))}
                            className="slider mt-2"
                        />
                    </div>
                </div>
            </section>

            {/* Data Visualization */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">Data Visualization</h2>
                <div className="grid md:grid-cols-2 gap-6">
                    <div className="bg-surface p-4 rounded-ds-lg">
                        <div className="text-sm text-muted mb-3">Mini-Bar Chart (Solar)</div>
                        <div className="flex items-center gap-4">
                            <div className="mini-bars">
                                {[40, 55, 75, 90, 100, 85, 70, 45].map((h, i) => (
                                    <div
                                        key={i}
                                        className="mini-bar"
                                        style={{ height: `${h}%`, background: 'rgb(var(--color-accent))' }}
                                    />
                                ))}
                            </div>
                            <span className="font-mono font-bold text-accent">4.2kW</span>
                        </div>
                    </div>
                    <div className="bg-surface p-4 rounded-ds-lg">
                        <div className="text-sm text-muted mb-3">Mini-Bar Chart (Battery)</div>
                        <div className="flex items-center gap-4">
                            <div className="mini-bars">
                                {[60, 65, 70, 75, 80, 82, 85, 85].map((h, i) => (
                                    <div
                                        key={i}
                                        className="mini-bar"
                                        style={{ height: `${h}%`, background: 'rgb(var(--color-good))' }}
                                    />
                                ))}
                            </div>
                            <span className="font-mono font-bold text-good">85%</span>
                        </div>
                    </div>
                </div>
            </section>

            {/* Price Outlook Showcase */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">Price Bars (7-Day Price Outlook)</h2>
                <div className="grid md:grid-cols-2 gap-6">
                    <div className="bg-surface p-4 rounded-ds-lg flex flex-col gap-3">
                        <div className="text-sm text-muted">Varied week (reference line, half cells, today marked)</div>
                        <PriceOutlookLeds
                            days={DEMO_OUTLOOK_DAYS}
                            referenceAvg={0.7}
                            caption="7-day price outlook"
                            unit="/kWh"
                            tooltipFor={(d) => `${d.day_label}: ${d.avg_spot_p50.toFixed(2)}`}
                            onShowTooltip={() => {}}
                            onHideTooltip={() => {}}
                        />
                    </div>
                    <div className="bg-surface p-4 rounded-ds-lg flex flex-col gap-3">
                        <div className="text-sm text-muted">Loading skeleton</div>
                        <PriceOutlookLeds
                            days={null}
                            caption="7-day price outlook"
                            unit="/kWh"
                            tooltipFor={() => ''}
                            onShowTooltip={() => {}}
                            onHideTooltip={() => {}}
                        />
                    </div>
                </div>
            </section>

            {/* Battery Stack Showcase */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">Battery Stack</h2>
                <div className="bg-surface p-4 rounded-ds-lg flex flex-col gap-3 max-w-xl">
                    <div className="text-sm text-muted">
                        Capacity split into held-back layers; tinted zones, solid fill up to the current SoC, gold
                        target tick and a text-coloured floor tick.
                    </div>
                    <div className="battery-stack">
                        <div className="battery-stack-track">
                            {(
                                [
                                    ['--color-muted', 15, 100],
                                    ['--color-warn', 20, 40],
                                    ['--color-night', 5, 0],
                                    ['--color-ai', 20, 0],
                                    ['--color-good', 40, 0],
                                ] as const
                            ).map(([color, width, fill]) => (
                                <div
                                    key={color}
                                    className="battery-stack-zone"
                                    style={
                                        { width: `${width}%`, '--zone-color': `var(${color})` } as React.CSSProperties
                                    }
                                >
                                    <div className="battery-stack-fill" style={{ width: `${fill}%` }} />
                                </div>
                            ))}
                        </div>
                        <div className="battery-stack-marker bg-accent" style={{ left: '45%' }} />
                        <div className="battery-stack-marker bg-text" style={{ left: '60%' }} />
                    </div>
                    <div className="flex flex-wrap gap-4 text-xs text-muted">
                        {(
                            [
                                ['--color-muted', 'Min SoC'],
                                ['--color-warn', 'Deficit'],
                                ['--color-night', 'Weather'],
                                ['--color-ai', 'Price'],
                                ['--color-good', 'Tradable'],
                            ] as const
                        ).map(([color, label]) => (
                            <span key={label} className="flex items-center gap-1.5">
                                <span
                                    className="battery-stack-swatch"
                                    style={{ '--zone-color': `var(${color})` } as React.CSSProperties}
                                />
                                {label}
                            </span>
                        ))}
                    </div>
                </div>
            </section>

            {/* Cost Chart Showcase */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">Cost Chart</h2>
                <p className="text-muted text-sm mb-4">
                    The body of the Grid &amp; Financial card: a corner-ticked frame holding a header line (title and
                    legend, replaced by the readout while scrubbing), the inset plot with the solid DS line, the dashed
                    grid-only line, the gradient between them in the DS line's tone and faint import bars at the bottom.
                    Hover, touch-drag or focus a bucket to scrub.
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {costChartFixtures.map(({ label, comparison }) => (
                        <div key={label} className="bg-surface p-4 rounded-ds-lg flex flex-col h-64">
                            <div className="text-xs text-muted mb-2">{label}</div>
                            <CornerFrame className="flex min-h-0 flex-1 flex-col p-2.5">
                                <CostSeriesChart loading={false} series={costSeriesFixture(comparison)} />
                            </CornerFrame>
                        </div>
                    ))}
                </div>
            </section>

            {/* Grid & Financial Card Showcase */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">Grid &amp; Financial Card</h2>
                <p className="text-muted text-sm mb-4">
                    Header with the timeframe dropdown and the Chart / Ledger toggle, a KPI strip (net cost, DS versus
                    grid-only with a savings chip, import / export with a 12-cell LED bar), the chart or ledger body,
                    footer pills (SPOT and ALL-IN are averages of imported energy, EV opens the drawer) and DETAILS,
                    which slides the audit drawer up inside the card. The timeframe menu is not clipped by the card.
                    Static fixtures; the buttons work, the data does not change.
                </p>
                <div className="flex flex-wrap gap-ds-6">
                    {gridFinancialFixtures.map(({ label, view }) => (
                        <div key={label} className="w-full max-w-[360px]">
                            <div className="mb-2 text-xs font-bold uppercase tracking-wider text-muted">{label}</div>
                            <div className="h-[560px]">{view}</div>
                        </div>
                    ))}
                </div>
            </section>

            {/* Fuse telemetry */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">Fuse Telemetry</h2>
                <p className="text-muted text-sm mb-4">
                    Industrial LED telemetry per protection point: one 20-cell bar per phase. Cells 0 to 13 cover the
                    fuse rating (lime), the outlined cell is the threshold, the five cells after it are the overload
                    zone (coral when lit); the small tick is the ramp-up target. The track under each bar is the
                    estimated fuse heat and turns amber with a hazard hatch from the point's heat action level. The
                    header shows OK, STALE or a hazard badge for heat and overload. Chips list the controlled devices:
                    amber when throttled or cut, a green dot when running. Glow only in dark mode.
                </p>
                <div className="flex flex-wrap gap-ds-6">
                    {TELEMETRY_STATES.map(({ title, status }) => (
                        <div key={title} data-testid={`telemetry-showcase-${title}`}>
                            <div className="mb-2 text-xs font-bold uppercase tracking-wider text-muted">{title}</div>
                            <div className="w-[520px]">
                                <LoadBalancerCard status={status} />
                            </div>
                        </div>
                    ))}
                </div>
            </section>

            {/* Executor load balancer panel */}
            <section data-testid="showcase-executor">
                <h2 className="text-2xl font-semibold text-text mb-4">Executor Load Balancer Panel</h2>
                <p className="text-muted text-sm mb-4">
                    One panel per balancer: state badge and freshness, a plain-language reason, LED telemetry and
                    history chart per protection point (phase identity colours L1 cyan, L2 violet, L3 pink; status shown
                    by zones: coral above the rating, a faint gold band between the ramp-up target and the rating; heat
                    strip coral from the point's action level), the device actions lanes and the give-way chips with
                    their reasons. Hover or touch a chart for the crosshair; hover, focus or tap a chip for its reason.
                </p>
                <div className="space-y-ds-6">
                    {panels.map((panel) => (
                        <div key={panel.key} data-testid={`panel-showcase-${panel.key}`}>
                            <div className="mb-2 text-xs font-bold uppercase tracking-wider text-muted">
                                {panel.title}
                            </div>

                            <LoadBalancerPanel
                                status={panel.status}
                                history={panel.history}
                                hours={panelHours}
                                onHoursChange={setPanelHours}
                                nowMs={historyNow}
                                axisEndMs={historyNow}
                                ageSeconds={6}
                                feedStale={false}
                                order={panel.key === 'disabled' ? null : PANEL_ORDER}
                                timeZone={displayTimeZone()}
                            />
                        </div>
                    ))}
                </div>
            </section>

            {/* Live Chart.js Example */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">📈 Chart.js — Live Example</h2>
                <p className="text-muted text-sm mb-4">
                    This is the actual ChartCard component used throughout Darkstar.
                </p>
                <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                    <ChartCard day="today" />
                </div>
            </section>

            {/* Power Flow Visualization */}
            <section className="space-y-4">
                <div>
                    <h2 className="text-2xl font-semibold text-text mb-1">⚡ Power Flow Visualization</h2>
                    <p className="text-muted text-sm">
                        Industrial telemetry schematic with C-brackets, 16-cell LED bars, unified bus, and animated flow
                        dots.
                    </p>
                </div>

                {(() => {
                    const showcaseConfig = {
                        system: {
                            has_solar: true,
                            has_battery: true,
                            has_water_heater: true,
                            has_ev_charger: true,
                            solar_arrays: [{ name: 'Main Array', kwp: 6.0 }],
                            grid: { max_power_kw: 12.0, nominal_voltage_v: 230 },
                        },
                        water_heaters: [{ id: 'main_tank', name: 'Main Tank', enabled: true, power_kw: 3.0 }],
                        ev_chargers: [
                            {
                                id: 'ev1',
                                name: 'Tesla Model Y',
                                enabled: true,
                                rated_power_kw: 11.0,
                                battery_capacity_kwh: 75,
                                min_soc_percent: 10,
                                target_soc_percent: 80,
                                sensor: '',
                                type: 'current',
                                max_current_a: 16,
                                phases: [1, 2, 3],
                            },
                        ],
                    } as unknown as ConfigResponse

                    const batteryDischargeData: PowerFlowData = {
                        solar: { kw: 0.1, todayKwh: 0.1 },
                        battery: { kw: 2.9, soc: 52 },
                        grid: { kw: 0.0, importKwh: 42.1 },
                        house: { kw: 2.9, todayKwh: 22.9 },
                        water: { kw: 0.0 },
                        ev: { kw: 0.0 },
                        evPluggedIn: true,
                        evChargers: [{ id: 'ev1', name: 'Tesla Model Y', kw: 0.0, soc: 69, pluggedIn: true }],
                    }

                    const bentoScenarios: { title: string; subtitle: string; data: PowerFlowData }[] = [
                        {
                            title: 'Battery Discharge → House (Bento Width)',
                            subtitle: '2.9 kW discharge from battery to base load with EV connected idle',
                            data: batteryDischargeData,
                        },
                        {
                            title: 'Sunny PV Surplus',
                            subtitle: '5.4 kW PV feeding House, charging Battery (-2.2 kW), exporting Grid (-1.8 kW)',
                            data: {
                                solar: { kw: 5.4, todayKwh: 18.7 },
                                battery: { kw: -2.2, soc: 68 },
                                grid: { kw: -1.8, exportKwh: 6.4 },
                                house: { kw: 1.4, todayKwh: 11.2 },
                                water: { kw: 0.0 },
                                ev: { kw: 0.0 },
                                evPluggedIn: false,
                                evChargers: [{ id: 'ev1', name: 'Tesla Model Y', kw: 0.0, soc: 69, pluggedIn: false }],
                            },
                        },
                        {
                            title: 'Grid Import + EV Charging + Water Heating',
                            subtitle: '9.8 kW grid import driving House, Water Heater, and active EV charge',
                            data: {
                                solar: { kw: 0.0, todayKwh: 4.1 },
                                battery: { kw: 0.0, soc: 24 },
                                grid: { kw: 9.8, importKwh: 28.5 },
                                house: { kw: 1.6, todayKwh: 19.4 },
                                water: { kw: 2.2, todayKwh: 4.8 },
                                ev: { kw: 6.0 },
                                evPluggedIn: true,
                                evChargers: [{ id: 'ev1', name: 'Tesla Model Y', kw: 6.0, soc: 49, pluggedIn: true }],
                                evChargerStatuses: [
                                    { id: 'ev1', name: 'Tesla Model Y', target_soc_percent: 80, manual_charge: null },
                                ],
                            },
                        },
                        {
                            title: 'Idle / Standby',
                            subtitle: 'Zero active power flow, battery holding 52%, EV unplugged away',
                            data: {
                                solar: { kw: 0.0, todayKwh: 0.0 },
                                battery: { kw: 0.0, soc: 52 },
                                grid: { kw: 0.0, importKwh: 12.3 },
                                house: { kw: 0.0, todayKwh: 8.6 },
                                water: { kw: 0.0 },
                                ev: { kw: 0.0 },
                                evPluggedIn: false,
                                evChargers: [{ id: 'ev1', name: 'Tesla Model Y', kw: 0.0, soc: 69, pluggedIn: false }],
                            },
                        },
                    ]

                    return (
                        <div className="space-y-6">
                            <div className="relative overflow-hidden bg-surface rounded-ds-lg p-4 shadow-float max-w-[920px]">
                                <div className="relative z-10 text-xs font-medium text-muted uppercase tracking-wider mb-3">
                                    Wide Layout — Battery Discharge → House
                                </div>
                                <PowerFlowCard data={batteryDischargeData} systemConfig={showcaseConfig} />
                            </div>

                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 max-w-[960px]">
                                {bentoScenarios.map((scenario) => (
                                    <div
                                        key={scenario.title}
                                        className="relative overflow-hidden bg-surface rounded-ds-lg p-3 shadow-float w-full max-w-[468px]"
                                    >
                                        <div className="relative z-10 mb-2 px-1">
                                            <div className="text-xs font-semibold text-text">{scenario.title}</div>
                                            <div className="text-[11px] text-muted">{scenario.subtitle}</div>
                                        </div>
                                        <PowerFlowCard data={scenario.data} systemConfig={showcaseConfig} />
                                    </div>
                                ))}
                            </div>
                        </div>
                    )
                })()}
            </section>

            {/* Animation Examples */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">✨ Animation Examples</h2>
                <p className="text-muted text-sm mb-4">CSS animations available in the design system.</p>
                <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-6">
                    {/* Pulse */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float text-center">
                        <div className="w-12 h-12 mx-auto mb-3 rounded-full bg-accent animate-pulse" />
                        <div className="text-sm font-medium text-text">Pulse</div>
                        <code className="text-xs text-muted">.animate-pulse</code>
                    </div>

                    {/* Bounce */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float text-center">
                        <div className="w-12 h-12 mx-auto mb-3 rounded-full bg-good animate-bounce" />
                        <div className="text-sm font-medium text-text">Bounce</div>
                        <code className="text-xs text-muted">.animate-bounce</code>
                    </div>

                    {/* Glow */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float text-center">
                        <div className="w-12 h-12 mx-auto mb-3 rounded-full bg-accent animate-glow" />
                        <div className="text-sm font-medium text-text">Glow</div>
                        <code className="text-xs text-muted">.animate-glow</code>
                    </div>

                    {/* Spinner */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float text-center">
                        <div
                            className="spinner mx-auto mb-3"
                            style={{ width: '3rem', height: '3rem', borderWidth: '4px' }}
                        />
                        <div className="text-sm font-medium text-text">Spinner</div>
                        <code className="text-xs text-muted">.spinner</code>
                    </div>

                    {/* Skeleton */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <div className="text-sm font-medium text-text mb-2">Skeleton Loading</div>
                        <div className="space-y-2">
                            <div className="skeleton h-4 w-3/4" />
                            <div className="skeleton h-4 w-1/2" />
                            <div className="skeleton h-4 w-full" />
                        </div>
                        <code className="text-xs text-muted mt-2 block">.skeleton</code>
                    </div>

                    {/* Mini Bars Animation */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <div className="text-sm font-medium text-text mb-2">Mini Bar Animation</div>
                        <div className="mini-bars">
                            {[40, 60, 80, 100, 80, 60, 40, 20].map((h, i) => (
                                <div
                                    key={i}
                                    className="mini-bar animate-pulse"
                                    style={{
                                        height: `${h}%`,
                                        background: 'rgb(var(--color-accent))',
                                        animationDelay: `${i * 0.1}s`,
                                    }}
                                />
                            ))}
                        </div>
                        <code className="text-xs text-muted mt-2 block">.mini-bars</code>
                    </div>

                    {/* Button Glow */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float text-center">
                        <button className="btn btn-primary animate-glow mb-2">Glowing Button</button>
                        <div className="text-sm font-medium text-text">Button Glow</div>
                        <code className="text-xs text-muted">.btn + .animate-glow</code>
                    </div>

                    {/* Progress Animation */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <div className="text-sm font-medium text-text mb-2">Animated Progress</div>
                        <div className="progress-bar">
                            <div
                                className="progress-bar-fill"
                                style={{
                                    width: '75%',
                                    animation: 'skeleton-shimmer 1.5s infinite',
                                    background:
                                        'linear-gradient(90deg, rgb(var(--color-accent)), rgb(var(--color-accent2)), rgb(var(--color-accent)))',
                                    backgroundSize: '200% 100%',
                                }}
                            />
                        </div>
                        <code className="text-xs text-muted mt-2 block">.progress-bar</code>
                    </div>
                </div>
            </section>

            {/* Metric Cards */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">Metric Cards</h2>
                <div className="grid md:grid-cols-3 gap-4">
                    {[
                        { border: 'solar', label: 'Solar', value: '4.2 kW', sub: '+12% today' },
                        { border: 'battery', label: 'Battery', value: '78%', sub: 'Target: 85%' },
                        { border: 'house', label: 'House Load', value: '1.8 kW', sub: 'Avg: 2.1 kW' },
                        { border: 'water', label: 'Water', value: '2.4 kWh', sub: 'Today' },
                        { border: 'grid', label: 'Grid', value: '-0.5 kW', sub: 'Exporting' },
                        { border: 'bad', label: 'Error', value: '3', sub: 'Issues detected' },
                    ].map((card) => (
                        <div
                            key={card.border}
                            className={`metric-card-border metric-card-border-${card.border} bg-surface p-4`}
                        >
                            <div className="text-xs text-muted uppercase tracking-wider">{card.label}</div>
                            <div className="text-2xl font-bold text-text mt-1">{card.value}</div>
                            <div className="text-xs text-muted mt-1">{card.sub}</div>
                        </div>
                    ))}
                </div>
            </section>

            {/* Border Radius */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">Border Radius</h2>
                <div className="flex gap-4 items-end">
                    {[
                        { name: 'sm', size: '8px' },
                        { name: 'md', size: '12px' },
                        { name: 'lg', size: '16px' },
                        { name: 'xl', size: '20px' },
                        { name: 'pill', size: '9999px' },
                    ].map((r) => (
                        <div key={r.name} className="text-center">
                            <div className={`w-16 h-16 bg-accent rounded-ds-${r.name}`} />
                            <div className="text-xs text-muted mt-2">{r.name}</div>
                            <div className="text-xs text-muted">{r.size}</div>
                        </div>
                    ))}
                </div>
            </section>

            {/* Spacing */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">Spacing Scale (4px grid)</h2>
                <div className="flex gap-4 items-end flex-wrap">
                    {[1, 2, 3, 4, 5, 6, 8, 10, 12].map((n) => (
                        <div key={n} className="text-center">
                            <div
                                className="bg-accent"
                                style={{
                                    width: `var(--space-${n})`,
                                    height: `var(--space-${n})`,
                                    minWidth: '4px',
                                    minHeight: '4px',
                                }}
                            />
                            <div className="text-xs text-muted mt-2">ds-{n}</div>
                        </div>
                    ))}
                </div>
            </section>

            {/* Side-by-Side Dark/Light Preview */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">Dark / Light Mode Comparison</h2>
                <div className="grid md:grid-cols-2 gap-6">
                    {/* Dark Mode Preview */}
                    <div className="rounded-ds-lg overflow-hidden" style={{ background: '#0f1216' }}>
                        <div className="px-4 py-3" style={{ background: '#14191f' }}>
                            <span className="text-sm font-semibold" style={{ color: '#e6e9ef' }}>
                                🌙 Dark Mode — Glow Buttons
                            </span>
                        </div>
                        <div className="p-4 space-y-2" style={{ background: '#14191f' }}>
                            <div
                                className="flex justify-between items-center p-3 rounded-lg"
                                style={{ background: '#181e25' }}
                            >
                                <span style={{ color: '#FFCE59' }}>☀️ Solar</span>
                                <span className="font-mono font-bold" style={{ color: '#FFCE59' }}>
                                    4.2kW
                                </span>
                            </div>
                            <div
                                className="flex justify-between items-center p-3 rounded-lg"
                                style={{ background: '#181e25' }}
                            >
                                <span style={{ color: '#1FB256' }}>🔋 Battery</span>
                                <span className="font-mono font-bold" style={{ color: '#1FB256' }}>
                                    85%
                                </span>
                            </div>
                            <div
                                className="flex justify-between items-center p-3 rounded-lg"
                                style={{ background: '#181e25' }}
                            >
                                <span style={{ color: '#A855F7' }}>🏠 House</span>
                                <span className="font-mono font-bold" style={{ color: '#e6e9ef' }}>
                                    1.8kW
                                </span>
                            </div>
                            <div
                                className="flex justify-between items-center p-3 rounded-lg"
                                style={{ background: '#181e25' }}
                            >
                                <span style={{ color: '#4EA8DE' }}>💧 Water</span>
                                <span className="font-mono font-bold" style={{ color: '#e6e9ef' }}>
                                    58°C
                                </span>
                            </div>
                            <div className="flex gap-2 pt-3">
                                <button
                                    style={{
                                        background: '#FFCE59',
                                        color: '#1a1d23',
                                        padding: '8px 16px',
                                        borderRadius: '8px',
                                        fontWeight: 600,
                                        fontSize: '11px',
                                        boxShadow: '0 0 16px rgba(255, 206, 89, 0.4), 0 0 32px rgba(255, 206, 89, 0.2)',
                                    }}
                                >
                                    ⚡ Boost
                                </button>
                                <button
                                    style={{
                                        background: '#989FA5',
                                        color: '#fff',
                                        padding: '8px 16px',
                                        borderRadius: '8px',
                                        fontWeight: 600,
                                        fontSize: '11px',
                                        boxShadow: '0 0 12px rgba(152, 159, 165, 0.3)',
                                    }}
                                >
                                    🏖️ Vacation
                                </button>
                            </div>
                        </div>
                    </div>

                    {/* Light Mode Preview */}
                    <div className="rounded-ds-lg overflow-hidden" style={{ background: '#DFDFDF' }}>
                        <div className="px-4 py-3" style={{ background: '#EFEFEF' }}>
                            <span className="text-sm font-semibold" style={{ color: '#2D2D2D' }}>
                                ☀️ Light Mode — Flat Buttons (TE Style)
                            </span>
                        </div>
                        <div className="p-4 space-y-2" style={{ background: '#EFEFEF' }}>
                            <div
                                className="flex justify-between items-center p-3 rounded-lg"
                                style={{ background: '#D0D0D0' }}
                            >
                                <span style={{ color: '#2D2D2D' }}>
                                    ☀️ <b style={{ color: '#b38b00' }}>Solar</b>
                                </span>
                                <span className="font-mono font-bold" style={{ color: '#2D2D2D' }}>
                                    4.2kW
                                </span>
                            </div>
                            <div
                                className="flex justify-between items-center p-3 rounded-lg"
                                style={{ background: '#D0D0D0' }}
                            >
                                <span style={{ color: '#2D2D2D' }}>
                                    🔋 <b style={{ color: '#1FB256' }}>Battery</b>
                                </span>
                                <span className="font-mono font-bold" style={{ color: '#2D2D2D' }}>
                                    85%
                                </span>
                            </div>
                            <div
                                className="flex justify-between items-center p-3 rounded-lg"
                                style={{ background: '#D0D0D0' }}
                            >
                                <span style={{ color: '#2D2D2D' }}>
                                    🏠 <b style={{ color: '#A855F7' }}>House</b>
                                </span>
                                <span className="font-mono font-bold" style={{ color: '#2D2D2D' }}>
                                    1.8kW
                                </span>
                            </div>
                            <div
                                className="flex justify-between items-center p-3 rounded-lg"
                                style={{ background: '#D0D0D0' }}
                            >
                                <span style={{ color: '#2D2D2D' }}>
                                    💧 <b style={{ color: '#4EA8DE' }}>Water</b>
                                </span>
                                <span className="font-mono font-bold" style={{ color: '#2D2D2D' }}>
                                    58°C
                                </span>
                            </div>
                            <div className="flex gap-2 pt-3">
                                <button
                                    style={{
                                        background: '#FFCE59',
                                        color: '#2D2D2D',
                                        padding: '8px 16px',
                                        borderRadius: '8px',
                                        fontWeight: 600,
                                        fontSize: '11px',
                                        border: 'none',
                                    }}
                                >
                                    ⚡ Boost
                                </button>
                                <button
                                    style={{
                                        background: '#989FA5',
                                        color: '#fff',
                                        padding: '8px 16px',
                                        borderRadius: '8px',
                                        fontWeight: 600,
                                        fontSize: '11px',
                                        border: 'none',
                                    }}
                                >
                                    🏖️ Vacation
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            </section>

            {/* Future Components — Inspiration */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">🚀 Future Components (Inspiration)</h2>
                <p className="text-muted text-sm mb-6">
                    These components are not yet implemented but can be added as needed.
                </p>

                <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {/* Card */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <h4 className="text-sm font-semibold text-text mb-2">📦 Card</h4>
                        <p className="text-xs text-muted">
                            Container with shadow, padding, and rounded corners for grouping content.
                        </p>
                        <div className="mt-3 p-3 bg-surface2 rounded-ds-md">
                            <div className="text-xs text-text">Card content goes here...</div>
                        </div>
                    </div>

                    {/* Select (Dropdown) */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <h4 className="text-sm font-semibold text-text mb-2">📋 Select (Dropdown)</h4>
                        <p className="text-xs text-muted mb-3">Custom searchable dropdown.</p>
                        <Select
                            options={[
                                { label: 'Option 1', value: '1' },
                                { label: 'Option 2', value: '2' },
                                { label: 'Delete', value: '3', group: 'Danger' },
                            ]}
                            value="1"
                            onChange={() => {}}
                        />
                    </div>

                    {/* Tabs */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <h4 className="text-sm font-semibold text-text mb-2">📑 Tabs</h4>
                        <p className="text-xs text-muted mb-3">Navigation between views.</p>
                        <div className="flex gap-1 bg-surface2 p-1 rounded-ds-md">
                            <div className="px-3 py-1.5 text-xs font-medium bg-accent text-black rounded">Active</div>
                            <div className="px-3 py-1.5 text-xs text-muted rounded">Tab 2</div>
                            <div className="px-3 py-1.5 text-xs text-muted rounded">Tab 3</div>
                        </div>
                    </div>

                    {/* Avatars */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <h4 className="text-sm font-semibold text-text mb-2">👤 Avatars</h4>
                        <p className="text-xs text-muted mb-3">User profile images or initials.</p>
                        <div className="flex gap-2 items-center">
                            <div className="w-8 h-8 rounded-full bg-accent flex items-center justify-center text-xs font-bold text-black">
                                JD
                            </div>
                            <div className="w-8 h-8 rounded-full bg-water flex items-center justify-center text-xs font-bold text-white">
                                AB
                            </div>
                            <div className="w-8 h-8 rounded-full bg-house flex items-center justify-center text-xs font-bold text-white">
                                ?
                            </div>
                        </div>
                    </div>

                    {/* Tooltip */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <h4 className="text-sm font-semibold text-text mb-2">💬 Tooltip</h4>
                        <p className="text-xs text-muted mb-3">Hover for more info.</p>
                        <span
                            className="tooltip px-3 py-1.5 bg-surface2 rounded text-xs text-text cursor-help"
                            data-tooltip="This is a tooltip!"
                        >
                            Hover me
                        </span>
                    </div>

                    {/* Table */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <h4 className="text-sm font-semibold text-text mb-2">📊 Data Table</h4>
                        <p className="text-xs text-muted mb-3">Tabular data display.</p>
                        <div className="text-xs">
                            <div className="flex gap-2 py-1 border-b border-line text-muted font-medium">
                                <span className="flex-1">Name</span>
                                <span className="w-16 text-right">Value</span>
                            </div>
                            <div className="flex gap-2 py-1 text-text">
                                <span className="flex-1">Solar</span>
                                <span className="w-16 text-right text-accent">4.2kW</span>
                            </div>
                            <div className="flex gap-2 py-1 text-text">
                                <span className="flex-1">Battery</span>
                                <span className="w-16 text-right text-good">85%</span>
                            </div>
                        </div>
                    </div>

                    {/* Gauge */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <h4 className="text-sm font-semibold text-text mb-2">⏱️ Gauge / Dial</h4>
                        <p className="text-xs text-muted mb-3">Circular progress indicator.</p>
                        <div className="w-16 h-16 rounded-full border-4 border-surface2 relative">
                            <div
                                className="absolute inset-0 rounded-full border-4 border-transparent border-t-accent border-r-accent"
                                style={{ transform: 'rotate(45deg)' }}
                            />
                            <div className="absolute inset-0 flex items-center justify-center text-xs font-bold text-text">
                                75%
                            </div>
                        </div>
                    </div>

                    {/* Notification Badge */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <h4 className="text-sm font-semibold text-text mb-2">🔔 Notification Badge</h4>
                        <p className="text-xs text-muted mb-3">Alert indicator on icons.</p>
                        <div className="relative inline-block">
                            <div className="w-10 h-10 bg-surface2 rounded-lg flex items-center justify-center text-lg">
                                🔔
                            </div>
                            <div className="absolute -top-1 -right-1 w-5 h-5 bg-bad rounded-full flex items-center justify-center text-[10px] font-bold text-white">
                                3
                            </div>
                        </div>
                    </div>

                    {/* Stepper */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <h4 className="text-sm font-semibold text-text mb-2">🔢 Stepper</h4>
                        <p className="text-xs text-muted mb-3">Multi-step progress.</p>
                        <div className="flex items-center gap-2">
                            <div className="w-6 h-6 rounded-full bg-accent flex items-center justify-center text-[10px] font-bold text-black">
                                1
                            </div>
                            <div className="flex-1 h-0.5 bg-accent" />
                            <div className="w-6 h-6 rounded-full bg-accent flex items-center justify-center text-[10px] font-bold text-black">
                                2
                            </div>
                            <div className="flex-1 h-0.5 bg-surface2" />
                            <div className="w-6 h-6 rounded-full bg-surface2 flex items-center justify-center text-[10px] font-bold text-muted">
                                3
                            </div>
                        </div>
                    </div>
                </div>
            </section>

            {/* More Future Components */}
            <section>
                <h2 className="text-2xl font-semibold text-text mb-4">🔮 More Future Components</h2>
                <p className="text-muted text-sm mb-6">Additional component patterns for future implementation.</p>

                <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-6">
                    {/* Modal */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <h4 className="text-sm font-semibold text-text mb-2">🪟 Modal / Dialog</h4>
                        <p className="text-xs text-muted mb-3">Overlay for confirmations & forms.</p>
                        <button className="btn btn-primary text-xs" onClick={() => setModalOpen(true)}>
                            Open Modal
                        </button>
                        <Modal
                            open={modalOpen}
                            onOpenChange={setModalOpen}
                            title="Example Modal"
                            footer={
                                <>
                                    <button className="btn btn-ghost" onClick={() => setModalOpen(false)}>
                                        Cancel
                                    </button>
                                    <button className="btn btn-primary" onClick={() => setModalOpen(false)}>
                                        Confirm
                                    </button>
                                </>
                            }
                        >
                            <p className="text-text">This is a reusable modal component using React Portal.</p>
                        </Modal>
                    </div>

                    {/* Accordion */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <h4 className="text-sm font-semibold text-text mb-2">📂 Accordion</h4>
                        <p className="text-xs text-muted mb-3">Expandable content sections.</p>
                        <div className="bg-surface2 rounded-ds-md overflow-hidden">
                            <div
                                className="px-3 py-2 text-xs font-medium text-text flex justify-between items-center cursor-pointer"
                                onClick={() => setAccordionOpen(!accordionOpen)}
                            >
                                <span>Click to expand</span>
                                <span>{accordionOpen ? '−' : '+'}</span>
                            </div>
                            {accordionOpen && (
                                <div className="px-3 py-2 text-xs text-muted border-t border-line">
                                    Hidden content revealed!
                                </div>
                            )}
                        </div>
                    </div>

                    {/* Search Input */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <h4 className="text-sm font-semibold text-text mb-2">🔍 Search Input</h4>
                        <p className="text-xs text-muted mb-3">With autocomplete dropdown.</p>
                        <div className="relative">
                            <input
                                type="text"
                                className="input pr-8"
                                placeholder="Search entities..."
                                value={searchValue}
                                onChange={(e) => setSearchValue(e.target.value)}
                            />
                            <span className="absolute right-3 top-1/2 -translate-y-1/2 text-muted">🔍</span>
                        </div>
                        {searchValue && (
                            <div className="mt-1 bg-surface2 rounded-ds-md p-1 shadow-lg">
                                <div className="px-3 py-2 text-xs text-text hover:bg-accent/10 rounded cursor-pointer">
                                    sensor.solar_power
                                </div>
                                <div className="px-3 py-2 text-xs text-text hover:bg-accent/10 rounded cursor-pointer">
                                    sensor.battery_soc
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Date Picker */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <h4 className="text-sm font-semibold text-text mb-2">📅 Date Picker</h4>
                        <p className="text-xs text-muted mb-3">Calendar date selection.</p>
                        <div className="bg-surface2 rounded-ds-md p-2 w-48">
                            <div className="text-xs font-medium text-text text-center mb-2">December 2024</div>
                            <div className="grid grid-cols-7 gap-1 text-[10px] text-center">
                                {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
                                    <div key={i} className="text-muted">
                                        {d}
                                    </div>
                                ))}
                                {[...Array(31)].map((_, i) => (
                                    <div
                                        key={i}
                                        className={`py-1 rounded cursor-pointer ${i === 30 ? 'bg-accent text-black font-bold' : 'text-text hover:bg-accent/20'}`}
                                    >
                                        {i + 1}
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>

                    {/* Toast Notification */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <h4 className="text-sm font-semibold text-text mb-2">🍞 Toast Notification</h4>
                        <p className="text-xs text-muted mb-3">Temporary status messages.</p>
                        <div className="space-y-2">
                            <button
                                className="btn btn-secondary w-full text-xs"
                                onClick={() =>
                                    toast({
                                        variant: 'success',
                                        message: 'Success!',
                                        description: 'Action completed successfully.',
                                    })
                                }
                            >
                                Trigger Success Toast
                            </button>
                            <button
                                className="btn btn-ghost w-full text-xs border border-bad/50 text-bad hover:bg-bad/10"
                                onClick={() =>
                                    toast({ variant: 'error', message: 'Error!', description: 'Something went wrong.' })
                                }
                            >
                                Trigger Error Toast
                            </button>
                        </div>
                    </div>

                    {/* Breadcrumbs */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float">
                        <h4 className="text-sm font-semibold text-text mb-2">🥖 Breadcrumbs</h4>
                        <p className="text-xs text-muted mb-3">Navigation path trail.</p>
                        <div className="flex items-center gap-2 text-xs">
                            <span className="text-accent hover:underline cursor-pointer">Home</span>
                            <span className="text-muted">/</span>
                            <span className="text-accent hover:underline cursor-pointer">Settings</span>
                            <span className="text-muted">/</span>
                            <span className="text-text font-medium">Entities</span>
                        </div>
                    </div>

                    {/* Timeline */}
                    <div className="bg-surface rounded-ds-lg p-4 shadow-float col-span-full lg:col-span-2">
                        <h4 className="text-sm font-semibold text-text mb-2">⏰ Timeline / Activity Log</h4>
                        <p className="text-xs text-muted mb-3">Chronological event display.</p>
                        <div className="space-y-3">
                            {[
                                { time: '14:32', event: 'Battery charging started', color: 'good' },
                                { time: '14:15', event: 'Solar production peaked at 4.2kW', color: 'accent' },
                                { time: '13:45', event: 'Grid export enabled', color: 'water' },
                            ].map((item, i) => (
                                <div key={i} className="flex items-start gap-3">
                                    <div className={`w-2 h-2 rounded-full mt-1.5 bg-${item.color}`} />
                                    <div>
                                        <div className="text-xs font-mono text-muted">{item.time}</div>
                                        <div className="text-xs text-text">{item.event}</div>
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                </div>
            </section>

            {/* Modal Overlay */}
            {modalOpen && (
                <div className="modal-overlay" onClick={() => setModalOpen(false)}>
                    <div className="modal" onClick={(e) => e.stopPropagation()}>
                        <h3 className="text-lg font-semibold text-text mb-2">Modal Title</h3>
                        <p className="text-sm text-muted mb-4">
                            This is a sample modal dialog. It uses the design system's modal classes.
                        </p>
                        <div className="flex gap-2 justify-end">
                            <button className="btn btn-ghost" onClick={() => setModalOpen(false)}>
                                Cancel
                            </button>
                            <button className="btn btn-primary" onClick={() => setModalOpen(false)}>
                                Confirm
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Footer */}
            <footer className="text-center text-muted text-sm pt-8 border-t border-line">
                <p>
                    SSOT: <code className="bg-surface2 px-2 py-1 rounded text-xs">frontend/src/index.css</code>
                </p>
                <p className="mt-2">Toggle dark/light mode using the switch in the header.</p>
            </footer>
        </main>
    )
}
