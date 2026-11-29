import express from "express";
import { PrismaClient } from "@prisma/client";
import {
  prusaConnectLogin,
  getPrusaConnectToken,
} from "../services/prusaConnectAuthService.js";
import {
  startRegistration,
  pollRegistration,
} from "../services/prusaUpstreamService.js";
import { ensureUpstreamForPrinter } from "../websocket/connectWs.js";
import logger from "../middleware/logger.js";
import { authenticate, requirePermission } from "../middleware/auth.js";

const prisma = new PrismaClient();

// Every route here needs a signed-in user or an API token (Bearer) holding the
// route's permission. Nothing here is called by printers or the Prusa Connect
// module: those use /p/*, /printer-callbacks and /printers/connect-sync.
// `auth` is injectable so tests can stand in for the database-backed login.
export function createPrusaConnectRouter(auth = { authenticate, requirePermission }) {
  const router = express.Router();
  router.use(auth.authenticate);

  // --- Account-level Prusa Connect web login (browserless JWT, for account data) ---

  // POST /api/v1/prusa-connect/login
  router.post("/login", auth.requirePermission("settings:edit"), async (req, res) => {
    const { email, password, otp } = req.body;
    try {
      await prusaConnectLogin({ email, password, otpCb: () => otp });
      res.json({ success: true });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // GET /api/v1/prusa-connect/token
  // -> { hasToken }  whether an account login is stored. The token itself
  //    never leaves the backend.
  router.get("/token", auth.requirePermission("settings:view"), async (_req, res) => {
    const token = await getPrusaConnectToken();
    res.json({ hasToken: !!token });
  });

  // --- Single-connection mode: broker a printer's *device* registration to Prusa ---
  // The printer holds only the SpoolSync link; the backend registers it to Prusa
  // Connect (using the fingerprint we already store) and proxies it from then on.

  // POST /api/v1/prusa-connect/printers/:printerId/register/start
  // -> { code }  (user types this into Prusa's app/site to link the printer)
  router.post("/printers/:printerId/register/start", auth.requirePermission("printers:edit"), async (req, res, next) => {
    try {
      const printer = await prisma.printer.findUnique({ where: { printerId: req.params.printerId } });
      if (!printer) return res.status(404).json({ error: "Printer not found" });
      if (!printer.connectFingerprint) {
        return res.status(409).json({ error: "Printer has no Connect fingerprint yet (it must have connected to SpoolSync first)" });
      }
      const code = await startRegistration(printer.connectFingerprint);
      res.json({ code });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/v1/prusa-connect/printers/:printerId/register/poll  { code }
  // -> { linked: false }  while pending, or { linked: true } once Prusa returns a
  //    token (which we store and start proxying with; it is never returned).
  router.post("/printers/:printerId/register/poll", auth.requirePermission("printers:edit"), async (req, res, next) => {
    try {
      const { code } = req.body;
      if (!code) return res.status(400).json({ error: "code is required" });
      const printer = await prisma.printer.findUnique({ where: { printerId: req.params.printerId } });
      if (!printer?.connectFingerprint) return res.status(404).json({ error: "Printer not found / no fingerprint" });

      const token = await pollRegistration(printer.connectFingerprint, code);
      if (!token) return res.json({ linked: false });

      await prisma.printer.update({
        where: { printerId: printer.printerId },
        data: { prusaConnectToken: token },
      });
      logger.info(`[prusa-connect] printer ${printer.printerId} registered to Prusa Connect (proxy active)`);
      // If the printer is currently connected, start proxying immediately;
      // otherwise it activates on its next /p/ws connect.
      ensureUpstreamForPrinter(printer.printerId).catch(() => {});
      res.json({ linked: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export default createPrusaConnectRouter();
