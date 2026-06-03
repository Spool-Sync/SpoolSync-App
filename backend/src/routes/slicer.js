import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import * as slicerController from '../controllers/slicerController.js';

const router = Router();

// PrusaSlicer auth — issues a ~30 day bearer token (public; validates credentials).
router.post('/login', slicerController.login);

// Filament catalog (Material → Manufacturer → Color). Requires the slicer token.
router.get('/catalog', authenticate, slicerController.catalog);

export default router;
