import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listFiles, putFile } from '../lib/cloud.js';
import { api } from '../lib/backend.js';
import { getRun } from '../lib/flows.js';
import { getMission, answerMission } from '../lib/missions.js';
import { ago, clone } from '../lib/utils.js';
import { canNotify, checkNotifications, notifyOn, onNotificationTap, setNotify } from '../lib/notify.js';
import { useUI } from './ui.jsx';
import { ResultView } from './ResultView.jsx';
import { Waiting } from './Missions.jsx';
import Assistant from './Assistant.jsx';

const RunHub = lazy(() => import('./RunHub.jsx'));
const Editor = lazy(() => import('./Editor.jsx'));

/* The owner's phone app (/mobile, and the Android app): your own WorkLine in four tabs at the bottom.
     Home   what needs you (missions waiting for a yes or an answer), and the latest runs with their results
     Run    every workflow: run it (with its form), watch it, see the result and the history
     Nemo   chat with Nemo, Missions and Memory
     Files  your docs, sheets, diagrams, courses and code, opened in their tool
   New things (a run that ended, a mission that needs you) pop up as phone notifications once they're on. */

const P = {
  home: 'M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  run: 'M8 5.6v12.8a1 1 0 0 0 1.52.85l10.2-6.4a1 1 0 0 0 0-1.7L9.52 4.75A1 1 0 0 0 8 5.6z',
  nemo: 'M12 3l1.9 5.6L19.5 10.5l-5.6 1.9L12 18l-1.9-5.6L4.5 10.5l5.6-1.9z',
  files: 'M4 4h6l2 2h8v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z',
  bell: 'M6 16V11a6 6 0 1 1 12 0v5l2 2H4zM10 21h4',
  belloff: 'M6 16V11a6 6 0 0 1 9.5-4.9M18 11v5l2 2H8M10 21h4M3 3l18 18',
  refresh: 'M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8M21 3v5h-5',
  back: 'M14 6l-6 6 6 6',
  ok: 'M5 12.5l4.5 4.5L19 7',
  x: 'M6 6l12 12M18 6L6 18',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zm9 3-4.35-4.35',
};
const Ico = ({ d, size = 20, fill }) => <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill={fill ? 'currentColor' : 'none'} stroke={fill ? 'none' : 'currentColor'} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>;
const greeting = () => { const h = new Date().getHours(); return h < 5 ? 'Good night' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };
const KIND = { doc: ['Doc', 'blue'], sheet: ['Sheet', 'green'], canvas: ['Diagram', 'violet'], both: ['Doc', 'blue'], course: ['Course', 'amber'], code: ['Code', 'slate'], db: ['Database', 'teal'], flow: ['Workflow', 'rose'], app: ['App', 'sky'] };
const kindOf = f => (f.flow ? 'flow' : f.course ? 'course' : f.sheets ? 'sheet' : f.code ? 'code' : f.view || 'doc');

export default function MobileOwner({ session, onSignOut }) {
  const { ask, toast } = useUI();
  const [tab, setTab] = useState(() => { try { return sessionStorage.getItem('workline:m-tab') || 'home'; } catch (e) { return 'home'; } });
  const go = t => { setTab(t); try { sessionStorage.setItem('workline:m-tab', t); } catch (e) { /* only a convenience */ } };
  const [files, setFiles] = useState(null), [err, setErr] = useState('');
  const [feed, setFeed] = useState(null), [busy, setBusy] = useState(false);
  const [bell, setBell] = useState(notifyOn());
  const [openRun, setOpenRun] = useState(null); // a run's result, as a sheet over Home
  const [openFile, setOpenFile] = useState(null);
  const filesRef = useRef(null); filesRef.current = files;

  const loadFiles = useCallback(() => listFiles().then(f => { setFiles(f.filter(x => !x.archived)); setErr(''); }, e => setErr(e.message || 'Couldn’t load your files.')), []);
  const loadFeed = useCallback(() => checkNotifications().then(setFeed, () => setFeed(f => f || [])), []);
  const refresh = useCallback(async () => { setBusy(true); await Promise.all([loadFiles(), loadFeed()]); setBusy(false); }, [loadFiles, loadFeed]);

  // On open, when the app comes back, and every minute while it's open.
  useEffect(() => {
    refresh();
    let last = Date.now();
    const again = () => { if (document.visibilityState === 'visible' && Date.now() - last > 3000) { last = Date.now(); refresh(); } };
    document.addEventListener('visibilitychange', again); addEventListener('focus', again);
    const t = setInterval(() => loadFeed(), 60000);
    return () => { document.removeEventListener('visibilitychange', again); removeEventListener('focus', again); clearInterval(t); };
  }, [refresh, loadFeed]);
  // A tap on a notification opens what it's about.
  useEffect(() => onNotificationTap(x => { if (x.runId) { go('home'); setOpenRun({ id: x.runId, fileId: x.fileId }); } else if (x.missionId) go('home'); }), []);
  // The phone's back button closes what's open first (a run, a file), then goes to Home.
  useEffect(() => {
    if (!openRun && !openFile && tab === 'home') return undefined;
    history.pushState({ mOpen: 1 }, '');
    const back = () => { if (openFile) setOpenFile(null); else if (openRun) setOpenRun(null); else go('home'); };
    addEventListener('popstate', back);
    return () => removeEventListener('popstate', back);
  }, [openRun, openFile, tab]);

  const onUpdate = useCallback((id, fn) => {
    const f = (filesRef.current || []).find(x => x.id === id);
    if (!f) return;
    const c = clone(f); fn(c); c.updated = Date.now();
    setFiles(list => list.map(x => (x.id === id ? c : x)));
    putFile(c).catch(e => toast(e.message || 'Couldn’t save it.'));
  }, [toast]);
  const toggleBell = async () => {
    if (bell) { await setNotify(false); setBell(false); toast('Notifications are off.'); return; }
    const ok = await setNotify(true); setBell(ok);
    toast(ok ? 'Notifications are on: finished runs and missions that need you pop up here.' : 'Notifications aren’t allowed. Allow them for WorkLine in the phone’s settings.');
  };
  const out = async () => { if (await ask({ title: 'Sign out?', text: 'You can sign in again any time.', input: false, ok: 'Sign out' })) onSignOut(); };
  const user = session.user || {};
  const flows = useMemo(() => (files || []).filter(f => f.flow), [files]);
  const titles = useMemo(() => Object.fromEntries((files || []).map(f => [f.id, f.title])), [files]);

  const title = { home: `${greeting()}${user.name ? `, ${user.name.split(' ')[0]}` : ''}`, run: 'Run', nemo: 'Nemo', files: 'Files' }[tab];
  return (
    <div className="mo">
      {!(tab === 'files' && openFile) && (
        <header className="mo-bar">
          {(openRun && tab === 'home') ? <button className="mo-ib" aria-label="Back" onClick={() => history.back()}><Ico d={P.back} /></button> : <span className="mo-logo" aria-hidden="true"><img src="/icons/icon-192.png" alt="" /></span>}
          <h1>{openRun && tab === 'home' ? titles[openRun.fileId] || 'Run' : title}</h1>
          {canNotify() && <button className={'mo-ib' + (bell ? ' on' : '')} aria-label={bell ? 'Turn notifications off' : 'Turn notifications on'} aria-pressed={bell} onClick={toggleBell}><Ico d={bell ? P.bell : P.belloff} /></button>}
          {tab !== 'nemo' && <button className="mo-ib" aria-label="Refresh" onClick={refresh} disabled={busy}><span className={busy ? 'm-spin' : ''}><Ico d={P.refresh} size={19} /></span></button>}
          {!session.server && <button className="mo-ib mo-me" aria-label={`Sign out ${user.email || ''}`} onClick={out}>{(user.name || user.email || '?')[0].toUpperCase()}</button>}
        </header>
      )}
      <main className={'mo-main mo-' + tab}>
        {err && <p className="m-note err">{err} <button className="link" onClick={refresh}>Try again</button></p>}
        {tab === 'home' && (openRun ? <RunSheet key={openRun.id} id={openRun.id} files={files} /> : <HomeTab feed={feed} titles={titles} flows={flows} onRun={r => setOpenRun(r)} onGoRun={() => go('run')} onChanged={loadFeed} bell={bell} onBell={canNotify() ? toggleBell : null} />)}
        {tab === 'run' && (files ? (flows.length ? <Suspense fallback={<Wait />}><div className="mo-runhub"><RunHub files={flows} onOpen={() => toast('Edit workflows on WorkLine in a browser.')} onUpdate={onUpdate} /></div></Suspense>
          : <Empty text="No workflows yet. Make one on WorkLine (Tools → Workflow, or a template) and it shows up here." />) : <Wait />)}
        {tab === 'nemo' && <Assistant compact user={user} />}
        {tab === 'files' && (openFile ? <FileView file={(files || []).find(f => f.id === openFile) || null} onBack={() => history.back()} onUpdate={onUpdate} /> : <FilesTab files={files} onOpen={id => setOpenFile(id)} />)}
      </main>
      <nav className="mo-tabs" aria-label="WorkLine">
        {[['home', 'Home'], ['run', 'Run'], ['nemo', 'Nemo'], ['files', 'Files']].map(([k, label]) => (
          <button key={k} className={tab === k ? 'on' : ''} aria-current={tab === k ? 'page' : undefined} onClick={() => { setOpenRun(null); setOpenFile(null); go(k); }}>
            <Ico d={P[k]} size={22} fill={k === 'run' || k === 'nemo'} /><span>{label}</span>
            {k === 'home' && (feed || []).some(x => x.kind === 'mission' && /needs you/.test(x.title)) && <i className="mo-dot" aria-label="Something needs you" />}
          </button>
        ))}
      </nav>
    </div>
  );
}

const Wait = () => <div className="m-skel" aria-busy="true"><i /><b /><b /></div>;
const Empty = ({ text }) => <div className="m-empty"><span aria-hidden="true"><Ico d={P.files} size={26} /></span><p>{text}</p></div>;

/* Home: what needs you first, then what happened (runs and missions), newest first. */
function HomeTab({ feed, titles, flows, onRun, onGoRun, onChanged, bell, onBell }) {
  const [runs, setRuns] = useState(null);
  useEffect(() => { api('/runs?limit=20').then(r => setRuns(r.runs), () => setRuns([])); }, [feed]);
  const waiting = (feed || []).filter(x => x.kind === 'mission' && /needs you/.test(x.title));
  const seenM = new Set();
  const needs = waiting.filter(x => (seenM.has(x.missionId) ? false : seenM.add(x.missionId)));
  const missionNews = (feed || []).filter(x => x.kind === 'mission' && !/needs you/.test(x.title)).slice(0, 5);
  if (!feed || !runs) return <Wait />;
  const ok = runs.filter(r => r.status === 'success').length, bad = runs.filter(r => r.status === 'error').length;
  return (<>
    <section className="mo-stats" aria-label="At a glance">
      <button onClick={onGoRun}><b>{flows.length}</b><small>Workflows</small></button>
      <div><b className="ok">{ok}</b><small>Recent successes</small></div>
      <div><b className={bad ? 'bad' : ''}>{bad}</b><small>Failed</small></div>
    </section>
    {onBell && !bell && <button className="mo-tip" onClick={onBell}><Ico d={P.bell} size={18} /><span><b>Turn on notifications</b><small>Know when a run ends or a mission needs your yes.</small></span></button>}
    {needs.length > 0 && <h2 className="m-sec">Needs you <small>{needs.length}</small></h2>}
    {needs.map(x => <NeedsYou key={x.missionId} id={x.missionId} onDone={onChanged} />)}
    <h2 className="m-sec">Latest runs {runs.length > 0 && <small>{runs.length}</small>}</h2>
    {!runs.length ? <Empty text="Nothing has run yet. Open Run, pick a workflow and press Run: its result shows up here." />
      : <div className="m-rows">{runs.map((r, i) => (
        <button key={r.id} className={'mo-run s-' + r.status} style={{ animationDelay: `${Math.min(i, 10) * 35}ms` }} onClick={() => onRun({ id: r.id, fileId: r.fileId })} aria-label={`${titles[r.fileId] || 'Workflow'}: ${r.status}, see the result`}>
          <i aria-hidden="true">{r.status === 'running' ? <span className="m-spin"><Ico d={P.refresh} size={16} /></span> : <Ico d={r.status === 'success' ? P.ok : P.x} size={16} />}</i>
          <span className="m-row-txt"><b>{titles[r.fileId] || 'A workflow'}</b><small>{r.status === 'running' ? 'Running now' : r.status === 'success' ? 'Finished' : String(r.error || 'Failed').slice(0, 80)} · {ago(r.finished || r.started)}{r.trigger && r.trigger !== 'manual' ? ` · ${r.trigger}` : ''}</small></span>
          <em aria-hidden="true">›</em>
        </button>
      ))}</div>}
    {missionNews.length > 0 && <><h2 className="m-sec">Missions</h2>
      <div className="m-rows">{missionNews.map(x => (
        <div key={x.id} className={'mo-run s-' + (x.ok ? 'success' : 'error')}><i aria-hidden="true"><Ico d={x.ok ? P.ok : P.x} size={16} /></i><span className="m-row-txt"><b>{x.title}</b><small>{x.text ? `${x.text.slice(0, 120)} · ` : ''}{ago(x.at)}</small></span></div>
      ))}</div></>}
  </>);
}

function NeedsYou({ id, onDone }) {
  const [m, setM] = useState(null);
  useEffect(() => { getMission(id).then(setM, () => setM(false)); }, [id]);
  if (!m || m.status !== 'waiting' || !m.pending) return null;
  return (
    <article className="mo-need">
      <header><span aria-hidden="true">🎯</span><b>{m.title}</b></header>
      <Waiting m={m} onAnswer={async body => { setM(await answerMission(m.id, body)); onDone(); }} />
    </article>
  );
}

/* A run's result: its status, then what came out (files to download, items to read). */
function RunSheet({ id, files }) {
  const { toast } = useUI();
  const [run, setRun] = useState(null), [err, setErr] = useState('');
  useEffect(() => {
    let live = true, t = 0;
    const load = () => getRun(id).then(r => { if (!live) return; setRun(r); if (r.status === 'running') t = setTimeout(load, 1500); }, e => live && setErr(e.message || 'That run is gone.'));
    load();
    return () => { live = false; clearTimeout(t); };
  }, [id]);
  const [mod, setMod] = useState(null);
  useEffect(() => { import('./RunHub.jsx').then(x => setMod(() => x.resultOf)); }, []);
  if (err) return <Empty text={err} />;
  if (!run || !mod) return <Wait />;
  const flow = (files || []).find(f => f.id === run.fileId)?.flow;
  const results = flow && run.nodes ? mod(flow, run) : [];
  const failed = run.status === 'error';
  return (
    <div className="mo-sheet">
      <div className={'mo-status s-' + run.status}>
        <Ico d={run.status === 'success' ? P.ok : failed ? P.x : P.refresh} size={18} />
        <span><b>{run.status === 'success' ? 'It worked' : failed ? 'It stopped' : 'Running…'}</b><small>{ago(run.finished || run.started)}{run.finished && run.started ? ` · took ${Math.max(1, Math.round((run.finished - run.started) / 1000))}s` : ''}</small></span>
      </div>
      {failed && <p className="m-note err">{String(run.error || 'A step failed.')}</p>}
      {run.detail === false ? <p className="m-note">This run’s details weren’t kept (it was very large).</p>
        : run.status !== 'running' && <ResultView results={results} onCopy={t => navigator.clipboard?.writeText(t).then(() => toast('Copied.'), () => {})} />}
    </div>
  );
}

/* Files: every file that isn't a workflow, by kind, with a search. */
function FilesTab({ files, onOpen }) {
  const [q, setQ] = useState(''), [kind, setKind] = useState('all');
  if (!files) return <Wait />;
  const list = files.filter(f => !f.flow).sort((a, b) => (b.updated || 0) - (a.updated || 0));
  const kinds = [...new Set(list.map(kindOf))];
  const needle = q.trim().toLowerCase();
  const shown = list.filter(f => (kind === 'all' || kindOf(f) === kind) && (!needle || String(f.title || '').toLowerCase().includes(needle)));
  if (!list.length) return <Empty text="No files yet. Docs, sheets, diagrams, courses and code you make on WorkLine show up here." />;
  return (<>
    <label className="m-search"><Ico d={P.search} size={18} /><input type="search" placeholder="Search files" aria-label="Search files" value={q} onChange={e => setQ(e.target.value)} /></label>
    {kinds.length > 1 && <div className="mo-chips" role="tablist" aria-label="Kind">
      <button role="tab" aria-selected={kind === 'all'} onClick={() => setKind('all')}>All <b>{list.length}</b></button>
      {kinds.map(k => <button key={k} role="tab" aria-selected={kind === k} onClick={() => setKind(k)}>{(KIND[k] || [k])[0]}</button>)}
    </div>}
    <div className="m-rows">{shown.map((f, i) => {
      const [label, tone] = KIND[kindOf(f)] || ['File', 'slate'];
      return (
        <button key={f.id} className={'m-row t-' + tone} style={{ animationDelay: `${Math.min(i, 10) * 30}ms` }} onClick={() => onOpen(f.id)} aria-label={`Open ${f.title}`}>
          <i aria-hidden="true" className="mo-kind">{label[0]}</i>
          <span className="m-row-txt"><b>{f.title || 'Untitled'}</b><small>{label} · {ago(f.updated || f.created)}</small></span>
          <em aria-hidden="true">›</em>
        </button>
      );
    })}</div>
    {!shown.length && <Empty text={`Nothing called “${q.trim()}”.`} />}
  </>);
}

/* A file in its own tool, full screen; what you change is saved. */
function FileView({ file, onBack, onUpdate }) {
  const update = useCallback(fn => onUpdate(file.id, fn), [file?.id, onUpdate]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!file) return <Empty text="That file is gone." />;
  return (
    <div className="mo-file">
      <Suspense fallback={<Wait />}><Editor key={file.id} file={file} update={update} saveState="Saved" onBack={onBack} /></Suspense>
    </div>
  );
}
