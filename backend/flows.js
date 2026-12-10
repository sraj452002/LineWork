import express from 'express';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { FlowError, runFlow } from './flow-engine.js';
import { NODE_TYPES } from './flow-nodes.js';
import { APP_NODES } from './flow-apps.js';
import { WORKLINE_NODES } from './flow-workline.js';
import { COURSE_NODES } from './flow-course.js';
import { POLL_EVERY, TRIGGER_TYPES, formFields } from './flow-triggers.js';
import { analyseSite } from './reverse-site.js';
import { MORE_TRIGGERS, cronDue, parseCron } from './flow-more-triggers.js';
import { EVENT_TRIGGERS } from './flow-event-triggers.js';
import { WEB_NODES } from './flow-web.js';
import { EXTRA_NODES } from './flow-extra.js';
import { UI_NODES, renderPage, codeBlock } from './flow-ui.js';
import { installRoutes } from './app-install.js';
import { TOOL_NODES } from './flow-tools.js';
import { ACTION_NODES } from './flow-actions.js';
import { customTypes } from './flow-custom.js';

const TYPES = { ...NODE_TYPES, ...APP_NODES, ...WORKLINE_NODES, ...COURSE_NODES, ...TRIGGER_TYPES, ...MORE_TRIGGERS, ...EVENT_TRIGGERS, ...WEB_NODES, ...EXTRA_NODES, ...UI_NODES, ...TOOL_NODES, ...ACTION_NODES };
import { DUMMY, checkPassword, hashPassword, limiter, newToken, tokenHash } from './auth.js';

/* Workflows on the server: credentials, runs, webhooks and schedules. A workflow lives in a file
   (file.flow), saved like any other; when it's saved with `active` on, its webhook, schedule and
   polling triggers (flow-triggers.js) are listed in meta.json (hooks, schedules, polls) so they can start it.

   Credentials (API keys, tokens, connection strings) are encrypted with AES-256-GCM under a key from
   FLOW_SECRET (or, without it, one kept in meta.json), and never sent back to the browser.
   A run goes on in the background: POST …/run answers with its id at once, and the app asks how it's
   going (GET /api/runs/:id), since a proxy in front may not wait long. Each flow keeps its last 20 runs
   in the account's folder (run.<id>.json), counted in its storage. */

export const CRED_FIELDS = {
  slack: ['token', 'webhookUrl'],
  discord: ['webhookUrl'],
  telegram: ['botToken'],
  github: ['token'],
  notion: ['token'],
  smtp: ['smtpUrl', 'from'],
  database: ['type', 'url', 'host', 'port', 'database', 'user', 'password', 'ssl', 'readOnly'],
  bearer: ['token'],
  header: ['headerName', 'headerValue'],
  google: ['serviceAccountJson'],
  airtable: ['token'],
  trello: ['apiKey', 'token'],
  jira: ['site', 'email', 'apiToken'],
  linear: ['apiKey'],
  asana: ['token'],
  clickup: ['token'],
  todoist: ['token'],
  hubspot: ['token'],
  pipedrive: ['apiToken', 'domain'],
  stripe: ['secretKey'],
  shopify: ['shop', 'token'],
  twilio: ['accountSid', 'authToken', 'from'],
  sendgrid: ['apiKey', 'from'],
  resend: ['apiKey', 'from'],
  mailchimp: ['apiKey'],
  openai: ['apiKey', 'baseUrl'],
  gemini: ['apiKey'],
  supabase: ['url', 'serviceKey'],
  dropbox: ['token'],
  chatWebhook: ['webhookUrl'],
  whatsapp: ['token', 'phoneNumberId'],
  zendesk: ['subdomain', 'email', 'apiToken'],
  gitlab: ['token', 'baseUrl'],
  wordpress: ['url', 'username', 'appPassword'],
  ntfy: ['server', 'token'],
  mailgun: ['apiKey', 'domain', 'region', 'from'],
  postmark: ['serverToken', 'from'],
  brevo: ['apiKey', 'from'],
  pushover: ['appToken', 'userKey'],
  pagerduty: ['routingKey'],
  deepl: ['apiKey'],
  bitly: ['token'],
  browserless: ['token', 'baseUrl'],
  imap: ['host', 'port', 'user', 'password', 'secure'],
  redis: ['url'],
  coderunner: ['service', 'url', 'apiKey'],
  razorpay: ['keyId', 'keySecret'],
  woocommerce: ['url', 'consumerKey', 'consumerSecret'],
  youtube: ['apiKey'],
  discordbot: ['botToken'],
};
const KEEP_RUNS = 20, SAMPLE = 20, MAX_DETAIL = 1_000_000, RUNNING_PER_USER = 5;
const UNIT = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };
const ID = /^[\w-]{1,80}$/;

// A page's own link name: /p/<name>.
// The Editor node, and the tool editor nodes (Course editor, Sheet editor…): a run stops at them for an edit.
const isEditorNode = t => t === 'ui.editor' || String(t).startsWith('ui.edit.');
export const PAGE_LINK = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$/;

export function createFlows({ store, ai = {}, mailer, allowPrivate = false, secret = '', storeOwner = '', brevo = {} }) {
  const m = store.meta;
  // The node types a run of `flow` can use: ours, and the account's custom nodes (My nodes), the latest
  // version of each; copies a workflow file carries (flow.customNodes) fill in ones the account hasn't got.
  const typesFor = (uid, flow) => {
    const mine = m.userdata?.[uid]?.customNodes;
    const defs = { ...(flow?.customNodes && typeof flow.customNodes === 'object' ? flow.customNodes : {}), ...(mine && typeof mine === 'object' ? mine : {}) };
    return Object.keys(defs).length ? { ...TYPES, ...customTypes(defs) } : TYPES;
  };

  /* ---- credentials ---- */
  if (!secret && !m.flowKey) { m.flowKey = randomBytes(32).toString('base64url'); store.touch(); }
  const key = createHash('sha256').update(secret || m.flowKey).digest();
  const seal = obj => {
    const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), enc].map(b => b.toString('base64url')).join('.');
  };
  const unseal = text => {
    const [iv, tag, enc] = String(text).split('.').map(x => Buffer.from(x, 'base64url'));
    const d = createDecipheriv('aes-256-gcm', key, iv);
    d.setAuthTag(tag);
    return JSON.parse(Buffer.concat([d.update(enc), d.final()]).toString('utf8'));
  };
  const credsOf = uid => (m.creds[uid] ||= {});
  const pick = (type, data) => Object.fromEntries(CRED_FIELDS[type].filter(f => data && data[f] !== undefined && data[f] !== '').map(f => [f, typeof data[f] === 'boolean' ? data[f] : String(data[f]).slice(0, 4000)]));
  const publicCred = ({ id, type, name, created, updated }) => ({ id, type, name, created, updated });

  /* ---- AI agents the user makes (see agent.js): a name, instructions, what to know, what it may use ---- */
  const AGENT_TOOLS = ['workflows', 'nodes', 'files', 'docs', 'memory', 'team', 'build'];
  const agentsOf = uid => ((m.agents ||= {})[uid] ||= {});
  const str = (v, n) => String(v ?? '').slice(0, n).trim();
  const saveAgent = (uid, data, id) => {
    const mine = agentsOf(uid), old = id ? mine[id] : null;
    if (id && !old) throw new FlowError('That agent was deleted.', 'not_found');
    if (!old && Object.keys(mine).length >= 50) throw new FlowError('That’s 50 agents already.', 'too_many');
    const d = data || {}, now = Date.now();
    const a = {
      id: old ? old.id : newToken().slice(0, 12), created: old ? old.created : now, updated: now,
      name: str(d.name ?? old?.name, 60) || 'Untitled agent', icon: str(d.icon ?? old?.icon, 8) || '🤖',
      description: str(d.description ?? old?.description, 200), instructions: str(d.instructions ?? old?.instructions, 8000),
      knowledge: str(d.knowledge ?? old?.knowledge, 60000),
      tools: (Array.isArray(d.tools) ? d.tools : old?.tools || []).filter(t => AGENT_TOOLS.includes(t)),
      workflows: (Array.isArray(d.workflows) ? d.workflows : old?.workflows || []).map(String).filter(x => ID.test(x)).slice(0, 50),
      starters: (Array.isArray(d.starters) ? d.starters : old?.starters || []).map(x => str(x, 120)).filter(Boolean).slice(0, 4),
    };
    mine[a.id] = a;
    store.touch();
    return a;
  };
  let agentRunner = null;

  const ctxFor = (uid, depth = 0) => ({
    uid, allowPrivate, mailer, brevo,
    // The account's own files, for the Workline nodes. A save is like the app's: versions, storage, triggers.
    files: {
      async read(id) { const t = await store.readFile(uid, String(id)); return t ? JSON.parse(t) : null; },
      // Every file's id and when it last changed (without reading them), newest first.
      index: async () => Object.entries(m.files?.[uid] || {}).map(([id, f]) => ({ id, updated: f.updated, size: f.size })).sort((a, b) => b.updated - a.updated),
      async save(file) {
        file.updated = Date.now();
        const text = JSON.stringify(file);
        if (text.length > 4_000_000) throw new FlowError(`“${file.title}” would be over 4 MB.`, 'too_large');
        try { await store.saveFile(uid, file.id, text, file.updated); } catch (e) { throw new FlowError(e.code === 'storage_full' ? 'Your storage is full.' : e.message, e.code || 'save'); }
        reindex(uid, file.id, file);
      },
    },
    // A connection saved in the Database view (by id or name), with its password if it was remembered.
    dbConnection(id) { const list = m.userdata[uid]?.['db-connections']; return Array.isArray(list) ? list.find(c => c.id === id || c.name === id) || null : null; },
    // Another workflow file of this account, run on these items: what its last steps produce.
    async runFile(fileId, input) {
      if (depth >= 3) throw new FlowError('Workflows can call each other only 3 deep.', 'too_deep');
      const flow = await savedFlow(uid, String(fileId));
      if (!flow) throw new FlowError('That workflow file wasn’t found (save it first).', 'not_found');
      const start = flow.nodes.find(n => n.type === 'trigger.workflow') || flow.nodes.find(n => n.type === 'trigger.manual') || flow.nodes.find(n => String(n.type).startsWith('trigger.'));
      if (!start) throw new FlowError('That workflow has no trigger to start from.', 'no_start');
      const r = await runFlow(flow, { startId: start.id, input, types: typesFor(uid, flow), ctx: ctxFor(uid, depth + 1) });
      if (r.status !== 'success') throw new FlowError(`The other workflow failed: ${r.error}`, 'subflow');
      const ends = flow.nodes.filter(n => r.nodes[n.id]?.status === 'success' && !flow.edges.some(e => e.from === n.id));
      return ends.flatMap(n => (r.nodes[n.id].output?.main || []).map(json => ({ json })));
    },
    async cred(id) {
      const c = credsOf(uid)[id];
      if (!c) throw new FlowError('That credential was deleted. Pick another.', 'no_credential');
      try { return unseal(c.data); } catch (e) { throw new FlowError(`The credential “${c.name}” can't be read (did FLOW_SECRET change?). Enter it again.`, 'credential'); }
    },
    ai: { key: ai.key, base: ai.base, model: ai.model, nvidiaKey: ai.nvidiaKey, nvidiaBase: ai.nvidiaBase, nvidiaModels: ai.nvidiaModels || [], chatModel: () => m.userdata[uid]?.chatModel || '', allow: () => store.useAi(uid, ai.dailyLimit ?? 50) },
    // One of the account's agents (or one described in the node) doing a task: { text, steps, agent }.
    runAgent(opts) {
      if (!agentRunner) throw new FlowError('Agents aren’t available on this server.', 'no_agents');
      return agentRunner({ uid, ...opts }).catch(e => { throw e instanceof FlowError ? e : new FlowError(e.message || 'The agent failed.', e.code || 'agent'); });
    },
    // The Key-value store node's values: per account, kept between runs (at most 1,000 keys of 100 KB).
    kv: {
      get: k => (m.userdata[uid]?.kv || {})[k],
      set(k, v) {
        const kv = ((m.userdata[uid] ||= {}).kv ||= {});
        if (JSON.stringify(v ?? null).length > 100_000) throw new FlowError('That value is over 100 KB.', 'too_large');
        if (!(k in kv) && Object.keys(kv).length >= 1000) throw new FlowError('The key-value store is full (1,000 keys). Delete some first.', 'too_many');
        kv[k] = v ?? null; store.touch();
      },
      del(k) { const kv = m.userdata[uid]?.kv; if (kv && k in kv) { delete kv[k]; store.touch(); } },
      list: prefix => Object.fromEntries(Object.entries(m.userdata[uid]?.kv || {}).filter(([k]) => k.startsWith(prefix))),
    },
  });

  /* ---- runs ---- */
  const live = new Map(); // run id → {uid, run}, while it runs and for a while after
  // A file in an item (a form's (file) field: {name, size, data}) is kept in the run's record by its name and
  // size only: its contents would fill the history. The run itself had the whole file.
  const lean = (v, depth = 0) => {
    if (!v || typeof v !== 'object' || depth > 4) return v;
    if (Array.isArray(v)) return v.map(x => lean(x, depth + 1));
    // Files up to ~450 KB stay in the record (the Result panel offers them as a download); bigger ones don't.
    if (typeof v.data === 'string' && v.data.length > 600_000 && ('name' in v || 'size' in v)) return { ...v, data: `(file contents, ${Math.round(v.data.length * 3 / 4 / 1024)} KB, not kept in the run's record)` };
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, lean(x, depth + 1)]));
  };
  const trim = r => {
    const out = r.output && Object.fromEntries(Object.entries(r.output).map(([p, list]) => [p, list.slice(0, SAMPLE).map(x => lean(x))]));
    return { ...r, ...(out ? { output: out, more: Object.values(r.output).some(l => l.length > SAMPLE) } : {}) };
  };
  const save = async (uid, run) => {
    let text = JSON.stringify(run);
    if (text.length > MAX_DETAIL) text = JSON.stringify({ ...run, nodes: Object.fromEntries(Object.entries(run.nodes).map(([k, v]) => [k, { ...v, output: undefined, cut: true }])) });
    let size = text.length;
    try { store.room(uid, size); } catch (e) { size = 0; } // storage full: keep the summary only
    const list = ((m.runs[uid] ||= {})[run.fileId] ||= []);
    list.unshift({ id: run.id, started: run.started, finished: run.finished, status: run.status, trigger: run.trigger, error: run.error, size });
    for (const old of list.splice(KEEP_RUNS)) if (old.size) store.blob.remove(uid, `run.${old.id}.json`);
    store.touch();
    if (size) await store.blob.write(uid, `run.${run.id}.json`, text);
  };
  const running = uid => [...live.values()].filter(x => x.uid === uid && x.run.status === 'running').length;
  // Start a run in the background. `run.done` (not saved) settles when it ends; `run.reply` when a Respond
  // node answers (or the run ends without one).
  // page: for a run that draws a page (the Page trigger), {form} with what was sent; UI nodes add its blocks.
  const start = (uid, fileId, flow, startId, input, trigger, page = null) => {
    if (running(uid) >= RUNNING_PER_USER) throw new FlowError(`${RUNNING_PER_USER} workflows are already running. Wait for one to finish.`, 'busy');
    const run = { id: newToken().slice(0, 16), fileId, trigger, startId, status: 'running', started: Date.now(), nodes: {} };
    let answered, answer = null;
    Object.defineProperty(run, 'reply', { value: new Promise(r => { answered = r; }) });
    live.set(run.id, { uid, run });
    const ctx = ctxFor(uid);
    ctx.respond = r => { if (!answer) { answer = r; answered(r); } };
    ctx.page = { blocks: [], form: (page && page.form) || {}, action: (page && page.action) || null, query: (page && page.query) || {}, files: (page && page.files) || {} };
    Object.defineProperty(run, 'page', { value: ctx.page });
    Object.defineProperty(run, 'done', { value: (async () => {
      let r = null;
      try {
        r = await runFlow(flow, { startId, input, types: typesFor(uid, flow), ctx, onStep: (id, res) => { run.nodes[id] = trim(res); } });
        Object.assign(run, { status: r.status, error: r.error, failed: r.failed });
      } catch (e) { Object.assign(run, { status: 'error', error: e.message }); }
      run.finished = Date.now();
      if (!answer) answered(null);
      await save(uid, run).catch(e => console.error('Saving a workflow run failed:', e.message));
      setTimeout(() => live.delete(run.id), 10 * 60_000).unref?.();
      if (run.status === 'error' && trigger !== 'error') onFailure(uid, fileId, flow, run).catch(e => console.error('An On error workflow could not start:', e.message));
      return { run, result: r };
    })() });
    return run;
  };
  // Run a saved or given flow from its Run by hand trigger (else its first trigger) and wait up to a minute
  // for what its last steps output, in full: {items} or {pending, runId}. Throws FlowError.
  const runForItems = async (uid, fileId, flow, input, trigger) => {
    const first = flow.nodes.find(n => n.type === 'trigger.manual')?.id || flow.nodes.find(n => String(n.type).startsWith('trigger.'))?.id;
    if (!first) throw new FlowError('The workflow needs a trigger: add Run by hand.', 'no_start');
    const run = start(uid, fileId, flow, first, input, trigger);
    const got = await Promise.race([run.done, new Promise(r => setTimeout(() => r(null), 60_000))]);
    if (!got) return { pending: true, runId: run.id };
    const r = got.result;
    if (!r || run.status !== 'success') throw Object.assign(new FlowError(run.error || 'The workflow failed.', 'flow_error'), { runId: run.id });
    const ok = id => r.nodes[id]?.status === 'success';
    const ends = flow.nodes.filter(n => ok(n.id) && !flow.edges.some(e => e.from === n.id && ok(e.to)));
    let items = ends.flatMap(n => r.nodes[n.id].output?.main || []).slice(0, 5000);
    while (items.length > 1 && JSON.stringify(items).length > 2_000_000) items = items.slice(0, Math.floor(items.length / 2));
    return { runId: run.id, items };
  };
  const sendItems = async (res, work) => {
    try { const got = await work(); res.status(got.pending ? 202 : 200).json(got); }
    catch (e) { res.status(e.code === 'busy' ? 429 : e.code === 'no_start' ? 400 : 422).json({ error: e.code || 'flow_error', message: e.message, runId: e.runId }); }
  };

  // A run failed: start the account's active workflows that begin with “On error” (for this one, or any).
  const onFailure = async (uid, fileId, flow, run) => {
    for (const t of Object.values(m.errorTriggers || {})) {
      if (t.uid !== uid || t.fileId === fileId || (t.only && t.only !== fileId)) continue;
      const other = await savedFlow(uid, t.fileId).catch(() => null);
      if (!other || !other.active) continue;
      const file = await store.readFile(uid, fileId).then(x => (x ? JSON.parse(x) : null)).catch(() => null);
      const failed = flow.nodes.find(n => n.id === run.failed);
      try {
        start(uid, t.fileId, other, t.nodeId, [{ json: { workflowId: fileId, workflow: file?.title || null, runId: run.id, trigger: run.trigger, error: run.error, failedNode: failed?.name || null, failedAt: new Date(run.finished).toISOString() } }], 'error');
      } catch (e) { console.error('An On error workflow could not start:', e.message); }
    }
  };
  // An app's questions; one whose Run by hand field is a (file) is a file question, even if it was
  // published before apps could ask for files.
  const appInputs = flow => {
    const a = flow.app || {}, list = Array.isArray(a.inputs) ? a.inputs : [];
    const start = flow.nodes.find(n => n.id === a.startId) || flow.nodes.find(n => n.type === 'trigger.manual');
    const files = new Set(start && start.type === 'trigger.manual' ? formFields(start.params?.fields).filter(f => f.kind === 'file').map(f => f.key) : []);
    return list.map(f => (files.has(f.key) ? { ...f, kind: 'file' } : f));
  };
  // A published app's start: its trigger, and the form's answers (only the inputs the app declares).
  const appStart = (flow, body) => {
    const app = flow && flow.app;
    if (!app || !app.published) return { status: 404, error: { error: 'not_found', message: 'That app isn’t published.' } };
    const from = flow.nodes.find(n => n.id === app.startId) || flow.nodes.find(n => n.type === 'trigger.manual') || flow.nodes.find(n => String(n.type).startsWith('trigger.'));
    if (!from) return { status: 400, error: { error: 'no_start', message: 'The app’s workflow has no trigger to start from.' } };
    const given = body && typeof body.input === 'object' && body.input ? body.input : {};
    const input = {};
    for (const f of appInputs(flow)) {
      const key = String(f.key || ''), v = given[key];
      if (!key) continue;
      if (f.kind === 'file') {
        // A file: {name, type, size, data} with data in base64 (at most about 4 MB).
        const ok = v && typeof v === 'object' && typeof v.data === 'string' && v.data.length > 0;
        if (!ok) { if (f.required) return { status: 400, error: { error: 'missing', message: `Choose a file for ${f.label || key}.` } }; input[key] = null; continue; }
        if (v.data.length > 5_600_000) return { status: 413, error: { error: 'too_large', message: `The file for ${f.label || key} is too big: at most 4 MB.` } };
        input[key] = { name: String(v.name || 'file').slice(0, 200), type: String(v.type || 'application/octet-stream').slice(0, 120), size: Number(v.size) || Math.round(v.data.length * 3 / 4), data: v.data };
        continue;
      }
      if (f.required && (v === undefined || v === null || String(v).trim() === '')) return { status: 400, error: { error: 'missing', message: `Fill in ${f.label || key}.` } };
      input[key] = f.kind === 'number' ? (v === '' || v == null ? null : Number(v)) : f.kind === 'yesno' ? v === true || v === 'true' : String(v ?? '').slice(0, 20_000);
    }
    return { from, input: matchNames(flow, from, input) };
  };
  // The app's questions and the names its workflow reads can differ ("Js code" → jsCode, but the
  // workflow reads {{ $json.code }}): each name read that no answer has gets the answer whose key
  // contains it (or the other way round), else the one answer left over. The answers stay as they are too.
  const matchNames = (flow, from, input) => {
    const want = new Set(), next = new Set(flow.edges.filter(e => e.from === from.id).map(e => e.to));
    const esc = String(from.name || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const byNode = new RegExp(`\\$node\\[\\\\?["']${esc}\\\\?["']\\]\\.json\\.([A-Za-z_]\\w*)`, 'g');
    for (const n of flow.nodes) {
      const text = JSON.stringify(n.params || {});
      if (next.has(n.id)) for (const m of text.matchAll(/\$json\.([A-Za-z_]\w*)/g)) want.add(m[1]);
      for (const m of text.matchAll(byNode)) want.add(m[1]);
    }
    if (from.type === 'trigger.manual') for (const line of String(from.params?.fields || '').split('\n')) {
      const name = line.replace(/\(.*?\)|\*/g, '').trim();
      if (name) want.add(name.replace(/[^\w ]+/g, '').trim().split(/\s+/).map((w, i) => (i ? w[0].toUpperCase() + w.slice(1).toLowerCase() : w.toLowerCase())).join(''));
    }
    const out = { ...input }, used = new Set(Object.keys(input).filter(k => want.has(k)));
    const missing = [...want].filter(k => !(k in input));
    for (const k of missing) {
      const lk = k.toLowerCase();
      const hit = Object.keys(input).find(a => !used.has(a) && (a.toLowerCase().includes(lk) || lk.includes(a.toLowerCase())));
      if (hit) { out[k] = input[hit]; used.add(hit); }
    }
    const left = Object.keys(input).filter(a => !used.has(a)), still = missing.filter(k => !(k in out));
    if (left.length === 1 && still.length === 1) out[still[0]] = input[left[0]];
    return out;
  };
  const savedFlow = async (uid, fileId) => {
    const text = await store.readFile(uid, fileId);
    try { return text ? JSON.parse(text).flow || null : null; } catch (e) { return null; }
  };
  const asItems = v => (v === undefined || v === null ? [{ json: {} }] : (Array.isArray(v) ? v : [v]).map(j => ({ json: j && typeof j === 'object' ? j : { value: j } })));

  /* ---- triggers: listed when an active flow is saved ---- */
  const reindex = (uid, fileId, file) => {
    const before = {};
    m.polls ||= {};
    m.errorTriggers ||= {};
    m.uiApps ||= {};
    m.pageLinks ||= {};
    for (const table of ['hooks', 'schedules', 'polls', 'errorTriggers', 'uiApps', 'pageLinks']) for (const [k, v] of Object.entries(m[table])) if (v.uid === uid && v.fileId === fileId) { before[k] = v; delete m[table][k]; }
    // A published custom app (the App view): its link's token.
    const ui = file && file.ui;
    if (ui && ui.published && /^[a-z0-9]{20,80}$/.test(String(ui.token || '')) && !m.uiApps[ui.token]) m.uiApps[ui.token] = { uid, fileId };
    const flow = file && file.flow;
    if (flow && flow.active) for (const n of Array.isArray(flow.nodes) ? flow.nodes : []) {
      const p = n.params || {};
      if ((n.type === 'trigger.webhook' || TYPES[n.type]?.hook) && /^[\w-]{12,80}$/.test(String(p.path || '')) && !m.hooks[p.path]) {
        m.hooks[p.path] = { uid, fileId, nodeId: n.id, type: n.type, method: n.type !== 'trigger.webhook' ? 'ANY' : ['GET', 'POST', 'PUT', 'DELETE'].includes(p.method) ? p.method : 'ANY' };
      }
      // A published page's own name: /p/<name>. First come, first served; it stays while the page is live.
      const link = String(p.link || '').toLowerCase();
      if (n.type === 'trigger.page' && PAGE_LINK.test(link) && m.hooks[p.path]?.fileId === fileId && !m.pageLinks[link]) m.pageLinks[link] = { uid, fileId, token: p.path };
      if (TYPES[n.type]?.poll) {
        const k = `${uid}:${fileId}:${n.id}`, was = before[k];
        // The same thing watched keeps what was seen; something else starts afresh.
        const what = JSON.stringify([n.type, p.url, p.fileId, p.sheet, p.table, p.column, p.mailbox, p.calendarId, p.folderId, p.channel, p.subreddit, p.repo, p.channelId, p.topic, n.credential]);
        m.polls[k] = { uid, fileId, nodeId: n.id, type: n.type, every: POLL_EVERY(p), last: was?.what === what ? was.last : 0, what, state: was?.what === what ? was.state : {}, error: null };
      }
      if (n.type === 'trigger.error') m.errorTriggers[`${uid}:${fileId}:${n.id}`] = { uid, fileId, nodeId: n.id, only: p.fileId ? String(p.fileId) : '' };
      if (n.type === 'trigger.schedule') {
        const k = `${uid}:${fileId}:${n.id}`;
        m.schedules[k] = { uid, fileId, nodeId: n.id, mode: p.mode === 'daily' ? 'daily' : p.mode === 'cron' && parseCron(p.cron) ? 'cron' : 'interval', cron: String(p.cron || ''), every: Math.max(1, Number(p.every) || 15), unit: UNIT[p.unit] ? p.unit : 'minutes', at: /^\d\d:\d\d$/.test(p.at || '') ? p.at : '09:00', last: before[k]?.last || Date.now() };
      }
    }
    store.touch();
  };
  const due = (s, now) => {
    if (s.mode === 'interval') return now - s.last >= s.every * UNIT[s.unit];
    if (s.mode === 'cron') return cronDue(s.cron, s.last, now);
    const d = new Date(now), [h, mi] = s.at.split(':').map(Number);
    const at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, mi);
    return now >= at && s.last < at;
  };
  const tick = async (now = Date.now()) => {
    for (const s of Object.values(m.schedules)) {
      if (!due(s, now)) continue;
      s.last = now; store.touch();
      const flow = await savedFlow(s.uid, s.fileId).catch(() => null);
      if (!flow || !flow.active) continue;
      try { start(s.uid, s.fileId, flow, s.nodeId, [{ json: { firedAt: new Date(now).toISOString() } }], 'schedule'); }
      catch (e) { console.error('A scheduled workflow could not start:', e.message); }
    }
  };
  // Polling triggers: look for something new; start the flow with it.
  const polling = new Set();
  const poll = async (now = Date.now()) => {
    for (const [k, s] of Object.entries(m.polls || {})) {
      if (polling.has(k) || now - s.last < s.every) continue;
      polling.add(k);
      s.last = now;
      try {
        const flow = await savedFlow(s.uid, s.fileId).catch(() => null);
        const node = flow?.active && flow.nodes.find(n => n.id === s.nodeId);
        if (!node) continue;
        const r = await TYPES[node.type].poll({ params: node.params || {}, node, state: s.state || {}, ctx: ctxFor(s.uid) });
        s.state = r.state || {}; s.error = null;
        if (r.items.length) start(s.uid, s.fileId, flow, s.nodeId, r.items.slice(0, 100).map(json => ({ json })), 'poll');
      } catch (e) { s.error = e.message; console.error('A polling trigger failed:', e.message); }
      finally { polling.delete(k); store.touch(); }
    }
  };
  const timer = setInterval(() => {
    tick().catch(e => console.error('Workflow schedule failed:', e.message));
    poll().catch(e => console.error('Workflow polling failed:', e.message));
  }, 30_000);
  timer.unref?.();

  /* ---- custom apps (the App view), published: anyone with the link ----
     The page is the app's own HTML, so it's served as a sandbox (an origin of its own, with no access to
     this site's cookies or storage), and its script calls back here, cross-origin, to run the workflows
     the app was given, with the owner's credentials (like a webhook). */
  const ui = express.Router();
  const uiHits = limiter({ max: 60, windowMs: 60_000 });
  const uiOf = async token => {
    const a = (m.uiApps || {})[token];
    if (!a) return null;
    const text = await store.readFile(a.uid, a.fileId).catch(() => null), file = text ? JSON.parse(text) : null;
    return file && file.ui && file.ui.published && file.ui.token === token ? { ...a, file } : null;
  };
  ui.use((req, res, next) => {
    res.set({ 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type', 'cache-control': 'no-store' });
    if (req.method === 'OPTIONS') return res.status(204).end();
    next();
  });
  ui.get('/:token', async (req, res) => {
    const a = await uiOf(req.params.token);
    if (!a) return res.status(404).type('text').send('This app isn’t published (or the link is wrong).');
    res.set({ 'content-security-policy': 'sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
    res.type('html').send(String(a.file.ui.doc || a.file.ui.html || ''));
  });
  // The app as an installable app (a PWA): /api/ui/<token>/app, with its manifest, icons and service worker.
  installRoutes(ui, uiOf);
  // The page sends its JSON as text/plain, a request browsers make without asking first (no preflight).
  ui.post('/:token/run', express.text({ type: () => true, limit: '1mb' }), async (req, res) => {
    try { req.body = typeof req.body === 'string' && req.body ? JSON.parse(req.body) : {}; } catch (e) { return res.status(400).json({ error: 'bad_json', message: 'Send JSON: {workflow, input}.' }); }
    if (uiHits.blocked(req.params.token)) return res.status(429).json({ error: 'too_many', message: 'Too many runs. Wait a minute.' });
    uiHits.fail(req.params.token);
    const a = await uiOf(req.params.token);
    if (!a) return res.status(404).json({ error: 'not_found', message: 'This app isn’t published.' });
    // Only the workflows the app was given, by id or by name.
    const want = String((req.body || {}).workflow || ''), allowed = (Array.isArray(a.file.ui.flows) ? a.file.ui.flows : []).filter(id => ID.test(String(id)));
    let fileId = allowed.includes(want) ? want : null;
    if (!fileId) for (const id of allowed) {
      const t = await store.readFile(a.uid, id).catch(() => null), f = t ? JSON.parse(t) : null;
      if (f && (!want || f.title === want)) { fileId = id; break; }
    }
    if (!fileId) return res.status(403).json({ error: 'not_allowed', message: want ? `This app can’t run “${want}”.` : 'This app has no workflows.' });
    // An app behind sign-in runs only for its signed-in users, and each item says who: {{ $json.user.email }}.
    let user = null;
    if (accessOf(a.file) !== 'public') {
      user = endUser(a, req.body.session);
      if (!user) return res.status(401).json({ error: 'signed_out', message: 'Sign in to use this app.' });
    }
    const flow = await savedFlow(a.uid, fileId).catch(() => null);
    if (!flow || !Array.isArray(flow.nodes) || !flow.nodes.length) return res.status(404).json({ error: 'not_found', message: 'That workflow is empty.' });
    const items = asItems((req.body || {}).input);
    if (user) for (const it of items) it.json.user = user;
    await sendItems(res, () => runForItems(a.uid, fileId, flow, items, 'app'));
  });

  /* ---- the people who use a published app behind sign-in ----
     file.ui.access: 'public' (anyone with the link), 'signin' (anyone may make an account) or 'invite'
     (only the emails in file.ui.allow). Their accounts belong to the app, apart from Workline's:
     m.appUsers['<uid>:<fileId>'][email] = {hash, name, created}; sessions are m.appSessions[hash] =
     {uid, fileId, email, exp}. The page keeps its session in window.name (it has no storage of its own). */
  // A session lasts a year from when it was last used: people who use an app stay signed in.
  const APP_SESSION_DAYS = 365;
  const accessOf = file => (['signin', 'invite'].includes(file?.ui?.access) ? file.ui.access : 'public');
  const allowedEmail = (file, email) => accessOf(file) !== 'invite' || (Array.isArray(file.ui.allow) ? file.ui.allow : []).map(e => String(e).trim().toLowerCase()).includes(email);
  const usersOf = (uid, fileId) => ((m.appUsers ||= {})[`${uid}:${fileId}`] ||= {});
  const endUser = (a, session) => {
    const s = session && (m.appSessions || {})[tokenHash(session)];
    if (!s || s.uid !== a.uid || s.fileId !== a.fileId || s.exp < Date.now()) return null;
    // Used: push its end back (saved at most once a day per session).
    const exp = Date.now() + APP_SESSION_DAYS * 86_400_000;
    if (exp - s.exp > 86_400_000) { s.exp = exp; store.touch(); }
    const u = usersOf(a.uid, a.fileId)[s.email];
    return u && allowedEmail(a.file, s.email) ? { email: s.email, name: u.name || s.email.split('@')[0] } : null;
  };
  const startSession = (a, email) => {
    const session = newToken();
    m.appSessions ||= {};
    const now = Date.now();
    for (const [k, v] of Object.entries(m.appSessions)) if (v.exp < now) delete m.appSessions[k];
    m.appSessions[tokenHash(session)] = { uid: a.uid, fileId: a.fileId, email, exp: now + APP_SESSION_DAYS * 86_400_000 };
    store.touch();
    return session;
  };
  const appAuthHits = limiter({ max: 10, windowMs: 15 * 60_000 });
  const authBody = async (req, res) => {
    let b = {};
    try { b = typeof req.body === 'string' && req.body ? JSON.parse(req.body) : {}; } catch (e) { res.status(400).json({ error: 'bad_json' }); return null; }
    const a = await uiOf(req.params.token);
    if (!a) { res.status(404).json({ error: 'not_found', message: 'This app isn’t published.' }); return null; }
    return { a, b, email: String(b.email || '').trim().toLowerCase().slice(0, 200), password: String(b.password || '') };
  };
  const text = express.text({ type: () => true, limit: '20kb' });
  ui.post('/:token/signup', text, async (req, res) => {
    const got = await authBody(req, res); if (!got) return;
    const { a, b, email, password } = got;
    if (accessOf(a.file) === 'public') return res.status(400).json({ error: 'public', message: 'This app doesn’t use sign-in.' });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'bad_email', message: 'Enter a valid email.' });
    if (password.length < 8) return res.status(400).json({ error: 'weak_password', message: 'Use at least 8 characters for the password.' });
    if (!allowedEmail(a.file, email)) return res.status(403).json({ error: 'not_invited', message: 'This app is invite-only, and this email isn’t on its list.' });
    if (appAuthHits.blocked(`${req.params.token}:${req.ip}`)) return res.status(429).json({ error: 'too_many', message: 'Too many tries. Wait a few minutes.' });
    appAuthHits.fail(`${req.params.token}:${req.ip}`);
    const users = usersOf(a.uid, a.fileId);
    if (users[email]) return res.status(409).json({ error: 'exists', message: 'There’s already an account with this email. Sign in instead.' });
    if (Object.keys(users).length >= 10_000) return res.status(403).json({ error: 'full', message: 'This app can’t take more accounts.' });
    users[email] = { hash: await hashPassword(password), name: String(b.name || '').trim().slice(0, 80), created: Date.now() };
    res.json({ session: startSession(a, email), user: { email, name: users[email].name || email.split('@')[0] } });
  });
  ui.post('/:token/login', text, async (req, res) => {
    const got = await authBody(req, res); if (!got) return;
    const { a, email, password } = got, k = `${req.params.token}:${email}`;
    if (appAuthHits.blocked(k)) return res.status(429).json({ error: 'too_many', message: 'Too many tries. Wait a few minutes.' });
    const u = usersOf(a.uid, a.fileId)[email];
    const ok = await checkPassword(password, u ? u.hash : DUMMY) && !!u;
    if (!ok || !allowedEmail(a.file, email)) { appAuthHits.fail(k); return res.status(401).json({ error: 'bad_login', message: 'That email and password don’t match.' }); }
    appAuthHits.clear(k);
    res.json({ session: startSession(a, email), user: { email, name: u.name || email.split('@')[0] } });
  });
  ui.post('/:token/me', text, async (req, res) => {
    const got = await authBody(req, res); if (!got) return;
    const user = endUser(got.a, got.b.session);
    res.status(user ? 200 : 401).json(user ? { user, access: accessOf(got.a.file) } : { error: 'signed_out', access: accessOf(got.a.file) });
  });
  ui.post('/:token/logout', text, async (req, res) => {
    let b = {}; try { b = JSON.parse(req.body || '{}'); } catch (e) { /* nothing to drop */ }
    if (b.session && m.appSessions) { delete m.appSessions[tokenHash(b.session)]; store.touch(); }
    res.json({ ok: true });
  });

  /* ---- pages made of UI nodes (flow-ui.js): the Page trigger's link ----
     Opening it runs the workflow ({action: 'open'}); a form on it runs it again with the answers. The page
     is the UI nodes' blocks, drawn as HTML with no scripts and served as a sandbox. */
  // allow-scripts is only for the browser's own video controls (Safari's are scripts, and a sandbox without
  // it leaves a video that won't play); script-src 'none' still keeps every script on the page from running.
  const PAGE_HEADERS = { 'content-security-policy': "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads; default-src 'none'; script-src 'none'; frame-src 'self' https: http:; img-src https: http: data:; media-src https: http:; style-src 'unsafe-inline'; form-action 'self'", 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'no-store',
    // The app itself is cross-origin isolated (COEP, for running code in the browser): a page opts in too, so
    // it can be shown inside the app (WorkLine Apps on a phone, the Run section) and not just on its own.
    'cross-origin-embedder-policy': 'credentialless', 'cross-origin-resource-policy': 'same-origin' };
  // A page form with a file (the Editor's upload box) comes as multipart/form-data: its fields and files.
  const multipart = (buf, type) => {
    const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(type || ''), fields = {}, files = {};
    if (!m) return { fields, files };
    const b = Buffer.from(`--${m[1] || m[2]}`);
    for (let i = buf.indexOf(b); i !== -1;) {
      const start = i + b.length;
      if (buf.subarray(start, start + 2).toString() === '--') break;
      const next = buf.indexOf(b, start);
      if (next === -1) break;
      const part = buf.subarray(start + 2, next - 2), he = part.indexOf('\r\n\r\n');
      if (he !== -1) {
        const head = part.subarray(0, he).toString('utf8'), body = part.subarray(he + 4);
        const name = /name="([^"]*)"/i.exec(head)?.[1], filename = /filename="([^"]*)"/i.exec(head)?.[1];
        if (name && filename !== undefined) { if (filename && body.length) files[name] = { name: filename, type: /content-type:\s*([^\r\n]+)/i.exec(head)?.[1] || 'application/octet-stream', size: body.length, data: body.toString('base64') }; }
        else if (name) fields[name] = body.toString('utf8');
      }
      i = next;
    }
    return { fields, files };
  };
  const pageInput = req => {
    let files = {}, body = req.method === 'POST' && req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : {};
    if (req.method === 'POST' && Buffer.isBuffer(req.body) && /multipart\/form-data/i.test(req.headers['content-type'] || '')) ({ fields: body, files } = multipart(req.body, req.headers['content-type']));
    // An Editor node sends a whole doc (up to 500,000 characters) or a sheet's grid (a field a cell).
    const form = Object.fromEntries(Object.entries(body).filter(([k]) => k !== '_action').map(([k, v]) => [k, String(v ?? '').slice(0, k === 'content' ? 500_000 : 10_000)]).slice(0, 6000));
    const query = Object.fromEntries(Object.entries(req.query || {}).map(([k, v]) => [k, String(v).slice(0, 2000)]).slice(0, 30));
    return { action: req.method === 'POST' ? String(body._action || 'submit').slice(0, 60) : 'open', query, form, files };
  };
  // Run a flow from its Page trigger and draw what its UI nodes made. Waits up to 25 s.
  const drawPage = async (uid, fileId, flow, node, input, trigger) => {
    const run = start(uid, fileId, flow, node.id, [{ json: input }], trigger, { form: input.form, action: input.action, query: input.query, files: input.files || {} });
    const got = await Promise.race([run.done, new Promise(r => setTimeout(() => r(null), 25_000))]);
    const p = node.params || {};
    if (!got) return renderPage(p, run.page.blocks, { query: input.query, error: 'This page is taking too long. Try again in a moment.' });
    return renderPage(p, run.page.blocks, { query: input.query, error: run.status === 'error' ? `Something went wrong: ${run.error}` : '' });
  };
  async function servePage(req, res, h, flow, node) {
    if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'method' });
    try { res.set(PAGE_HEADERS).type('html').send(await drawPage(h.uid, h.fileId, flow, node, pageInput(req), 'page')); }
    catch (e) { res.status(e.code === 'busy' ? 429 : 500).set(PAGE_HEADERS).type('html').send(renderPage(node.params || {}, [], { error: e.code === 'busy' ? 'Busy right now. Try again in a moment.' : 'This page couldn’t be made.' })); }
  }

  /* ---- webhooks: anyone with the URL, so they're mounted before the API's same-site checks ---- */
  const hooks = express.Router();
  const hits = limiter({ max: 120, windowMs: 60_000 });
  // The body as sent is kept too: app triggers check its signature.
  const keep = (req, res, buf) => { req.raw = buf; };
  hooks.use(express.json({ limit: '5mb', verify: keep }), express.urlencoded({ extended: true, limit: '5mb', parameterLimit: 6000, verify: keep }), express.text({ type: 'text/*', limit: '5mb', verify: keep }), express.raw({ type: 'multipart/form-data', limit: '6mb' }));
  // A link nobody answers: a browser gets a page saying so (a published web app that's been turned off,
  // or never published); other callers get JSON.
  const notLive = (req, res) => (req.method === 'GET' && req.accepts(['json', 'html']) === 'html'
    ? res.status(404).set(PAGE_HEADERS).type('html').send(renderPage({ title: 'This app isn’t live', theme: 'light' }, [], { error: 'Nobody has published this link, or it was unpublished. If it’s yours: open the workflow in Workline and press Publish web app.' }))
    : res.status(404).json({ error: 'not_found', message: 'No active workflow listens here.' }));
  // A Code block's own document (flow-ui.js): scripts run here, in a sandbox with no origin of its own, so
  // it can't reach the page, the API or anyone's sign-in; React and Vue come from unpkg or jsDelivr.
  hooks.get('/code/:id', (req, res) => {
    const html = codeBlock(req.params.id);
    if (!html) return res.status(404).type('text').send('This block has expired: reload the page.');
    res.set({ 'content-security-policy': "sandbox allow-scripts allow-popups allow-forms allow-modals; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https://unpkg.com https://cdn.jsdelivr.net; style-src 'unsafe-inline' https:; img-src https: http: data: blob:; media-src https: http: blob:; font-src https: data:; connect-src https:", 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cache-control': 'private, max-age=3600' }).type('html').send(html);
  });
  const handleHook = async (req, res, token) => {
    const h = m.hooks[token];
    if (!h) return notLive(req, res);
    if (h.method !== 'ANY' && h.method !== req.method) return res.status(405).json({ error: 'method', message: `This webhook takes ${h.method} requests.` });
    if (hits.blocked(token)) return res.status(429).json({ error: 'too_many' });
    hits.fail(token);
    const flow = await savedFlow(h.uid, h.fileId);
    if (!flow || !flow.active) return notLive(req, res);
    const node = flow.nodes.find(n => n.id === h.nodeId), type = node && TYPES[node.type];
    if (type?.page) return servePage(req, res, h, flow, node);
    const reply = r => (['html', 'text', 'xml'].includes(r.type) ? res.status(r.status).type(r.type).send(String(r.body)) : res.status(r.status).json(r.body));
    try {
      if (type?.hook) {
        const got = type.hook(req, node.params || {});
        if (got.error) return res.status(got.status).json({ error: got.error, message: got.message });
        const run = got.items ? start(h.uid, h.fileId, flow, h.nodeId, got.items, node.type.replace('trigger.', '')) : null;
        // A chat waits for the workflow's answer: a Respond node's, or its last step's text.
        if (got.chat && run) return res.json({ reply: await chatReply(run, flow) });
        return got.respond ? reply(got.respond) : res.status(202).json({ ok: true });
      }
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !/^(cookie|authorization|x-forwarded-|x-real-ip|cf-)/i.test(k)));
      const run = start(h.uid, h.fileId, flow, h.nodeId, [{ json: { method: req.method, query: req.query, headers, body: req.body ?? null } }], 'webhook');
      if ((node.params || {}).respond !== 'end') return res.status(202).json({ ok: true, runId: run.id });
      // Wait (up to 25 s) for a Respond node's answer, or the end of the run: its last step's items.
      const answer = await Promise.race([run.reply, new Promise(r => setTimeout(() => r('late'), 25_000))]);
      if (answer === 'late') return res.status(202).json({ ok: true, runId: run.id, pending: true });
      if (answer) {
        for (const [k, v] of Object.entries(answer.headers || {})) if (/^[\w-]+$/.test(k) && !/^(set-cookie|content-length|transfer-encoding|connection)$/i.test(k)) res.set(k, String(v));
        return answer.type === 'json' ? res.status(answer.status).json(answer.body) : res.status(answer.status).type(answer.type).send(String(answer.body));
      }
      if (run.status === 'error') return res.status(500).json({ error: 'flow_error', message: run.error, runId: run.id });
      const ends = flow.nodes.filter(n => run.nodes[n.id]?.status === 'success' && !flow.edges.some(e => e.from === n.id && run.nodes[e.to]?.status === 'success'));
      const items = ends.flatMap(n => run.nodes[n.id].output?.main || []);
      res.status(200).json(items.length === 1 ? items[0] : items);
    } catch (e) { res.status(e.code === 'busy' ? 429 : 500).json({ error: e.code || 'flow_error', message: e.message }); }
  };
  hooks.all('/:token', (req, res) => handleHook(req, res, req.params.token));
  // What a chat shows for a run: the Respond node's body, or the last step's reply/answer/text field (up to 60 s).
  const chatReply = async (run, flow) => {
    const answer = await Promise.race([run.reply, new Promise(r => setTimeout(() => r('late'), 60_000))]);
    if (answer === 'late') return 'Still working on it… ask again in a moment.';
    const textOf = v => (v == null ? '' : typeof v === 'string' ? v : typeof v === 'object' ? String(v.reply ?? v.answer ?? v.text ?? v.output ?? v.message ?? v.content ?? JSON.stringify(v)) : String(v));
    if (answer) return textOf(answer.body).slice(0, 20_000);
    if (run.status === 'error') return `Something went wrong: ${run.error}`;
    const ends = flow.nodes.filter(n => run.nodes[n.id]?.status === 'success' && !flow.edges.some(e => e.from === n.id && run.nodes[e.to]?.status === 'success'));
    const items = ends.flatMap(n => run.nodes[n.id].output?.main || []);
    return items.map(textOf).filter(Boolean).join('\n\n').slice(0, 20_000) || '(no answer)';
  };

  /* ---- pages at a name of their own: /api/p/<name> (the site sends /p/* here) ---- */
  const pages = express.Router();
  pages.use(express.urlencoded({ extended: true, limit: '1mb' }), express.json({ limit: '1mb' }));
  pages.all('/:link', (req, res) => {
    const l = (m.pageLinks || {})[String(req.params.link).toLowerCase()];
    return l ? handleHook(req, res, l.token) : notLive(req, res);
  });

  /* ---- the API for the app (signed in) ---- */
  const routes = (api, signedIn) => {
    // Is a page name free? (Free for this file if it's already its own.)
    api.get('/flows/link/:name', signedIn, (req, res) => {
      const name = String(req.params.name || '').toLowerCase();
      if (!PAGE_LINK.test(name)) return res.json({ ok: false, reason: 'Use 3 to 40 lowercase letters, numbers or -, starting and ending with a letter or number.' });
      const l = (m.pageLinks || {})[name];
      const mine = l && l.uid === req.user.id && l.fileId === String(req.query.file || '');
      res.json({ ok: !l || mine, taken: !!l && !mine, live: !!mine });
    });
    // The people with an account on one of your apps (the App view → Access).
    api.get('/flows/:fileId/app-users', signedIn, (req, res) => {
      if (!ID.test(req.params.fileId)) return res.status(400).json({ error: 'bad_id' });
      const users = (m.appUsers || {})[`${req.user.id}:${req.params.fileId}`] || {};
      res.json({ users: Object.entries(users).map(([email, u]) => ({ email, name: u.name || '', created: u.created })).sort((a, b) => b.created - a.created) });
    });
    api.delete('/flows/:fileId/app-users/:email', signedIn, (req, res) => {
      if (!ID.test(req.params.fileId)) return res.status(400).json({ error: 'bad_id' });
      const users = (m.appUsers || {})[`${req.user.id}:${req.params.fileId}`] || {}, email = String(req.params.email).toLowerCase();
      delete users[email];
      for (const [k, v] of Object.entries(m.appSessions || {})) if (v.uid === req.user.id && v.fileId === req.params.fileId && v.email === email) delete m.appSessions[k];
      store.touch();
      res.json({ ok: true });
    });
    api.get('/agents', signedIn, (req, res) => {
      res.json({ agents: Object.values(agentsOf(req.user.id)).sort((a, b) => b.updated - a.updated) });
    });
    api.post('/agents', signedIn, (req, res) => {
      try { res.status(201).json({ agent: saveAgent(req.user.id, req.body) }); }
      catch (e) { res.status(e.code === 'too_many' ? 413 : 400).json({ error: e.code, message: e.message }); }
    });
    api.put('/agents/:id', signedIn, (req, res) => {
      try { res.json({ agent: saveAgent(req.user.id, req.body, req.params.id) }); }
      catch (e) { res.status(e.code === 'not_found' ? 404 : 400).json({ error: e.code, message: e.message }); }
    });
    api.delete('/agents/:id', signedIn, (req, res) => {
      delete agentsOf(req.user.id)[req.params.id];
      store.touch();
      res.json({ ok: true });
    });
    // The model picked in the AI chat: AI steps left on “Same as AI chat” use it (flow-ai.js).
    api.put('/flows/ai-model', signedIn, (req, res) => {
      const model = String(req.body?.model || '');
      if (!/^[\w.:/-]{1,120}$/.test(model)) return res.status(400).json({ error: 'bad_model' });
      const u = (m.userdata[req.user.id] ||= {});
      if (u.chatModel !== model) { u.chatModel = model; store.touch(); }
      res.json({ ok: true });
    });
    api.get('/credentials', signedIn, (req, res) => {
      res.json({ credentials: Object.values(credsOf(req.user.id)).map(publicCred).sort((a, b) => a.name.localeCompare(b.name)) });
    });
    api.post('/credentials', signedIn, (req, res) => {
      const { type, name, data } = req.body || {};
      if (!CRED_FIELDS[type]) return res.status(400).json({ error: 'bad_type', message: 'Unknown kind of credential.' });
      if (!String(name || '').trim()) return res.status(400).json({ error: 'bad_name', message: 'Give the credential a name.' });
      const mine = credsOf(req.user.id);
      if (Object.keys(mine).length >= 100) return res.status(413).json({ error: 'too_many', message: 'That’s 100 credentials already.' });
      const id = newToken().slice(0, 16), now = Date.now();
      mine[id] = { id, type, name: String(name).trim().slice(0, 80), created: now, updated: now, data: seal(pick(type, data)) };
      store.touch();
      res.status(201).json({ credential: publicCred(mine[id]) });
    });
    // A new name, and the fields given (empty ones keep what was there, so secrets needn't be shown to be kept).
    api.put('/credentials/:id', signedIn, (req, res) => {
      const c = credsOf(req.user.id)[req.params.id];
      if (!c) return res.status(404).json({ error: 'not_found' });
      const { name, data } = req.body || {};
      if (String(name || '').trim()) c.name = String(name).trim().slice(0, 80);
      if (data && typeof data === 'object') { let old = {}; try { old = unseal(c.data); } catch (e) { /* replaced below */ } c.data = seal({ ...old, ...pick(c.type, data) }); }
      c.updated = Date.now();
      store.touch();
      res.json({ credential: publicCred(c) });
    });
    api.delete('/credentials/:id', signedIn, (req, res) => {
      delete credsOf(req.user.id)[req.params.id];
      store.touch();
      res.json({ ok: true });
    });

    // Run a flow as it is in the editor (saved or not), from a trigger (or any node), with optional input.
    api.post('/flows/:fileId/run', signedIn, (req, res) => {
      if (!ID.test(req.params.fileId)) return res.status(400).json({ error: 'bad_id' });
      const { flow, startId, input } = req.body || {};
      if (!flow || !Array.isArray(flow.nodes) || flow.nodes.length > 300 || !Array.isArray(flow.edges)) return res.status(400).json({ error: 'bad_flow', message: 'That isn’t a workflow.' });
      const first = startId || flow.nodes.find(n => n.type?.startsWith('trigger.'))?.id;
      if (!flow.nodes.some(n => n.id === first)) return res.status(400).json({ error: 'no_start', message: 'Add a trigger to start the workflow from.' });
      try {
        const run = start(req.user.id, req.params.fileId, flow, first, asItems(input), 'manual');
        res.status(202).json({ runId: run.id });
      } catch (e) { res.status(e.code === 'busy' ? 429 : 400).json({ error: e.code || 'flow_error', message: e.message }); }
    });
    // Run a flow as it is in the editor (with optional input) and answer with what its last steps output,
    // in full (a run keeps only a sample of each step): for dashboard blocks and a custom app's preview. Waits up to 60 s, then answers with the run id.
    api.post('/flows/:fileId/data', signedIn, async (req, res) => {
      if (!ID.test(req.params.fileId)) return res.status(400).json({ error: 'bad_id' });
      const { flow } = req.body || {};
      if (!flow || !Array.isArray(flow.nodes) || flow.nodes.length > 300 || !Array.isArray(flow.edges)) return res.status(400).json({ error: 'bad_flow', message: 'That isn’t a workflow.' });
      const { input, trigger } = req.body;
      await sendItems(res, () => runForItems(req.user.id, req.params.fileId, flow, asItems(input), trigger === 'app' ? 'app' : 'dashboard'));
    });
    // The page a flow's Page trigger draws, for the editor's preview (the flow as it is in the editor).
    api.post('/flows/:fileId/page', signedIn, async (req, res) => {
      if (!ID.test(req.params.fileId)) return res.status(400).json({ error: 'bad_id' });
      const { flow, nodeId, input } = req.body || {};
      if (!flow || !Array.isArray(flow.nodes) || flow.nodes.length > 300 || !Array.isArray(flow.edges)) return res.status(400).json({ error: 'bad_flow', message: 'That isn’t a workflow.' });
      const node = flow.nodes.find(n => n.id === nodeId) || flow.nodes.find(n => n.type === 'trigger.page');
      if (!node || node.type !== 'trigger.page') return res.status(400).json({ error: 'no_page', message: 'Add a Page trigger first.' });
      const i = input && typeof input === 'object' ? input : {};
      try { res.json({ html: await drawPage(req.user.id, req.params.fileId, flow, node, { action: String(i.action || 'open'), query: i.query && typeof i.query === 'object' ? i.query : {}, form: i.form && typeof i.form === 'object' ? i.form : {} }, 'page') }); }
      catch (e) { res.status(e.code === 'busy' ? 429 : 400).json({ error: e.code || 'flow_error', message: e.message }); }
    });
    // Run one of the account's saved workflows with some input and answer with its output in full: what a
    // custom app (the App view) does while it's being built.
    // Reverse engineer → a website: one page read as a visitor would, and what it shows (reverse-site.js).
    const siteLimit = limiter({ max: 20, windowMs: 60_000 });
    api.get('/reverse/site', signedIn, async (req, res) => {
      const url = String(req.query.url || '').trim();
      if (!url) return res.status(400).json({ error: 'missing', message: 'Give a web address.' });
      if (siteLimit.blocked(req.user.id)) return res.status(429).json({ error: 'rate_limited', message: 'Too many sites at once. Try again in a minute.' });
      siteLimit.fail(req.user.id);
      try { res.json(await analyseSite(url, { allowPrivate })); }
      catch (e) { res.status(e.code === 'private_host' || e.code === 'bad_url' ? 400 : 502).json({ error: e.code || 'site', message: e.message }); }
    });
    api.post('/flows/:fileId/call', signedIn, async (req, res) => {
      if (!ID.test(req.params.fileId)) return res.status(400).json({ error: 'bad_id' });
      const flow = await savedFlow(req.user.id, req.params.fileId).catch(() => null);
      if (!flow || !Array.isArray(flow.nodes) || !flow.nodes.length) return res.status(404).json({ error: 'not_found', message: 'That workflow isn’t there (or is empty).' });
      await sendItems(res, () => runForItems(req.user.id, req.params.fileId, flow, asItems((req.body || {}).input), 'app'));
    });
    // Run a published app: the saved workflow (so always its latest version), from its chosen trigger,
    // with the form's answers as the one item. Only the inputs the app declares are passed on.
    api.post('/flows/:fileId/app', signedIn, async (req, res) => {
      if (!ID.test(req.params.fileId)) return res.status(400).json({ error: 'bad_id' });
      const flow = await savedFlow(req.user.id, req.params.fileId);
      const got = appStart(flow, req.body);
      if (got.error) return res.status(got.status).json(got.error);
      try {
        const run = start(req.user.id, req.params.fileId, flow, got.from.id, [{ json: got.input }], 'app');
        res.status(202).json({ runId: run.id });
      } catch (e) { res.status(e.code === 'busy' ? 429 : 400).json({ error: e.code || 'flow_error', message: e.message }); }
    });

    /* ---- the public store: one account's published apps (STORE_OWNER), for anyone ----
       The WorkLine Apps phone app shows these without signing in: their names and forms, and runs them
       with the owner's workflow (and credentials), so only that account can be the store, and runs are
       limited per visitor. A run answers with what the app shows (its output node's items), waiting up
       to 20 seconds; a longer one answers with a token to ask again with. */
    const storeUid = () => { const e = String(storeOwner || '').trim().toLowerCase(); return e ? store.s.userByEmail.get(e)?.id || null : null; };
    const storeRuns = new Map(); // token → {run, flow, expires}
    const storeLimit = limiter({ max: 30, windowMs: 10 * 60_000 });
    // An icon: an emoji, or a small picture (a PNG data URL) of the owner's own.
    const iconOf = (v, d) => (typeof v === 'string' && v && v.length < 600_000 ? v : d);
    const appInfo = (id, a, flow) => ({ id, name: String(a.name || 'App').slice(0, 80), description: String(a.description || '').slice(0, 300), icon: iconOf(a.icon, '✨'), tone: a.tone || 'blue', show: a.show || 'auto',
      inputs: (flow ? appInputs(flow) : Array.isArray(a.inputs) ? a.inputs : []).map(f => ({ key: f.key, label: f.label, kind: f.kind, required: !!f.required, options: f.options, placeholder: f.placeholder, hint: f.hint })) });
    const shown = (flow, r) => {
      const ok = id => r.nodes[id]?.status === 'success', app = flow.app || {};
      const ids = app.outputId && ok(app.outputId) ? [app.outputId] : flow.nodes.filter(n => ok(n.id) && !flow.edges.some(e => e.from === n.id && ok(e.to))).map(n => n.id);
      let out = ids.flatMap(id => Object.values(r.nodes[id].output || {}).flat()).slice(0, 2000);
      while (out.length > 1 && JSON.stringify(out).length > 1_000_000) out = out.slice(0, Math.floor(out.length / 2));
      return out;
    };
    // x: {run, flow, result} (result: the engine's, with each node's whole output, once it's done).
    const answer = (res, x) => {
      if (x.run.status === 'running' || !x.finished) return null;
      if (x.run.status !== 'success' || !x.result) return res.status(422).json({ status: 'error', error: x.run.error || 'The workflow failed.' });
      // Stopped at an Editor: the app shows its card, and continues from it (/store/:fileId/continue).
      const ed = x.flow.nodes.find(n => isEditorNode(n.type) && x.result.nodes?.[n.id]?.output?.editor?.length);
      if (ed) return res.json({ status: 'edit', nodeId: ed.id, card: x.result.nodes[ed.id].output.editor[0] });
      return res.json({ status: 'success', items: shown(x.flow, x.result) });
    };
    // Start a store run and answer with its result (waiting up to 20 s), else with a token to ask again with.
    const storeStart = async (res, uid, fileId, flow, startId, items) => {
      let run;
      try { run = start(uid, fileId, flow, startId, items, 'app'); }
      catch (e) { return res.status(e.code === 'busy' ? 429 : 400).json({ error: e.code || 'flow_error', message: e.message }); }
      const x = { run, flow, result: null, finished: false, expires: Date.now() + 30 * 60_000 };
      const done = run.done.then(d => { x.result = d.result; x.finished = true; });
      await Promise.race([done, new Promise(r => setTimeout(r, 20_000))]);
      if (answer(res, x) !== null) return;
      const token = randomBytes(16).toString('hex');
      for (const [k, v] of storeRuns) if (v.expires < Date.now()) storeRuns.delete(k);
      storeRuns.set(token, x);
      res.status(202).json({ status: 'running', token });
    };
    api.get('/store', async (req, res) => {
      const uid = storeUid();
      if (!uid) return res.status(404).json({ error: 'no_store', message: 'This server has no public apps (set STORE_OWNER on the server to an account’s email).' });
      const files = await store.listFiles(uid);
      const apps = files.filter(f => f && !f.archived && f.flow && f.flow.app && f.flow.app.published).map(f => ({ ...appInfo(f.id, f.flow.app, f.flow), updated: f.updated || 0 }));
      // Pages too: active workflows with a Page trigger, at their own link (a name of their own, or the hook).
      const pages = files.filter(f => f && !f.archived && f.flow && f.flow.active).flatMap(f => (f.flow.nodes || [])
        .filter(n => n.type === 'trigger.page' && n.params && /^[\w-]{12,80}$/.test(String(n.params.path || '')))
        .map(n => {
          const p = n.params, own = p.title && p.title !== 'My page' ? String(p.title) : '';
          return { id: `${f.id}:${n.id}`, title: (own || f.title || 'Page').slice(0, 80), description: String(p.description || '').slice(0, 200), icon: iconOf(p.icon, '🌐'),
            url: p.link && PAGE_LINK.test(String(p.link)) ? `/p/${p.link}` : `/api/hook/${p.path}`, updated: f.updated || 0 };
        }));
      res.set('cache-control', 'no-store').json({ name: store.s.userById?.get?.(uid)?.name || null, apps, pages });
    });
    api.post('/store/:fileId/run', async (req, res) => {
      const uid = storeUid();
      if (!uid) return res.status(404).json({ error: 'no_store' });
      if (!ID.test(req.params.fileId)) return res.status(400).json({ error: 'bad_id' });
      if (storeLimit.blocked(req.ip)) return res.status(429).json({ error: 'rate_limited', message: 'Too many runs from here. Try again in a few minutes.' });
      const flow = await savedFlow(uid, req.params.fileId).catch(() => null);
      const got = appStart(flow, req.body);
      if (got.error) return res.status(got.status).json(got.error);
      storeLimit.fail(req.ip);
      return storeStart(res, uid, req.params.fileId, flow, got.from.id, [{ json: got.input }]);
    });
    // Save & continue on an Editor's card: the rest of the app's workflow, from that Editor, with the edit.
    api.post('/store/:fileId/continue', async (req, res) => {
      const uid = storeUid();
      if (!uid) return res.status(404).json({ error: 'no_store' });
      if (!ID.test(req.params.fileId)) return res.status(400).json({ error: 'bad_id' });
      if (storeLimit.blocked(req.ip)) return res.status(429).json({ error: 'rate_limited', message: 'Too many runs from here. Try again in a few minutes.' });
      const flow = await savedFlow(uid, req.params.fileId).catch(() => null);
      if (!flow || !flow.app || !flow.app.published) return res.status(404).json({ error: 'not_found', message: 'That app isn’t published.' });
      const b = req.body || {}, node = flow.nodes.find(n => n.id === b.nodeId && isEditorNode(n.type));
      const edited = b.edited && typeof b.edited === 'object' ? b.edited : null;
      if (!node || !edited) return res.status(400).json({ error: 'bad_request', message: 'Nothing to continue.' });
      // Only the Workline file this Editor is set to edit can be saved back (never one the visitor names).
      if (node.params?.source === 'file' && ID.test(String(node.params.fileId || ''))) edited.fileId = node.params.fileId; else delete edited.fileId;
      storeLimit.fail(req.ip);
      return storeStart(res, uid, req.params.fileId, flow, node.id, [{ json: { _edited: edited } }]);
    });
    api.get('/store/runs/:token', (req, res) => {
      const x = storeRuns.get(req.params.token);
      if (!x) return res.status(404).json({ error: 'not_found' });
      if (answer(res, x) === null) res.status(202).json({ status: 'running', token: req.params.token });
    });
    api.get('/flows/:fileId/runs', signedIn, (req, res) => {
      const list = (m.runs[req.user.id] || {})[req.params.fileId] || [];
      const now = [...live.values()].filter(x => x.uid === req.user.id && x.run.fileId === req.params.fileId && x.run.status === 'running').map(x => x.run);
      res.json({ runs: [...now.map(({ id, started, status, trigger }) => ({ id, started, status, trigger })), ...list] });
    });
    // The latest runs of every workflow, newest first (the phone app's Home and its notifications).
    api.get('/runs', signedIn, (req, res) => res.json({ runs: recentRuns(req.user.id, Math.min(100, Number(req.query.limit) || 30)) }));
    api.get('/runs/:id', signedIn, async (req, res) => {
      const l = live.get(req.params.id);
      if (l && l.uid === req.user.id) return res.json({ run: l.run });
      const owner = Object.entries(m.runs[req.user.id] || {}).find(([, list]) => list.some(r => r.id === req.params.id));
      if (!owner) return res.status(404).json({ error: 'not_found' });
      const summary = owner[1].find(r => r.id === req.params.id);
      const text = summary.size ? await store.blob.read(req.user.id, `run.${req.params.id}.json`) : null;
      res.json({ run: text ? JSON.parse(text) : { ...summary, fileId: owner[0], nodes: {}, detail: false } });
    });
  };

  const recentRuns = (uid, limit = 30) => {
    const now = [...live.values()].filter(x => x.uid === uid && x.run.status === 'running').map(({ run: r }) => ({ id: r.id, fileId: r.fileId, started: r.started, status: r.status, trigger: r.trigger }));
    const done = Object.entries(m.runs[uid] || {}).flatMap(([fileId, list]) => list.map(r => ({ ...r, fileId })));
    return [...now, ...done].filter(r => !/^ai-|^ai$/.test(r.fileId)).sort((a, b) => (b.started || 0) - (a.started || 0)).slice(0, limit);
  };
  // For the AI assistant (agent.js): run a flow and wait for its items, read a saved flow, list credentials.
  const agent = {
    recentRuns,
    runForItems, savedFlow, creds: uid => Object.values(credsOf(uid)).map(publicCred),
    getAgent: (uid, id) => agentsOf(uid)[id] || null, saveAgent: (uid, data) => saveAgent(uid, data),
    listAgents: uid => Object.values(agentsOf(uid)),
    // What the account's agents remember (agent.js: remember / recall), and its missions (agent.js: missions).
    memory: uid => ((m.memory ||= {})[uid] ||= []),
    missions: uid => ((m.missions ||= {})[uid] ||= {}),
    allMissions: () => Object.entries(m.missions || {}).flatMap(([uid, ms]) => Object.values(ms).map(x => ({ uid, mission: x }))),
    touch: () => store.touch(),
    saveFile: (uid, file) => store.saveFile(uid, file.id, JSON.stringify(file), file.updated).then(() => reindex(uid, file.id, file)),
  };
  return { hooks, ui, pages, routes, reindex, tick, poll, agent, setAgentRunner: fn => { agentRunner = fn; }, close: () => clearInterval(timer) };
}
