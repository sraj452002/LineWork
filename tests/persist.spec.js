import { test, expect } from '@playwright/test';
import { createServer } from 'node:http';
import { postgresBackend, backendFromEnv, memoryBackend } from '../backend/storage.js';
import { driveBackend } from '../backend/drive.js';
import { openStore } from '../backend/store.js';
import { createApp } from '../backend/app.js';
import { ensureUsers } from '../backend/accounts.js';

// Keeping the server's data: a Postgres database (DATABASE_URL) or a folder in your Google Drive, and one
// user only (you) so nobody else can open it.

// The same blob calls on any backend; a store on it keeps files across a restart.
async function roundTrip(backend) {
  await backend.open();
  await backend.write('meta.json', '{"a":1}');
  await backend.write('u1/file.f1.json', '{"title":"One"}');
  await backend.write('u1/file.f1.json', '{"title":"One, again"}');
  expect((await backend.open()).sort()).toEqual(expect.arrayContaining(['meta.json', 'u1/file.f1.json']));
  expect(await backend.read('u1/file.f1.json')).toBe('{"title":"One, again"}');
  await backend.move('u1/file.f1.json', 'u2/file.f1.json');
  expect(await backend.read('u1/file.f1.json')).toBe(null);
  expect(await backend.read('u2/file.f1.json')).toBe('{"title":"One, again"}');
  await backend.remove('u2/file.f1.json');
  expect(await backend.read('u2/file.f1.json')).toBe(null);
  expect(await backend.read('nothing.json')).toBe(null);
}

const PG = process.env.TEST_DATABASE_URL || 'postgres://postgres:pw@localhost:5432/wltest';
const pgUp = async () => { try { const b = postgresBackend(PG, { table: 'probe' }); await b.open(); await b.close(); return true; } catch (e) { return false; } };

test('Postgres keeps the data: blobs, and a store’s files across a restart', async () => {
  test.skip(!(await pgUp()), 'no Postgres to test with (set TEST_DATABASE_URL)');
  const table = `t_${Date.now().toString(36)}`;
  const b = postgresBackend(PG, { table });
  await roundTrip(b);
  // A store saves a file; a new store on a new connection (a restart) finds it.
  const s1 = await openStore(b);
  s1.s.addUser.run('u_owner', 'me@example.com', 'Me', '!', Date.now(), 1);
  await s1.saveFile('u_owner', 'f_one', JSON.stringify({ id: 'f_one', title: 'Kept', updated: 1 }), 1);
  await s1.flush(); await s1.close?.();
  await b.close();
  const b2 = postgresBackend(PG, { table });
  const s2 = await openStore(b2);
  expect(s2.s.userByEmail.get('me@example.com')?.id).toBe('u_owner');
  expect(JSON.parse(await s2.readFile('u_owner', 'f_one')).title).toBe('Kept');
  await b2.close();
  // DATABASE_URL picks Postgres.
  expect(backendFromEnv({ DATABASE_URL: PG }, '.').describe()).toBe('the Postgres database localhost/wltest');
});

test('Google Drive keeps the data in a folder of your Drive (a stand-in Drive)', async () => {
  // A tiny stand-in for the Drive API: files in folders, media up and down, renames and moves.
  const files = new Map(); let n = 0;
  const srv = createServer((req, res) => {
    let body = ''; req.on('data', c => { body += c; });
    req.on('end', () => {
      const u = new URL(req.url, 'http://x'), send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(typeof obj === 'string' ? obj : JSON.stringify(obj)); };
      if (u.pathname === '/token') return send(200, { access_token: 'tok', expires_in: 3600 });
      if (req.headers.authorization !== 'Bearer tok') return send(401, {});
      const id = (u.pathname.match(/\/files\/([^/]+)$/) || [])[1];
      if (u.pathname.endsWith('/files') && req.method === 'GET') {
        const q = u.searchParams.get('q') || '';
        let list = [...files.values()].filter(f => !f.trashed);
        const name = (q.match(/name = '([^']+)'/) || [])[1], parent = (q.match(/'([^']+)' in parents/) || [])[1];
        if (name) list = list.filter(f => f.name === name);
        if (parent) list = list.filter(f => f.parents.includes(parent));
        if (/mimeType = 'application\/vnd.google-apps.folder'/.test(q)) list = list.filter(f => f.mimeType.endsWith('folder'));
        if (/mimeType != 'application\/vnd.google-apps.folder'/.test(q)) list = list.filter(f => !f.mimeType.endsWith('folder'));
        return send(200, { files: list.map(({ id: i, name: nm, mimeType }) => ({ id: i, name: nm, mimeType })) });
      }
      if (u.pathname.endsWith('/files') && req.method === 'POST') {
        let meta, content = '';
        if (/multipart/.test(req.headers['content-type'] || '')) { const parts = body.split(/--lw[^\r\n]*\r\n/).filter(p => p.includes('\r\n\r\n')); meta = JSON.parse(parts[0].split('\r\n\r\n')[1].trim()); content = parts[1].split('\r\n\r\n').slice(1).join('\r\n\r\n').split('\r\n--lw')[0]; }
        else meta = JSON.parse(body);
        const f = { id: `id${++n}`, name: meta.name, mimeType: meta.mimeType || 'application/json', parents: meta.parents || ['root'], content };
        files.set(f.id, f); return send(200, { id: f.id });
      }
      const f = files.get(id);
      if (!f) return send(404, {});
      if (req.method === 'GET') { res.writeHead(200); return res.end(f.content); }
      if (req.method === 'DELETE') { files.delete(id); res.writeHead(204); return res.end(); }
      if (req.method === 'PATCH') {
        if (u.pathname.includes('/upload/')) f.content = body;
        else { const m = JSON.parse(body || '{}'); if (m.name) f.name = m.name; }
        const add = u.searchParams.get('addParents'), rem = u.searchParams.get('removeParents');
        if (add) f.parents = [...f.parents.filter(p => p !== rem), add];
        return send(200, { id });
      }
      send(400, {});
    });
  }).listen(0);
  try {
    const base = `http://localhost:${srv.address().port}`;
    const mk = () => driveBackend({ refreshToken: 'r', clientId: 'c', clientSecret: 's', tokenUrl: `${base}/token`, apiBase: `${base}/drive/v3`, uploadBase: `${base}/upload/drive/v3` });
    const d = mk();
    await roundTrip(d);
    expect([...files.values()].some(f => f.name === 'Linework data' && f.mimeType.endsWith('folder'))).toBe(true);
    // A store on Drive keeps its files across a restart (a new backend finds the folder and the names).
    const s1 = await openStore(d);
    s1.s.addUser.run('u_owner', 'me@example.com', 'Me', '!', Date.now(), 1);
    await s1.saveFile('u_owner', 'f_one', JSON.stringify({ id: 'f_one', title: 'In Drive', updated: 1 }), 1);
    await s1.flush();
    const s2 = await openStore(mk());
    expect(JSON.parse(await s2.readFile('u_owner', 'f_one')).title).toBe('In Drive');
    expect(backendFromEnv({ GOOGLE_DRIVE_REFRESH_TOKEN: 'r', GOOGLE_DRIVE_CLIENT_ID: 'c', GOOGLE_DRIVE_CLIENT_SECRET: 's' }, '.').describe()).toMatch(/Google Drive/);
  } finally { srv.close(); }
});

test('one user only: the owner signs in, nobody can sign up, and the password follows the environment', async () => {
  const store = await openStore(memoryBackend());
  expect(await ensureUsers(store, 'me@example.com:first password')).toEqual(['me@example.com']);
  const app = createApp(store, { noAccounts: false, allowSignup: false, requireVerified: false, storeOwner: 'me@example.com' });
  const srv = app.listen(0), base = `http://localhost:${srv.address().port}/api`;
  const post = (path, body, cookie) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  try {
    expect((await fetch(base + '/files')).status).toBe(401); // nothing without signing in
    expect((await post('/auth/signup', { email: 'someone@else.com', password: 'a long password' })).status).toBeGreaterThanOrEqual(400);
    expect((await post('/auth/login', { email: 'me@example.com', password: 'wrong password' })).status).toBe(400);
    const ok = await post('/auth/login', { email: 'me@example.com', password: 'first password' });
    expect(ok.status).toBe(200);
    const cookie = ok.headers.get('set-cookie').split(';')[0];
    expect((await fetch(base + '/files', { headers: { cookie } })).status).toBe(200);
    // A new OWNER_PASSWORD takes over at the next start.
    expect(await ensureUsers(store, 'me@example.com:second password', { syncPassword: true })).toEqual(['me@example.com (new password)']);
    expect((await post('/auth/login', { email: 'me@example.com', password: 'first password' })).status).toBe(400);
    expect((await post('/auth/login', { email: 'me@example.com', password: 'second password' })).status).toBe(200);
  } finally { srv.close(); app.flows.close(); }
});
