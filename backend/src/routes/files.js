import { Router } from 'express';
import multer from 'multer';
import * as fileController from '../controllers/fileController.js';
import { authenticate, requirePermission } from '../middleware/auth.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 500 * 1024 * 1024 }, // 500 MB
  fileFilter: (_req, file, cb) => {
    const ok = /\.(gcode|bgcode)$/i.test(file.originalname);
    cb(ok ? null : new Error('Only .gcode and .bgcode files are accepted'), ok);
  },
});

const router = Router();
router.use(authenticate);

router.get('/', requirePermission('files:view'), fileController.list);
router.post('/', requirePermission('files:upload'), upload.single('file'), fileController.uploadFile);
router.delete('/:fileId', requirePermission('files:delete'), fileController.remove);
router.post('/:fileId/print', requirePermission('files:print'), fileController.printOnPrinter);

export default router;
