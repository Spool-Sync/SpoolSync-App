// The one switch between the services that change what is on a Prusa Connect
// printer's tools and the WebSocket that tells the module about it.
//
// The services must not import the WebSocket (it reads the services), so the
// WebSocket registers its broadcaster here and the services only knock.

let broadcast = null;

/** Registers what to run after a change; called once by the WebSocket module. */
export function setConnectSyncBroadcaster(fn) {
  broadcast = fn;
}

/**
 * Says that the state a module adopts may have changed: a slot was assigned or
 * cleared, a spool's weight or status changed, or the module reported its own.
 * It only marks work; the broadcaster coalesces and reads the state once.
 */
export function notifyConnectSync() {
  broadcast?.();
}
