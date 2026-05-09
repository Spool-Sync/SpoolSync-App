/**
 * Printer LED Effect Service
 *
 * Controls LED color on connect_server printers via queued M150 G-code.
 *
 * Effects:
 *   solid   — static color (M150 R G B)
 *   pulse   — same as solid (firmware breathing not available via telemetry)
 *   restore — reset to firmware defaults (M150 R0 G0 B0)
 *
 * Animated effects (rainbow, police, fire, party) are NOT supported for
 * connect_server printers — telemetry queue latency is too high for frame-by-frame
 * animation. These return HTTP 400.
 */

import { getById } from './printerService.js';
import { queueGcode } from './connectServerService.js';

const ANIMATED = new Set(['rainbow', 'police', 'fire', 'party']);

/**
 * Start an LED effect on a connect_server printer.
 * @param {string} printerId
 * @param {string} effect  - "solid"|"pulse"|"restore"
 * @param {object} color   - { r, g, b }
 * @param {string} zone    - ignored (M150 affects all zones)
 */
export async function startEffect(printerId, effect, color = { r: 255, g: 255, b: 255 }, zone = 'all') {
  const printer = await getById(printerId);
  if (printer?.connectMode !== 'connect_server') {
    throw Object.assign(new Error('LED control requires a connect_server printer'), { status: 400 });
  }

  if (ANIMATED.has(effect)) {
    throw Object.assign(
      new Error('Animated effects are not supported for connect_server printers (telemetry queue latency too high). Use solid or restore instead.'),
      { status: 400 },
    );
  }

  const { r, g, b } = color;
  if (effect === 'restore') {
    await queueGcode(printerId, 'M150 R0 G0 B0');
  } else {
    await queueGcode(printerId, `M150 R${r} G${g} B${b}`);
  }
}

export function stopEffect() {}

export function getActiveEffect() {
  return null;
}
