import { describe, expect, it } from 'vitest'
import { socketPathFor } from './socketPath'

describe('socketPathFor', () => {
    it('root page with the backend-injected base "/"', () => {
        expect(socketPathFor('https://darkstar.local/', true)).toBe('/socket.io')
    })
    it('deep link in prod: base stays "/" so the path does too', () => {
        expect(socketPathFor('https://darkstar.local/', true)).toBe('/socket.io')
    })
    it('deep link in dev (no base tag): the page path is not a prefix', () => {
        expect(socketPathFor('http://localhost:5173/executor', false)).toBe('/socket.io')
        expect(socketPathFor('http://localhost:5173/executor?debug=true', false)).toBe('/socket.io')
    })
    it('HA ingress prefix, root and deep link (base tag carries the prefix)', () => {
        const base = 'https://ha.local/api/hassio_ingress/abc123/'
        expect(socketPathFor(base, true)).toBe('/api/hassio_ingress/abc123/socket.io')
        // document.baseURI is the base href even when the page URL is .../executor
        expect(socketPathFor(base, true)).toBe('/api/hassio_ingress/abc123/socket.io')
    })
    it('adds a missing trailing slash to the base', () => {
        expect(socketPathFor('https://ha.local/ingress/x', true)).toBe('/ingress/x/socket.io')
    })
})
