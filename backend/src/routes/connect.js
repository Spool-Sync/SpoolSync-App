/**
 * Prusa Connect-compatible server endpoints.
 * Mounted at /p — no JWT auth; authentication is via Fingerprint + Token headers.
 *
 * Implements the subset of the Prusa Connect protocol needed for SpoolSync:
 *   POST /p/register   — printer requests a registration code
 *   GET  /p/register   — printer polls for its token (using Code header)
 *   POST /p/telemetry  — printer sends periodic telemetry
 *   POST /p/events     — printer sends structured events
 */

import express from 'express';
import { PrismaClient } from '@prisma/client';
import { createHash, randomBytes } from 'crypto';
import {
  generateRegistrationCode,
  hashToken,
  storeRegistrationCode,
  resolveRegistrationCode,
  findPrinterByFingerprint,
  authenticateConnectRequest,
  processTelemetry,
  processEvent,
} from '../services/connectServerService.js';

const router = express.Router();
const prisma = new PrismaClient();

// Use raw body for telemetry/events (firmware sends JSON but without Content-Type sometimes)
router.use(express.json({ type: ['application/json', 'text/plain', '*/*'] }));

// ─── POST /p/register ────────────────────────────────────────────────────────
// Printer sends: { sn, fingerprint, printer_type, firmware }
// Response: Code header + 200
router.post('/register', async (req, res) => {
  const { fingerprint, sn, printer_type, firmware, printer_model } = req.body ?? {};
  if (!fingerprint) {
    return res.status(400).json({ error: 'Missing fingerprint' });
  }

  const code = generateRegistrationCode();
  storeRegistrationCode(code, fingerprint);

  // Auto-create a provisional printer record if none exists for this fingerprint;
  // if it already exists, refresh the fields that may change across firmware updates.
  const existing = await findPrinterByFingerprint(fingerprint);
  if (!existing) {
    // Create a placeholder — user can rename it later
    await prisma.printer.create({
      data: {
        name: `Printer ${sn ?? fingerprint.slice(0, 8)}`,
        type: 'prusalink_connect_server',
        connectionDetails: {
          fingerprint,
          serialNumber: sn ?? null,
          printerType: printer_type ?? null,
          printerModel: printer_model ?? null,
          firmware: firmware ?? null,
        },
        connectFingerprint: fingerprint,
        connectMode: 'connect_server',
        status: 'UNKNOWN',
      },
    });
  } else {
    // Refresh model/firmware info that may have changed (e.g. after a firmware update).
    const updated = {
      ...existing.connectionDetails,
      ...(printer_model ? { printerModel: printer_model } : {}),
      ...(firmware ? { firmware } : {}),
      ...(sn ? { serialNumber: sn } : {}),
    };
    await prisma.printer.update({
      where: { printerId: existing.printerId },
      data: { connectionDetails: updated },
    });
  }

  res.set('Code', code).status(200).json({ code });
});

// ─── GET /p/register ─────────────────────────────────────────────────────────
// Printer sends: Code header
// Response: Token header + 200 when approved
router.get('/register', async (req, res) => {
  const code = req.headers['code'];
  if (!code) {
    return res.status(400).json({ error: 'Missing Code header' });
  }

  const fingerprint = resolveRegistrationCode(code);
  if (!fingerprint) {
    // Code expired or not found — tell printer to keep waiting
    return res.status(202).json({ status: 'pending' });
  }

  const printer = await findPrinterByFingerprint(fingerprint);
  if (!printer) {
    return res.status(404).json({ error: 'Printer not found' });
  }

  // Generate and store a fresh token
  const rawToken = randomBytes(20).toString('base64url').slice(0, 20);
  const tokenHash = hashToken(rawToken);
  await prisma.printer.update({
    where: { printerId: printer.printerId },
    data: { printerTokenHash: tokenHash },
  });

  res.set('Token', rawToken).status(200).json({ token: rawToken });
});

// ─── POST /p/telemetry ────────────────────────────────────────────────────────
// Printer sends telemetry JSON; SpoolSync updates status.
// Response: 204 No Content  — or —  200 with JSON command  — or —  200 with G-code
router.post('/telemetry', async (req, res) => {
  const fingerprint = req.headers['fingerprint'];
  const token = req.headers['token'];

  const auth = await authenticateConnectRequest(fingerprint, token);
  if (!auth) {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  const pendingCommand = await processTelemetry(auth.printer, req.body ?? {});

  if (!pendingCommand) {
    return res.status(204).end();
  }

  // All commands use the Connect JSON format: {"command":"...","kwargs":{...}}
  // The firmware's spoolsync_dispatch_command handles both application/json and text/gcode.
  return res.status(200).set('Content-Type', 'application/json').json(pendingCommand);
});

// ─── POST /p/events ───────────────────────────────────────────────────────────
// Printer sends structured events (INFO, JOB_INFO, FINISHED, etc.)
router.post('/events', async (req, res) => {
  const fingerprint = req.headers['fingerprint'];
  const token = req.headers['token'];

  const auth = await authenticateConnectRequest(fingerprint, token);
  if (!auth) {
    return res.status(403).json({ error: 'Unauthorized' });
  }

  await processEvent(auth.printer, req.body ?? {});

  return res.status(204).end();
});

export default router;
