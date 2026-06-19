import { createServer } from 'http';
import app from './app.js';
import { initWebsocket } from './websocket/index.js';
import { initConnectWs } from './websocket/connectWs.js';
import { startPolling } from './services/pollingService.js';
import { startPosterPolling } from './services/cameraService.js';
import logger from './middleware/logger.js';

const PORT = process.env.PORT || 3000;

const httpServer = createServer(app);
initWebsocket(httpServer);
initConnectWs(httpServer); // Prusa Connect /p/ws transport (instant commands)
startPolling();
startPosterPolling(); // keep a fresh camera snapshot warm for instant display

httpServer.listen(PORT, () => {
  logger.info(`SpoolSync backend running on port ${PORT} (${process.env.NODE_ENV})`);
});
