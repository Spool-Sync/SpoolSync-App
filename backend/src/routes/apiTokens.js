import { Router } from 'express';
import { authenticate } from '../middleware/auth.js';
import * as apiTokenController from '../controllers/apiTokenController.js';

const router = Router();

router.use(authenticate);

router.get('/', apiTokenController.list);
router.post('/', apiTokenController.create);
router.delete('/:tokenId', apiTokenController.remove);

export default router;
