import { Router } from 'express';
import multer from 'multer';
import * as printerController from '../controllers/printerController.js';
import * as connectSync from '../services/connectSync.js';
import { authenticate, authenticateQuery, requirePermission } from '../middleware/auth.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 500 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = /\.(gcode|bgcode)$/i.test(file.originalname);
    cb(ok ? null : new Error('Only .gcode and .bgcode files are accepted'), ok);
  },
});

const router = Router();

// Routes using authenticateQuery must be before the blanket authenticate middleware
// because <img src>, <video src> and download links can't send an Authorization header.
router.get('/:printerId/camera', authenticateQuery, printerController.cameraStream);
router.get('/:printerId/camera/snapshot', authenticateQuery, printerController.cameraSnapshot);
router.get('/:printerId/camera/poster', authenticateQuery, printerController.cameraPoster);
router.get('/:printerId/files/thumbnail', authenticateQuery, printerController.proxyFileThumbnail);
router.get('/:printerId/timelapse/:jobId/:filename', authenticateQuery, printerController.serveTimelapseFile);

router.use(authenticate);

router.post('/', requirePermission('printers:create'), printerController.create);
// Prusa Connect's SpoolSync module reports the printers it follows: status,
// job, and the spool in each slot. See services/connectSync.js.
router.post('/connect-sync', requirePermission('printers:edit'), async (req, res, next) => {
  try {
    const printers = req.body?.printers;
    if (!Array.isArray(printers) || printers.length > 200) {
      return res.status(400).json({ message: 'printers is a list of at most 200' });
    }
    for (const p of printers) {
      const why = connectSync.invalid(p);
      if (why) return res.status(400).json({ message: why });
    }
    res.json({ printers: await connectSync.sync(printers) });
  } catch (err) { next(err); }
});
// The same snapshot the module's WebSocket pushes, for a reconnect or a client
// that cannot hold a socket. See src/websocket/connectSyncWs.js.
router.get('/connect-sync/state', requirePermission('printers:view'), async (req, res, next) => {
  try {
    res.json(await connectSync.state());
  } catch (err) { next(err); }
});
router.get('/', requirePermission('printers:view'), printerController.list);
// Global timelapse listing (must be before /:printerId to avoid param collision)
router.get('/timelapse', requirePermission('printers:view'), printerController.listAllTimelapses);
// Fleet-wide firmware update status, keyed by printerId (before /:printerId, same reason)
router.get('/firmware/updates', requirePermission('printers:view'), printerController.getFirmwareUpdates);
router.get('/:printerId', requirePermission('printers:view'), printerController.getOne);
router.put('/:printerId', requirePermission('printers:edit'), printerController.update);
router.delete('/:printerId', requirePermission('printers:delete'), printerController.remove);
router.post('/:printerId/sync-status', requirePermission('printers:view'), printerController.syncStatus);
router.post('/:printerId/reload-filaments', requirePermission('printers:edit'), printerController.reloadFilaments);
router.put('/:printerId/spool-holder-count', requirePermission('printers:edit'), printerController.setSpoolHolderCount);
router.get('/:printerId/print-jobs', requirePermission('printers:view'), printerController.getPrintJobs);
router.post('/:printerId/associate-spoolholder', requirePermission('printers:edit'), printerController.associateSpoolHolder);
router.delete('/:printerId/associate-spoolholder', requirePermission('printers:edit'), printerController.dissociateSpoolHolder);

// Holder-specific operations (nested under printer for clarity)
router.put('/holders/:spoolHolderId/configure', requirePermission('spool_holders:edit'), printerController.configureHolder);
router.put('/holders/:spoolHolderId/assign-spool', requirePermission('spool_holders:edit'), printerController.assignSpool);
router.delete('/holders/:spoolHolderId/assign-spool', requirePermission('spool_holders:edit'), printerController.removeSpool);
router.put('/holders/:spoolHolderId/stage-spool', requirePermission('spool_holders:edit'), printerController.stageSpool);
router.delete('/holders/:spoolHolderId/stage-spool', requirePermission('spool_holders:edit'), printerController.clearStagedSpool);

// Reload flow
router.post('/:printerId/begin-reload', requirePermission('printers:edit'), printerController.beginReload);

// SpoolSync catalog: push active spool list to printer firmware for on-screen browsing
router.post('/:printerId/push-catalog', requirePermission('printers:edit'), printerController.pushCatalog);

// Printer-side file management (proxy to PrusaLink API)
router.get('/:printerId/printer-files', requirePermission('printers:view'), printerController.listPrinterFiles);
router.post('/:printerId/printer-files/upload', requirePermission('printers:edit'), upload.single('file'), printerController.uploadFileToPrinter);
router.post('/:printerId/printer-files/print', requirePermission('printers:edit'), printerController.startPrinterFilePrint);
router.post('/:printerId/printer-files/flash', requirePermission('printers:edit'), printerController.flashFirmwareFile);
router.delete('/:printerId/printer-files', requirePermission('printers:edit'), printerController.deletePrinterFile);

// Over-the-air firmware updates (CDN manifest → push over the websocket → flash)
router.get('/:printerId/firmware/available', requirePermission('printers:view'), printerController.getFirmwareAvailable);
router.post('/:printerId/firmware/update', requirePermission('printers:edit'), printerController.updateFirmware);

// Filament commands (queued for connect_server printers)
router.post('/:printerId/filament/load', requirePermission('printers:edit'), printerController.firmwareFilamentLoad);
router.post('/:printerId/filament/unload', requirePermission('printers:edit'), printerController.firmwareFilamentUnload);
router.post('/:printerId/filament/change', requirePermission('printers:edit'), printerController.firmwareFilamentChange);
router.post('/:printerId/filament/dialog-response', requirePermission('printers:edit'), printerController.firmwareDialogResponse);

// Manual motion control (jog / home / toolchange) — connect_server printers,
// rejected (409) while printing
router.post('/:printerId/move', requirePermission('printers:edit'), printerController.firmwareMove);
router.post('/:printerId/move-to', requirePermission('printers:edit'), printerController.firmwareMoveTo);
router.post('/:printerId/home', requirePermission('printers:edit'), printerController.firmwareHome);
router.post('/:printerId/tool', requirePermission('printers:edit'), printerController.firmwareTool);

// LED light show (easter egg)
router.put('/:printerId/leds', requirePermission('printers:edit'), printerController.setLeds);
router.delete('/:printerId/leds', requirePermission('printers:edit'), printerController.stopLeds);

// Timelapse
router.put('/:printerId/timelapse-config', requirePermission('printers:edit'), printerController.updateTimelapseConfig);
router.get('/:printerId/timelapse', requirePermission('printers:view'), printerController.listTimelapse);
router.delete('/:printerId/timelapse/:jobId', requirePermission('printers:edit'), printerController.deleteTimelapse);

// Print job controls (pause / resume / stop) + tune
router.post('/:printerId/job/pause',  requirePermission('printers:edit'), printerController.pauseJob);
router.post('/:printerId/job/resume', requirePermission('printers:edit'), printerController.resumeJob);
router.delete('/:printerId/job',      requirePermission('printers:edit'), printerController.stopJob);
router.get('/:printerId/tune',        requirePermission('printers:view'), printerController.getTuneState);
router.put('/:printerId/tune',        requirePermission('printers:edit'), printerController.applyTune);

export default router;
