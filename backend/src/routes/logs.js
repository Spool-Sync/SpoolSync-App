import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import { getLogs, clearLogs } from '../services/logService.js';

const router = Router();

router.use(authenticate);

router.get('/', async (req, res, next) => {
  try {
    const { level, platform, search, limit, before } = req.query;
    const logs = await getLogs({ level, platform, search, limit, before });
    res.json(logs);
  } catch (err) {
    next(err);
  }
});

router.delete('/', async (req, res, next) => {
  try {
    await clearLogs();
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
