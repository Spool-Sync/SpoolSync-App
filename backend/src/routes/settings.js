/**
 * Fleet-wide settings (admin).
 *
 * GET  /api/v1/settings/otel  → current OpenTelemetry relay config
 * PUT  /api/v1/settings/otel  → update it, then push the new enable flags to
 *                               every connected printer
 */

import { Router } from 'express';
import { authenticate, requirePermission } from '../middleware/auth.js';
import * as otelConfigService from '../services/otelConfigService.js';
import { broadcastOtelConfig } from '../services/connectServerService.js';
import logger from '../middleware/logger.js';

const router = Router();

// Serialized view: never leak configured collector headers (may carry auth
// secrets) back to the client verbatim — report only which header names are set.
function serializeOtel(config) {
  if (!config) return null;
  const { headers, ...rest } = config;
  return { ...rest, headerKeys: headers && typeof headers === 'object' ? Object.keys(headers) : [] };
}

router.get('/otel', authenticate, requirePermission('settings:view'), async (_req, res, next) => {
  try {
    res.json(serializeOtel(await otelConfigService.getConfig()));
  } catch (err) {
    next(err);
  }
});

router.put('/otel', authenticate, requirePermission('settings:edit'), async (req, res, next) => {
  try {
    const { enabled, endpoint, headers, logsEnabled, metricsEnabled, serviceName } = req.body;
    const config = await otelConfigService.upsertConfig({
      enabled, endpoint, headers, logsEnabled, metricsEnabled, serviceName,
    });
    // Push the new enable flags to the fleet so printers start/stop emitting.
    broadcastOtelConfig().catch((e) => logger.warn(`[otel] flag broadcast failed: ${e.message}`));
    res.json(serializeOtel(config));
  } catch (err) {
    next(err);
  }
});

export default router;
