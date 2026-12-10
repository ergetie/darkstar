import { useEffect, useRef, useState } from 'react'
import { ConnectionState, getConnectionState, getSocket, requestSnapshot, subscribeConnection } from './socket'

export const useSocket = (event: string, callback: (data: unknown) => void) => {
    // Store the latest callback in a ref so we don't have to re-subscribe on every render
    const callbackRef = useRef(callback)

    // Update ref when callback changes
    useEffect(() => {
        callbackRef.current = callback
    }, [callback])

    useEffect(() => {
        const socket = getSocket()

        // Use a stable wrapper function
        const handleEvent = (data: unknown) => {
            if (callbackRef.current) {
                callbackRef.current(data)
            }
        }

        socket.on(event, handleEvent)
        requestSnapshot(event)

        return () => {
            socket.off(event, handleEvent)
        }
    }, [event]) // Only re-subscribe if the event name itself changes
}

export const useSocketStatus = (): ConnectionState => {
    const [status, setStatus] = useState<ConnectionState>(getConnectionState())

    useEffect(() => {
        const unsubscribe = subscribeConnection(setStatus)
        return () => {
            unsubscribe()
        }
    }, [])

    return status
}
