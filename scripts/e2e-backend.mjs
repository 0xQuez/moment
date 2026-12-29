#!/usr/bin/env node
// Moment — a disposable, self-contained backend for the E2E write tests.
//
// The E2E suite proved persistence, Storage and the API against the shared Supabase project and
// cleaned up afterwards by deleting rows it had to go looking for (the whole `rate_events` table,
// every moment whose message started with a marker). That was destructive to anything else in
// the same project. This script boots a real, throwaway stack instead:
//
//   1. a brand-new PostgreSQL cluster in a temp directory (`initdb` + `pg_ctl`, cluster-global
//      state is never touched; nothing else on the machine shares it),
//   2. the project's own migrations (`supabase/migrations/*.sql`, in order) against that cluster,
//   3. PostgREST (the same server Supabase exposes as `/rest/v1`) on top of it,
//   4. one small HTTP edge that answers the two URL shapes `@supabase/supabase-js` uses —
//      `/rest/v1/*` (proxied to PostgREST) and `/storage/v1/object/*` (a directory on disk) —
//      plus `/__e2e/{health,pause,resume}` for the fail-closed tests.
//
// Every row and every stored object in this backend belongs to the run that started it. When the
// process exits (SIGINT/SIGTERM) the cluster and its directory are removed.
//
// Run by hand:            node scripts/e2e-backend.mjs
// As part of a suite:     node scripts/e2e-isolated.mjs -- npm run verify
//
// Requires `initdb`, `pg_ctl` and `psql` (PostgreSQL 14+) and `postgrest` on PATH, or:
//   E2E_PG_BIN=/path/to/postgres/bin  E2E_POSTGREST_BIN=/path/to/postgrest

import { spawn, spawnSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PG_BIN = process.env.E2E_PG_BIN ?? '';
const PostgreSQL = {
  initdb: PG_BIN ? join(PG_BIN, 'initdb') : 'initdb',
  pgCtl: PG_BIN ? join(PG_BIN, 'pg_ctl') : 'pg_ctl',
  psql: PG_BIN ? join(PG_BIN, 'psql') : 'psql',
};
const POSTGREST = process.env.E2E_POSTGREST_BIN ?? 'postgrest';

const DB_NAME = 'moment_e2e';
const DB_USER = 'moment_e2e';
const BUCKET = 'snapshots';
// A throwaway JWT secret for this cluster only. PostgREST validates the `Authorization: Bearer`
// header @supabase/supabase-js always sends; the two keys below are real HS256 tokens for it
// (matching Supabase's anon / service_role model) and are worthless anywhere else.
const JWT_SECRET = 'moment-e2e-disposable-jwt-secret-0123456789';

function signJwt(payload) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const head = encode({ alg: 'HS256', typ: 'JWT' });
  const body = encode({ ...payload, iat: 1798500000, exp: 4102444800 });
  const signature = createHmac('sha256', JWT_SECRET).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${signature}`;
}

const ANON_KEY = signJwt({ role: 'anon' });
const SERVICE_ROLE_KEY = signJwt({ role: 'service_role' });

const children = [];
let workDir = null;
let pgDir = null;
let storageDir = null;
let restPaused = false;
let proxyServer = null;
let shuttingDown = false;

function log(message) {
  process.stderr.write(`[e2e-backend] ${message}\n`);
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const probe = createNetServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolvePort(port));
    });
  });
}

function run(label, command, args, options = {}) {
  // Postgres on macOS aborts with "postmaster became multithreaded during startup" unless the
  // locale is pinned; the disposable cluster is UTF8/no-locale anyway.
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    ...options,
    env: { ...process.env, LC_ALL: 'C', LANG: 'C', ...(options.env ?? {}) },
  });
  if (result.error) {
    throw new Error(`${label} could not start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `${label} failed (exit ${result.status}):\n${result.stderr ?? ''}${result.stdout ?? ''}`.trim(),
    );
  }
  return result.stdout ?? '';
}

function waitForHttp(url, timeoutMs = 20000) {
  const started = Date.now();
  return new Promise((resolveWait, rejectWait) => {
    const attempt = () => {
      const req = httpRequest(url, { method: 'GET' }, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 500) resolveWait();
        else retry();
      });
      req.once('error', retry);
      req.setTimeout(1000, () => req.destroy());
      req.end();
    };
    const retry = () => {
      if (Date.now() - started > timeoutMs) {
        rejectWait(new Error(`timed out waiting for ${url}`));
        return;
      }
      setTimeout(attempt, 150);
    };
    attempt();
  });
}

// ---------------------------------------------------------------------------
// The storage schema Supabase ships. The project's migration creates policies and a bucket row
// against it; the disposable backend keeps the same shape but writes the bytes to disk.
// ---------------------------------------------------------------------------
const STORAGE_SHIM_SQL = `
create schema if not exists storage;
create table if not exists storage.buckets (
  id text primary key,
  name text not null,
  public boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name text,
  owner uuid,
  created_at timestamptz not null default now()
);
alter table storage.objects enable row level security;
create role anon nologin;
create role authenticated nologin;
create role service_role nologin bypassrls;
`;

function applyMigrations(pgPort) {
  const psqlBase = [
    '-h',
    '127.0.0.1',
    '-p',
    String(pgPort),
    '-U',
    DB_USER,
    '-d',
    DB_NAME,
    '-v',
    'ON_ERROR_STOP=1',
    '-q',
  ];
  run('psql storage shim', PostgreSQL.psql, psqlBase, { input: STORAGE_SHIM_SQL });

  const migrationsDir = join(ROOT, 'supabase', 'migrations');
  const files = readdirSync(migrationsDir)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  for (const file of files) {
    const path = join(migrationsDir, file);
    run(`psql ${file}`, PostgreSQL.psql, [...psqlBase, '-f', path]);
    log(`applied supabase/migrations/${file}`);
  }
  return files;
}

// ---------------------------------------------------------------------------
// HTTP edge: /rest/v1 -> PostgREST, /storage/v1/object -> disk, /__e2e -> control
// ---------------------------------------------------------------------------

const CONTENT_TYPES = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.json': 'application/json',
  '.js': 'text/javascript',
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 32 * 1024 * 1024) {
        rejectBody(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', rejectBody);
  });
}

/** Resolves an object key inside the bucket directory; refuses anything that escapes it. */
function objectPath(key) {
  const clean = normalize(key).replace(/^([/\\])+/, '');
  const full = resolve(storageDir, clean);
  if (full !== storageDir && !full.startsWith(storageDir + sep)) {
    throw new Error('object key escapes the bucket');
  }
  return full;
}

function serveStorage(req, res, url) {
  const pathname = decodeURIComponent(url.pathname);

  // GET /storage/v1/object/public/snapshots/<key> — the public-read URL the app builds.
  const publicPrefix = `/storage/v1/object/public/${BUCKET}/`;
  if (req.method === 'GET' && pathname.startsWith(publicPrefix)) {
    const key = pathname.slice(publicPrefix.length);
    let full;
    try {
      full = objectPath(key);
    } catch {
      sendJson(res, 400, { statusCode: '400', error: 'InvalidKey', message: 'Invalid key' });
      return;
    }
    if (!existsSync(full) || !statSync(full).isFile()) {
      sendJson(res, 404, { statusCode: '404', error: 'not_found', message: 'Object not found' });
      return;
    }
    const bytes = readFileSync(full, { encoding: null });
    res.writeHead(200, {
      'content-type': CONTENT_TYPES[extname(full)] ?? 'application/octet-stream',
      'content-length': bytes.length,
      'access-control-allow-origin': '*',
      'cache-control': 'public, max-age=31536000',
    });
    res.end(bytes);
    return;
  }

  // POST /storage/v1/object/snapshots/<key> — upload (optionally rejecting an existing object).
  const objectPrefix = `/storage/v1/object/${BUCKET}/`;
  if (req.method === 'POST' && pathname.startsWith(objectPrefix)) {
    const key = pathname.slice(objectPrefix.length);
    void (async () => {
      try {
        const body = await readBody(req);
        const full = objectPath(key);
        const upsert = String(req.headers['x-upsert'] ?? 'false') === 'true';
        if (!upsert && existsSync(full)) {
          sendJson(res, 409, {
            statusCode: '409',
            error: 'Duplicate',
            message: 'The resource already exists',
          });
          return;
        }
        mkdirSync(dirname(full), { recursive: true });
        writeFileSync(full, body);
        sendJson(res, 200, { Id: `e2e-${Date.now()}`, Key: `${BUCKET}/${key}` });
      } catch (error) {
        sendJson(res, 500, { statusCode: '500', error: 'Internal', message: String(error) });
      }
    })();
    return;
  }

  // DELETE /storage/v1/object/snapshots — body `{ prefixes: [key, ...] }`.
  if (req.method === 'DELETE' && pathname === `/storage/v1/object/${BUCKET}`) {
    void (async () => {
      try {
        const body = await readBody(req);
        const parsed = body.length > 0 ? JSON.parse(body.toString('utf8')) : {};
        const prefixes = Array.isArray(parsed.prefixes) ? parsed.prefixes : [];
        const removed = [];
        for (const key of prefixes) {
          if (typeof key !== 'string') continue;
          const full = objectPath(key);
          if (existsSync(full) && statSync(full).isFile()) {
            rmSync(full);
            removed.push({ name: key, bucket_id: BUCKET, id: `e2e-${key}`, owner: null });
          }
        }
        sendJson(res, 200, removed);
      } catch (error) {
        sendJson(res, 500, { statusCode: '500', error: 'Internal', message: String(error) });
      }
    })();
    return;
  }

  sendJson(res, 404, { statusCode: '404', error: 'not_found', message: 'No such storage route' });
}

function proxyRest(req, res, url, postgrestPort) {
  if (restPaused) {
    // The fail-closed tests flip this: the app's database client gets an error for every call.
    sendJson(res, 503, { message: 'disposable backend paused by the test harness', code: 'E2E_PAUSED' });
    req.resume();
    return;
  }
  const targetPath = url.pathname.replace(/^\/rest\/v1/, '') || '/';
  const headers = { ...req.headers };
  delete headers.host;
  delete headers.connection;
  delete headers['content-length'];
  delete headers['transfer-encoding'];
  const upstream = httpRequest(
    {
      host: '127.0.0.1',
      port: postgrestPort,
      method: req.method,
      path: `${targetPath}${url.search}`,
      headers,
    },
    (upstreamRes) => {
      const responseHeaders = { ...upstreamRes.headers };
      delete responseHeaders.connection;
      delete responseHeaders['transfer-encoding'];
      // supabase-js reads the count header for `select(..., { count: 'exact', head: true })`.
      res.writeHead(upstreamRes.statusCode ?? 502, responseHeaders);
      upstreamRes.pipe(res);
    },
  );
  upstream.once('error', (error) => {
    sendJson(res, 502, { message: `postgrest unreachable: ${error.message}`, code: 'E2E_UPSTREAM' });
  });
  req.pipe(upstream);
}

function startEdge(postgrestPort, edgePort) {
  proxyServer = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${edgePort}`);
    const pathname = url.pathname;

    if (pathname === '/__e2e/health') {
      sendJson(res, 200, { ok: true, paused: restPaused, bucket: BUCKET });
      return;
    }
    if (pathname === '/__e2e/pause' && req.method === 'POST') {
      restPaused = true;
      sendJson(res, 200, { ok: true, paused: true });
      return;
    }
    if (pathname === '/__e2e/resume' && req.method === 'POST') {
      restPaused = false;
      sendJson(res, 200, { ok: true, paused: false });
      return;
    }
    if (pathname.startsWith('/rest/v1')) {
      proxyRest(req, res, url, postgrestPort);
      return;
    }
    if (pathname.startsWith('/storage/v1/object/')) {
      serveStorage(req, res, url);
      return;
    }
    sendJson(res, 404, { message: `no disposable-backend route for ${pathname}` });
  });

  return new Promise((resolveStart, rejectStart) => {
    proxyServer.once('error', rejectStart);
    proxyServer.listen(edgePort, '127.0.0.1', () => resolveStart());
  });
}

// ---------------------------------------------------------------------------
// Boot / shutdown
// ---------------------------------------------------------------------------

async function start() {
  for (const [label, command] of [
    ['initdb', PostgreSQL.initdb],
    ['pg_ctl', PostgreSQL.pgCtl],
    ['psql', PostgreSQL.psql],
    ['postgrest', POSTGREST],
  ]) {
    const which = spawnSync('sh', ['-c', `command -v ${JSON.stringify(command)}`], { encoding: 'utf8' });
    if (which.status !== 0) {
      throw new Error(
        `${label} (${command}) is not on PATH. Install PostgreSQL + PostgREST or set E2E_PG_BIN / E2E_POSTGREST_BIN.`,
      );
    }
  }

  workDir = mkdtempSync(join(tmpdir(), 'moment-e2e-backend-'));
  pgDir = join(workDir, 'pg');
  storageDir = join(workDir, 'storage');
  mkdirSync(storageDir, { recursive: true });

  const pgPort = await freePort();
  const restPort = await freePort();
  const edgePort = await freePort();

  run('initdb', PostgreSQL.initdb, [
    '-D',
    pgDir,
    '-U',
    DB_USER,
    '--auth=trust',
    '--encoding=UTF8',
    '--no-locale',
    '--no-sync',
  ]);

  const pgLog = join(workDir, 'postgres.log');
  run('pg_ctl start', PostgreSQL.pgCtl, [
    '-D',
    pgDir,
    '-l',
    pgLog,
    '-o',
    `-p ${pgPort} -k ${pgDir} -c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off -c full_page_writes=off`,
    '-w',
    'start',
  ]);

  run(
    'createdb',
    PostgreSQL.psql,
    ['-h', '127.0.0.1', '-p', String(pgPort), '-U', DB_USER, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-c', `create database ${DB_NAME}`],
    {},
  );
  const migrations = applyMigrations(pgPort);

  const restConf = join(workDir, 'postgrest.conf');
  writeFileSync(
    restConf,
    [
      `db-uri = "postgres://${DB_USER}@127.0.0.1:${pgPort}/${DB_NAME}"`,
      'db-schemas = "public"',
      'db-anon-role = "anon"',
      `jwt-secret = "${JWT_SECRET}"`,
      'server-host = "127.0.0.1"',
      `server-port = ${restPort}`,
      'log-level = "error"',
      'db-pool = 12',
    ].join('\n') + '\n',
  );
  const rest = spawn(POSTGREST, [restConf], { stdio: ['ignore', 'ignore', 'pipe'] });
  rest.stderr.on('data', (chunk) => process.stderr.write(`[postgrest] ${chunk}`));
  rest.once('exit', (code) => {
    if (!shuttingDown) log(`postgrest exited unexpectedly (${code})`);
  });
  children.push(rest);
  await waitForHttp(`http://127.0.0.1:${restPort}/`);

  await startEdge(restPort, edgePort);

  const url = `http://127.0.0.1:${edgePort}`;
  const info = {
    url,
    anonKey: ANON_KEY,
    serviceRoleKey: SERVICE_ROLE_KEY,
    pgPort,
    restPort,
    edgePort,
    migrations,
  };
  process.stdout.write(`E2E_BACKEND_READY ${JSON.stringify(info)}\n`);
  log(`ready at ${url} (postgres :${pgPort}, postgrest :${restPort})`);
}

async function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    if (proxyServer) await new Promise((resolveClose) => proxyServer.close(() => resolveClose()));
    for (const child of children) {
      try {
        child.kill('SIGTERM');
      } catch {
        // already gone
      }
    }
    if (pgDir && existsSync(join(pgDir, 'postmaster.pid'))) {
      spawnSync(PostgreSQL.pgCtl, ['-D', pgDir, '-m', 'immediate', '-w', 'stop'], { encoding: 'utf8' });
    }
    if (workDir && existsSync(workDir)) rmSync(workDir, { recursive: true, force: true });
  } finally {
    process.exit(code);
  }
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    void shutdown(0);
  });
}
process.on('uncaughtException', (error) => {
  log(`fatal: ${error.stack ?? error}`);
  void shutdown(1);
});
process.on('unhandledRejection', (error) => {
  log(`fatal: ${error instanceof Error ? error.stack : String(error)}`);
  void shutdown(1);
});

start().catch((error) => {
  log(`could not start: ${error instanceof Error ? error.message : String(error)}`);
  void shutdown(1);
});
