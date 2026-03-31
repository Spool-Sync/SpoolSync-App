/**
 * Printer Callback Routes
 *
 * Endpoints called by the printer firmware using its per-printer token
 * (X-Printer-Token header).  These allow the printer to push state changes
 * back to SpoolSync without SpoolSync needing to poll.
 *
 * Authenticated via authenticatePrinterToken — no user session required.
 * req.printer is set to the verified Printer record by the middleware.
 *
 * GET /api/v1/printer-callbacks/catalog
 *   Returns the compact spool catalog JSON; the firmware polls this periodically.
 *
 * POST /api/v1/printer-callbacks (event body):
 *   { event: "spool_selected",  tool: <int>, spool_id: <string> }
 *   { event: "filament_cleared", tool: <int> }
 *   { event: "catalog_request" }  — acknowledged with 204; printer will re-poll
 */

import { Router } from 'express';
import { authenticatePrinterToken } from '../middleware/auth.js';
import { syncSlotSpoolIds } from '../services/printerService.js';
import { buildCatalogJson } from '../services/spoolSyncFirmwareService.js';
import { PrismaClient } from '@prisma/client';
import { getIO } from '../websocket/index.js';
import logger from '../middleware/logger.js';

const prisma = new PrismaClient();
const router = Router();

router.use(authenticatePrinterToken);

// GET /api/v1/printer-callbacks/catalog
// The firmware polls this periodically to keep its in-RAM spool catalog fresh.
router.get('/catalog', async (req, res, next) => {
  try {
    const spools = await prisma.spool.findMany({
      where: { status: 'ACTIVE' },
      include: { filamentType: true },
      orderBy: [
        { filamentType: { brand: 'asc' } },
        { filamentType: { material: 'asc' } },
        { filamentType: { colorHex: 'asc' } },
      ],
    });
    const catalog = buildCatalogJson(spools);
    logger.debug(`[printerCallback] catalog fetched: printer=${req.printer.printerId} spools=${spools.length} bytes=${catalog.length}`);
    res.setHeader('Content-Type', 'application/json').send(catalog);
  } catch (err) { next(err); }
});

router.post('/', async (req, res, next) => {
  try {
    const printer = req.printer;
    const { event, tool, spool_id } = req.body ?? {};

    switch (event) {
      case 'spool_selected': {
        // Printer UI selected a spool from the catalog — sync to DB immediately
        // instead of waiting for the next poll cycle.
        if (tool == null || !spool_id) return res.status(400).json({ message: 'tool and spool_id required' });
        await syncSlotSpoolIds(printer.printerId);
        logger.info(`[printerCallback] spool_selected: printer=${printer.printerId} tool=${tool} spool=${spool_id}`);
        return res.status(204).send();
      }

      case 'filament_cleared': {
        // User manually cleared a slot — clear the DB assignment for that slot.
        if (tool == null) return res.status(400).json({ message: 'tool required' });
        const holder = await prisma.spoolHolder.findFirst({
          where: { attachedPrinterId: printer.printerId, slotIndex: tool },
        });
        if (holder) {
          await prisma.spoolHolder.update({
            where: { spoolHolderId: holder.spoolHolderId },
            data: { associatedSpoolId: null },
          });
          const { getById } = await import('../services/printerService.js');
          getIO()?.emit('printer:updated', await getById(printer.printerId));
        }
        logger.info(`[printerCallback] filament_cleared: printer=${printer.printerId} tool=${tool}`);
        return res.status(204).send();
      }

      case 'catalog_request': {
        // Printer signals it wants a fresh catalog — it will re-poll GET /catalog.
        logger.info(`[printerCallback] catalog_request: acknowledged, printer=${printer.printerId} will re-poll`);
        return res.status(204).send();
      }

      default:
        return res.status(400).json({ message: `Unknown event: ${event}` });
    }
  } catch (err) { next(err); }
});

export default router;
