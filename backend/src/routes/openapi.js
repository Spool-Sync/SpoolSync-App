/**
 * OpenAPI document endpoints. Mounted at /api in app.js, outside /api/v1.
 *
 *   GET /api/openapi.json  → the spec as JSON
 *   GET /api/openapi.yaml  → the raw spec file
 *
 * backend/openapi.yaml is read and parsed once, at startup. Neither route is
 * authenticated and neither touches the database.
 */

import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { parse } from 'yaml';

const here = path.dirname(fileURLToPath(import.meta.url));
const specYaml = fs.readFileSync(path.resolve(here, '../../openapi.yaml'), 'utf8');
const specJson = JSON.stringify(parse(specYaml));

const CACHE_CONTROL = 'public, max-age=300';

const router = Router();

router.get('/openapi.json', (_req, res) => {
  res.set('Cache-Control', CACHE_CONTROL);
  res.type('application/json').send(specJson);
});

router.get('/openapi.yaml', (_req, res) => {
  res.set('Cache-Control', CACHE_CONTROL);
  // Send the bytes untouched, with exactly application/yaml (no charset suffix).
  res.set('Content-Type', 'application/yaml');
  res.end(specYaml);
});

export default router;
