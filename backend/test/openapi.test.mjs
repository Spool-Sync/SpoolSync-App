import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';

// Drift guard: backend/openapi.yaml must describe exactly the routes the
// Express app mounts. The app cannot be imported here (it needs the database),
// so the mounts and routes are read from the source files.

const SRC = new URL('../src/', import.meta.url);
const SPEC_PATH = new URL('../openapi.yaml', import.meta.url);
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

// Express `:param` → OpenAPI `{param}`, without a trailing slash.
const toSpecPath = (p) => p.replace(/:([A-Za-z0-9_]+)/g, '{$1}').replace(/\/+$/, '') || '/';

const read = (rel) => fs.readFileSync(new URL(rel, SRC), 'utf8');

// Import map for one file: local identifier -> path relative to src/, resolved
// against the importing file's directory (app.js and routes/index.js differ).
function importsOf(source, fromFile) {
  const map = new Map();
  const dir = path.posix.dirname(fromFile);
  for (const m of source.matchAll(/import\s+(\w+)\s+from\s+['"](\.\.?\/[^'"]+?\.js)['"]/g)) {
    map.set(m[1], path.posix.normalize(path.posix.join(dir, m[2])));
  }
  return map;
}

// Every `<target>.use('/prefix', identifier)` in a source file.
function mountsOf(source, target) {
  const out = [];
  const re = new RegExp(`${target}\\.use\\(\\s*['"]([^'"]+)['"]\\s*,\\s*(\\w+)\\s*\\)`, 'g');
  for (const m of source.matchAll(re)) out.push({ prefix: m[1], ident: m[2] });
  return out;
}

// Express routes for a route file, under a mount prefix.
function routesIn(source, prefix) {
  const found = [];
  const re = /router\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]/g;
  for (const m of source.matchAll(re)) {
    const sub = m[2] === '/' ? '' : m[2];
    found.push(`${m[1].toUpperCase()} ${toSpecPath(prefix + sub)}`);
  }
  return found;
}

// Collect "METHOD /full/path" for every route the app mounts.
function collectCodeRoutes() {
  const routes = [];
  const appSrc = read('app.js');
  const appImports = importsOf(appSrc, 'app.js');

  // Direct routes on the app (/health, /api/version).
  for (const m of appSrc.matchAll(/app\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g)) {
    routes.push(`${m[1].toUpperCase()} ${toSpecPath(m[2])}`);
  }

  // Walk mounts: app.use(prefix, X) where X is a route file or the routes index.
  const walk = (file, prefix) => {
    const source = read(file);
    if (file === 'routes/index.js') {
      const imports = importsOf(source, file);
      for (const { prefix: sub, ident } of mountsOf(source, 'router')) {
        walk(imports.get(ident), prefix + sub);
      }
      return;
    }
    routes.push(...routesIn(source, prefix));
  };

  const appMounts = mountsOf(appSrc, 'app');
  assert.ok(appMounts.length > 0, 'expected app.use mounts in app.js');
  for (const { prefix, ident } of appMounts) {
    const file = appImports.get(ident);
    assert.ok(file, `app.js mounts ${ident} but does not import it`);
    walk(file, prefix);
  }
  return routes;
}

function collectSpecRoutes(spec) {
  const routes = [];
  for (const [path, item] of Object.entries(spec.paths)) {
    const base = (item.servers?.[0]?.url ?? '/api/v1').replace(/\/+$/, '');
    for (const method of METHODS) {
      if (!item[method]) continue;
      routes.push(`${method.toUpperCase()} ${toSpecPath(base + path)}`);
    }
  }
  return routes;
}

const spec = parse(fs.readFileSync(SPEC_PATH, 'utf8'));

test('openapi.yaml is OpenAPI 3.1 with a title and version', () => {
  assert.match(spec.openapi, /^3\.1\.\d+$/);
  assert.equal(spec.info.title, 'SpoolSync API');
  assert.ok(spec.info.version);
});

test('every operationId is present and unique', () => {
  const seen = new Set();
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of METHODS) {
      const op = item[method];
      if (!op) continue;
      assert.ok(op.operationId, `${method.toUpperCase()} ${path} has no operationId`);
      assert.ok(!seen.has(op.operationId), `duplicate operationId ${op.operationId}`);
      seen.add(op.operationId);
    }
  }
});

test('every $ref resolves inside the document', () => {
  const missing = [];
  const resolve = (ref) => {
    let cur = spec;
    for (const part of ref.replace(/^#\//, '').split('/')) {
      if (cur == null || !(part in cur)) return false;
      cur = cur[part];
    }
    return true;
  };
  const walk = (node) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node)) {
      if (k === '$ref' && typeof v === 'string') {
        if (!resolve(v)) missing.push(v);
      } else {
        walk(v);
      }
    }
  };
  walk(spec);
  assert.deepEqual(missing, []);
});

test('every route the app mounts is in the spec', () => {
  const specRoutes = new Set(collectSpecRoutes(spec));
  const missing = collectCodeRoutes().filter((r) => !specRoutes.has(r));
  assert.deepEqual(missing, [], `routes missing from openapi.yaml`);
});

test('every spec operation exists in the code', () => {
  const codeRoutes = new Set(collectCodeRoutes());
  const extra = collectSpecRoutes(spec).filter((r) => !codeRoutes.has(r));
  assert.deepEqual(extra, [], 'operations in openapi.yaml with no matching route');
});

test('the spec serves itself as Meta', () => {
  const meta = ['GET /api/openapi.json', 'GET /api/openapi.yaml'];
  const specRoutes = new Set(collectSpecRoutes(spec));
  for (const r of meta) assert.ok(specRoutes.has(r), `${r} missing from spec`);
  assert.ok(spec.tags.some((t) => t.name === 'Meta'));
});
