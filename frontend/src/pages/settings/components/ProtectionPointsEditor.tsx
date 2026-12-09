import React from 'react'
import { Link } from 'react-router-dom'
import { Plus, Trash2, TriangleAlert } from 'lucide-react'
import EntitySelect from '../../../components/EntitySelect'
import Select from '../../../components/ui/Select'
import type { ProtectionPoint } from '../../../lib/api'
import type { HaEntity } from '../types'
import { defaultFusePoints } from '../fuseCurve'
import {
    MAX_PROTECTION_POINTS,
    PHASE_KEYS,
    POSITION_OPTIONS,
    carriesDevice,
    newPoint,
    parsePoints,
    pointProblems,
    slugify,
    toggledNotCarried,
    uncarriedDevices,
    uniqueId,
    type CarryDevice,
} from '../protectionPoints'
import { FuseCurveEditor } from './FuseCurveEditor'
import { FuseCharacteristicGraph } from './FuseCharacteristicGraph'

interface ProtectionPointsEditorProps {
    /** JSON string of load_balancing.protection_points */
    value: string
    onChange: (value: string) => void
    /** Devices of the give-way order, ticked per point */
    devices: CarryDevice[]
    /** system.grid.main_fuse_a, the rating of a grid point */
    mainFuseA: number | null
    disabled?: boolean
    haEntities?: HaEntity[]
    haLoading?: boolean
    /** Server-side or form-level error shown above the cards */
    error?: string
}

const PRESET_OPTIONS = [
    { label: 'Typ C', value: 'typ_c' },
    { label: 'Diazed gG', value: 'diazed_gg' },
    { label: 'Custom', value: 'custom' },
]
const SIGN_OPTIONS = [
    { label: 'Toward protected loads is positive', value: 'import_positive' },
    { label: 'Toward protected loads is negative', value: 'import_negative' },
]

function Problem({ children }: { children?: string }) {
    if (!children) return null
    return (
        <p role="alert" className="mt-1 text-xs text-bad">
            {children}
        </p>
    )
}

export const ProtectionPointsEditor: React.FC<ProtectionPointsEditorProps> = ({
    value,
    onChange,
    devices,
    mainFuseA,
    disabled = false,
    haEntities = [],
    haLoading = false,
    error,
}) => {
    const points = parsePoints(value)
    const commit = (next: ProtectionPoint[]) => onChange(JSON.stringify(next))
    const update = (index: number, patch: Partial<ProtectionPoint>) =>
        commit(points.map((point, i) => (i === index ? { ...point, ...patch } : point)))
    const missing = uncarriedDevices(points, devices)

    const rename = (index: number, name: string) => {
        const others = points.filter((_, i) => i !== index).map((p) => p.id)
        // The id follows the name only while it still matches the old name-derived id (a saved id stays stable).
        const current = points[index]
        const follows = current.id === slugify(current.name) || /^point(-\d+)?$/.test(current.id)
        update(index, { name, ...(follows ? { id: uniqueId(name, others) } : {}) })
    }

    const toggleCarry = (index: number, device: CarryDevice, carried: boolean) => {
        update(index, { not_carried: toggledNotCarried(points[index], devices, device, carried) })
    }

    const setPosition = (index: number, position: ProtectionPoint['position']) => {
        update(index, {
            position,
            rating_a: position === 'grid' ? null : (points[index].rating_a ?? 16),
        })
    }

    return (
        <div className="space-y-ds-4" data-testid="protection-points-editor">
            <p className="text-sm text-muted">
                Each point is a place where phase current is measured and a fuse protects the wiring behind it, for
                example the grid connection and the house circuit behind the battery inverter. L1, L2 and L3 must be the
                same physical phases on every point.
            </p>
            <details className="text-sm text-muted">
                <summary className="cursor-pointer rounded-ds-sm py-ds-2 text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                    What does position change?
                </summary>
                <div className="space-y-ds-2 pt-ds-1 leading-relaxed">
                    <p>
                        <span className="font-medium text-text">Grid connection</span> binds the rating to the grid
                        connection fuse in the System settings. <span className="font-medium text-text">House</span>{' '}
                        measures behind the battery inverter: the planner also keeps the house load per phase under its
                        rating while load balancing is on, and battery grid charging is not ticked by default because
                        the battery feeds the house side. Unspecified changes none of that.
                    </p>
                    <p>
                        What gives way when a point is overloaded is decided only by the ticks in its checklist, not by
                        its position.
                    </p>
                </div>
            </details>

            {error && <Problem>{error}</Problem>}

            {points.length === 0 && (
                <p className="rounded-xl border border-line bg-surface2/40 p-ds-4 text-sm text-muted">
                    No protection point yet. Add one to let the balancer protect a fuse.
                </p>
            )}

            {points.map((point, index) => {
                const problems = pointProblems(point, points, mainFuseA)
                const heading = point.name || point.id
                const preset = point.fuse_preset ?? 'typ_c'
                return (
                    <section
                        key={`${index}`}
                        aria-label={`Protection point ${heading}`}
                        className="space-y-ds-4 rounded-xl border border-line bg-surface2/30 p-ds-4"
                    >
                        <div className="flex items-center justify-between gap-ds-2">
                            <h3 className="text-base font-semibold text-text">{heading}</h3>
                            {!disabled && (
                                <button
                                    type="button"
                                    className="btn btn-ghost"
                                    aria-label={`Remove ${heading}`}
                                    onClick={() => commit(points.filter((_, i) => i !== index))}
                                >
                                    <Trash2 size={14} />
                                </button>
                            )}
                        </div>

                        <div className="grid grid-cols-1 gap-ds-4 md:grid-cols-2">
                            <label className="block text-sm text-muted">
                                Name
                                <input
                                    className="input mt-1 w-full"
                                    type="text"
                                    value={point.name ?? ''}
                                    disabled={disabled}
                                    onChange={(event) => rename(index, event.target.value)}
                                />
                                <Problem>{problems.name}</Problem>
                            </label>
                            <div className="text-sm text-muted">
                                <span id={`pp-pos-${index}`}>Position</span>
                                <div className="mt-1">
                                    <Select
                                        value={point.position}
                                        onChange={(position) =>
                                            setPosition(index, position as ProtectionPoint['position'])
                                        }
                                        options={POSITION_OPTIONS}
                                        disabled={disabled}
                                    />
                                </div>
                                <Problem>{problems.position}</Problem>
                            </div>

                            {point.position === 'grid' ? (
                                <div className="text-sm text-muted">
                                    Rating (A) per phase
                                    <p className="mt-1 font-mono text-text" data-testid="pp-grid-rating">
                                        {mainFuseA ?? '—'} A
                                    </p>
                                    <p className="text-xs">
                                        Taken from the grid connection fuse.{' '}
                                        <Link
                                            to="/settings?tab=system"
                                            className="font-semibold text-accent hover:underline"
                                        >
                                            Change in System settings
                                        </Link>
                                    </p>
                                    <Problem>{problems.rating}</Problem>
                                </div>
                            ) : (
                                <label className="block text-sm text-muted">
                                    Rating (A) per phase
                                    <input
                                        className="input mt-1 w-full"
                                        type="number"
                                        min={1}
                                        max={125}
                                        step={1}
                                        value={point.rating_a ?? ''}
                                        disabled={disabled}
                                        onChange={(event) =>
                                            update(index, {
                                                rating_a: event.target.value === '' ? null : Number(event.target.value),
                                            })
                                        }
                                    />
                                    <Problem>{problems.rating}</Problem>
                                </label>
                            )}

                            <div className="text-sm text-muted">
                                Phase sensor sign
                                <div className="mt-1">
                                    <Select
                                        value={point.phase_sign ?? 'import_positive'}
                                        onChange={(sign) =>
                                            update(index, { phase_sign: sign as ProtectionPoint['phase_sign'] })
                                        }
                                        options={SIGN_OPTIONS}
                                        disabled={disabled}
                                    />
                                </div>
                                <p className="mt-1 text-xs">The opposite direction counts as 0 A of load.</p>
                            </div>
                        </div>

                        <fieldset className="grid grid-cols-1 gap-ds-3 md:grid-cols-3">
                            <legend className="text-sm font-semibold text-text">Phase current or power sensors</legend>
                            {PHASE_KEYS.map((phase) => (
                                <div key={phase} className="min-w-0 text-sm text-muted">
                                    <span>{phase.toUpperCase()}</span>
                                    <div className="mt-1" aria-label={`${heading} ${phase.toUpperCase()} sensor`}>
                                        <EntitySelect
                                            entities={haEntities}
                                            value={point.phase_sensors?.[phase] ?? ''}
                                            onChange={(entity) =>
                                                update(index, {
                                                    phase_sensors: {
                                                        l1: point.phase_sensors?.l1 ?? '',
                                                        l2: point.phase_sensors?.l2 ?? '',
                                                        l3: point.phase_sensors?.l3 ?? '',
                                                        [phase]: entity,
                                                    },
                                                })
                                            }
                                            disabled={disabled}
                                            loading={haLoading}
                                            placeholder={`${phase.toUpperCase()} sensor...`}
                                        />
                                    </div>
                                </div>
                            ))}
                        </fieldset>

                        <div className="grid grid-cols-1 gap-ds-4 md:grid-cols-2">
                            <div className="text-sm text-muted">
                                Fuse preset
                                <div className="mt-1">
                                    <Select
                                        value={preset}
                                        onChange={(next) =>
                                            update(index, {
                                                fuse_preset: next as ProtectionPoint['fuse_preset'],
                                                ...(next === 'custom' && !point.fuse_custom_points
                                                    ? { fuse_custom_points: defaultFusePoints }
                                                    : {}),
                                            })
                                        }
                                        options={PRESET_OPTIONS}
                                        disabled={disabled}
                                    />
                                </div>
                                <p className="mt-1 text-xs">
                                    Time-current curve used to estimate fuse heat. Graph-derived values have about ±30%
                                    accuracy.
                                </p>
                            </div>
                            <label className="block text-sm text-muted">
                                Intervene at (% of estimated fuse heat)
                                <input
                                    className="input mt-1 w-full"
                                    type="number"
                                    min={50}
                                    max={100}
                                    step={1}
                                    placeholder={preset === 'diazed_gg' ? '65' : '80'}
                                    value={point.fuse_safety_percent ?? ''}
                                    disabled={disabled}
                                    onChange={(event) =>
                                        update(index, {
                                            fuse_safety_percent:
                                                event.target.value === '' ? null : Number(event.target.value),
                                        })
                                    }
                                />
                                <span className="text-xs">
                                    Leave blank for the preset default: Typ C 80%, Diazed gG 65%, Custom 80%.
                                </span>
                                <Problem>{problems.safety}</Problem>
                            </label>
                        </div>

                        {preset === 'custom' && (
                            <div>
                                <FuseCurveEditor
                                    value={JSON.stringify(point.fuse_custom_points ?? defaultFusePoints)}
                                    onChange={(raw) => update(index, { fuse_custom_points: JSON.parse(raw) })}
                                    disabled={disabled}
                                />
                                <Problem>{problems.curve}</Problem>
                            </div>
                        )}

                        <details className="text-sm">
                            <summary className="cursor-pointer rounded-ds-sm py-ds-2 text-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">
                                Fuse characteristics graph
                            </summary>
                            <FuseCharacteristicGraph
                                form={{
                                    'load_balancing.fuse_preset': preset,
                                    'load_balancing.fuse_safety_percent':
                                        point.fuse_safety_percent == null ? '' : String(point.fuse_safety_percent),
                                    'load_balancing.fuse_custom_points': JSON.stringify(
                                        point.fuse_custom_points ?? defaultFusePoints,
                                    ),
                                }}
                            />
                        </details>

                        <fieldset>
                            <legend className="text-sm font-semibold text-text">Loads behind this point</legend>
                            <p className="mb-ds-2 text-xs text-muted">
                                Tick the loads whose current passes through this point. Only ticked loads give way when
                                it is overloaded.
                            </p>
                            {devices.length === 0 ? (
                                <p className="text-sm text-muted">
                                    No give-way devices selected yet; add them under Give-Way Order.
                                </p>
                            ) : (
                                <ul className="space-y-ds-1">
                                    {devices.map((device) => (
                                        <li key={device.key}>
                                            <label className="flex items-center gap-ds-2 text-sm text-text">
                                                <input
                                                    type="checkbox"
                                                    checked={carriesDevice(point, device.key)}
                                                    disabled={disabled}
                                                    onChange={(event) =>
                                                        toggleCarry(index, device, event.target.checked)
                                                    }
                                                />
                                                {device.label}
                                            </label>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </fieldset>
                    </section>
                )
            })}

            {missing.length > 0 && (
                <div
                    role="alert"
                    className="flex items-start gap-ds-2 rounded-xl border border-warn/40 bg-warn/10 p-ds-3 text-sm text-text"
                >
                    <TriangleAlert size={16} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
                    <p>
                        Not protected by any point: {missing.map((d) => d.label).join(', ')}. These loads will never
                        give way for an overload. Tick them on the point they run behind.
                    </p>
                </div>
            )}

            {!disabled && (
                <button
                    type="button"
                    className="btn btn-secondary flex items-center gap-ds-2"
                    disabled={points.length >= MAX_PROTECTION_POINTS}
                    onClick={() => commit([...points, newPoint(points, devices)])}
                >
                    <Plus size={14} />
                    Add protection point
                </button>
            )}
        </div>
    )
}
