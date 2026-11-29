import { api } from './backend.js';

/* Notifications for the phone app: what's new on the server (runs that ended, missions that need you or
   ended), asked for when the app opens, when it comes back, and every minute while it's open. Each new one
   pops up as a phone notification: through the Android app's local notifications (Capacitor), or the
   browser's notifications in the installed web app. Nothing reaches a closed app (that would need a push
   service); the feed on Home always has the last day's. */

const KEY = 'workline:notify', SEEN = 'workline:notify-seen';
const get = (k, d) => { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } };
const put = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* only a convenience */ } };
const native = () => (typeof window !== 'undefined' && window.Capacitor?.isNativePlatform?.() && window.Capacitor.Plugins?.LocalNotifications) || null;

export const notifyOn = () => get(KEY, false);
export const canNotify = () => !!native() || typeof Notification !== 'undefined';

export async function setNotify(on) {
  if (on) {
    const ln = native();
    let ok = false;
    try {
      if (ln) ok = (await ln.requestPermissions()).display === 'granted';
      else if (typeof Notification !== 'undefined') ok = (await Notification.requestPermission()) === 'granted';
    } catch (e) { ok = false; }
    put(KEY, ok);
    return ok;
  }
  put(KEY, false);
  return false;
}

const num = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h) % 2147483647; };

async function pop(items) {
  if (!items.length || !notifyOn()) return;
  const ln = native();
  try {
    if (ln) await ln.schedule({ notifications: items.slice(0, 5).map(x => ({ id: num(x.id), title: x.title, body: x.text || '', extra: { kind: x.kind, fileId: x.fileId, runId: x.runId, missionId: x.missionId } })) });
    else if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
      for (const x of items.slice(0, 3)) new Notification(x.title, { body: x.text || '', tag: x.id, icon: '/icons/icon-192.png' });
    }
  } catch (e) { /* the feed still shows it */ }
}

// The last day's feed; new ones (not seen before) pop up. Returns the feed's items.
export async function checkNotifications() {
  const r = await api(`/notifications?since=${Date.now() - 864e5}`);
  const seen = new Set(get(SEEN, null) || []);
  const first = get(SEEN, null) === null;
  const fresh = first ? [] : r.items.filter(x => !seen.has(x.id) && Date.now() - x.at < 36e5 * 6);
  put(SEEN, r.items.map(x => x.id).slice(0, 200));
  await pop(fresh);
  return r.items;
}

// A tap on a phone notification: what it was about ({ kind, fileId, runId, missionId }).
export function onNotificationTap(fn) {
  const ln = native();
  if (!ln) return () => {};
  const h = ln.addListener('localNotificationActionPerformed', e => fn(e?.notification?.extra || {}));
  return () => { Promise.resolve(h).then(x => x?.remove?.()).catch(() => {}); };
}
