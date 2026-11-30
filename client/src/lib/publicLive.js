/**
 * Live updates for the public website.
 *
 * Connects (anonymously) to the server's receive-only `/public` Socket.IO namespace.
 * When staff change roles or site settings in the dashboard, the server sends
 * `public:changed { scopes }` and pages re-fetch that public data – no refresh needed.
 *
 * - The socket library is loaded lazily, after the page has rendered, so it never
 *   slows down first paint.
 * - One shared connection for the whole tab, opened while something is listening.
 * - After a reconnect (e.g. laptop woke up), every listener refreshes once in case
 *   an update was missed while offline.
 */
import { useEffect, useRef } from 'react';

const listeners = new Set();
let socket = null;
let connecting = null;
let closeTimer = null;
let connectedOnce = false;

function fire(scopes) {
  listeners.forEach((l) => {
    if (!scopes || l.scopes.some((s) => scopes.includes(s))) l.fire();
  });
}

function connect() {
  clearTimeout(closeTimer);
  if (socket || connecting) return;
  connecting = import('socket.io-client')
    .then(({ io }) => {
      socket = io('/public', { path: '/socket.io', transports: ['websocket', 'polling'], reconnectionDelayMax: 10000 });
      socket.on('public:changed', ({ scopes }) => fire(scopes));
      socket.on('ready', () => {
        if (connectedOnce) fire(null); // reconnected – catch up on anything missed
        connectedOnce = true;
      });
    })
    .catch(() => {}) // live updates are a nice-to-have; the page still works without them
    .finally(() => { connecting = null; });
}

function maybeClose() {
  clearTimeout(closeTimer);
  // keep the connection briefly so moving between pages doesn't reconnect
  closeTimer = setTimeout(() => {
    if (!listeners.size && socket) {
      socket.close();
      socket = null;
      connectedOnce = false;
    }
  }, 5000);
}

/** Subscribe outside React (used by the shared config cache). Returns an unsubscribe fn. */
export function onPublicChange(scopes, fn) {
  const l = { scopes: [].concat(scopes), fire: fn };
  listeners.add(l);
  connect();
  return () => {
    listeners.delete(l);
    maybeClose();
  };
}

/**
 * Re-run `reload` when the dashboard changes data in any of `scopes`
 * ('roles' | 'config' | 'programs'). Bursts are collapsed into one refresh.
 */
export function useLivePublic(scopes, reload) {
  const ref = useRef(reload);
  ref.current = reload;
  const key = [].concat(scopes).join(',');
  useEffect(() => {
    let t;
    const off = onPublicChange(key.split(','), () => {
      clearTimeout(t);
      t = setTimeout(() => ref.current?.({ silent: true }), 250);
    });
    return () => {
      clearTimeout(t);
      off();
    };
  }, [key]);
}
