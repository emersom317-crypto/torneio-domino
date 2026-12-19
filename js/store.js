// Onde as salas ficam guardadas. Duas versões com as mesmas operações:
// Supabase (tempo real entre aparelhos) e local (demonstração, só neste navegador).
import { norm, settle, computeBracket } from './engine.js?v=6';

const LIB = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/+esm';
const FAST = 4000, SLOW = 15000; // consulta de reserva: sem / com aviso em tempo real

export function makeStore(cfg) { return cfg && cfg.url && cfg.key ? supabaseStore(cfg) : localStore(); }

function supabaseStore({ url, key }) {
  url = url.replace(/\/+$/, '');
  let onConn = () => {}, client = null;
  async function post(path, args, token) {
    let res;
    try {
      res = await fetch(url + path, {
        method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
        body: JSON.stringify(args), signal: AbortSignal.timeout(12000),
      });
    } catch { onConn(false); throw new Error('Sem conexão. Confira se foi salvo e tente de novo.'); }
    onConn(true);
    return { status: res.status, ok: res.ok, body: await res.json().catch(() => null) };
  }
  const oops = r => new Error(r.body?.message || r.body?.msg || `Erro do servidor (${r.status})`);

  // ----- login do organizador (a sessão fica neste aparelho; participantes não têm conta) -----
  const SK = 'dom-sessao';
  let onAuth = () => {}, renewing = null;
  const session = () => { try { return JSON.parse(localStorage.getItem(SK)); } catch { return null; } };
  function setSession(b) {
    if (b) localStorage.setItem(SK, JSON.stringify({ access: b.access_token, refresh: b.refresh_token, exp: Date.now() + b.expires_in * 1000, email: b.user?.email }));
    else localStorage.removeItem(SK);
  }
  async function accessToken() {
    const s = session();
    if (!s || s.exp - Date.now() > 60000) return s?.access;
    renewing ||= post('/auth/v1/token?grant_type=refresh_token', { refresh_token: s.refresh }).then(r => {
      if (r.ok) setSession(r.body);
      else if (r.status < 429) { setSession(null); onAuth(); }
      else throw oops(r);
    }).finally(() => { renewing = null; });
    await renewing;
    return session()?.access;
  }
  async function rpc(fn, args) {
    const token = await accessToken();
    const r = await post(`/rest/v1/rpc/${fn}`, args, token);
    if (r.status === 401 && token) { setSession(null); onAuth(); throw new Error('Sua sessão expirou. Entre de novo.'); }
    if (!r.ok) throw oops(r);
    return r.body;
  }
  const realtime = () => client ||= import(LIB).then(m => m.createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }));
  return {
    mode: 'supabase',
    onConnection(cb) { onConn = cb; },
    user: () => session()?.email || null,
    onAuth(cb) { onAuth = cb; },
    async login(email, password) {
      const r = await post('/auth/v1/token?grant_type=password', { email, password });
      if (!r.ok) throw r.status === 400 ? new Error('E-mail ou senha incorretos.') : r.status === 429 ? new Error('Muitas tentativas. Espere um pouco e tente de novo.') : oops(r);
      setSession(r.body); onAuth();
    },
    logout() {
      const s = session(); setSession(null); onAuth();
      if (s) post('/auth/v1/logout?scope=local', {}, s.access).catch(() => {});
    },
    mine: () => rpc('domino_mine', {}),
    create: name => rpc('domino_create', { p_name: name }),
    patch: (code, token, p) => rpc('domino_patch', { p_code: code, p_token: token, p_patch: p }),
    point: (code, k, s, v, id) => rpc('domino_point', { p_code: code, p_match: k, p_side: s, p_points: v, p_id: id }),
    undo: (code, k, id) => rpc('domino_undo', { p_code: code, p_match: k, p_id: id }),
    finish: (code, k) => rpc('domino_finish', { p_code: code, p_match: k }),
    watch(code, token, cb) {
      let v = 0, admin = false, stopped = false, running = false, again = false, joined = false, timer, channel;
      // respostas podem chegar fora de ordem: só vale a versão mais nova
      const apply = r => { if (!stopped && r?.data && r.v > v) { v = r.v; cb(r.data, admin); } };
      async function pull() {
        if (stopped) return;
        if (running) { again = true; return; }
        running = true; clearTimeout(timer);
        try {
          const r = await rpc('domino_get', { p_code: code, p_token: token(), p_since: v });
          if (stopped) return;
          if (r) { admin = r.admin; apply(r); } else cb(null, false);
        } catch { /* o indicador de conexão já avisa; tenta de novo no próximo ciclo */ }
        finally {
          running = false;
          if (again) { again = false; pull(); } else if (!stopped) timer = setTimeout(pull, joined ? SLOW : FAST);
        }
      }
      const wake = () => { if (!document.hidden) pull(); };
      document.addEventListener('visibilitychange', wake); window.addEventListener('online', wake);
      pull();
      realtime().then(c => {
        if (stopped) return;
        channel = c.channel(`domino:${code}`).on('broadcast', { event: 'changed' }, m => { if (!(m.payload?.v <= v)) pull(); })
          .subscribe(st => { joined = st === 'SUBSCRIBED'; if (joined) pull(); });
      }).catch(() => {});
      return {
        apply, refresh(force) { if (force) v = 0; pull(); },
        stop() {
          stopped = true; clearTimeout(timer);
          document.removeEventListener('visibilitychange', wake); window.removeEventListener('online', wake);
          if (channel) client.then(c => c.removeChannel(channel));
        },
      };
    },
  };
}

function localStore() {
  const KEY = 'torneio-domino-local';
  const ch = 'BroadcastChannel' in window ? new BroadcastChannel(KEY) : null;
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  const listeners = new Set();
  const notify = () => listeners.forEach(f => f());
  if (ch) ch.onmessage = notify;
  function change(code, fn) {
    const all = load(), room = all[code];
    if (!room) throw new Error('Sala não encontrada');
    room.data = fn(norm(room.data), room); room.v++;
    localStorage.setItem(KEY, JSON.stringify(all));
    ch?.postMessage(1); notify();
  }
  const open = (D, k) => {
    const x = computeBracket(D)?.ready.find(m => m.k === k);
    if (!x) throw new Error('Esta partida não está em andamento');
    return x;
  };
  return {
    mode: 'local',
    onConnection() {}, onAuth() {}, user: () => 'demonstração',
    async create(name) {
      const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
      const code = Array.from(crypto.getRandomValues(new Uint8Array(6)), b => A[b % A.length]).join('');
      const token = crypto.randomUUID(), all = load();
      all[code] = { token, v: 1, data: norm({ meta: { name } }) };
      localStorage.setItem(KEY, JSON.stringify(all));
      return { code, token };
    },
    async patch(code, token, p) {
      change(code, (D, room) => {
        if (room.token !== token) throw new Error('Só o organizador pode fazer isso');
        let prefer;
        for (const [path, val] of Object.entries(p)) {
          const [a, b] = path.split('/');
          if (!b) { if (val == null) delete D[a]; else D[a] = val; }
          else if (val == null) delete D[a][b]; else D[a][b] = val;
          if (a === 'results' && b) prefer = D.assign?.[b];
        }
        return settle(norm(D), prefer);
      });
    },
    async point(code, k, s, v, id) {
      change(code, D => {
        const x = open(D, k);
        if (x.live && Math.max(x.live.sa, x.live.sb) >= D.meta.target) throw new Error('A partida já atingiu a pontuação');
        (D.live[k] ||= { a: x.a, b: x.b, pts: {} }).pts[id] = { s, v, t: Date.now() };
        return D;
      });
    },
    async undo(code, k, id) { change(code, D => { open(D, k); delete D.live[k]?.pts[id]; return D; }); },
    async finish(code, k) {
      change(code, D => {
        const x = open(D, k), { sa, sb } = x.live || { sa: 0, sb: 0 };
        if (Math.max(sa, sb) < D.meta.target || sa === sb) throw new Error('A partida ainda não atingiu a pontuação');
        D.results[k] = { a: x.a, b: x.b, sa, sb, w: sa > sb ? x.a : x.b };
        return settle(D, x.table);
      });
    },
    watch(code, token, cb) {
      const push = () => { const r = load()[code]; cb(r?.data || null, !!r && r.token === token()); };
      listeners.add(push); setTimeout(push);
      return { apply() {}, refresh: push, stop() { listeners.delete(push); } };
    },
  };
}
