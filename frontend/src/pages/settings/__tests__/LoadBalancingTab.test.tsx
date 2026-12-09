/* load-balancing-completion 6.6: slow-tick warning visibility in the tab */
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LoadBalancingTab } from '../LoadBalancingTab'
import { loadBalancingFieldList } from '../types'

const mockUseSettingsForm = vi.fn()

vi.mock('../hooks/useSettingsForm', () => ({
    useSettingsForm: (...args: unknown[]) => mockUseSettingsForm(...args),
}))

vi.mock('../hooks/useUnsavedChangesGuard', () => ({
    useUnsavedChangesGuard: () => ({ state: 'unblocked', reset: vi.fn(), location: null }),
}))

function makeFormState(overrides: Record<string, string> = {}): Record<string, string> {
    const form: Record<string, string> = {}
    loadBalancingFieldList.forEach((field) => {
        form[field.key] =
            field.type === 'boolean'
                ? 'false'
                : field.type === 'balanced_loads' ||
                    field.type === 'give_way_list' ||
                    field.type === 'protection_points'
                  ? '[]'
                  : ''
    })
    return { ...form, ...overrides }
}

function setupForm({ enabled, intervalSeconds }: { enabled: boolean; intervalSeconds: number }) {
    mockUseSettingsForm.mockReturnValue({
        config: {
            executor: { interval_seconds: intervalSeconds },
            ev_chargers: [],
            water_heaters: [],
        },
        form: makeFormState({ 'load_balancing.enabled': enabled ? 'true' : 'false' }),
        fields: loadBalancingFieldList,
        fieldErrors: {},
        loading: false,
        saving: false,
        statusMessage: '',
        handleChange: vi.fn(),
        save: vi.fn(),
        isDirty: false,
        haEntities: [],
        haLoading: false,
    })
}

function renderTab() {
    return render(
        <MemoryRouter>
            <LoadBalancingTab />
        </MemoryRouter>,
    )
}

describe('LoadBalancingTab slow-tick warning', () => {
    beforeEach(() => {
        mockUseSettingsForm.mockReset()
    })

    it('warns when load balancing is enabled with a slow executor tick', () => {
        setupForm({ enabled: true, intervalSeconds: 300 })
        renderTab()
        const warning = screen.getByRole('alert')
        expect(warning).toHaveTextContent('executor.interval_seconds')
        expect(warning).toHaveTextContent('load_balancing.enabled')
        expect(warning).toHaveTextContent('15 s or less')
    })

    it('does not warn with a fast tick', () => {
        setupForm({ enabled: true, intervalSeconds: 5 })
        renderTab()
        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('does not warn while load balancing is disabled', () => {
        setupForm({ enabled: false, intervalSeconds: 300 })
        renderTab()
        expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })
})

it('shows coordination settings and their help text in the advanced view', () => {
    setupForm({ enabled: true, intervalSeconds: 5 })
    render(
        <MemoryRouter>
            <LoadBalancingTab advancedMode />
        </MemoryRouter>,
    )
    expect(screen.getByText('Coordination & Wear')).toBeInTheDocument()
    expect(screen.getByText('Max time between ramp-up steps (seconds)')).toBeInTheDocument()
    expect(screen.getByText('Write deadband (%)')).toBeInTheDocument()
    expect(screen.getByText('Pending increase timeout (seconds)')).toBeInTheDocument()
})

const POINT = {
    id: 'main',
    name: 'Main fuse',
    position: 'grid',
    phase_sensors: { l1: 'sensor.l1', l2: 'sensor.l2', l3: 'sensor.l3' },
}

function withPoints(points: unknown[]) {
    setupForm({ enabled: true, intervalSeconds: 5 })
    const state = mockUseSettingsForm.getMockImplementation()!()
    mockUseSettingsForm.mockReturnValue({
        ...state,
        config: { ...state.config, system: { grid: { main_fuse_a: 25 } } },
        form: { ...state.form, 'load_balancing.protection_points': JSON.stringify(points) },
    })
}

it.each([
    ['typ_c', '80'],
    ['diazed_gg', '65'],
    ['custom', '80'],
])('shows preset %s and its safety placeholder on the point card', (preset, safety) => {
    withPoints([{ ...POINT, fuse_preset: preset }])
    renderTab()
    expect(screen.getByRole('spinbutton', { name: /Intervene at/ })).toHaveAttribute('placeholder', safety)
    if (preset === 'custom') {
        expect(screen.getByLabelText('Custom point 1 overload (%)')).toHaveValue(130)
        expect(screen.getByLabelText('Custom point 2 trip time (s)')).toHaveValue(4)
    } else {
        expect(screen.queryByLabelText('Custom point 1 overload (%)')).not.toBeInTheDocument()
    }
})

it('shows one card per point with the fuse characteristic graph inside it', () => {
    withPoints([POINT])
    const { container } = renderTab()
    expect(screen.getByRole('region', { name: 'Protection point Main fuse' })).toBeInTheDocument()
    expect(container.querySelectorAll('figure svg').length).toBe(1)
    expect(screen.getByRole('img', { name: /Typ C fuse characteristics/ })).toBeInTheDocument()
})

it('replaces the single-fuse fields with the protection points list', () => {
    const keys = loadBalancingFieldList.map((field) => field.key)
    expect(keys).toContain('load_balancing.protection_points')
    for (const gone of [
        'load_balancing.protected_fuse_a',
        'load_balancing.fuse_preset',
        'load_balancing.fuse_safety_percent',
        'load_balancing.fuse_custom_points',
        'load_balancing.phase_sign',
        'input_sensors.grid_current_l1',
        'input_sensors.grid_current_l2',
        'input_sensors.grid_current_l3',
    ]) {
        expect(keys).not.toContain(gone)
    }
    expect(keys).not.toContain('system.grid.main_fuse_a')
})
