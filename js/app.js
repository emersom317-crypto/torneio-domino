import { makeDB } from './db.js';

/* ================= utilidades ================= */
const BYE = 0;
const POINTS = [5, 10, 15, 20, 25, 30, 40, 50];
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const arr = v => Array.isArray(v) ? v.filter(x => x !== undefined) : (v && typeof v === 'object' ? Object.values(v) : []);
function rnd(n) { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; }
function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function randStr(n, alpha = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789') { let s = ''; for (let i = 0; i < n; i++) s += alpha[rnd(alpha.length)]; return s; }
const LS = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
function toast(msg) { const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.appendChild(t); setTimeout(() => t.remove(), 2400); }

/* ================= estado ================= */
const db = await makeDB(window.FIREBASE_CONFIG);
let route = { view: 'home' };
let roomCode = null, R = null, loading = false, missing = false, unsub = null;
let connected = true, busy = false, skip = false, pending = false;
let celebrated = null;
db.onConnection(c => { connected = c; renderBar(); });

const P = p => `rooms/${roomCode}/${p}`;
const isAdmin = () => !!(R && R.meta.adminToken && LS.get('dom-admin', {})[roomCode] === R.meta.adminToken);
const team = id => R.teams.find(t => t.id === id);
const tPlayers = id => { const t = team(id); return t ? t.p.join(' & ') : ''; };

function norm(raw) {
  if (!raw || !raw.meta) return null;
  const meta = Object.assign({ name: 'Torneio de Dominó', target: 100, tables: 4, third: true }, raw.meta);
  return {
    meta, stage: raw.stage || 'setup',
    players: arr(raw.players),
    teams: arr(raw.teams).map(t => ({ id: t.id, p: arr(t.p) })),
    slots: arr(raw.slots),
    results: raw.results || {}, live: raw.live || {}, assign: raw.assign || {},
  };
}

/* ================= motor da chave ================= */
function roundName(count, idx) {
  if (count === 1) return 'Final'; if (count === 2) return 'Semifinal';
  if (count === 4) return 'Quartas de final'; if (count === 8) return 'Oitavas de final';
  return `${idx + 1}ª rodada`;
}
const loserOf = x => x.w == null ? null : (x.w === x.a ? x.b : x.a);
function liveOf(D, x) {
  const L = D.live[x.k];
  if (!L || L.a !== x.a || L.b !== x.b) return null;
  const pts = Object.entries(L.pts || {}).map(([id, e]) => ({ id, ...e })).sort((p, q) => p.t - q.t || (p.id < q.id ? -1 : 1));
  let sa = 0, sb = 0; for (const e of pts) { if (e.s === 'a') sa += e.v; else sb += e.v; }
  return { sa, sb, pts };
}
function resolveMatch(D, x) {
  if (x.a === BYE && x.b === BYE) { x.bye = true; x.w = BYE; return; }
  if (x.a === BYE && x.b) { x.bye = true; x.w = x.b; return; }
  if (x.b === BYE && x.a) { x.bye = true; x.w = x.a; return; }
  if (x.a && x.b) {
    const r = D.results[x.k];
    if (r && r.a === x.a && r.b === x.b) { x.sa = r.sa; x.sb = r.sb; x.w = r.w; x.valid = true; }
    x.live = liveOf(D, x);
  }
}
function computeBracket(D) {
  if (!D || !D.slots.length) return null;
  const rounds = []; let cur = [], r = 0;
  for (let m = 0; m < D.slots.length / 2; m++) cur.push({ r: 0, m, k: `0-${m}`, a: D.slots[2 * m], b: D.slots[2 * m + 1], w: null });
  while (true) {
    cur.forEach(x => resolveMatch(D, x)); rounds.push(cur);
    if (cur.length === 1) break;
    const nx = [];
    for (let m = 0; m < cur.length / 2; m++) nx.push({ r: r + 1, m, k: `${r + 1}-${m}`, a: cur[2 * m].w ?? null, b: cur[2 * m + 1].w ?? null, w: null });
    cur = nx; r++;
  }
  let third = null;
  if (D.meta.third && rounds.length >= 2) {
    const semis = rounds[rounds.length - 2];
    const la = loserOf(semis[0]), lb = loserOf(semis[1]);
    if (la !== BYE && lb !== BYE) { third = { r: 'T', m: 0, k: '3rd', a: la, b: lb, w: null, third: true }; resolveMatch(D, third); }
  }
  let no = 0; const all = [];
  rounds.forEach((rd, i) => rd.forEach(x => { x.rname = roundName(rd.length, i); if (!x.bye) { x.no = ++no; all.push(x); } }));
  if (third) { const fin = all[all.length - 1]; third.rname = 'Disputa de 3º lugar'; third.no = fin.no; fin.no = ++no; all.push(third); }
  all.sort((p, q) => p.no - q.no);
  const ready = all.filter(x => x.a && x.b && x.w == null);
  ready.forEach(x => { x.table = D.assign[x.k] || null; });
  const final = rounds[rounds.length - 1][0];
  return { rounds, third, all, ready, final, champion: final.w || null };
}
// distribui os jogos prontos pelas mesas, mantendo quem já está numa mesa
function computeAssign(D, cur, prefer) {
  const B = computeBracket(D); if (!B) return null;
  cur = cur || {}; const out = {}, used = new Set(), T = D.meta.tables;
  for (const x of B.ready) { const t = cur[x.k]; if (t && t <= T && !used.has(t)) { out[x.k] = t; used.add(t); } }
  const free = []; if (prefer && prefer <= T && !used.has(prefer)) free.push(prefer);
  for (let t = 1; t <= T; t++) if (!used.has(t) && t !== prefer) free.push(t);
  for (const x of B.ready) { if (out[x.k]) continue; const t = free.shift(); if (!t) break; out[x.k] = t; }
  return Object.keys(out).length ? out : null;
}
const sameObj = (a, b) => JSON.stringify(Object.entries(a || {}).sort()) === JSON.stringify(Object.entries(b || {}).sort());
async function runAssign(D, prefer) {
  const want = computeAssign(D, D.assign, prefer);
  if (sameObj(want, D.assign)) return;
  await db.transaction(P('assign'), cur => computeAssign(D, cur, prefer));
}
// organizador: mantém mesas e remove resultados que deixaram de valer
let maintaining = false;
async function maintain() {
  if (!isAdmin() || maintaining || !R) return;
  maintaining = true;
  try {
    const B = computeBracket(R);
    if (B) {
      const valid = new Set(B.all.filter(x => x.valid).map(x => x.k));
      const keys = new Set(B.all.map(x => x.k));
      const upd = {};
      for (const k of Object.keys(R.results)) if (!valid.has(k)) upd[`results/${k}`] = null;
      for (const k of Object.keys(R.live)) { const x = B.all.find(m => m.k === k); if (!keys.has(k) || !x || R.live[k].a !== x.a || R.live[k].b !== x.b) upd[`live/${k}`] = null; }
      if (Object.keys(upd).length) await db.update(`rooms/${roomCode}`, upd);
      else await runAssign(R);
    }
  } finally { maintaining = false; }
}

/* ================= rotas ================= */
function parseRoute() {
  const h = location.hash.replace(/^#\/?/, '');
  const [path, q] = h.split('?');
  const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
  const params = new URLSearchParams(q || '');
  if (parts[0] === 'sala' && parts[1]) return { code: parts[1].toUpperCase(), view: parts[2] || '', arg: parts[3], adm: params.get('adm') };
  return { view: 'home' };
}
const go = path => { location.hash = '#/' + path; };
function onRoute() {
  route = parseRoute();
  if (route.adm) {
    const m = LS.get('dom-admin', {}); m[route.code] = route.adm; LS.set('dom-admin', m);
    history.replaceState(null, '', location.pathname + location.search + `#/sala/${route.code}${route.view ? '/' + route.view : ''}`);
    toast('Este aparelho agora é organizador da sala.');
  }
  if ((route.code || null) !== roomCode) {
    unsub?.(); unsub = null; R = null; missing = false; celebrated = null;
    roomCode = route.code || null;
    if (roomCode) {
      loading = true;
      unsub = db.listen(`rooms/${roomCode}`, v => {
        loading = false; R = norm(v); missing = !R;
        if (R) rememberRoom();
        render(); maintain();
      });
    }
  }
  window.scrollTo({ top: 0 });
  render();
}
function rememberRoom() {
  const list = LS.get('dom-recent', []).filter(x => x.code !== roomCode);
  list.unshift({ code: roomCode, name: R.meta.name, t: Date.now() });
  LS.set('dom-recent', list.slice(0, 8));
}

/* ================= render ================= */
function render() {
  if (busy) { pending = true; return; }
  const ae = document.activeElement;
  const keep = {};
  document.querySelectorAll('#app [data-keep]').forEach(el => { keep[el.id] = el.value; });
  const openDet = [...document.querySelectorAll('#app details[open]')].map(d => d.id);
  const focusId = ae && ae.id && $('#app').contains(ae) ? ae.id : null;
  const sel = focusId ? [ae.selectionStart, ae.selectionEnd] : null;

  document.title = R ? `${R.meta.name} · Sala ${roomCode}` : 'Torneio de Dominó';
  $('#title').textContent = R ? R.meta.name : 'Torneio de Dominó';
  document.body.classList.toggle('compact', currentView() === 'mesa');
  renderBar();
  $('#app').innerHTML = viewMain();

  for (const [id, v] of Object.entries(keep)) { const el = document.getElementById(id); if (el && v) el.value = v; }
  openDet.forEach(id => { const d = document.getElementById(id); if (d) d.open = true; });
  if (focusId) { const el = document.getElementById(focusId); if (el) { el.focus(); try { el.setSelectionRange(...sel); } catch {} } }
  renderTvCode();
}
function currentView() {
  if (!roomCode) return 'home';
  const v = route.view;
  if (v) return v;
  if (R && isAdmin() && R.stage !== 'bracket') return 'organizar';
  return 'chave';
}
function renderBar() {
  const bar = $('#roombar'), tabs = $('#tabs'), banner = $('#banner');
  banner.innerHTML = db.mode === 'local' ? `<div>Modo demonstração: o servidor em tempo real ainda não foi configurado, então a sala só funciona neste navegador.</div>` : '';
  if (!roomCode || !R) { bar.innerHTML = ''; tabs.innerHTML = ''; return; }
  const v = currentView();
  const st = db.mode === 'local' ? '<span class="live local"><i></i>local</span>' : connected ? '<span class="live"><i></i>ao vivo</span>' : '<span class="live off"><i></i>reconectando…</span>';
  bar.innerHTML = `<button class="code" data-act="share" title="Compartilhar"><small>Sala</small>${roomCode}</button>${st}${isAdmin() ? '<span class="live" style="opacity:.8">· organizador</span>' : ''}<span class="sp"></span>
    <button class="hbtn" data-act="share">Convidar</button><button class="hbtn" data-act="tv">Modo telão</button>
    <div class="menu" id="menu"><button class="hbtn" data-act="menu">Mais ▾</button><ul>
      ${isAdmin() ? '<li><button data-act="export">Baixar backup (.json)</button></li><li><button data-act="import">Restaurar backup…</button></li>' : ''}
      <li><button data-act="leave">Sair da sala</button></li></ul></div>`;
  const T = [['chave', 'Chave'], ['mesas', 'Mesas'], ['duplas', 'Duplas']];
  if (isAdmin()) T.push(['organizar', 'Organizar']);
  tabs.innerHTML = T.map(([k, l]) => `<a class="tab ${v === k || (v === 'mesa' && k === 'mesas') ? 'on' : ''}" href="#/sala/${roomCode}/${k}">${l}</a>`).join('');
}
function viewMain() {
  if (!roomCode) return viewHome();
  if (loading) return `<div class="panel">Conectando à sala ${esc(roomCode)}…</div>`;
  if (missing) return `<div class="panel"><h2>Sala ${esc(roomCode)} não encontrada</h2><p class="muted">Confira o código com o organizador.</p><a class="btn" href="#/">← Voltar</a></div>`;
  const v = currentView();
  if (v === 'organizar') return isAdmin() ? viewOrganize() : viewChave();
  if (v === 'mesas') return viewMesas();
  if (v === 'mesa') return viewScorer(+route.arg || 1);
  if (v === 'duplas') return viewDuplas();
  return viewChave();
}

/* ---------- início ---------- */
function viewHome() {
  const recent = LS.get('dom-recent', []), adm = LS.get('dom-admin', {});
  return `
  <section class="panel hero">
    <img src="assets/cartaz-600.webp" alt="Cartaz da Confraternização do Setor de Licitações e Contratos">
    <div><h2>Torneio de dominó da confraternização</h2>
    <p>O organizador cria a sala, sorteia as duplas e os confrontos. Todo mundo entra pelo link ou pelo código da sala e acompanha a chave e o placar das mesas ao vivo.</p></div>
  </section>
  <div class="home">
    <section class="panel">
      <h2>Entrar numa sala</h2>
      <p>Digite o código que o organizador passou.</p>
      <form id="joinForm" style="display:flex;gap:8px"><input id="joinCode" class="codein" maxlength="6" placeholder="ABC123" autocomplete="off" data-keep><button class="btn primary">Entrar</button></form>
    </section>
    <section class="panel">
      <h2>Criar um torneio</h2>
      <p>Você vira o organizador da sala neste aparelho.</p>
      <form id="createForm" style="display:flex;gap:8px"><input id="newName" placeholder="Torneio de Dominó" autocomplete="off" data-keep><button class="btn">Criar sala</button></form>
    </section>
  </div>
  ${recent.length ? `<section class="panel"><h2>Salas recentes</h2><ul class="recent">${recent.map(r => `<li><a href="#/sala/${esc(r.code)}">${esc(r.name)}${adm[r.code] ? '<em>organizador</em>' : ''}<span>${esc(r.code)}</span></a></li>`).join('')}</ul></section>` : ''}`;
}
async function createRoom(name) {
  let code;
  for (let i = 0; i < 6; i++) { code = randStr(6); if (!(await db.get(`rooms/${code}/meta`))) break; }
  const token = randStr(20, 'abcdefghijkmnpqrstuvwxyz23456789');
  await db.set(`rooms/${code}`, { meta: { name: name || 'Torneio de Dominó', target: 100, tables: 4, third: true, created: Date.now(), adminToken: token }, stage: 'setup' });
  const m = LS.get('dom-admin', {}); m[code] = token; LS.set('dom-admin', m);
  go(`sala/${code}/organizar`);
}

/* ---------- organizar ---------- */
function playersStatus() {
  const n = R.players.length;
  if (n < 4) return { ok: false, msg: `Adicione pelo menos 4 participantes (faltam ${4 - n}).` };
  if (n % 2) return { ok: false, odd: true, msg: `Número ímpar de participantes (${n}). Adicione mais um ou um coringa.` };
  return { ok: true, msg: `${n} participantes → ${n / 2} duplas.` };
}
const STAGES = [['setup', 'Participantes'], ['teams', 'Duplas'], ['draw', 'Confrontos']];
function reachable(s) {
  if (s === 'setup') return true;
  if (s === 'teams') return playersStatus().ok || R.teams.length > 0;
  if (s === 'draw') return R.teams.length > 0;
  if (s === 'bracket') return R.slots.length > 0;
}
function viewOrganize() {
  const stage = R.stage === 'bracket' ? 'draw' : R.stage;
  const steps = `<nav class="steps" style="padding:0 0 14px">${STAGES.map(([k, l], i) => `${i ? '<span class="sep">—</span>' : ''}<button class="step ${stage === k ? 'on' : ''} ${reachable(k) ? 'reach' : ''}" data-act="stage" data-s="${k}" ${reachable(k) && !busy ? '' : 'disabled'}><span>${i + 1}</span>${l}</button>`).join('')}</nav>`;
  return steps + ({ setup: viewSetup, teams: viewTeams, draw: viewDraw }[stage] || viewSetup)();
}
function viewSetup() {
  const locked = R.teams.length > 0, st = playersStatus(), M = R.meta;
  return `
  <section class="panel">
    <h2>Configuração</h2>
    <div class="grid3">
      <label>Nome do torneio<input id="f-name" data-f="name" value="${esc(M.name)}"></label>
      <label>Partida vai até (pontos)<input id="f-target" type="number" min="5" step="5" data-f="target" value="${M.target}"></label>
      <label>Mesas disponíveis<input id="f-tables" type="number" min="1" max="20" data-f="tables" value="${M.tables}"></label>
    </div>
    <label class="check"><input type="checkbox" data-f="third" ${M.third ? 'checked' : ''}> Ter disputa de 3º lugar</label>
  </section>
  <section class="panel">
    <h2>Participantes <span class="badge">${R.players.length}</span></h2>
    ${locked ? `<div class="notice"><span>As duplas já foram sorteadas, então a lista está travada.</span><button data-act="unlock" class="btn small">Liberar lista (apaga o sorteio)</button></div>` : `
      <form class="add" id="addForm"><input id="pname" placeholder="Nome do participante e Enter" autocomplete="off" data-keep><button class="btn">Adicionar</button></form>
      <details id="bulkDet"><summary>Colar uma lista de nomes (um por linha)</summary><textarea id="bulk" rows="6" placeholder="Ana&#10;Bruno&#10;Carla" data-keep></textarea><button class="btn small" data-act="bulk">Adicionar todos</button></details>`}
    ${R.players.length ? `<ul class="chips">${R.players.map((p, i) => `<li class="${locked ? 'locked' : ''}">${esc(p)}${locked ? '' : `<button data-act="rm" data-i="${i}" aria-label="Remover ${esc(p)}">×</button>`}</li>`).join('')}</ul>` : `<div class="empty">Nenhum participante ainda.</div>`}
    <p class="status ${st.ok ? 'ok' : 'warn'}">${st.msg} ${st.odd && !locked ? '<button class="btn small" data-act="joker">+ Coringa</button>' : ''}</p>
  </section>
  <div class="nav"><span></span><button class="btn primary" data-act="stage" data-s="teams" ${reachable('teams') ? '' : 'disabled'}>${locked ? 'Ver duplas →' : 'Ir para o sorteio das duplas →'}</button></div>`;
}
const teamCard = t => `<div class="team" id="t${t.id}"><div class="tnum">${t.id}</div><div class="tp"><span>${esc(t.p[0])}</span><span>${esc(t.p[1])}</span></div></div>`;
function viewTeams() {
  const has = R.teams.length > 0;
  return `
  <section class="panel">
    <h2>Sorteio das duplas</h2>
    <p class="muted">${R.players.length} participantes serão divididos aleatoriamente em ${Math.floor(R.players.length / 2)} duplas.</p>
    <div class="teams" id="teams">${has ? R.teams.map(teamCard).join('') : '<div class="empty">Clique em “Sortear duplas” para começar.</div>'}</div>
  </section>
  <div class="nav">
    <button class="btn ghost" data-act="stage" data-s="setup">← Participantes</button>
    <div>
      ${busy ? '<button class="btn" data-act="skip">Pular animação</button>' : `<button class="btn" data-act="drawTeams">${has ? 'Sortear de novo' : 'Sortear duplas'}</button>`}
      ${has && !busy ? '<button class="btn primary" data-act="stage" data-s="draw">Sortear confrontos →</button>' : ''}
    </div>
  </div>`;
}
function pairCard(a, b, i) {
  if (b === BYE) return `<div class="pair bye"><div class="ph">Chave ${i + 1}</div><div class="t"><b>Dupla ${a}</b><small>${esc(tPlayers(a))}</small></div><p class="muted" style="margin:6px 0 0;font-size:.85rem">Folga na 1ª rodada — avança direto</p></div>`;
  return `<div class="pair"><div class="ph">Chave ${i + 1}</div><div class="vs"><div class="t"><b>Dupla ${a}</b><small>${esc(tPlayers(a))}</small></div><em>×</em><div class="t"><b>Dupla ${b}</b><small>${esc(tPlayers(b))}</small></div></div></div>`;
}
function viewDraw() {
  const has = R.slots.length > 0, n = R.teams.length;
  let size = 2; while (size < n) size *= 2;
  const byes = size - n, pairs = [];
  for (let m = 0; m < R.slots.length / 2; m++) pairs.push(pairCard(R.slots[2 * m], R.slots[2 * m + 1], m));
  return `
  <section class="panel">
    <h2>Sorteio dos confrontos</h2>
    <p class="muted">${n} duplas no mata-mata. ${byes ? `Como ${n} não fecha uma chave completa, ${byes} dupla${byes > 1 ? 's' : ''} sorteada${byes > 1 ? 's' : ''} ganha${byes > 1 ? 'm' : ''} folga na 1ª rodada.` : 'A chave fecha certinho, sem folgas.'}</p>
    <div class="pairs" id="pairs">${has ? pairs.join('') : '<div class="empty">Clique em “Sortear confrontos”.</div>'}</div>
  </section>
  <div class="nav">
    <button class="btn ghost" data-act="stage" data-s="teams">← Duplas</button>
    <div>
      ${busy ? '<button class="btn" data-act="skip">Pular animação</button>' : `<button class="btn" data-act="drawSlots">${has ? 'Sortear de novo' : 'Sortear confrontos'}</button>`}
      ${has && !busy ? `<a class="btn primary" href="#/sala/${roomCode}/chave">Ver a chave →</a>` : ''}
    </div>
  </div>`;
}

/* ---------- chave ---------- */
function rowHtml(x, side) {
  const id = x[side];
  if (id == null) return `<div class="row tbd"><div class="nm">A definir</div></div>`;
  if (id === BYE) return `<div class="row tbd"><div class="nm">folga</div></div>`;
  const cls = x.w == null ? '' : (x.w === id ? 'win' : 'lose');
  let sc = side === 'a' ? x.sa : x.sb, lv = false;
  if (x.w == null && x.live) { sc = side === 'a' ? x.live.sa : x.live.sb; lv = true; }
  return `<div class="row ${cls}"><div class="nm"><b>Dupla ${id}</b><small>${esc(tPlayers(id))}</small></div><div class="sc ${lv ? 'lv' : ''}">${sc ?? ''}</div></div>`;
}
function matchCard(x) {
  if (x.bye) return `<div class="match byem"><div class="mh"><span>Folga</span></div>${rowHtml(x, 'a')}${rowHtml(x, 'b')}</div>`;
  const ready = x.a && x.b && x.w == null;
  const clickable = isAdmin() && x.a && x.b;
  let right = '';
  if (ready) right = x.table ? `<span class="tag">Mesa ${x.table}</span>${x.live ? ' <span class="lvdot">● ao vivo</span>' : ''}` : 'Na fila';
  else if (x.w != null) right = 'Encerrado';
  return `<div class="match ${ready ? 'ready' : ''} ${x.w != null ? 'done' : ''}" ${clickable ? `data-act="open" data-k="${x.k}" role="button" tabindex="0"` : ''}>
    <div class="mh"><span>Jogo ${x.no}</span><span>${right}</span></div>${rowHtml(x, 'a')}${rowHtml(x, 'b')}</div>`;
}
function champPanel(B) {
  if (!B.champion) return '';
  const vice = loserOf(B.final);
  let thirdTxt = '';
  if (B.third && B.third.w) thirdTxt = `<span>🥉 3º lugar: <b>Dupla ${B.third.w}</b> — ${esc(tPlayers(B.third.w))}</span>`;
  else if (!R.meta.third && B.rounds.length >= 2) { const s = B.rounds[B.rounds.length - 2].map(loserOf).filter(Boolean); if (s.length) thirdTxt = `<span>🥉 Semifinalistas: ${s.map(id => `<b>Dupla ${id}</b>`).join(' e ')}</span>`; }
  if (celebrated !== B.champion) { const first = celebrated !== null || true; celebrated = B.champion; if (first) setTimeout(confetti, 300); }
  return `<section class="panel champ"><img class="seal" src="assets/selo-confra-360.webp" alt=""><div class="trophy">🏆</div><h2>Campeões: Dupla ${B.champion}</h2><div class="names">${esc(tPlayers(B.champion))}</div>
    <div class="podium"><span>🥈 Vice: <b>Dupla ${vice}</b> — ${esc(tPlayers(vice))}</span>${thirdTxt}</div></section>`;
}
function tableCards(B, withBtn) {
  const T = R.meta.tables; let html = '';
  for (let t = 1; t <= T; t++) {
    const x = B ? B.ready.find(m => m.table === t) : null;
    if (!x) { html += `<div class="tcard"><h3>Mesa ${t}<small>livre</small></h3><div class="free">Aguardando jogo</div></div>`; continue; }
    const L = x.live || { sa: 0, sb: 0 }, tg = R.meta.target;
    const pa = Math.min(100, L.sa / tg * 100), pb = Math.min(100, L.sb / tg * 100);
    html += `<div class="tcard"><h3>Mesa ${t}<small>Jogo ${x.no} · ${x.rname}</small></h3>
      <div class="tscore"><div class="n"><b>Dupla ${x.a}</b><small>${esc(tPlayers(x.a))}</small></div><div class="pts">${L.sa}</div><div class="bar"><i style="width:${pa}%"></i></div>
      <div class="n"><b>Dupla ${x.b}</b><small>${esc(tPlayers(x.b))}</small></div><div class="pts">${L.sb}</div><div class="bar b"><i style="width:${pb}%"></i></div></div>
      ${withBtn ? `<a class="btn primary" href="#/sala/${roomCode}/mesa/${t}" style="text-align:center;text-decoration:none">Marcar pontos</a>` : ''}</div>`;
  }
  return html;
}
function viewChave() {
  const B = computeBracket(R);
  if (!B) return `<section class="panel"><h2>Aguardando o sorteio</h2><p class="muted">Assim que o organizador sortear as duplas e os confrontos, a chave aparece aqui automaticamente.</p>
    ${R.teams.length ? `<h2 style="margin-top:18px">Duplas sorteadas</h2><div class="teams">${R.teams.map(teamCard).join('')}</div>` : ''}</section>`;
  const waiting = B.ready.filter(x => !x.table);
  let html = champPanel(B);
  if (B.ready.length) {
    html += `<div class="tables">${tableCards(B, false)}</div>`;
    if (waiting.length) html += `<p class="qline">Na fila: ${waiting.map(x => `Jogo ${x.no} (Dupla ${x.a} × Dupla ${x.b})`).join(' · ')}</p>`;
  }
  html += `<div class="bracket">${B.rounds.map((rd, i) => `<div class="rcol"><h3>${roundName(rd.length, i)}</h3><div class="col">${rd.map(matchCard).join('')}</div></div>`).join('')}</div>`;
  if (B.third) html += `<div class="third"><h3>Disputa de 3º lugar</h3>${matchCard(B.third)}</div>`;
  if (isAdmin()) html += `<p class="qline">Partidas até ${R.meta.target} pontos. Como organizador, você pode tocar num jogo para lançar ou corrigir o resultado manualmente.</p>`;
  return html;
}
function viewMesas() {
  const B = computeBracket(R);
  if (!B) return `<section class="panel"><h2>Mesas</h2><p class="muted">As mesas aparecem quando a chave for sorteada.</p></section>`;
  const waiting = B.ready.filter(x => !x.table);
  return `${champPanel(B)}<div class="tables">${tableCards(B, true)}</div>
    ${waiting.length ? `<p class="qline">Na fila: ${waiting.map(x => `Jogo ${x.no} (Dupla ${x.a} × Dupla ${x.b})`).join(' · ')}</p>` : ''}
    <p class="qline">Quem estiver marcando os pontos de uma mesa toca em “Marcar pontos”. Quando o jogo termina, a próxima partida entra automaticamente na mesa.</p>`;
}
function viewDuplas() {
  if (!R.teams.length) return `<section class="panel"><h2>Duplas</h2><p class="muted">As duplas ainda não foram sorteadas.</p></section>`;
  const B = computeBracket(R); const out = new Set();
  if (B) B.all.forEach(x => { if (x.w != null && !x.third) { const l = loserOf(x); if (l) out.add(l); } });
  return `<section class="panel"><h2>Duplas <span class="badge">${R.teams.length}</span></h2><div class="teams">${R.teams.map(t => `<div class="team" style="${out.has(t.id) ? 'opacity:.55' : ''}"><div class="tnum">${t.id}</div><div class="tp"><span>${esc(t.p[0])}</span><span>${esc(t.p[1])}</span>${B && B.champion === t.id ? '<small>🏆 campeã</small>' : out.has(t.id) ? '<small class="muted">eliminada</small>' : B ? '<small style="color:var(--ok)">na disputa</small>' : ''}</div></div>`).join('')}</div></section>`;
}

/* ---------- marcador de pontos ---------- */
function viewScorer(t) {
  const B = computeBracket(R), T = R.meta.tables;
  t = Math.min(Math.max(1, t), T);
  const nav = `<div class="scorer-h">
    <a class="btn ghost" href="#/sala/${roomCode}/mesa/${t > 1 ? t - 1 : T}">‹ Mesa ${t > 1 ? t - 1 : T}</a>
    <h2>Mesa ${t}<small>${R.meta.name}</small></h2>
    <a class="btn ghost" href="#/sala/${roomCode}/mesa/${t < T ? t + 1 : 1}">Mesa ${t < T ? t + 1 : 1} ›</a></div>`;
  const x = B ? B.ready.find(m => m.table === t) : null;
  if (!x) {
    const txt = !B ? 'A chave ainda não foi sorteada.' : B.champion ? `O torneio acabou! Campeões: Dupla ${B.champion} (${esc(tPlayers(B.champion))}).` : 'Nenhum jogo nesta mesa agora. Assim que uma partida for liberada, ela aparece aqui sozinha.';
    return nav + `<div class="freebox"><h3>Mesa livre</h3><p class="muted">${txt}</p><a class="btn" href="#/sala/${roomCode}/mesas">Ver todas as mesas</a></div>`;
  }
  const L = x.live || { sa: 0, sb: 0, pts: [] }, tg = R.meta.target;
  const done = L.sa >= tg || L.sb >= tg;
  const wSide = done ? (L.sa >= tg ? 'a' : 'b') : null;
  const side = s => {
    const id = x[s], tot = s === 'a' ? L.sa : L.sb, other = s === 'a' ? L.sb : L.sa;
    return `<div class="side ${s} ${tot > other ? 'lead' : ''}">
      <div class="who"><b>Dupla ${id}</b><small>${esc(tPlayers(id))}</small></div>
      <div class="total">${tot}<small>${done ? (wSide === s ? 'venceu!' : '') : `faltam ${Math.max(0, tg - tot)}`}</small></div>
      <div class="pad">${POINTS.map(v => `<button data-act="pt" data-k="${x.k}" data-s="${s}" data-v="${v}" ${done ? 'disabled' : ''}>+${v}</button>`).join('')}
      <button class="other" data-act="ptOther" data-k="${x.k}" data-s="${s}" ${done ? 'disabled' : ''}>outro valor…</button></div></div>`;
  };
  return nav + `
    <p class="qline" style="text-align:center;margin:0 0 12px">Jogo ${x.no} · ${x.rname} · até ${tg} pontos</p>
    ${done ? `<div class="winbanner">🎉 Dupla ${x[wSide]} chegou a ${wSide === 'a' ? L.sa : L.sb} pontos!<br><button class="btn" data-act="finish" data-k="${x.k}">Encerrar partida — Dupla ${x[wSide]} avança</button></div>` : ''}
    <div class="sides">${side('a')}${side('b')}</div>
    <div class="hist"><b>Lançamentos:</b><div class="chipsl">${L.pts.length ? L.pts.slice(-14).map(e => `<span class="${e.s}">+${e.v} D${x[e.s]}</span>`).join('') : '<span class="muted" style="border:0;background:none">nenhum ainda</span>'}</div>
      <button class="btn small" data-act="undo" data-k="${x.k}" ${L.pts.length ? '' : 'disabled'}>↶ Desfazer último</button></div>`;
}
function matchByKey(k) { const B = computeBracket(R); return B && B.all.find(m => m.k === k); }
async function addPoints(k, s, v) {
  const x = matchByKey(k); if (!x || x.w != null) return;
  const L = R.live[k], key = db.newKey(P(`live/${k}/pts`));
  const entry = { s, v, t: Date.now() };
  navigator.vibrate?.(15);
  if (!L || L.a !== x.a || L.b !== x.b) await db.set(P(`live/${k}`), { a: x.a, b: x.b, pts: { [key]: entry } });
  else await db.update(P(`live/${k}`), { [`pts/${key}`]: entry });
}
async function saveResult(x, w, sa, sb) {
  const res = { a: x.a, b: x.b, w, at: Date.now() };
  if (sa != null) res.sa = sa; if (sb != null) res.sb = sb;
  await db.set(P(`results/${x.k}`), res);
  await runAssign({ ...R, results: { ...R.results, [x.k]: res } }, x.table);
}

/* ---------- ações do organizador ---------- */
async function addPlayers(names) {
  const list = R.players.slice(); let dup = 0;
  for (let n of names) {
    n = n.trim().replace(/\s+/g, ' '); if (!n) continue;
    if (list.some(p => p.toLowerCase() === n.toLowerCase())) { dup++; continue; }
    list.push(n);
  }
  if (dup) toast(`${dup} nome${dup > 1 ? 's' : ''} repetido${dup > 1 ? 's' : ''} ignorado${dup > 1 ? 's' : ''}.`);
  await db.set(P('players'), list);
}
const clearDraws = () => ({ teams: null, slots: null, results: null, live: null, assign: null });
async function rollText(els, pool, finals) {
  for (let k = 0; k < 14 && !skip; k++) { els.forEach(e => e.textContent = pool[rnd(pool.length)]); await sleep(55); }
  els.forEach((e, i) => e.textContent = finals[i]);
  if (!skip) await sleep(220);
}
async function drawTeams() {
  if (R.slots.length && !confirm('Sortear as duplas de novo apaga os confrontos e todos os resultados. Continuar?')) return;
  const sh = shuffle(R.players), teams = [];
  for (let i = 0; i + 1 < sh.length; i += 2) teams.push({ id: i / 2 + 1, p: [sh[i], sh[i + 1]] });
  const pool = R.players.slice();
  R.teams = []; R.slots = []; skip = false; render(); busy = true;
  $('#app').querySelector('.nav > div').innerHTML = '<button class="btn" data-act="skip">Pular animação</button>';
  $('#teams').innerHTML = teams.map(t => `<div class="team rolling" id="t${t.id}"><div class="tnum">${t.id}</div><div class="tp"><span>…</span><span>…</span></div></div>`).join('');
  for (const t of teams) {
    const el = $('#t' + t.id); if (!el) break;
    el.scrollIntoView({ block: 'nearest', behavior: skip ? 'auto' : 'smooth' });
    await rollText([...el.querySelectorAll('.tp span')], pool, t.p);
    el.classList.remove('rolling'); el.classList.add('revealed');
  }
  busy = false;
  await db.update(`rooms/${roomCode}`, { ...clearDraws(), teams, stage: 'teams' });
  render();
}
async function drawSlots() {
  if (Object.keys(R.results).length && !confirm('Sortear os confrontos de novo apaga todos os resultados já lançados. Continuar?')) return;
  const ids = shuffle(R.teams.map(t => t.id)), n = ids.length;
  let size = 2; while (size < n) size *= 2;
  const M = size / 2, Bn = size - n, byeIdx = new Set();
  for (let i = 0; i < Bn; i++) byeIdx.add(Math.floor(i * M / Bn));
  const slots = []; let k = 0;
  for (let m = 0; m < M; m++) { if (byeIdx.has(m)) slots.push(ids[k++], BYE); else slots.push(ids[k++], ids[k++]); }
  R.slots = []; skip = false; render(); busy = true;
  $('#app').querySelector('.nav > div').innerHTML = '<button class="btn" data-act="skip">Pular animação</button>';
  const labels = R.teams.map(t => `Dupla ${t.id}`);
  $('#pairs').innerHTML = Array.from({ length: M }, (_, m) => `<div class="pair" id="p${m}"><div class="ph">Chave ${m + 1}</div><div class="vs"><div class="t"><b>…</b></div><em>×</em><div class="t"><b>…</b></div></div></div>`).join('');
  for (let m = 0; m < M; m++) {
    const el = $('#p' + m); if (!el) break;
    el.scrollIntoView({ block: 'nearest', behavior: skip ? 'auto' : 'smooth' });
    const a = slots[2 * m], b = slots[2 * m + 1];
    await rollText([...el.querySelectorAll('.t b')], labels, [`Dupla ${a}`, b === BYE ? 'Folga' : `Dupla ${b}`]);
    el.outerHTML = pairCard(a, b, m);
    $('#pairs').children[m]?.classList.add('revealed');
  }
  busy = false;
  const D = { ...R, slots, results: {}, live: {}, assign: {} };
  await db.update(`rooms/${roomCode}`, { slots, results: null, live: null, assign: computeAssign(D, {}), stage: 'bracket' });
  render();
}
function openResult(k) {
  const x = matchByKey(k); if (!x || !x.a || !x.b) return;
  let win = x.w;
  const lsa = x.w == null && x.live ? x.live.sa : x.sa, lsb = x.w == null && x.live ? x.live.sb : x.sb;
  const body = $('#dlgBody');
  body.innerHTML = `<h3>Jogo ${x.no} · ${x.rname}</h3><p class="muted">Lançamento manual do organizador. Digite os pontos ou toque na dupla vencedora.</p>
    <div class="res">
      <button type="button" class="pick" data-side="a"><b>Dupla ${x.a}</b><small>${esc(tPlayers(x.a))}</small></button><input type="number" min="0" inputmode="numeric" id="sa" value="${lsa ?? ''}">
      <button type="button" class="pick" data-side="b"><b>Dupla ${x.b}</b><small>${esc(tPlayers(x.b))}</small></button><input type="number" min="0" inputmode="numeric" id="sb" value="${lsb ?? ''}">
    </div>
    <div class="dlf"><div>${x.w != null ? '<button class="btn small ghost" id="clr" style="color:var(--red)">Reabrir jogo</button>' : ''}</div>
      <div><button class="btn" id="cnl">Cancelar</button><button class="btn primary" id="sv">Salvar</button></div></div>`;
  const paint = () => body.querySelectorAll('.pick').forEach(p => p.classList.toggle('on', win != null && x[p.dataset.side] === win));
  const fromScore = () => { const a = $('#sa').value, b = $('#sb').value; if (a !== '' && b !== '' && +a !== +b) { win = +a > +b ? x.a : x.b; paint(); } };
  paint(); fromScore();
  body.querySelectorAll('.pick').forEach(p => p.onclick = () => { win = x[p.dataset.side]; paint(); });
  $('#sa').oninput = fromScore; $('#sb').oninput = fromScore;
  const dlg = $('#dlg');
  const hasLater = () => Object.keys(R.results).some(key => key !== k && (key === '3rd' || (x.r !== 'T' && +key.split('-')[0] > x.r)));
  $('#cnl').onclick = () => dlg.close();
  if ($('#clr')) $('#clr').onclick = async () => {
    if (hasLater() && !confirm('Reabrir este jogo também desfaz os jogos seguintes que dependem dele. Continuar?')) return;
    dlg.close(); await db.remove(P(`results/${k}`));
  };
  $('#sv').onclick = async () => {
    const sa = $('#sa').value === '' ? null : +$('#sa').value, sb = $('#sb').value === '' ? null : +$('#sb').value;
    if (win == null) { toast('Escolha a dupla vencedora.'); return; }
    if (sa != null && sb != null) {
      if (sa === sb) { toast('Placar empatado — ajuste os pontos.'); return; }
      if ((sa > sb ? x.a : x.b) !== win) { toast('O placar não bate com a dupla vencedora.'); return; }
    }
    if (x.w != null && x.w !== win && hasLater() && !confirm('Trocar o vencedor desfaz os jogos seguintes que dependem deste. Continuar?')) return;
    dlg.close(); await saveResult(x, win, sa, sb); toast(`Dupla ${win} avança!`);
  };
  dlg.showModal();
}

/* ---------- compartilhar / telão ---------- */
const roomUrl = () => `${location.origin}${location.pathname}#/sala/${roomCode}`;
function qrSvg(text, cell = 4) {
  if (typeof window.qrcode !== 'function') return '';
  const q = window.qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag({ cellSize: cell, margin: 2, scalable: true });
}
function share() {
  const url = roomUrl();
  const admUrl = isAdmin() ? `${url}?adm=${R.meta.adminToken}` : '';
  $('#dlgBody').innerHTML = `<h3>Convidar participantes</h3>
    <p class="muted">Mande o link no grupo ou mostre o QR code. Quem entrar acompanha tudo ao vivo e pode marcar pontos nas mesas.</p>
    <div class="sharebox"><div class="qr">${qrSvg(url)}</div><div><div class="muted" style="font-size:.8rem;font-weight:700">CÓDIGO DA SALA</div><div class="bigcode">${roomCode}</div></div></div>
    <label>Link da sala<input id="shareUrl" readonly value="${esc(url)}"></label>
    ${admUrl ? `<label>Link de organizador (só para outro aparelho seu — não mande no grupo)<input id="admUrl" readonly value="${esc(admUrl)}"></label>` : ''}
    <div class="dlf"><span></span><div><button class="btn" id="cnl">Fechar</button><button class="btn primary" id="cp">Copiar link da sala</button></div></div>`;
  $('#cnl').onclick = () => $('#dlg').close();
  $('#cp').onclick = async () => { try { await navigator.clipboard.writeText(url); } catch { $('#shareUrl').select(); document.execCommand('copy'); } toast('Link copiado!'); };
  $('#dlg').showModal();
}
function renderTvCode() {
  const el = $('#tvcode');
  el.innerHTML = roomCode && document.body.classList.contains('tv') ? `<div class="qr">${qrSvg(roomUrl(), 3)}</div><div><div class="muted" style="font-size:.75rem;font-weight:700">ENTRE NA SALA</div><b>${roomCode}</b></div>` : '';
}
function confetti() {
  const colors = ['#f5c21b', '#11622a', '#1f7fd8', '#7b3f16', '#ffffff', '#f5c21b'];
  for (let i = 0; i < 110; i++) {
    const c = document.createElement('div'); c.className = 'confetti';
    c.style.left = Math.random() * 100 + 'vw'; c.style.background = colors[i % colors.length];
    c.style.animationDuration = (2.4 + Math.random() * 2.4) + 's'; c.style.animationDelay = (Math.random() * .8) + 's';
    document.body.appendChild(c); setTimeout(() => c.remove(), 6000);
  }
}
function exportJson() {
  const data = { ...R, meta: { ...R.meta, adminToken: undefined }, code: roomCode };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `torneio-${roomCode}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ================= eventos ================= */
document.addEventListener('click', async e => {
  const menu = $('#menu');
  if (menu && !e.target.closest('#menu')) menu.classList.remove('open');
  const el = e.target.closest('[data-act]'); if (!el || el.disabled) return;
  const act = el.dataset.act;
  if (busy && !['skip', 'tv'].includes(act)) return;
  const admin = isAdmin();
  switch (act) {
    case 'stage': if (admin && reachable(el.dataset.s)) await db.set(P('stage'), el.dataset.s); window.scrollTo({ top: 0 }); break;
    case 'rm': if (admin) { const l = R.players.slice(); l.splice(+el.dataset.i, 1); await db.set(P('players'), l); } break;
    case 'bulk': if (admin) { await addPlayers($('#bulk').value.split(/\r?\n|;|,/)); $('#bulk').value = ''; } break;
    case 'joker': if (admin) { let n = 'Coringa', i = 2; while (R.players.includes(n)) n = 'Coringa ' + i++; await addPlayers([n]); } break;
    case 'unlock': if (admin && confirm('Liberar a lista apaga o sorteio das duplas, dos confrontos e todos os resultados. Continuar?')) await db.update(`rooms/${roomCode}`, { ...clearDraws(), stage: 'setup' }); break;
    case 'drawTeams': if (admin) drawTeams(); break;
    case 'drawSlots': if (admin) drawSlots(); break;
    case 'skip': skip = true; break;
    case 'open': if (admin) openResult(el.dataset.k); break;
    case 'pt': addPoints(el.dataset.k, el.dataset.s, +el.dataset.v); break;
    case 'ptOther': { const v = parseInt(prompt('Quantos pontos?'), 10); if (v > 0 && v <= 500) addPoints(el.dataset.k, el.dataset.s, v); } break;
    case 'undo': {
      const x = matchByKey(el.dataset.k); const last = x?.live?.pts.at(-1);
      if (last) await db.remove(P(`live/${x.k}/pts/${last.id}`));
    } break;
    case 'finish': {
      const x = matchByKey(el.dataset.k); if (!x || !x.live) return;
      const tg = R.meta.target, w = x.live.sa >= tg ? x.a : x.live.sb >= tg ? x.b : null; if (!w) return;
      el.disabled = true; await saveResult(x, w, x.live.sa, x.live.sb); toast(`Dupla ${w} avança!`);
    } break;
    case 'share': share(); break;
    case 'tv':
      document.body.classList.toggle('tv');
      if (document.body.classList.contains('tv')) { if (roomCode && !['chave', 'mesas'].includes(currentView())) go(`sala/${roomCode}/chave`); document.documentElement.requestFullscreen?.().catch(() => {}); }
      else if (document.fullscreenElement) document.exitFullscreen();
      render(); break;
    case 'menu': menu.classList.toggle('open'); break;
    case 'export': exportJson(); break;
    case 'import': $('#fileIn').click(); break;
    case 'leave': go(''); break;
  }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && document.body.classList.contains('tv')) { document.body.classList.remove('tv'); render(); }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.match[data-act]')) { e.preventDefault(); openResult(e.target.dataset.k); }
});
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && document.body.classList.contains('tv')) { document.body.classList.remove('tv'); render(); } });
document.addEventListener('submit', async e => {
  e.preventDefault();
  const id = e.target.id;
  if (id === 'addForm') { const i = $('#pname'); const v = i.value; i.value = ''; await addPlayers([v]); $('#pname')?.focus(); }
  if (id === 'joinForm') { const c = $('#joinCode').value.trim().toUpperCase(); if (c.length >= 4) go(`sala/${c}`); }
  if (id === 'createForm') { const btn = e.target.querySelector('button'); btn.disabled = true; try { await createRoom($('#newName').value.trim()); } catch (err) { btn.disabled = false; alert('Não foi possível criar a sala: ' + err.message); } }
});
document.addEventListener('change', async e => {
  const f = e.target.dataset.f; if (!f || !isAdmin()) return;
  let v;
  if (f === 'third') v = e.target.checked;
  else if (f === 'target') v = Math.max(5, parseInt(e.target.value) || 100);
  else if (f === 'tables') v = Math.min(20, Math.max(1, parseInt(e.target.value) || 1));
  else v = e.target.value.trim() || 'Torneio de Dominó';
  await db.set(P(`meta/${f}`), v);
});
$('#fileIn').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = ''; if (!file || !isAdmin()) return;
  try {
    const d = JSON.parse(await file.text());
    if (!Array.isArray(d.players)) throw new Error();
    if (!confirm('Restaurar este backup substitui os dados desta sala. Continuar?')) return;
    await db.set(`rooms/${roomCode}`, { meta: { ...d.meta, adminToken: R.meta.adminToken }, stage: d.stage || 'setup', players: d.players, teams: d.teams || null, slots: d.slots || null, results: d.results || null, live: d.live || null, assign: d.assign || null });
    toast('Backup restaurado.');
  } catch { alert('Arquivo de backup inválido.'); }
});
window.addEventListener('hashchange', onRoute);
onRoute();
