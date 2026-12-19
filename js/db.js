// Camada de dados: Firebase Realtime Database (tempo real entre aparelhos)
// ou, sem configuração, um modo local que sincroniza apenas entre abas do mesmo navegador.
const SDK = 'https://www.gstatic.com/firebasejs/10.12.2/';

export async function makeDB(cfg) {
  if (cfg && cfg.databaseURL) {
    const { initializeApp } = await import(SDK + 'firebase-app.js');
    const F = await import(SDK + 'firebase-database.js');
    const d = F.getDatabase(initializeApp(cfg));
    const r = p => F.ref(d, p);
    return {
      mode: 'firebase',
      listen: (p, cb) => F.onValue(r(p), s => cb(s.val())),
      get: async p => (await F.get(r(p))).val(),
      set: (p, v) => F.set(r(p), v),
      update: (p, obj) => F.update(r(p), obj),
      remove: p => F.remove(r(p)),
      newKey: p => F.push(r(p)).key,
      transaction: (p, fn) => F.runTransaction(r(p), fn),
      onConnection: cb => F.onValue(r('.info/connected'), s => cb(!!s.val())),
    };
  }
  return localDB();
}

function localDB() {
  const KEY = 'torneio-domino-localdb';
  const ch = 'BroadcastChannel' in window ? new BroadcastChannel(KEY) : null;
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  let root = load();
  const subs = new Set();
  const parts = p => String(p).split('/').filter(Boolean);
  const clone = v => v == null ? null : JSON.parse(JSON.stringify(v));
  const getAt = p => { let o = root; for (const k of parts(p)) { if (o == null || typeof o !== 'object') return null; o = o[k]; } return o === undefined ? null : clone(o); };
  const setAt = (p, v) => {
    const ks = parts(p); let o = root;
    for (const k of ks.slice(0, -1)) { if (typeof o[k] !== 'object' || o[k] === null) o[k] = {}; o = o[k]; }
    const last = ks[ks.length - 1];
    if (v === null || v === undefined) delete o[last]; else o[last] = clone(v);
  };
  const notify = () => subs.forEach(s => s.cb(getAt(s.path)));
  const commit = () => { try { localStorage.setItem(KEY, JSON.stringify(root)); } catch {} ch?.postMessage(1); notify(); };
  if (ch) ch.onmessage = () => { root = load(); notify(); };
  let n = 0;
  return {
    mode: 'local',
    listen(p, cb) { const s = { path: p, cb }; subs.add(s); setTimeout(() => cb(getAt(p))); return () => subs.delete(s); },
    get: async p => getAt(p),
    set: async (p, v) => { setAt(p, v); commit(); },
    update: async (p, obj) => { for (const [k, v] of Object.entries(obj)) setAt(p + '/' + k, v); commit(); },
    remove: async p => { setAt(p, null); commit(); },
    newKey: () => Date.now().toString(36) + (n++).toString(36) + Math.random().toString(36).slice(2, 6),
    transaction: async (p, fn) => { const v = fn(getAt(p)); if (v !== undefined) { setAt(p, v); commit(); } },
    onConnection: cb => cb(true),
  };
}
