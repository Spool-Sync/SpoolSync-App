import { Router } from 'express';
import * as esp32DeviceController from '../controllers/esp32DeviceController.js';
import { authenticate, requirePermission } from '../middleware/auth.js';

const router = Router();

// Devices cannot send a JWT: a report is authorised by the device's own dev_…
// token (X-Device-Token header, Bearer dev_…, or body.deviceToken).
router.post('/report', esp32DeviceController.report);

router.use(authenticate);

router.get('/', requirePermission('esp32_devices:view'), esp32DeviceController.list);
router.post('/', requirePermission('esp32_devices:create'), esp32DeviceController.create);
router.get('/:deviceId', requirePermission('esp32_devices:view'), esp32DeviceController.getOne);
router.put('/:deviceId', requirePermission('esp32_devices:edit'), esp32DeviceController.update);
router.post('/:deviceId/token', requirePermission('esp32_devices:edit'), esp32DeviceController.regenerateToken);
router.delete('/:deviceId', requirePermission('esp32_devices:delete'), esp32DeviceController.remove);

export default router;
