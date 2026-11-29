import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync, renameSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { driveBackend } from './drive.js';

/* Where the server keeps its data: named text blobs (JSON). Every backend has the same calls (open,
   read, write, remove, move), all by name; the store (store.js) decides the names. A name may have one
   folder in front ("ada@example.com/file.x.json"); open() returns every name.

   postgresBackend  a Postgres database (DATABASE_URL: Neon, Supabase, Render Postgres…): one table.
   driveBackend     a folder in your Google Drive (drive.js; GOOGLE_DRIVE_REFRESH_TOKEN).
   folderBackend    a local folder (DATA_DIR).
   memoryBackend    nothing saved: what the server keeps (workflows, credentials, runs) lasts until it
                    restarts. The default. */

export function folderBackend(dir) {
  const path = name => join(dir, ...name.split('/'));
  return {
    describe: () => `the folder ${dir}`,
    async open() {
      mkdirSync(dir, { recursive: true });
      return readdirSync(dir, { withFileTypes: true }).flatMap(e => (e.isDirectory()
        ? readdirSync(join(dir, e.name)).filter(n => n.endsWith('.json')).map(n => `${e.name}/${n}`)
        : e.name.endsWith('.json') ? [e.name] : []));
    },
    async read(name) { return existsSync(path(name)) ? readFileSync(path(name), 'utf8') : null; },
    async write(name, text) { mkdirSync(dirname(path(name)), { recursive: true }); writeFileSync(path(name) + '.tmp', text); renameSync(path(name) + '.tmp', path(name)); },
    async remove(name) { rmSync(path(name), { force: true }); },
    async move(from, to) { if (!existsSync(path(from))) return; mkdirSync(dirname(path(to)), { recursive: true }); renameSync(path(from), path(to)); },
  };
}

export function memoryBackend(blobs = new Map()) {
  return {
    blobs,
    describe: () => 'memory (nothing is saved)',
    async open() { return [...blobs.keys()]; },
    async read(name) { return blobs.get(name) ?? null; },
    async write(name, text) { blobs.set(name, text); },
    async remove(name) { blobs.delete(name); },
    async move(from, to) { if (blobs.has(from)) { blobs.set(to, blobs.get(from)); blobs.delete(from); } },
  };
}

/* Postgres: every blob a row of workline_blobs (name, body, updated). Writes are upserts; open() lists
   the names. SSL unless the database is on this machine (DATABASE_SSL=off turns it off, =verify checks the
   certificate). `pool` can be given (tests); else one is made from the URL. */
export function postgresBackend(url, { pool: given, table = 'workline_blobs', ssl } = {}) {
  let pool = given;
  const local = /@(localhost|127\.0\.0\.1)(:|\/)/.test(String(url));
  const getPool = async () => {
    if (pool) return pool;
    const { default: pg } = await import('pg');
    const tls = ssl === 'off' || (local && ssl !== 'verify') ? false : { rejectUnauthorized: ssl === 'verify' };
    pool = new pg.Pool({ connectionString: url, ssl: tls, max: 5, idleTimeoutMillis: 30_000 });
    pool.on('error', e => console.error('Postgres:', e.message));
    return pool;
  };
  const q = async (sql, params) => (await getPool()).query(sql, params);
  const T = `"${table.replace(/"/g, '')}"`;
  return {
    describe: () => { try { const u = new URL(url); return `the Postgres database ${u.hostname}${u.pathname}`; } catch (e) { return 'a Postgres database'; } },
    async open() {
      await q(`CREATE TABLE IF NOT EXISTS ${T} (name text PRIMARY KEY, body text NOT NULL, updated timestamptz NOT NULL DEFAULT now())`);
      return (await q(`SELECT name FROM ${T}`)).rows.map(r => r.name);
    },
    async read(name) { const r = await q(`SELECT body FROM ${T} WHERE name = $1`, [name]); return r.rows[0]?.body ?? null; },
    async write(name, text) { await q(`INSERT INTO ${T} (name, body, updated) VALUES ($1, $2, now()) ON CONFLICT (name) DO UPDATE SET body = EXCLUDED.body, updated = now()`, [name, text]); },
    async remove(name) { await q(`DELETE FROM ${T} WHERE name = $1`, [name]); },
    async move(from, to) { if (from !== to) await q(`UPDATE ${T} SET name = $2, updated = now() WHERE name = $1`, [from, to]); },
    close: () => pool?.end?.(),
  };
}

// The backend that the environment asks for: Postgres (DATABASE_URL), else Google Drive, else a folder
// (DATA_DIR), else memory.
export function backendFromEnv(env, root) {
  if (env.DATABASE_URL) return postgresBackend(env.DATABASE_URL, { ssl: env.DATABASE_SSL });
  const folderId = env.GOOGLE_DRIVE_FOLDER_ID || '';
  if (env.GOOGLE_SERVICE_ACCOUNT_KEY) {
    const key = env.GOOGLE_SERVICE_ACCOUNT_KEY;
    const serviceAccount = JSON.parse(key.trim().startsWith('{') ? key : readFileSync(resolve(root, key), 'utf8'));
    if (!folderId) throw new Error('With a service account, set GOOGLE_DRIVE_FOLDER_ID to a folder in a Shared Drive that the account can edit.');
    return driveBackend({ serviceAccount, folderId });
  }
  if (env.GOOGLE_DRIVE_REFRESH_TOKEN) {
    const clientId = env.GOOGLE_DRIVE_CLIENT_ID || env.GOOGLE_CLIENT_ID, clientSecret = env.GOOGLE_DRIVE_CLIENT_SECRET || env.GOOGLE_CLIENT_SECRET;
    if (!clientId || !clientSecret) throw new Error('GOOGLE_DRIVE_REFRESH_TOKEN needs the OAuth client it came from: GOOGLE_DRIVE_CLIENT_ID and GOOGLE_DRIVE_CLIENT_SECRET.');
    return driveBackend({ refreshToken: env.GOOGLE_DRIVE_REFRESH_TOKEN, clientId, clientSecret, folderId, folderName: env.GOOGLE_DRIVE_FOLDER_NAME || 'Linework data' });
  }
  return env.DATA_DIR ? folderBackend(resolve(root, env.DATA_DIR)) : memoryBackend();
}
