// Runs the deploy jobs' script from .gitlab-ci.yml with stand-ins for kubectl
// and helm, to check that nothing meant for production reaches App Review.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const ci = parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../.gitlab-ci.yml'), 'utf8'),
  { merge: true },
);

const LIVE_PRODUCTION_JWT = 'live-production-jwt';

// What an administrator may set for production, plus job variables that a
// project, group or manual-run variable of the same name would override.
const PRODUCTION = {
  SPOOLSYNC_DATABASE_URL: 'postgresql://prod:prod-password@db:5432/spoolsync?schema=public',
  SPOOLSYNC_JWT_SECRET: 'production-override-jwt',
  SYSLOG_HOST: 'production-syslog',
};
const REDIRECTS = { NAMESPACE: 'spoolsync', RELEASE: 'spoolsync', VALUES_FILE: 'production-values.yaml' };

const APPREVIEW = {
  APPREVIEW_DATABASE_URL: 'postgresql://review:review-password@db:5432/spoolsync_appreview?schema=public',
  APPREVIEW_JWT_SECRET: 'appreview-jwt',
};

function deploy(job, ciVariables) {
  const dir = mkdtempSync(join(tmpdir(), 'deploy-'));
  try {
    const stub = (name, body) => {
      writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(dir, name), 0o755);
    };
    stub('kubectl', `case "$*" in
  "get secret spoolsync-secret -n spoolsync "*JWT_SECRET*) printf %s ${LIVE_PRODUCTION_JWT} | base64 ;;
esac`);
    stub('helm', `[ "$1" = upgrade ] && printf '%s\\n' "$@" > "${join(dir, 'helm.args')}"; exit 0`);

    const { script } = ci[job].script ? ci[job] : ci.deploy;
    const run = spawnSync('bash', ['-eo', 'pipefail', '-c', script.join('\n')], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        PATH: `${dir}${delimiter}${process.env.PATH}`,
        CI_JOB_NAME: job,
        KUBE_CONFIG_PRAGUE: 'stand-in',
        TAG: 'abc123',
        ...ci.variables,
        ...ci.deploy.variables,
        ...ci[job].variables,
        ...ciVariables, // outranks the YAML, as in GitLab
      },
    });
    const args = join(dir, 'helm.args');
    return { status: run.status, stderr: run.stderr, helm: existsSync(args) ? readFileSync(args, 'utf8').trim().split('\n') : null };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('production overrides do not reach the App Review deployment', () => {
  const { status, stderr, helm } = deploy('deploy:appreview', { ...PRODUCTION, ...REDIRECTS, ...APPREVIEW });
  assert.equal(status, 0, stderr);
  assert.deepEqual(helm.slice(0, 5), ['upgrade', '--install', 'spoolsync-appreview', './helm/spoolsync', '--namespace']);
  assert.equal(helm[5], 'spoolsync-appreview');
  assert.ok(helm.includes('helm/spoolsync/values-appreview.yaml'));
  assert.ok(helm.includes(`secrets.databaseUrl=${APPREVIEW.APPREVIEW_DATABASE_URL}`));
  assert.ok(helm.includes(`secrets.jwtSecret=${APPREVIEW.APPREVIEW_JWT_SECRET}`));
  assert.ok(helm.includes('secrets.syslogHost='));
  for (const value of [...Object.values(PRODUCTION), 'production-values.yaml', LIVE_PRODUCTION_JWT]) {
    assert.ok(!helm.some((arg) => arg.includes(value)), `${value} reached App Review`);
  }
});

test('App Review is not deployed without its own inputs', () => {
  for (const missing of Object.keys(APPREVIEW)) {
    const { status, stderr, helm } = deploy('deploy:appreview', { ...PRODUCTION, ...APPREVIEW, [missing]: '' });
    assert.notEqual(status, 0);
    assert.match(stderr, new RegExp(`${missing} is not set`));
    assert.equal(helm, null);
  }
});

test('App Review is not deployed against another database', () => {
  for (const url of [
    PRODUCTION.SPOOLSYNC_DATABASE_URL,
    'postgresql://u:p@db:5432/spoolsync?schema=spoolsync_appreview',
    'postgresql://u:p@db:5432/spoolsync/spoolsync_appreview',
    'postgresql://u:p@db:5432',
    'spoolsync_appreview',
  ]) {
    const { status, helm } = deploy('deploy:appreview', { ...APPREVIEW, APPREVIEW_DATABASE_URL: url });
    assert.notEqual(status, 0, url);
    assert.equal(helm, null, url);
  }
});

test("App Review is not deployed with production's signing secret", () => {
  for (const secret of [LIVE_PRODUCTION_JWT, PRODUCTION.SPOOLSYNC_JWT_SECRET]) {
    const { status, helm } = deploy('deploy:appreview', { ...PRODUCTION, ...APPREVIEW, APPREVIEW_JWT_SECRET: secret });
    assert.notEqual(status, 0);
    assert.equal(helm, null);
  }
});

test('production still takes its own overrides, not App Review\'s', () => {
  const { status, stderr, helm } = deploy('deploy', { ...PRODUCTION, ...APPREVIEW });
  assert.equal(status, 0, stderr);
  assert.equal(helm[5], 'spoolsync');
  assert.ok(helm.includes(`secrets.databaseUrl=${PRODUCTION.SPOOLSYNC_DATABASE_URL}`));
  assert.ok(helm.includes(`secrets.jwtSecret=${PRODUCTION.SPOOLSYNC_JWT_SECRET}`));
});

test('production is not deployed without its database URL', () => {
  const { status, stderr, helm } = deploy('deploy', { ...PRODUCTION, SPOOLSYNC_DATABASE_URL: '' });
  assert.notEqual(status, 0);
  assert.match(stderr, /SPOOLSYNC_DATABASE_URL is not set/);
  assert.equal(helm, null);
});
