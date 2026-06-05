import { Router } from 'express';
import { proxyPrusaFile } from '../services/prusaUpstreamService.js';

// In single-connection proxy mode the printer downloads print files from its
// configured connect host (= the SpoolSync backend) at GET /f/{iv}/raw. We
// transparently proxy that to Prusa with the printer's own credentials so a
// Prusa-initiated print (or upload) actually reaches the printer.
const router = Router();

router.get('/:iv/raw', (req, res) => proxyPrusaFile(req.params.iv, req, res));

export default router;
