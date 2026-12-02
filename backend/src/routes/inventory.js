import { Router } from 'express';
import express from 'express';
import { authenticate, requirePermission } from '../middleware/auth.js';
import { importInventory, validatePayload } from '../services/inventoryImportService.js';

const router = Router();

router.use(authenticate);

// Merge an inventory kept elsewhere (the mobile app's standalone mode) into
// this one: matching records are not added twice, and the more recently
// changed side wins. See services/inventoryImportService.js.
router.post(
  '/import',
  express.json({ limit: '25mb' }),
  requirePermission(
    'spools:create', 'spools:edit',
    'filament_types:create', 'filament_types:edit',
    'storage:create', 'storage:edit',
  ),
  async (req, res, next) => {
    try {
      const payload = validatePayload(req.body);
      res.json(await importInventory(payload));
    } catch (err) {
      if (err.status === 400) return res.status(400).json({ message: err.message });
      next(err);
    }
  },
);

export default router;
