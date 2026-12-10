/**
 * Socket.IO path for the page. The backend injects `<base href>` into every SPA
 * route (the HA ingress prefix, else "/"), so with a base tag the base path is
 * authoritative, deep links included. Without one (Vite dev server), the
 * document URI is the page's own path (e.g. /executor), which is never a
 * prefix, so the socket lives at the root.
 */
export function socketPathFor(baseUri: string, hasBaseTag: boolean): string {
    const pathname = hasBaseTag ? new URL(baseUri).pathname : '/'
    const prefix = pathname.endsWith('/') ? pathname : pathname + '/'
    return prefix + 'socket.io'
}
