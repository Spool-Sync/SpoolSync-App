import { createServer } from 'http';
import app from './app.js';
import { initWebsocket } from './websocket/index.js';
import { initConnectWs } from './websocket/connectWs.js';
import { initConnectSyncWs } from './websocket/connectSyncWs.js';
import { startPolling } from './services/pollingService.js';
import { startPosterPolling } from './services/cameraService.js';
import { backfillOptInstanceUuids } from './services/spoolService.js';
import logger from './middleware/logger.js';
import { PrismaClient } from '@prisma/client';
import { ensureInitialAdmin } from './services/bootstrapService.js';

const PORT = process.env.PORT || 3000;

const httpServer = createServer(app);
initWebsocket(httpServer);
initConnectWs(httpServer); // Prusa Connect /p/ws transport (instant commands)
initConnectSyncWs(httpServer); // SpoolSync → Prusa Connect module slot/load feed
startPolling();
startPosterPolling(); // keep a fresh camera snapshot warm for instant display
backfillOptInstanceUuids().catch((err) => logger.error(`[spools] instance_uuid backfill failed: ${err.message}`));

// First run: create an administrator when there are no users yet.
const bootstrapPrisma = new PrismaClient();
try {
  await ensureInitialAdmin(bootstrapPrisma);
} catch (err) {
  logger.error(`[bootstrap] could not create the first administrator: ${err.message}`);
} finally {
  await bootstrapPrisma.$disconnect();
}

httpServer.listen(PORT, () => {
  logger.info(`SpoolSync backend running on port ${PORT} (${process.env.NODE_ENV})`);
});
