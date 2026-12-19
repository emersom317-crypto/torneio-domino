// Regras da chave, sem tela nem rede. O servidor (supabase/schema.sql) aplica as mesmas.
export const BYE = 0;
const arr = v => Array.isArray(v) ? v.filter(x => x !== undefined) : (v && typeof v === 'object' ? Object.values(v) : []);
const num = v => v == null ? null : Number(v);

export function norm(raw) {
  if (!raw || !raw.meta) return null;
  const M = raw.meta;
  return {
    meta: { name: String(M.name || 'Torneio de Dominó'), target: num(M.target) || 100, tables: num(M.tables) || 4, third: M.third !== false },
    stage: raw.stage || 'setup',
    players: arr(raw.players).map(String),
    teams: arr(raw.teams).map(t => ({ id: num(t.id), p: arr(t.p).map(String) })),
    slots: arr(raw.slots).map(num),
    results: mapObj(raw.results, r => ({ ...r, a: num(r.a), b: num(r.b), w: num(r.w), sa: num(r.sa), sb: num(r.sb) })),
    live: mapObj(raw.live, l => ({ a: num(l.a), b: num(l.b), pts: mapObj(l.pts, e => ({ s: e.s === 'a' ? 'a' : 'b', v: num(e.v), t: num(e.t) })) })),
    assign: mapObj(raw.assign, num),
  };
}
const mapObj = (o, fn) => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, fn(v)]));

/* ================= motor da chave ================= */
export function roundName(count, idx) {
  if (count === 1) return 'Final'; if (count === 2) return 'Semifinal';
  if (count === 4) return 'Quartas de final'; if (count === 8) return 'Oitavas de final';
  return `${idx + 1}ª rodada`;
}
export const loserOf = x => x.w == null ? null : (x.w === x.a ? x.b : x.a);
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
export function computeBracket(D) {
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

// remove o que deixou de valer e distribui os jogos prontos pelas mesas
export function settle(D, prefer) {
  const B = computeBracket(D);
  if (!B) return { ...D, results: {}, live: {}, assign: {} };
  const results = {}, live = {}, assign = {}, used = new Set(), T = D.meta.tables;
  for (const x of B.all) {
    if (x.valid) results[x.k] = D.results[x.k];
    if (x.live) live[x.k] = D.live[x.k];
  }
  for (const x of B.ready) { const t = D.assign[x.k]; if (t >= 1 && t <= T && !used.has(t)) { assign[x.k] = t; used.add(t); } }
  const free = [];
  for (let t = 1; t <= T; t++) if (!used.has(t)) t === prefer ? free.unshift(t) : free.push(t);
  for (const x of B.ready) if (!assign[x.k] && free.length) assign[x.k] = free.shift();
  return { ...D, results, live, assign };
}
