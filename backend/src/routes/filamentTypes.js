import { Router } from 'express';
import * as filamentTypeController from '../controllers/filamentTypeController.js';
import { authenticate, requirePermission } from '../middleware/auth.js';

import * as openPrintTagCatalogue from '../services/openPrintTagCatalogue.js';
import * as filamentTypeQuery from '../services/filamentTypeQuery.js';

const router = Router();

router.use(authenticate);

router.get('/brands', requirePermission('filament_types:view'), filamentTypeController.listBrands);
router.get('/material-types', requirePermission('filament_types:view'), filamentTypeController.listMaterialTypes);
router.get('/materials', requirePermission('filament_types:view'), filamentTypeController.listMaterials);
router.post('/', requirePermission('filament_types:create'), filamentTypeController.create);
router.get('/', requirePermission('filament_types:view'), filamentTypeController.list);
router.get('/search', requirePermission('filament_types:view'), filamentTypeController.search);
router.post('/sync-external', requirePermission('filament_types:create'), filamentTypeController.syncExternal);
// The OpenPrintTag database: POST starts an import in the background, GET
// answers the last run. Before /:id, which would take the path otherwise.
router.post('/sync-openprinttag', requirePermission('filament_types:create'), (_req, res) => {
  res.status(202).json(openPrintTagCatalogue.start());
});
// Paged and keyed reads for callers that cannot take the whole table (the
// Prusa Connect module); see services/filamentTypeQuery.js. Before /:id.
router.get('/page', requirePermission('filament_types:view'), async (req, res, next) => {
  try { res.json(await filamentTypeQuery.page(req.query)); } catch (err) { next(err); }
});
router.get('/kinds', requirePermission('filament_types:view'), async (_req, res, next) => {
  try { res.json(await filamentTypeQuery.kinds()); } catch (err) { next(err); }
});
router.get('/by-opt/:uuid', requirePermission('filament_types:view'), async (req, res, next) => {
  try {
    const ft = await filamentTypeQuery.byOptMaterialUuid(req.params.uuid);
    if (!ft) return res.status(404).json({ message: 'No filament type with that OpenPrintTag material UUID' });
    res.json(ft);
  } catch (err) { next(err); }
});
router.get('/sync-openprinttag', requirePermission('filament_types:view'), (_req, res) => {
  res.json(openPrintTagCatalogue.status());
});
router.get('/:id', requirePermission('filament_types:view'), filamentTypeController.getOne);
router.put('/:id', requirePermission('filament_types:edit'), filamentTypeController.update);
router.delete('/:id', requirePermission('filament_types:delete'), filamentTypeController.remove);

export default router;
