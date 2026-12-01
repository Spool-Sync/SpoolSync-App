// Live presence of ESP32 scale boards.
//
// A board holds one Socket.IO connection open for as long as it is powered and
// on the network, so "has at least one open device socket" is its online state.
// Socket.IO's ping/pong (pingInterval 25 s + pingTimeout 20 s by default) drops
// a socket whose board lost power or Wi-Fi, so offline is noticed within ~45 s.
//
// The map is in memory: the backend runs as a single replica, and after a
// restart every board reconnects on its own and is marked online again.

/** deviceId → Set of socket ids currently open for it. */
const sockets = new Map();

/** Record an open socket. Returns true when the device just came online. */
export function connected(deviceId, socketId) {
  let set = sockets.get(deviceId);
  if (!set) sockets.set(deviceId, (set = new Set()));
  const wasOnline = set.size > 0;
  set.add(socketId);
  return !wasOnline;
}

/** Record a closed socket. Returns true when the device just went offline. */
export function disconnected(deviceId, socketId) {
  const set = sockets.get(deviceId);
  if (!set || !set.delete(socketId)) return false;
  if (set.size > 0) return false;
  sockets.delete(deviceId);
  return true;
}

/** Whether the device has an open socket right now. */
export function isOnline(deviceId) {
  return (sockets.get(deviceId)?.size ?? 0) > 0;
}

/** Forget everything (tests). */
export function reset() {
  sockets.clear();
}
