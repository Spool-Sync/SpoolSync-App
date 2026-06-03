import * as slicerService from '../services/slicerService.js';

// POST /api/v1/slicer/login  { email, password } -> { token, expiresAt, user }
export async function login(req, res, next) {
  try {
    const result = await slicerService.loginSlicer(req.body ?? {});
    res.json(result);
  } catch (err) {
    next(err);
  }
}

// GET /api/v1/slicer/catalog  (Bearer) -> { materials: [...] }
export async function catalog(req, res, next) {
  try {
    res.json(await slicerService.buildCatalog());
  } catch (err) {
    next(err);
  }
}
