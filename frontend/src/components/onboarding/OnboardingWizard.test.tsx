import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => {
    class MockApiError extends Error {
        status = 400
        detail: unknown

        constructor(message: string, detail?: unknown) {
            super(message)
            this.detail = detail
        }
    }

    return {
        ApiError: MockApiError,
        config: vi.fn(),
        configSave: vi.fn(),
        listProfiles: vi.fn(),
        profileSuggestions: vi.fn(),
        haSaveConnection: vi.fn(),
        haDiscovery: vi.fn(),
        haCoreConfig: vi.fn(),
        suggestions: vi.fn(),
        readiness: vi.fn(),
        onboarding: vi.fn(),
        saveOnboarding: vi.fn(),
        executorRun: vi.fn(),
    }
})

vi.mock('../../lib/api', () => ({
    Api: {
        config: api.config,
        configSave: api.configSave,
        listProfiles: api.listProfiles,
        profileSuggestions: api.profileSuggestions,
        haSaveConnection: api.haSaveConnection,
        haDiscovery: api.haDiscovery,
        haCoreConfig: api.haCoreConfig,
        setup: {
            suggestions: api.suggestions,
            readiness: api.readiness,
            onboarding: api.onboarding,
            saveOnboarding: api.saveOnboarding,
        },
        executor: { run: api.executorRun },
    },
    ApiError: api.ApiError,
}))

import { OnboardingWizard } from './OnboardingWizard'

const profile = {
    name: 'generic',
    description: 'Generic inverter',
    supported_brands: [],
    version: '1',
    schema_version: 2,
    entities: {},
    modes: {},
    behavior: { control_unit: 'W' as const },
    status: undefined as 'tested' | 'community' | undefined,
}

const baseConfig = () => ({
    system: {
        inverter_profile: 'generic',
        has_solar: false,
        has_battery: false,
        has_water_heater: false,
        has_ev_charger: false,
        grid_meter_type: 'net',
        grid: { max_power_kw: 5, main_fuse_a: 25 },
        location: { latitude: 59.3, longitude: 18 },
    },
    nordpool: { price_area: 'SE3', currency: 'SEK' },
    timezone: 'Europe/Stockholm',
    pricing: { vat_percent: 25, energy_tax_sek: 0.5, grid_transfer_fee_sek: 0.1 },
    installation_stats: { enabled: true, endpoint: 'https://telemetry.wxl.se/api/ping' },
    battery: { capacity_kwh: 8, min_soc_percent: 10, max_soc_percent: 90, max_charge_w: 4000, max_discharge_w: 4000 },
    input_sensors: {},
    executor: { shadow_mode: true },
})

const close = vi.fn<() => void>()
let resolveReadiness!: (value: { ready: boolean; checks: unknown[] }) => void
let confirmSpy: ReturnType<typeof vi.spyOn>
let originalPath = '/'

function setup(
    currentStep = 'connect',
    options: {
        profiles?: (typeof profile)[]
        readiness?: { ready: boolean; checks: unknown[] }
        config?: Record<string, unknown>
        setupSuggestions?: Record<string, unknown>
        profileSuggestionResult?: Record<string, unknown>
        haCoreConfig?: { latitude: number; longitude: number; time_zone: string; currency: string }
        discoveryEntities?: {
            entity_id: string
            friendly_name: string
            domain: string
            state?: string
            unit_of_measurement?: string
        }[]
        failDiscoveryInitially?: boolean
        failSuggestionsInitially?: boolean
        deferReadiness?: boolean
        failReadiness?: boolean
        progress?: {
            status: 'not_started' | 'in_progress' | 'dismissed' | 'completed'
            current_step: string | null
            completed_steps: string[]
        }
    } = {},
) {
    api.config.mockResolvedValue(options.config ?? baseConfig())
    api.configSave.mockResolvedValue({ warnings: [] })
    api.listProfiles.mockResolvedValue(options.profiles ?? [profile])
    api.profileSuggestions.mockResolvedValue(
        options.profileSuggestionResult ?? { patch: {}, candidates: {}, current: {}, missing_required: [] },
    )
    api.haSaveConnection.mockResolvedValue({ status: 'ok', message: 'Credentials tested and saved.' })
    api.haDiscovery.mockResolvedValue({ entities: options.discoveryEntities ?? [], registry_available: true })
    api.haCoreConfig.mockResolvedValue({
        latitude: options.haCoreConfig?.latitude ?? 59.3,
        longitude: options.haCoreConfig?.longitude ?? 18,
        time_zone: options.haCoreConfig?.time_zone ?? 'Europe/Stockholm',
        currency: options.haCoreConfig?.currency ?? 'SEK',
    })
    api.suggestions.mockResolvedValue(
        options.setupSuggestions ?? { patch: {}, candidates: {}, missing_required: [], brands: [] },
    )
    if (options.failDiscoveryInitially)
        api.haDiscovery
            .mockRejectedValueOnce(new Error('No saved Home Assistant connection'))
            .mockResolvedValue({ entities: options.discoveryEntities ?? [], registry_available: true })
    if (options.failSuggestionsInitially) {
        api.suggestions
            .mockRejectedValueOnce(new Error('Home Assistant discovery is unavailable'))
            .mockResolvedValue(
                options.setupSuggestions ?? { patch: {}, candidates: {}, missing_required: [], brands: [] },
            )
        api.profileSuggestions
            .mockRejectedValueOnce(new Error('Home Assistant discovery is unavailable'))
            .mockResolvedValue(
                options.profileSuggestionResult ?? { patch: {}, candidates: {}, current: {}, missing_required: [] },
            )
    }
    api.readiness.mockResolvedValue(options.readiness ?? { ready: true, checks: [] })
    if (options.deferReadiness) {
        api.readiness.mockImplementation(
            () =>
                new Promise((resolve) => {
                    resolveReadiness = resolve
                }),
        )
    }
    if (options.failReadiness) api.readiness.mockRejectedValueOnce(new Error('Readiness service is unavailable'))
    api.onboarding.mockResolvedValue(
        options.progress ?? { status: 'in_progress', current_step: currentStep, completed_steps: [] },
    )
    api.saveOnboarding.mockImplementation(async (value) => value)
    api.executorRun.mockResolvedValue({})
    close.mockReset()
    render(<OnboardingWizard onClose={close} />)
}

describe('OnboardingWizard', () => {
    beforeEach(() => {
        vi.clearAllMocks()
        Element.prototype.scrollIntoView = vi.fn()
        originalPath = window.location.pathname
        window.history.pushState({}, '', '/')
        confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true)
    })

    afterEach(() => {
        confirmSpy.mockRestore()
        window.history.pushState({}, '', originalPath)
    })

    it('resumes at the saved step, edits a prior value, and saves that edit', async () => {
        setup('pricing')
        expect(await screen.findByRole('heading', { name: 'Location & pricing' })).toBeInTheDocument()

        fireEvent.click(screen.getByRole('button', { name: 'Back' }))

        expect(await screen.findByRole('heading', { name: 'My system' })).toBeInTheDocument()
        fireEvent.change(screen.getByLabelText(/Maximum grid import/), { target: { value: '8' } })
        fireEvent.click(screen.getByRole('button', { name: 'Next' }))

        await waitFor(() =>
            expect(api.configSave).toHaveBeenCalledWith(
                expect.objectContaining({
                    system: expect.objectContaining({
                        grid: expect.objectContaining({ max_power_kw: 8 }),
                    }),
                }),
            ),
        )
        await waitFor(() =>
            expect(api.saveOnboarding).toHaveBeenLastCalledWith(expect.objectContaining({ current_step: 'pricing' })),
        )
    })

    it('shows backend validation guidance inline and stays on the invalid step', async () => {
        setup('system')
        api.configSave.mockRejectedValueOnce(
            new api.ApiError('Configuration is invalid', {
                errors: [{ message: 'Grid limit is invalid', guidance: 'Enter a positive value in kW.' }],
            }),
        )

        fireEvent.click(await screen.findByRole('button', { name: 'Next' }))

        expect(await screen.findByRole('alert')).toHaveTextContent(
            'Grid limit is invalid: Enter a positive value in kW.',
        )
        expect(screen.getByRole('heading', { name: 'My system' })).toBeInTheDocument()
        expect(api.saveOnboarding).not.toHaveBeenCalledWith(expect.objectContaining({ current_step: 'pricing' }))
    })

    it.each([
        ['Skip setup', 'Skip setup for now? You can reopen it from Settings.'],
        ['Close setup', 'Close setup and save your progress?'],
    ])('%s dismisses onboarding while preserving saved progress', async (action, confirmation) => {
        setup('pricing', {
            progress: { status: 'in_progress', current_step: 'pricing', completed_steps: ['connect'] },
        })
        fireEvent.click(await screen.findByRole('button', { name: action }))

        await waitFor(() => expect(close).toHaveBeenCalledOnce())
        expect(confirmSpy).toHaveBeenCalledWith(confirmation)
        expect(api.saveOnboarding).toHaveBeenLastCalledWith({
            status: 'dismissed',
            current_step: 'pricing',
            completed_steps: ['connect'],
        })
    })

    it('resumes a dismissed setup from the saved step when reopened manually', async () => {
        setup('connect', {
            progress: { status: 'dismissed', current_step: 'pricing', completed_steps: ['connect'] },
        })

        expect(await screen.findByRole('heading', { name: 'Location & pricing' })).toBeInTheDocument()
        expect(api.saveOnboarding).toHaveBeenLastCalledWith({
            status: 'in_progress',
            current_step: 'pricing',
            completed_steps: ['connect'],
        })
    })

    it('uses profiles returned by the API instead of a hardcoded list', async () => {
        setup('inverter', {
            profiles: [profile, { ...profile, name: 'sungrow', description: 'Sungrow inverter' }],
        })
        fireEvent.click(await screen.findByText('generic — Generic inverter'))

        expect(await screen.findByText('sungrow — Sungrow inverter')).toBeInTheDocument()
        expect(api.listProfiles).toHaveBeenCalledOnce()
    })

    it('shows the status badge of the selected profile in the profile picker', async () => {
        setup('inverter', { profiles: [{ ...profile, status: 'tested' as const }] })
        expect(await screen.findByText('Tested')).toHaveClass('badge-good')
    })

    it('shows a profile without a status as Community in the profile picker', async () => {
        setup('inverter')
        expect(await screen.findByText('Community')).toHaveClass('badge-muted')
    })

    it('preselects the shipped suggested profile only when the profile field is empty', async () => {
        const defaults = baseConfig()
        const freshConfig = { ...defaults, system: { ...defaults.system, inverter_profile: null } }
        setup('inverter', {
            config: freshConfig,
            setupSuggestions: {
                patch: {},
                candidates: {},
                missing_required: [],
                brands: [],
                suggested_profile: 'generic',
            },
        })
        expect(await screen.findByText('generic — Generic inverter')).toBeInTheDocument()
    })

    it('preserves configured zero latitude and longitude when Home Assistant reports another location', async () => {
        const defaults = baseConfig()
        setup('pricing', {
            config: {
                ...defaults,
                system: { ...defaults.system, location: { latitude: 0, longitude: 0 } },
            },
            haCoreConfig: {
                latitude: 59.3,
                longitude: 18,
                time_zone: 'Europe/Stockholm',
                currency: 'SEK',
            },
        })

        expect(await screen.findByLabelText(/Latitude/)).toHaveValue(0)
        expect(screen.getByLabelText(/Longitude/)).toHaveValue(0)
    })

    it('shows price units in the currency chosen for the installation', async () => {
        const defaults = baseConfig()
        setup('pricing', { config: { ...defaults, nordpool: { ...defaults.nordpool, currency: 'EUR' } } })

        await screen.findByLabelText(/Latitude/)
        expect(screen.getAllByText('EUR/kWh').length).toBeGreaterThan(0)
        expect(screen.queryByText('SEK/kWh')).not.toBeInTheDocument()
    })

    it('keeps a configured profile and offers a different supported suggestion', async () => {
        setup('inverter', {
            profiles: [profile, { ...profile, name: 'sungrow', description: 'Sungrow inverter' }],
            setupSuggestions: {
                patch: {},
                candidates: {},
                missing_required: [],
                brands: [],
                suggested_profile: 'sungrow',
            },
        })
        expect(await screen.findByText('Suggested profile: sungrow.')).toBeInTheDocument()
        expect(screen.getByText('generic — Generic inverter')).toBeInTheDocument()
    })

    it('saves typed standalone credentials and refreshes suggestions after discovery recovers', async () => {
        const entity = {
            entity_id: 'sensor.house_power',
            friendly_name: 'House power',
            domain: 'sensor',
            state: '1250',
            unit_of_measurement: 'W',
        }
        const setupSuggestions = {
            patch: { input_sensors: { load_power: 'sensor.house_power' } },
            candidates: {
                'input_sensors.load_power': [
                    { entity_id: 'sensor.house_power', confidence: 'high', reasons: ['Matches house load'] },
                ],
            },
            missing_required: [],
            brands: [],
            suggested_profile: 'generic',
        }
        setup('connect', {
            failDiscoveryInitially: true,
            failSuggestionsInitially: true,
            discoveryEntities: [entity],
            setupSuggestions,
            profileSuggestionResult: { patch: {}, candidates: {}, current: {}, missing_required: [] },
        })

        expect(await screen.findByText(/No saved Home Assistant connection/)).toBeInTheDocument()
        fireEvent.change(screen.getByLabelText(/Home Assistant URL/), { target: { value: 'http://ha.local/' } })
        fireEvent.change(screen.getByLabelText(/Long-lived access token/), { target: { value: 'test-token' } })
        fireEvent.click(screen.getByRole('button', { name: 'Test connection and save' }))

        await waitFor(() =>
            expect(api.haSaveConnection).toHaveBeenCalledWith({ url: 'http://ha.local/', token: 'test-token' }),
        )
        await waitFor(() => expect(api.suggestions).toHaveBeenCalledTimes(2))
        await waitFor(() => expect(api.profileSuggestions).toHaveBeenCalledTimes(2))
        await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled())
        fireEvent.click(screen.getByRole('button', { name: 'Next' }))
        expect(await screen.findByRole('heading', { name: 'My system' })).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Next' }))
        expect(await screen.findByRole('heading', { name: 'Location & pricing' })).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Next' }))
        expect(await screen.findByRole('heading', { name: 'Inverter' })).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Next' }))

        expect(await screen.findByRole('heading', { name: 'Core sensors' })).toBeInTheDocument()
        expect(screen.getByText('House power')).toBeInTheDocument()
        expect(screen.getByText('Auto-detected')).toBeInTheDocument()
    })

    it('auto-checks the add-on connection without showing credential fields', async () => {
        window.history.pushState({}, '', '/hassio_ingress/abc/')
        setup()

        expect(await screen.findByText('Home Assistant add-on connection verified.')).toBeInTheDocument()
        expect(screen.queryByLabelText(/Home Assistant URL/)).not.toBeInTheDocument()
        expect(screen.queryByLabelText(/Long-lived access token/)).not.toBeInTheDocument()
        expect(api.haSaveConnection).not.toHaveBeenCalled()
    })

    it('saves an optional synthetic daily load estimate with the core sensor step', async () => {
        const defaults = baseConfig()
        setup('sensors', {
            config: {
                ...defaults,
                input_sensors: { load_power: 'sensor.house', grid_power: 'sensor.grid' },
            },
        })
        expect(await screen.findByRole('heading', { name: 'Core sensors' })).toBeInTheDocument()

        // No counter-vs-estimate toggle: the estimate is a plain optional field
        expect(screen.queryByText('Use total energy sensor')).not.toBeInTheDocument()
        fireEvent.change(screen.getByLabelText(/Estimated daily use/), { target: { value: '20' } })
        fireEvent.click(screen.getByRole('button', { name: 'Next' }))

        await waitFor(() =>
            expect(api.configSave).toHaveBeenCalledWith(
                expect.objectContaining({
                    input_sensors: expect.objectContaining({ synthetic_daily_load_kwh: 20 }),
                }),
            ),
        )
    })

    it('completes the core sensor step without a synthetic estimate', async () => {
        const defaults = baseConfig()
        setup('sensors', {
            config: {
                ...defaults,
                input_sensors: { load_power: 'sensor.house', grid_power: 'sensor.grid' },
            },
        })
        expect(await screen.findByRole('heading', { name: 'Core sensors' })).toBeInTheDocument()
        expect(screen.getByLabelText(/Estimated daily use/)).toHaveValue(null)
        expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled()
    })

    it('shows power units for sensors and no cumulative energy counters', async () => {
        const defaults = baseConfig()
        setup('sensors', {
            config: {
                ...defaults,
                system: { ...defaults.system, has_battery: true },
            },
        })

        expect(await screen.findByRole('heading', { name: 'Core sensors' })).toBeInTheDocument()
        expect(screen.getAllByText('Power sensors should report W or kW.').length).toBeGreaterThan(0)
        expect(screen.getByText('State of charge should be between 0 and 100%.')).toBeInTheDocument()
        expect(screen.queryByText(/Cumulative energy sensors/)).not.toBeInTheDocument()
        expect(screen.queryByText(/Total house energy/)).not.toBeInTheDocument()
    })

    it('asks for current and voltage, not watts, for an amp-controlled profile', async () => {
        const defaults = baseConfig()
        setup('battery', {
            profiles: [{ ...profile, behavior: { control_unit: 'A' as never } }],
            config: { ...defaults, system: { ...defaults.system, has_battery: true } },
        })

        expect(await screen.findByLabelText(/Maximum charge current/)).toBeInTheDocument()
        expect(screen.getByLabelText(/Maximum discharge current/)).toBeInTheDocument()
        expect(screen.getByLabelText(/Nominal battery voltage/)).toBeInTheDocument()
        expect(screen.queryByLabelText(/Maximum charge power/)).not.toBeInTheDocument()
        expect(screen.queryByLabelText(/Maximum discharge power/)).not.toBeInTheDocument()
    })

    it('asks for watts, not current, for a watt-controlled profile', async () => {
        const defaults = baseConfig()
        setup('battery', {
            config: { ...defaults, system: { ...defaults.system, has_battery: true } },
        })

        expect(await screen.findByLabelText(/Maximum charge power/)).toBeInTheDocument()
        expect(screen.getByLabelText(/Maximum discharge power/)).toBeInTheDocument()
        expect(screen.queryByLabelText(/Maximum charge current/)).not.toBeInTheDocument()
        expect(screen.queryByLabelText(/Maximum discharge current/)).not.toBeInTheDocument()
    })

    it('does not request counter roles from the suggestions endpoint', async () => {
        setup('sensors')
        expect(await screen.findByRole('heading', { name: 'Core sensors' })).toBeInTheDocument()
        await waitFor(() => expect(api.suggestions).toHaveBeenCalled())
        const roles = api.suggestions.mock.calls.flatMap((call: unknown[]) => call.flat().map(String))
        expect(roles.join(',')).not.toMatch(/total_/)
    })

    it('routes a failed readiness check to the owning step', async () => {
        setup('review', {
            readiness: {
                ready: false,
                checks: [
                    {
                        id: 'battery_soc',
                        group: 'sensors',
                        status: 'fail',
                        message: 'Battery state of charge is missing',
                        fix_hint: 'Choose a battery SoC sensor.',
                        settings_path: 'input_sensors.battery_soc',
                    },
                ],
            },
        })
        expect(await screen.findByText('Battery state of charge is missing')).toBeInTheDocument()

        fireEvent.click(screen.getByRole('button', { name: 'Fix' }))

        expect(await screen.findByRole('heading', { name: 'Core sensors' })).toBeInTheDocument()
        await waitFor(() =>
            expect(api.saveOnboarding).toHaveBeenLastCalledWith(expect.objectContaining({ current_step: 'sensors' })),
        )
    })

    describe('Water heater step vacation switch', () => {
        const waterConfig = (inputSensors: Record<string, unknown> = {}) => ({
            ...baseConfig(),
            system: { ...baseConfig().system, has_water_heater: true },
            water_heaters: [
                {
                    id: 'main_tank',
                    name: 'Main tank',
                    enabled: true,
                    power_kw: 3,
                    type: 'binary',
                    target_entity: 'switch.tank',
                },
            ],
            input_sensors: inputSensors,
        })

        it('offers an optional vacation switch and saves without it', async () => {
            setup('water', { config: waterConfig() })
            expect(await screen.findByText('Vacation switch (optional)')).toBeInTheDocument()
            fireEvent.click(screen.getByRole('button', { name: 'Next' }))
            await waitFor(() => expect(api.configSave).toHaveBeenCalled())
            const saved = api.configSave.mock.calls[0][0] as Record<string, unknown>
            expect(saved).toHaveProperty('water_heaters')
            expect(saved).not.toHaveProperty('input_sensors')
        })

        it('saves a configured vacation switch under input_sensors', async () => {
            setup('water', { config: waterConfig({ vacation_mode: 'input_boolean.vacation' }) })
            await screen.findByText('Vacation switch (optional)')
            fireEvent.click(screen.getByRole('button', { name: 'Next' }))
            await waitFor(() => expect(api.configSave).toHaveBeenCalled())
            expect(api.configSave.mock.calls[0][0]).toEqual(
                expect.objectContaining({ input_sensors: { vacation_mode: 'input_boolean.vacation' } }),
            )
        })
    })

    describe('Fuse protection step', () => {
        const gridSensors = { l1: 'sensor.g1', l2: 'sensor.g2', l3: 'sensor.g3' }
        const fuseConfig = (loadBalancing: Record<string, unknown>) => ({
            ...baseConfig(),
            system: {
                ...baseConfig().system,
                has_solar: true,
                has_water_heater: true,
                has_ev_charger: true,
                has_battery: true,
            },
            water_heaters: [{ id: 'main_tank', name: 'Main tank', enabled: true }],
            ev_chargers: [{ id: 'tesla', name: 'Tesla', enabled: true, type: 'current' }],
            load_balancing: loadBalancing,
        })
        const entities = ['g1', 'g2', 'g3', 'h1', 'h2', 'h3'].map((id) => ({
            entity_id: `sensor.${id}`,
            friendly_name: id.toUpperCase(),
            domain: 'sensor',
            state: '5',
            unit_of_measurement: 'A',
        }))

        it('comes between EV and Review and counts as step 10 of 11', async () => {
            setup('fuse', { config: fuseConfig({ enabled: false }) })
            expect(await screen.findByRole('heading', { name: 'Fuse protection' })).toBeInTheDocument()
            expect(screen.getByText('Step 10 of 11')).toBeInTheDocument()
        })

        it('with the toggle off shows one consequence line, no sections, and saves enabled false', async () => {
            setup('fuse', { config: fuseConfig({ enabled: false }) })
            await screen.findByRole('heading', { name: 'Fuse protection' })
            expect(screen.getByText(/Without it Darkstar still keeps the plan under the main fuse/)).toBeInTheDocument()
            expect(screen.queryByText(/Grid fuse/)).not.toBeInTheDocument()

            fireEvent.click(screen.getByRole('button', { name: 'Next' }))
            await waitFor(() => expect(api.configSave).toHaveBeenCalledWith({ load_balancing: { enabled: false } }))
        })

        it('turning it on shows the grid fuse with the rating from My system and blocks Next until sensors are set', async () => {
            setup('fuse', { config: fuseConfig({ enabled: false }) })
            await screen.findByRole('heading', { name: 'Fuse protection' })
            fireEvent.click(
                screen.getByText('Protect my fuses (load balancing)').closest('label')!.querySelector('.toggle')!,
            )

            expect(await screen.findByText(/Grid fuse · 25 A/)).toBeInTheDocument()
            expect(screen.getByText(/rating from "My system"/)).toBeInTheDocument()
            expect(screen.getByText('Grid fuse: select the L1, L2 and L3 sensors.')).toBeInTheDocument()
            expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
            expect(screen.getByText('Tesla (EV)')).toBeInTheDocument()
            expect(screen.getByText('Main tank (water)')).toBeInTheDocument()
            expect(screen.getByText('Battery grid charging')).toBeInTheDocument()
        })

        it('adopts the migrated main point without changing its position or rating', async () => {
            setup('fuse', {
                discoveryEntities: entities,
                config: fuseConfig({
                    enabled: true,
                    protection_points: [
                        {
                            id: 'main',
                            name: 'Protected fuse',
                            position: 'unspecified',
                            rating_a: 20,
                            phase_sensors: gridSensors,
                        },
                    ],
                }),
            })
            await screen.findByRole('heading', { name: 'Fuse protection' })
            expect(screen.getByText(/Protected fuse · 20 A/)).toBeInTheDocument()
            expect(screen.queryByText(/rating from "My system"/)).not.toBeInTheDocument()

            fireEvent.click(screen.getByRole('button', { name: 'Next' }))
            await waitFor(() => expect(api.configSave).toHaveBeenCalled())
            const saved = api.configSave.mock.calls[0][0].load_balancing.protection_points
            expect(saved).toHaveLength(1)
            expect(saved[0]).toMatchObject({ id: 'main', position: 'unspecified', rating_a: 20 })
        })

        it('adds a house fuse, writes not_carried for unticked devices, and removes it again', async () => {
            setup('fuse', {
                discoveryEntities: entities,
                config: fuseConfig({
                    enabled: true,
                    protection_points: [
                        { id: 'main', name: 'Grid', position: 'grid', rating_a: null, phase_sensors: gridSensors },
                    ],
                }),
            })
            await screen.findByRole('heading', { name: 'Fuse protection' })
            fireEvent.click(screen.getByRole('button', { name: /Add another fuse \(up to 4\)/ }))

            const house = await screen.findByTestId('fuse-section-house-fuse')
            expect(house).toBeInTheDocument()
            // a new house fuse does not carry the battery; untick the water heater as well
            const toggle = (label: string) =>
                within(house).getByText(label).closest('label')!.querySelector('.toggle') as HTMLElement
            expect(toggle('Battery grid charging')).not.toHaveClass('active')
            expect(toggle('Main tank (water)')).toHaveClass('active')
            expect(screen.getByText(/L1, L2 and L3 must be the same physical phases on every fuse/)).toBeInTheDocument()
            expect(
                screen.getByText(/Power sensors \(W\/kW\) are converted to amps with your grid voltage \(230 V\)/),
            ).toBeInTheDocument()
            fireEvent.click(toggle('Main tank (water)'))
            expect(toggle('Main tank (water)')).not.toHaveClass('active')
            expect(toggle('Tesla (EV)')).toHaveClass('active')

            fireEvent.click(screen.getByRole('button', { name: 'Remove' }))
            await waitFor(() => expect(screen.queryByTestId('fuse-section-house-fuse')).not.toBeInTheDocument())
        })

        it('appends carried devices to the give-way order, shows it and saves it with the step', async () => {
            setup('fuse', {
                discoveryEntities: entities,
                config: fuseConfig({
                    enabled: true,
                    give_way_order: [{ kind: 'shed', id: 'main_tank' }],
                    loads: [{ device_type: 'water_heater', device_id: 'main_tank', phases: [] }],
                    protection_points: [
                        { id: 'main', name: 'Grid', position: 'grid', rating_a: null, phase_sensors: gridSensors },
                    ],
                }),
            })
            await screen.findByRole('heading', { name: 'Fuse protection' })
            const line = await screen.findByTestId('give-way-line')
            expect(line).toHaveTextContent('Turned down first → last: Main tank, Battery, Tesla')
            expect(line).toHaveTextContent('reorder in Settings → Load Balancing')

            fireEvent.click(screen.getByRole('button', { name: 'Next' }))
            await waitFor(() => expect(api.configSave).toHaveBeenCalled())
            const saved = api.configSave.mock.calls[0][0].load_balancing
            expect(saved.give_way_order).toEqual([
                { kind: 'shed', id: 'main_tank' },
                { kind: 'battery', id: 'battery' },
                { kind: 'charger', id: 'tesla' },
            ])
            expect(saved.loads).toEqual([{ device_type: 'water_heater', device_id: 'main_tank', phases: [] }])
        })

        it('leaves the give-way order alone and hides the line while load balancing is off', async () => {
            setup('fuse', { config: fuseConfig({ enabled: false }) })
            await screen.findByRole('heading', { name: 'Fuse protection' })
            expect(screen.queryByTestId('give-way-line')).not.toBeInTheDocument()
            fireEvent.click(screen.getByRole('button', { name: 'Next' }))
            await waitFor(() => expect(api.configSave).toHaveBeenCalledWith({ load_balancing: { enabled: false } }))
        })

        it('is required for an additional fuse to have sensors and a rating, naming the fuse', async () => {
            setup('fuse', {
                config: fuseConfig({
                    enabled: true,
                    protection_points: [
                        { id: 'main', name: 'Grid', position: 'grid', rating_a: null, phase_sensors: gridSensors },
                        {
                            id: 'house',
                            name: 'House fuse',
                            position: 'house',
                            rating_a: null,
                            phase_sensors: { l1: 'sensor.h1', l2: '', l3: '' },
                        },
                    ],
                }),
            })
            await screen.findByRole('heading', { name: 'Fuse protection' })
            expect(screen.getByText('House fuse: select the L2, L3 sensor.')).toBeInTheDocument()
            expect(screen.getByText(/House fuse: Rating must be a whole number/)).toBeInTheDocument()
            expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled()
        })

        it('requests suggestions for the grid phase sensors and routes a fuse check to this step', async () => {
            setup('review', {
                readiness: {
                    ready: false,
                    checks: [
                        {
                            id: 'lb_point_house_l2',
                            group: 'load_balancing',
                            status: 'fail',
                            message: 'House L2: no sensor selected.',
                            fix_hint: 'Choose the L2 current (A) or power (W/kW) sensor of House.',
                            settings_path: 'load_balancing.protection_points.1.phase_sensors.l2',
                        },
                    ],
                },
            })
            expect(await screen.findByText('House L2: no sensor selected.')).toBeInTheDocument()
            await waitFor(() => expect(api.suggestions).toHaveBeenCalled())
            const roles = api.suggestions.mock.calls.flatMap((call: unknown[]) => call.flat().map(String))
            expect(roles.join(',')).toMatch(/grid_phase_l1,grid_phase_l2,grid_phase_l3/)

            fireEvent.click(screen.getByRole('button', { name: 'Fix' }))
            expect(await screen.findByRole('heading', { name: 'Fuse protection' })).toBeInTheDocument()
        })
    })

    it('shows one readiness loading state, then displays returned status totals', async () => {
        setup('review', { deferReadiness: true })
        expect(await screen.findByText(/Checking readiness… Results will appear together/)).toBeInTheDocument()

        await act(async () => {
            resolveReadiness({
                ready: true,
                checks: [
                    { id: 'one', group: 'core', status: 'pass', message: 'First check', settings_path: 'system.grid' },
                    { id: 'two', group: 'core', status: 'warn', message: 'Second check', settings_path: 'system.grid' },
                    {
                        id: 'three',
                        group: 'core',
                        status: 'skipped',
                        message: 'Third check',
                        settings_path: 'system.grid',
                    },
                ],
            })
        })

        expect(await screen.findByText('1/3 checks passed · 1 warnings · 0 failures · 1 skipped')).toBeInTheDocument()
    })

    it('keeps readiness failure guidance mode-neutral on a live rerun', async () => {
        const defaults = baseConfig()
        setup('review', {
            config: { ...defaults, executor: { shadow_mode: false } },
            failReadiness: true,
        })

        expect(
            await screen.findByText(
                /Readiness checks could not be completed\. Refresh to try again; you can still finish setup\./,
            ),
        ).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Finish and keep live mode' })).toBeInTheDocument()
    })

    it('confirms Go live and saves live mode after readiness passes', async () => {
        setup('review', {
            readiness: {
                ready: true,
                checks: [{ id: 'core', group: 'core', status: 'pass', message: 'Ready', settings_path: 'system.grid' }],
            },
        })
        expect(await screen.findByText('Ready')).toBeInTheDocument()

        fireEvent.click(screen.getByRole('button', { name: 'Go live now' }))

        await waitFor(() =>
            expect(api.configSave).toHaveBeenCalledWith({
                installation_stats: { enabled: true },
                executor: { shadow_mode: false },
            }),
        )
        expect(confirmSpy).toHaveBeenCalledWith(
            'Go live now? Darkstar may control your inverter and connected equipment.',
        )
        expect(
            await screen.findByText('Darkstar is live and can control your configured hardware.'),
        ).toBeInTheDocument()
        expect(api.executorRun).not.toHaveBeenCalled()
    })

    it('keeps an existing live mode on rerun and labels Finish accurately', async () => {
        const defaults = baseConfig()
        setup('review', {
            config: { ...defaults, executor: { shadow_mode: false } },
            readiness: {
                ready: true,
                checks: [{ id: 'core', group: 'core', status: 'pass', message: 'Ready', settings_path: 'system.grid' }],
            },
        })
        expect(await screen.findByRole('button', { name: 'Finish and keep live mode' })).toBeInTheDocument()
        expect(
            screen.getAllByRole('status').some((status) => status.textContent?.includes('Current executor mode: Live')),
        ).toBe(true)
        fireEvent.click(screen.getByRole('button', { name: 'Finish and keep live mode' }))

        await waitFor(() =>
            expect(api.configSave).toHaveBeenCalledWith({
                installation_stats: { enabled: true },
                executor: { shadow_mode: false },
            }),
        )
        expect(
            await screen.findByText('Darkstar is live and can control your configured hardware.'),
        ).toBeInTheDocument()
    })

    it('blocks live mode on failed readiness and finishes in shadow without executing controls', async () => {
        setup('review', {
            readiness: {
                ready: false,
                checks: [
                    {
                        id: 'profile',
                        group: 'profile',
                        status: 'fail',
                        message: 'Profile needs attention',
                        fix_hint: 'Choose a profile',
                        settings_path: 'system.inverter_profile',
                    },
                    {
                        id: 'battery_soc',
                        group: 'sensors',
                        status: 'pass',
                        message: 'battery_soc: 50 %.',
                        fix_hint: 'Wrong power-unit guidance must stay hidden.',
                        settings_path: 'input_sensors.battery_soc',
                    },
                ],
            },
        })
        expect(await screen.findByText('Profile needs attention')).toBeInTheDocument()
        expect(screen.getByText('1/2 checks passed · 0 warnings · 1 failures · 0 skipped')).toBeInTheDocument()
        expect(screen.queryByText('Wrong power-unit guidance must stay hidden.')).not.toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Go live now' })).toBeDisabled()

        fireEvent.click(screen.getByRole('button', { name: 'Finish in shadow mode' }))

        await waitFor(() =>
            expect(api.configSave).toHaveBeenCalledWith({
                installation_stats: { enabled: true },
                executor: { shadow_mode: true },
            }),
        )
        await waitFor(() =>
            expect(api.saveOnboarding).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'completed' })),
        )
        expect(api.executorRun).not.toHaveBeenCalled()
        expect(await screen.findByText(/planning in shadow mode/i)).toBeInTheDocument()
    })

    it('defaults a missing reporting choice to enabled and saves it before onboarding completion', async () => {
        const config = baseConfig()
        delete (config as { installation_stats?: unknown }).installation_stats
        setup('review', { config })

        expect(await screen.findByText('Installation statistics')).toBeInTheDocument()
        expect(screen.getByText(/random installation ID, Darkstar version, release channel/i)).toBeInTheDocument()
        expect(screen.getByText(/executor mode \(shadow, live, or unknown\)/i)).toBeInTheDocument()
        const reportingSwitch = screen.getByText('Send daily installation statistics').closest('label')
        expect(reportingSwitch?.querySelector('.toggle')).toHaveClass('active')

        fireEvent.click(screen.getByRole('button', { name: 'Finish in shadow mode' }))

        await waitFor(() =>
            expect(api.configSave).toHaveBeenCalledWith({
                installation_stats: { enabled: true },
                executor: { shadow_mode: true },
            }),
        )
        await waitFor(() =>
            expect(api.saveOnboarding).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'completed' })),
        )
        expect(api.configSave.mock.invocationCallOrder[0]).toBeLessThan(
            api.saveOnboarding.mock.invocationCallOrder[api.saveOnboarding.mock.invocationCallOrder.length - 1],
        )
    })

    it('keeps a saved reporting opt-out when onboarding is rerun', async () => {
        const config = {
            ...baseConfig(),
            installation_stats: { enabled: false, endpoint: 'https://stats.example/ping' },
        }
        setup('review', { config })

        expect(await screen.findByText('Installation statistics')).toBeInTheDocument()
        const reportingSwitch = screen.getByText('Send daily installation statistics').closest('label')
        expect(reportingSwitch?.querySelector('.toggle')).not.toHaveClass('active')
        fireEvent.click(screen.getByRole('button', { name: 'Finish in shadow mode' }))

        await waitFor(() =>
            expect(api.configSave).toHaveBeenCalledWith({
                installation_stats: { enabled: false },
                executor: { shadow_mode: true },
            }),
        )
    })

    it('saves the final-review opt-out before completing onboarding', async () => {
        setup('review')
        expect(await screen.findByText('Installation statistics')).toBeInTheDocument()
        const reportingSwitch = screen.getByText('Send daily installation statistics').closest('label')
        const toggle = reportingSwitch?.querySelector('.toggle')
        expect(toggle).toHaveClass('active')
        fireEvent.click(toggle!)
        expect(toggle).not.toHaveClass('active')
        fireEvent.click(screen.getByRole('button', { name: 'Finish in shadow mode' }))
        await waitFor(() =>
            expect(api.configSave).toHaveBeenCalledWith({
                installation_stats: { enabled: false },
                executor: { shadow_mode: true },
            }),
        )
        await waitFor(() =>
            expect(api.saveOnboarding).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'completed' })),
        )
        expect(api.configSave.mock.invocationCallOrder[0]).toBeLessThan(
            api.saveOnboarding.mock.invocationCallOrder[api.saveOnboarding.mock.invocationCallOrder.length - 1],
        )
    })

    it('keeps onboarding incomplete when the final configuration save fails', async () => {
        setup('review')
        api.configSave.mockRejectedValueOnce(new api.ApiError('Final save failed'))

        expect(await screen.findByText('Installation statistics')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Finish in shadow mode' }))

        expect(await screen.findByText('Final save failed')).toBeInTheDocument()
        expect(api.saveOnboarding).not.toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' }))
        expect(screen.getByRole('button', { name: 'Finish in shadow mode' })).toBeInTheDocument()
    })
})
