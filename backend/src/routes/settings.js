/**
 * Fleet-wide settings (admin).
 *
 * GET  /api/v1/settings/otel          → current OpenTelemetry relay config
 * PUT  /api/v1/settings/otel          → update it, then push the new enable flags to
 *                                       every connected printer
 * GET  /api/v1/settings/registration  → whether public sign-up is open
 * PUT  /api/v1/settings/registration  → open or close public sign-up
 *
 * Reading needs `settings:view`, writing `settings:edit`. The dependencies are
 * parameters so the permission checks can be tested without a database.
 */

import { Router } from 'express';
import { authenticate as defaultAuthenticate, requirePermission } from '../middleware/auth.js';
import * as defaultOtelConfigService from '../services/otelConfigService.js';
import * as defaultAppSettingsService from '../services/appSettingsService.js';
import { broadcastOtelConfig as defaultBroadcastOtelConfig } from '../services/connectServerService.js';
import logger from '../middleware/logger.js';

// Serialized view: never leak configured collector headers (may carry auth
// secrets) back to the client verbatim — report only which header names are set.
function serializeOtel(config) {
  if (!config) return null;
  const { headers, ...rest } = config;
  return { ...rest, headerKeys: headers && typeof headers === 'object' ? Object.keys(headers) : [] };
}

export function createSettingsRouter({
  authenticate = defaultAuthenticate,
  otelConfigService = defaultOtelConfigService,
  appSettingsService = defaultAppSettingsService,
  broadcastOtelConfig = defaultBroadcastOtelConfig,
} = {}) {
  const router = Router();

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

  router.get('/registration', authenticate, requirePermission('settings:view'), async (_req, res, next) => {
    try {
      const { registrationEnabled } = await appSettingsService.getSettings();
      res.json({ registrationEnabled });
    } catch (err) {
      next(err);
    }
  });

  router.put('/registration', authenticate, requirePermission('settings:edit'), async (req, res, next) => {
    try {
      if (typeof req.body?.registrationEnabled !== 'boolean') {
        return res.status(400).json({ message: 'registrationEnabled must be a boolean' });
      }
      const { registrationEnabled } = await appSettingsService.updateSettings({
        registrationEnabled: req.body.registrationEnabled,
      });
      logger.info(`[settings] public registration ${registrationEnabled ? 'enabled' : 'disabled'}`);
      res.json({ registrationEnabled });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export default createSettingsRouter();
