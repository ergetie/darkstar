import { BaseField } from './types'
import { getCurrency, substituteCurrencyTokens } from '../../lib/currency'
import { defaultFusePoints } from './fuseCurve'

function displayScaledNumber(value: number, scale: number): number {
    return Number((value * scale).toPrecision(15))
}

/**
 * Get a value from a deeply nested object using an array of keys.
 */
export function getDeepValue<T>(source: unknown, path: string[]): T | undefined {
    return path.reduce(
        (current: unknown, key) =>
            current && typeof current === 'object' ? (current as Record<string, unknown>)[key] : undefined,
        source,
    ) as T | undefined
}

/**
 * Set a value in a deeply nested object using an array of keys.
 * Returns a new object (immutable-friendly).
 */
export function setDeepValue(target: Record<string, unknown>, path: string[], value: unknown): Record<string, unknown> {
    const root = { ...target }
    let cursor = root as Record<string, unknown>

    path.forEach((key, index) => {
        if (index === path.length - 1) {
            cursor[key] = value
            return
        }
        if (!cursor[key] || typeof cursor[key] !== 'object') {
            cursor[key] = {}
        } else {
            cursor[key] = { ...(cursor[key] as Record<string, unknown>) }
        }
        cursor = cursor[key] as Record<string, unknown>
    })
    return root
}

// Improved setDeepValue
export function setDeepValueCorrect<T extends Record<string, unknown>>(target: T, path: string[], value: unknown): T {
    if (path.length === 0) return target
    const [key, ...rest] = path
    if (rest.length === 0) {
        return { ...target, [key]: value }
    }
    const subTarget = (target[key] as Record<string, unknown>) || {}
    return {
        ...target,
        [key]: setDeepValueCorrect(subTarget, rest, value),
    }
}

/**
 * Parses raw input string based on field type.
 */
export function parseFieldInput(field: BaseField, raw: string): unknown {
    const trimmed = raw.trim()
    if (field.type === 'number' || field.type === 'azimuth' || field.type === 'tilt') {
        if (trimmed === '') return null
        const parsed = Number(trimmed)
        return Number.isNaN(parsed) ? undefined : parsed / (field.displayScale ?? 1)
    }
    if (field.type === 'boolean') {
        return trimmed === 'true'
    }
    if (field.type === 'array') {
        if (!trimmed) return []
        return trimmed
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean)
            .map((value) => {
                const num = Number(value)
                return Number.isNaN(num) ? value : num
            })
    }
    if (
        field.type === 'solar_arrays' ||
        field.type === 'entity_array' ||
        field.type === 'fuse_curve' ||
        field.type === 'balanced_loads' ||
        field.type === 'give_way_list' ||
        field.type === 'protection_points' ||
        field.type === 'excess_pv_priority' ||
        field.type === 'transfer_fee_rules'
    ) {
        try {
            return JSON.parse(raw)
        } catch {
            return []
        }
    }
    return trimmed
}

/**
 * Builds form state (Record<string, string>) from config object.
 */
export function buildFormState(config: Record<string, unknown> | null, fields: BaseField[]): Record<string, string> {
    const state: Record<string, string> = {}
    if (!config) return state

    fields.forEach((field) => {
        if (field.companionKey) {
            // Companion keys are always booleans for now
            const companionVal = getDeepValue<unknown>(config, field.companionKey.split('.'))
            state[field.companionKey] = companionVal === true ? 'true' : 'false'
        }

        const value = getDeepValue<unknown>(config, field.path)
        if (field.type === 'number' && field.displayScale && typeof value === 'number') {
            state[field.key] = String(displayScaledNumber(value, field.displayScale))
        } else if (field.type === 'boolean') {
            state[field.key] = (field.key === 'load_balancing.auto_include_devices' ? value !== false : value === true)
                ? 'true'
                : 'false'
        } else if (field.type === 'array' && Array.isArray(value)) {
            state[field.key] = value.join(', ')
        } else if (field.type === 'fuse_curve' && (value === undefined || value === null)) {
            state[field.key] = JSON.stringify(defaultFusePoints)
        } else if (
            field.type === 'solar_arrays' ||
            field.type === 'entity_array' ||
            field.type === 'fuse_curve' ||
            field.type === 'balanced_loads' ||
            field.type === 'give_way_list' ||
            field.type === 'protection_points' ||
            field.type === 'excess_pv_priority' ||
            field.type === 'transfer_fee_rules'
        ) {
            // Handle complex array/object types - stringify if array/object, default to empty array
            if (Array.isArray(value) || (value !== null && typeof value === 'object')) {
                state[field.key] = JSON.stringify(value)
            } else {
                state[field.key] = JSON.stringify([])
            }
        } else if (value !== null && typeof value === 'object') {
            // Handle other objects (like dashboard.overlay_defaults) by stringifying them as JSON
            state[field.key] = JSON.stringify(value)
        } else {
            state[field.key] = value !== undefined && value !== null ? String(value) : ''
        }
    })
    return state
}

/**
 * Checks if two values are equal for the purposes of configuration patching.
 */
export function areEqual(a: unknown, b: unknown, type: string): boolean {
    if (type === 'fuse_curve') {
        return JSON.stringify(a ?? defaultFusePoints) === JSON.stringify(b ?? defaultFusePoints)
    }
    // Null/Undefined equivalence (covers missing keys vs explicitly null/empty)
    if ((a === null || a === undefined) && (b === null || b === undefined)) return true

    // REV F58: Treat adding a new key (undefined -> value) as a change
    // This fixes the bug where adding new entity fields shows "No changes detected"
    if ((a === null || a === undefined) && b !== null && b !== undefined) {
        // For text/entity fields, also check if the new value is non-empty
        if (type !== 'boolean' && type !== 'number' && type !== 'array' && type !== 'solar_arrays') {
            const strB = String(b).trim()
            if (strB !== '') return false // Adding a new non-empty value is a change
        } else {
            return false // Adding any new value for non-text types is a change
        }
    }

    // Normalize empty strings vs null for text/entity/select fields
    if (
        type !== 'boolean' &&
        type !== 'number' &&
        type !== 'array' &&
        type !== 'solar_arrays' &&
        type !== 'entity_array' &&
        type !== 'fuse_curve' &&
        type !== 'balanced_loads' &&
        type !== 'give_way_list' &&
        type !== 'protection_points' &&
        type !== 'excess_pv_priority' &&
        type !== 'transfer_fee_rules'
    ) {
        const strA = a !== null && a !== undefined ? String(a).trim() : ''
        const strB = b !== null && b !== undefined ? String(b).trim() : ''
        return strA === strB
    }

    // Treat false as equal to null/undefined for boolean fields (assuming default is false)
    if (type === 'boolean' && a === false && (b === null || b === undefined)) return true

    if (type === 'array') {
        const arrA = Array.isArray(a) ? (a as unknown[]) : []
        const arrB = Array.isArray(b) ? (b as unknown[]) : []
        if (arrA.length !== arrB.length) return false
        return arrA.every((val, i) => val === arrB[i])
    }

    if (
        type === 'solar_arrays' ||
        type === 'entity_array' ||
        type === 'fuse_curve' ||
        type === 'balanced_loads' ||
        type === 'give_way_list' ||
        type === 'protection_points' ||
        type === 'excess_pv_priority' ||
        type === 'transfer_fee_rules'
    ) {
        // Treat undefined as equivalent to empty array for array/object types
        const normalize = (v: unknown) => {
            if (v === undefined || v === null) return '[]'
            return JSON.stringify(v)
        }
        return normalize(a) === normalize(b)
    }

    // Strict equality for others (handles numbers correctly)
    return a === b
}

export type ChangedField = {
    key: string
    label: string
    oldValue: string
    newValue: string
}

/**
 * Stringifies a value for display in the changed-fields list.
 */
function displayValue(value: unknown, type: string): string {
    if (value === null || value === undefined || value === '') return '—'
    if (type === 'boolean') return value === true || value === 'true' ? 'on' : 'off'
    if (Array.isArray(value)) return value.length ? value.join(', ') : '—'
    if (typeof value === 'object') return JSON.stringify(value)
    return String(value)
}

/**
 * Lists human-readable changed fields by comparing form state with original config.
 * Mirrors buildPatch's comparison semantics but returns a flat display list
 * (label + old/new values) instead of a nested config patch.
 */
export function listChangedFields(
    original: Record<string, unknown>,
    form: Record<string, string>,
    fields: BaseField[],
): ChangedField[] {
    const changes: ChangedField[] = []

    fields.forEach((field) => {
        // Skip virtual/UI-only fields that don't correspond to actual config paths
        if (field.path.length === 0) return

        if (field.companionKey) {
            const rawCompanion = form[field.companionKey]
            if (rawCompanion !== undefined) {
                const parsedCompanion = rawCompanion === 'true'
                const companionPath = field.companionKey.split('.')
                const currentCompanion = getDeepValue<unknown>(original, companionPath)

                if (parsedCompanion !== currentCompanion) {
                    changes.push({
                        key: field.companionKey,
                        label: substituteCurrencyTokens(field.label, getCurrency()),
                        oldValue: displayValue(currentCompanion, 'boolean'),
                        newValue: displayValue(parsedCompanion, 'boolean'),
                    })
                }
            }
        }

        const raw = form[field.key]
        // This compatibility flag is changed only when the give-way editor chooses explicit selection.
        if (field.key === 'load_balancing.auto_include_devices' && raw !== 'false') return
        if (raw === undefined) return

        const currentValue = getDeepValue<unknown>(original, field.path)
        // Compare display units first to preserve untouched fractional precision.
        if (
            field.displayScale &&
            typeof currentValue === 'number' &&
            Number(raw) === displayScaledNumber(currentValue, field.displayScale)
        )
            return

        const parsed = parseFieldInput(field, raw)
        if (parsed === undefined) return

        // Specialized number/null handling
        if (field.type === 'number' && parsed === null) {
            const current = getDeepValue<unknown>(original, field.path)
            if (current === null || current === undefined) return
        }

        if (areEqual(parsed, currentValue, field.type)) return

        changes.push({
            key: field.key,
            label: substituteCurrencyTokens(field.label, getCurrency()),
            oldValue: displayValue(
                field.displayScale && typeof currentValue === 'number'
                    ? displayScaledNumber(currentValue, field.displayScale)
                    : currentValue,
                field.type,
            ),
            newValue: field.displayScale ? raw : displayValue(parsed, field.type),
        })
    })

    return changes
}

/**
 * Builds a patch object for the API by comparing form state with original config.
 */
export function buildPatch(
    original: Record<string, unknown>,
    form: Record<string, string>,
    fields: BaseField[],
): Record<string, unknown> {
    let patch: Record<string, unknown> = {}
    const debug = true

    // System toggle fields that are only for section visibility (not editable in this tab)
    // NOTE: system.has_ev_charger and system.has_water_heater were previously excluded but they ARE editable toggles
    // and must be saved - they control visibility of EV/Water Heater sections
    const visibilityOnlyFields = new Set<string>()

    fields.forEach((field) => {
        // Skip visibility-only fields - they're not meant to be edited in this tab
        if (visibilityOnlyFields.has(field.key)) return
        // Skip virtual/UI-only fields that don't correspond to actual config paths
        if (field.path.length === 0) return
        if (field.companionKey) {
            const rawCompanion = form[field.companionKey]
            if (rawCompanion !== undefined) {
                const parsedCompanion = rawCompanion === 'true'
                const companionPath = field.companionKey.split('.')
                const currentCompanion = getDeepValue<unknown>(original, companionPath)

                if (parsedCompanion !== currentCompanion) {
                    patch = setDeepValueCorrect(patch, companionPath, parsedCompanion)
                }
            }
        }

        const raw = form[field.key]
        // This compatibility flag is changed only when the give-way editor chooses explicit selection.
        if (field.key === 'load_balancing.auto_include_devices' && raw !== 'false') return
        if (raw === undefined) return

        const currentValue = getDeepValue<unknown>(original, field.path)
        if (
            field.displayScale &&
            typeof currentValue === 'number' &&
            Number(raw) === displayScaledNumber(currentValue, field.displayScale)
        )
            return

        const parsed = parseFieldInput(field, raw)
        if (parsed === undefined) return

        // Specialized number/null handling
        if (field.type === 'number' && parsed === null) {
            const current = getDeepValue<unknown>(original, field.path)
            if (current === null || current === undefined) return
        }

        if (areEqual(parsed, currentValue, field.type)) return

        if (debug) {
            console.warn(`[CONFIG_PATCH] Field '${field.key}' changed:`, {
                path: field.path,
                old: currentValue,
                new: parsed,
                type: field.type,
            })
        }

        patch = setDeepValueCorrect(patch, field.path, parsed)
    })

    if (getDeepValue<unknown>(patch, ['load_balancing', 'give_way_order']) !== undefined) {
        patch = setDeepValueCorrect(patch, ['load_balancing', 'auto_include_devices'], false)
    }
    return patch
}

interface EVChargerControlFields {
    id?: string
    name?: string
    enabled?: boolean
    type?: string
    switch_entity?: string
    phases?: number[]
    phase_switching_enabled?: boolean
    phase_mode_entity?: string
    phase_1_line?: number
}

/** load-balancer-graceful-degradation: a phase-switching charger's 1-phase line must be one of its phases. */
export function evChargerInvalidPhaseOneLine(charger: EVChargerControlFields): boolean {
    if (charger.enabled === false || !charger.phase_switching_enabled) return false
    const phases = Array.isArray(charger.phases) ? charger.phases : []
    return phases.length > 0 && !phases.includes(charger.phase_1_line ?? 1)
}

/** The phase-mode entity must be a writable select / input_select entity. */
export function evChargerReadOnlyPhaseModeEntity(charger: EVChargerControlFields): boolean {
    const entity = charger.phase_mode_entity?.trim()
    if (charger.enabled === false || !charger.phase_switching_enabled || !entity) return false
    return !['select', 'input_select'].includes(entity.split('.')[0])
}

/** True when an enabled current-type charger has no phases (power cannot be derived). */
export function evChargerMissingPhases(charger: EVChargerControlFields): boolean {
    return (
        charger.enabled !== false &&
        charger.type === 'current' &&
        !(Array.isArray(charger.phases) && charger.phases.length > 0)
    )
}

/** True when an enabled current-type charger lacks its charging-control entity. */
export function evChargerMissingControlEntity(charger: EVChargerControlFields): boolean {
    return charger.enabled !== false && charger.type === 'current' && !charger.switch_entity?.trim()
}

/**
 * Blocking validation error for the EV charger array form value, or null.
 * Current-type chargers are started and stopped via their charging-control
 * entity, so it is required.
 */
export function evChargerArrayError(value: string): string | null {
    let chargers: EVChargerControlFields[]
    try {
        chargers = JSON.parse(value || '[]') as EVChargerControlFields[]
    } catch {
        return null
    }
    if (!Array.isArray(chargers)) return null
    const missing = chargers.filter(evChargerMissingControlEntity)
    if (missing.length > 0) {
        const names = missing.map((c) => `'${c.name || c.id || 'unnamed'}'`).join(', ')
        return `Charging Control Entity is required for current-type charger ${names}`
    }
    const noPhases = chargers.find(evChargerMissingPhases)
    if (noPhases) {
        return `Configure phases for ${noPhases.name || noPhases.id || 'this charger'} to enable planning`
    }
    const badLine = chargers.find(evChargerInvalidPhaseOneLine)
    if (badLine) {
        return `The 1-phase line of ${badLine.name || badLine.id || 'this charger'} must be one of its phases`
    }
    const readOnly = chargers.find(evChargerReadOnlyPhaseModeEntity)
    if (readOnly) {
        return `The phase-mode entity of ${readOnly.name || readOnly.id || 'this charger'} must be a writable select or input_select entity`
    }
    return null
}
