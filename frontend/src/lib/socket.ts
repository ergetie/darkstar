import { Manager, Socket } from 'socket.io-client'
import { socketPathFor } from './socketPath'

// Singleton socket instance
let socket: Socket | null = null

// Connection-state store: lets the rest of the app know live vs. stale
// without threading callbacks through getSocket().
export type ConnectionState = 'connecting' | 'connected' | 'offline'

const OFFLINE_ESCALATION_MS = 10_000

let connectionState: ConnectionState = 'connecting'
let escalationTimer: ReturnType<typeof setTimeout> | null = null
const connectionListeners = new Set<(v: ConnectionState) => void>()

const clearEscalationTimer = () => {
    if (escalationTimer !== null) {
        clearTimeout(escalationTimer)
        escalationTimer = null
    }
}

const setConnectionState = (value: ConnectionState) => {
    connectionState = value
    connectionListeners.forEach((listener) => listener(value))
}

export const getConnectionState = (): ConnectionState => connectionState

export const subscribeConnection = (listener: (v: ConnectionState) => void) => {
    connectionListeners.add(listener)
    return () => connectionListeners.delete(listener)
}

// Events the server can replay from its cache (backend/events.py SNAPSHOT_EVENTS).
const SNAPSHOT_EVENTS = new Set(['live_metrics', 'executor_status'])
// Listeners mounting in the same commit share one request.
const SNAPSHOT_COALESCE_MS = 50

const pendingSnapshotEvents = new Set<string>()
let snapshotTimer: ReturnType<typeof setTimeout> | null = null

/**
 * Ask the server for the current state of `event`. The server pushes changes
 * only, so a listener that starts after the connect snapshot (route change,
 * remount, hot reload) would otherwise see nothing until a value next changes.
 * Calls within SNAPSHOT_COALESCE_MS are merged into one request. When the
 * socket is not connected yet, the server's connect snapshot covers it.
 */
export const requestSnapshot = (event: string) => {
    if (!SNAPSHOT_EVENTS.has(event)) return
    pendingSnapshotEvents.add(event)
    if (snapshotTimer !== null) return
    snapshotTimer = setTimeout(() => {
        snapshotTimer = null
        const events = [...pendingSnapshotEvents]
        pendingSnapshotEvents.clear()
        const current = getSocket()
        if (current.connected) current.emit('request_snapshot', { events })
    }, SNAPSHOT_COALESCE_MS)
}

export const getSocket = () => {
    if (!socket) {
        // REV F11: Fix Socket.IO connection for HA Ingress
        // document.baseURI respects <base href> tag injected by backend

        const baseUrl = new URL(document.baseURI)
        const isIngressPath = baseUrl.pathname.includes('hassio_ingress')

        // Base path: the injected <base href> (ingress prefix or "/"), see socketPath.ts
        const socketPath = socketPathFor(document.baseURI, document.querySelector('base[href]') !== null) + '/'

        const params = new URLSearchParams(window.location.search)
        const isDebug = params.get('debug') === 'true'
        const overridePath = params.get('socket_path')
        const overrideTransports = params.get('socket_transports')?.split(',')

        // Helper for conditional logging
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const debugLog = (...args: any[]) => {
            if (isDebug) {
                console.log(...args)
            }
        }

        debugLog('========================================')
        debugLog('🔌 Socket.IO Connection Diagnosis (Manager Pattern)')
        debugLog('========================================')
        debugLog('📍 document.baseURI:', document.baseURI)
        debugLog('📍 Origin:', baseUrl.origin)
        debugLog('📍 Pathname:', baseUrl.pathname)
        debugLog('📍 Is Ingress:', isIngressPath)
        debugLog('📍 Socket Path:', socketPath)
        debugLog('========================================')

        // 1. Create the Manager: Handles the low-level connection (Engine.IO)
        // We configure the path here to ensure it travels through HA Ingress correctly.
        // REV F11 UPDATE: Runtime configuration for debugging without redeploy

        // Default: Force websocket, remove trailing slash
        const finalPath = overridePath || socketPath.replace(/\/$/, '')
        const finalTransports = overrideTransports || ['websocket']

        debugLog('🔧 Socket Config Overrides:', {
            overridePath,
            overrideTransports,
            finalPath,
            finalTransports,
        })

        const manager = new Manager(baseUrl.origin, {
            path: finalPath,
            transports: finalTransports,
            autoConnect: false, // We will connect manually
            reconnection: true,
            reconnectionDelay: 1000,
            reconnectionDelayMax: 5000,
            reconnectionAttempts: Infinity,
        })

        // 2. Create the Socket: Handles the application protocol (Namespace)
        // We EXPLICITLY connect to the default namespace '/' to avoid any auto-discovery ambiguity.
        socket = manager.socket('/')

        // Debug Manager events (Transport Layer)
        manager.on('open', () => {
            debugLog('🔌 Manager: Transport OPENED')
            // Log the transport details
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const transport = (manager.engine as any).transport
            debugLog('   Transport Type:', transport.name)
            debugLog('   Transport URL:', transport.opts.path)

            // Hook into low-level packet creation to see what we are sending
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            manager.engine.on('packetCreate', (packet: any) => {
                debugLog('📤 Manager: Sending Packet:', packet.type, packet.data)
            })

            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            manager.engine.on('packet', (packet: any) => {
                debugLog('📥 Manager: Received Packet:', packet.type, packet.data)
            })
        })

        manager.on('error', (err: Error) => console.error('🔌 Manager: Transport ERROR:', err))
        manager.on('close', (reason: string) => debugLog('🔌 Manager: Transport CLOSED:', reason))
        manager.on('reconnect_attempt', (attempt: number) => debugLog(`🔌 Manager: Reconnect attempt ${attempt}`))

        // Manually trigger connection now that listeners are attached
        debugLog('🔌 Manager: Initiating manual connection...')
        manager.open((err?: Error) => {
            if (err) {
                console.error('🔌 Manager: Open failed:', err)
            } else {
                debugLog('🔌 Manager: Open successful, connecting socket...')
                socket?.connect()
            }
        })

        // Debug Socket events (Application Layer)
        socket.onAny((event, ...args) => {
            debugLog('🔌 Socket.IO RX event:', event, args)
        })

        socket.on('connect', () => {
            debugLog('✅ Socket.IO CONNECTED! SID:', socket?.id)
            clearEscalationTimer()
            setConnectionState('connected')
        })

        socket.on('disconnect', (reason: string) => {
            console.warn('🔌 Socket.IO DISCONNECTED:', reason)
            clearEscalationTimer()
            setConnectionState('connecting')
            escalationTimer = setTimeout(() => {
                setConnectionState('offline')
            }, OFFLINE_ESCALATION_MS)
        })

        socket.on('connect_error', (error: Error) => {
            console.error('❌ Socket.IO connect_error:', error.message)
            // Hint for debugging
            if (isDebug && error.message.includes('xhr poll error')) {
                console.error('💡 HINT: XHR poll error usually means:')
                console.error('   1. Wrong path - server not listening at:', socketPath)
                console.error('   2. CORS issue')
                console.error('   3. Proxy issue - HA Ingress not forwarding correctly')
            }
        })
    }
    return socket
}
