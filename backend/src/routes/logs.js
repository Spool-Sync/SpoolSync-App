import { Router } from 'express';
import { authenticate as defaultAuthenticate, requirePermission } from '../middleware/auth.js';
import * as defaultLogService from '../services/logService.js';

// Server and client logs can hold other users' activity, printer data and error
// details, so reading them needs `logs:view` and clearing them `logs:delete`.
// The dependencies are parameters so the permission checks can be tested
// without a database.
export function createLogsRouter({ authenticate = defaultAuthenticate, logService = defaultLogService } = {}) {
  const router = Router();

  router.use(authenticate);

  router.get('/', requirePermission('logs:view'), async (req, res, next) => {
    try {
      const { level, platform, search, limit, before } = req.query;
      const logs = await logService.getLogs({ level, platform, search, limit, before });
      res.json(logs);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/', requirePermission('logs:delete'), async (req, res, next) => {
    try {
      await logService.clearLogs();
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export default createLogsRouter();
