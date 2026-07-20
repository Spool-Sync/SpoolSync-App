/**
 * Printer Callback Routes
 *
 * Endpoints called by connect_server printer firmware using its registered
 * Fingerprint + Token credentials (same as the telemetry endpoint).
 *
 * GET  /api/v1/printer-callbacks/catalog              → list of brands with active spools
 * GET  /api/v1/printer-callbacks/catalog/:brand       → material types for a brand
 * GET  /api/v1/printer-callbacks/catalog/:brand/:mat  → spools for brand + material
 * POST /api/v1/printer-callbacks/catalog/assign       → immediately assign a spool to a slot
 */

import { Router } from 'express';
import { authenticateConnectRequest } from '../services/connectServerService.js';
import { assignSpoolToHolder } from '../services/printerService.js';
import * as otelConfigService from '../services/otelConfigService.js';
import { PrismaClient } from '@prisma/client';
import logger from '../middleware/logger.js';

const prisma = new PrismaClient();
const router = Router();

// Authenticate requests using the same Fingerprint + Token credentials
// that the firmware uses for /p/telemetry.
router.use(async (req, res, next) => {
  const fingerprint = req.headers['fingerprint'];
  const token = req.headers['token'];
  const result = await authenticateConnectRequest(fingerprint, token).catch(() => null);
  if (!result) return res.status(401).json({ message: 'Unauthorized' });
  req.printer = result.printer;
  next();
});

// POST /catalog/assign — registered before /:brand to avoid Express routing conflict.
// Body: { slot: int, spool_id: string }
// Immediately assigns the spool to the printer slot and emits printer:updated via WebSocket.
router.post('/catalog/assign', async (req, res, next) => {
  try {
    const { slot, spool_id } = req.body;
    if (slot == null || !spool_id) return res.status(400).json({ message: 'slot and spool_id required' });

    const holder = await prisma.spoolHolder.findFirst({
      where: { attachedPrinterId: req.printer.printerId, slotIndex: slot, assignmentType: 'PRINTER' },
    });
    if (!holder) return res.status(404).json({ message: `No holder at slot ${slot}` });

    await assignSpoolToHolder(holder.spoolHolderId, spool_id, true);
    logger.info(`[printerCallback] catalog assign: printer=${req.printer.printerId} slot=${slot} spool=${spool_id}`);
    res.json({ ok: true });
  } catch (err) { next(err); }
});

// GET /catalog — distinct brands that have at least one active spool.
router.get('/catalog', async (req, res, next) => {
  try {
    const rows = await prisma.filamentType.findMany({
      where: { spools: { some: { status: 'ACTIVE' } } },
      select: { brand: true },
      distinct: ['brand'],
      orderBy: { brand: 'asc' },
    });
    logger.debug(`[printerCallback] catalog brands: printer=${req.printer.printerId} count=${rows.length}`);
    res.json({ brands: rows.map(r => r.brand) });
  } catch (err) { next(err); }
});

// GET /catalog/:brand — material types available for a brand.
router.get('/catalog/:brand', async (req, res, next) => {
  try {
    const brand = decodeURIComponent(req.params.brand);
    const rows = await prisma.filamentType.findMany({
      where: { brand, spools: { some: { status: 'ACTIVE' } } },
      select: { material: true },
      distinct: ['material'],
      orderBy: { material: 'asc' },
    });
    logger.debug(`[printerCallback] catalog materials: printer=${req.printer.printerId} brand=${brand} count=${rows.length}`);
    res.json({ materials: rows.map(r => r.material) });
  } catch (err) { next(err); }
});

// GET /catalog/:brand/:material — active spools for a brand + material combination.
// Response uses abbreviated keys to keep payload small.
router.get('/catalog/:brand/:material', async (req, res, next) => {
  try {
    const brand = decodeURIComponent(req.params.brand);
    const material = decodeURIComponent(req.params.material);
    const spools = await prisma.spool.findMany({
      where: { status: 'ACTIVE', filamentType: { brand, material } },
      select: {
        spoolId: true,
        currentWeight_g: true,
        filamentType: { select: { name: true, colorHex: true, color: true } },
      },
      orderBy: { filamentType: { colorHex: 'asc' } },
    });
    logger.debug(`[printerCallback] catalog spools: printer=${req.printer.printerId} brand=${brand} material=${material} count=${spools.length}`);
    res.json({
      spools: spools.map(s => ({
        id: s.spoolId,
        n: s.filamentType.name,
        c: s.filamentType.colorHex ?? null,
        cn: s.filamentType.color ?? null,
        w: Math.round(s.currentWeight_g),
      })),
    });
  } catch (err) { next(err); }
});

// ─── OpenTelemetry relay ─────────────────────────────────────────────────────
// The firmware POSTs OTLP/JSON here over its existing SpoolSync link; the backend
// stamps resource attributes and forwards to the configured collector. Body is a
// standard OTLP payload: { resourceLogs: [...] } or { resourceMetrics: [...] }.
// 202 = accepted (whether or not it was actually forwarded — a disabled relay is
// not the printer's problem); 502 only when the collector itself failed, so the
// firmware can back off. The printer treats OTEL as fire-and-forget either way.
function otelHandler(kind) {
  return async (req, res, next) => {
    try {
      const result = await otelConfigService.forward(kind, req.printer, req.body);
      res.status(202).json(result);
    } catch (err) {
      logger.warn(`[printerCallback] otel ${kind} forward failed for ${req.printer.printerId}: ${err.message}`);
      res.status(err.status === 503 ? 202 : 502).json({ forwarded: false, error: err.message });
    }
  };
}

router.post('/otel/logs', otelHandler('logs'));
router.post('/otel/metrics', otelHandler('metrics'));

export default router;
