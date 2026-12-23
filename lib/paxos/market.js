'use strict';

// The stablecoin market behind /paxos (GET /api/stablecoins, docs/paxos-dashboard.md "Market payload"):
// supply of the largest US dollar stablecoins, the largest chains and the other currencies, issuer income
// and on-chain activity. Everything is public and keyless (DefiLlama, Coin Metrics community).
//
//   collectMarket()  every upstream request, through http.js (timeouts, never throws) and the TTL cache
//   buildMarket()    pure: raw responses in, schemaVersion 1 payload out (no clock)
//   marketPayload()  both, with a module-scope memo (at most one rebuild per REUSE_MS and instance)
//
// Three rules keep a data artefact from reading as a trend:
// - Changes are token flows. A coin's history is its native supply valued at today's price, so a 0.1%
//   wobble in the price of a $170B coin is not a $170M redemption.
// - Gaps are carried. DefiLlama's history of a coin sometimes stops for days or months and then resumes
//   (its totals drop and jump with it). The last value is carried across the gap in the coin, in the market
//   total and in the chain totals, and the payload names the gap (notes).
// - Steps are named. A one-day move that is large for the series (a tracking start, a coverage change or a
//   real mint: the data cannot say which) is reported as `step`, so the page can say how much of a change
//   happened on one day.
//
// The market total reconciles by construction: total = sum of the tracked coins + rest, on every day.

const { createClient, keepRows, slim } = require('./sources');
const { shared: sharedCache, TTL } = require('./cache');
const { helpers: H } = require('./detectors');
const R = require('./registry');

const DAY = 86400;
const LLAMA = 'https://stablecoins.llama.fi';
const API = 'https://api.llama.fi';
const CM = 'https://community-api.coinmetrics.io/v4';
const USD = 'peggedUSD';
const TOP_COINS = 30; // about 98% of the market; the rest is one line
const TOP_CHAINS = 24;
const DAILY_DAYS = 400; // daily points kept per series; the full history is weekly
const WINDOWS = [['d7', 7], ['d30', 30], ['d90', 90], ['d365', 365]];
const HOLD_USD = 5e6; // a chain where the issuer's coins hold this much is always included
const MIN_CHAIN = 1e7; // (a chain whose list total is only dead coins has almost nothing in the live history)
const GAP_SHARE = 0.001; // a gap worth this share of the market is also repaired in the chain totals
const MAX_GAP_DETAILS = 3; // (each needs the coin's per-chain history, a 1-20 MB response)
const REUSE_MS = 15 * 60e3;
const CACHE = { sMaxAge: 1800, staleWhileRevalidate: 86400, staleIfError: 86400 };
const FEE_CATEGORY = 'Stablecoin Issuer'; // DefiLlama's fee category for reserve-backed issuers
// Coin Metrics asset ids are "{ticker}_{suffix}"; the suffixes with activity data, as DefiLlama chain names.
const CM_CHAINS = { eth: 'Ethereum', trx: 'Tron', avaxc: 'Avalanche', sol: 'Solana', base: 'Base' };

const SOURCES = [
  { id: 'llama-list', label: 'DefiLlama stablecoins', host: 'stablecoins.llama.fi', kind: 'supply', cadenceHours: 1 },
  { id: 'llama-market', label: 'DefiLlama supply history', host: 'stablecoins.llama.fi', kind: 'market', cadenceHours: 24 },
  { id: 'llama-fees', label: 'DefiLlama issuer fee model', host: 'api.llama.fi', kind: 'economics', cadenceHours: 24 },
  { id: 'coinmetrics', label: 'Coin Metrics community', host: 'community-api.coinmetrics.io', kind: 'usage', cadenceHours: 24 },
];
const CORE = new Set(['llama-list', 'llama-market']);

const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const dayOf = (t) => Math.floor(Number(t) / DAY) * DAY;
const iso = (t) => new Date(t * 1000).toISOString().slice(0, 10);
const sig = (d) => (x) => (isNum(x) ? Number(x.toPrecision(d)) + 0 : null);
const s6 = sig(6), s4 = sig(4);
const r0 = (x) => (isNum(x) ? Math.round(x) + 0 : null);
const lc = (s) => String(s || '').trim().toLowerCase();
const okId = (id) => /^\d+$/.test(String(id));
const pegVal = (o, peg = USD) => (isObj(o) && isNum(o[peg]) ? o[peg] : null);

// ---------- response transforms (type-checked and slimmed before anything is cached) ----------
const slimIssuers = (j, ctx) => {
  if (!isObj(j)) throw new Error('not an object');
  // Every protocol row is well-formed or not our business: only the issuer category is kept.
  const rows = (Array.isArray(j.protocols) ? j.protocols : []).filter((p) => isObj(p) && p.category === FEE_CATEGORY);
  return keepRows(rows, (p) => (typeof p.name === 'string' && isNum(p.total30d) ? { name: p.name, slug: typeof p.slug === 'string' ? p.slug : null, d30: p.total30d, prev30: isNum(p.total60dto30d) ? p.total60dto30d : null, y1: isNum(p.total1y) ? p.total1y : null } : null), 'issuers', ctx);
};
const slimCatalog = (j, ctx) => keepRows(isObj(j) ? j.data : null, (x) => (isObj(x) && typeof x.asset === 'string' ? x.asset : null), 'catalog', ctx);
const slimActivity = (j, ctx) => {
  const by = {};
  for (const r of keepRows(isObj(j) ? j.data : null, (x) => {
    const t = isObj(x) && typeof x.time === 'string' ? Date.parse(x.time) / 1000 : NaN;
    const v = isObj(x) && x.AdrActCnt !== null && x.AdrActCnt !== undefined ? Number(x.AdrActCnt) : NaN;
    return typeof x.asset === 'string' && Number.isFinite(t) && Number.isFinite(v) ? [x.asset, dayOf(t), v] : null;
  }, 'activity rows', ctx)) (by[r[0]] = by[r[0]] || []).push([r[1], r[2]]);
  return by;
};
const lastDate = (rows) => {
  const ts = (Array.isArray(rows) ? rows : []).map((r) => r.date).filter(isNum);
  return ts.length ? Math.max(...ts) * 1000 : null;
};

// ---------- selection (shared by the collector and the model) ----------
const usdOf = (e, o = e.circulating) => { const n = pegVal(o); return n === null ? null : n * (isNum(e.price) && e.price > 0.5 && e.price < 1.5 ? e.price : 1); };
const livePeg = (list, peg = USD) => ((list && list.peggedAssets) || []).filter((e) => e.pegType === peg && !e.deadFrom && okId(e.id));
// The issuer's coins: the assets DefiLlama's fee adapter for the issuer names (registry.js feeLabelNames),
// plus the ones that adapter has no label for (the Paxos build finds those on CoinGecko and in the docs).
const UNLABELLED = new Set(['paxos-standard']); // USDP, by CoinGecko id (its ticker is shared with another coin)
const RETIRED = new Set(['binance-usd']); // BUSD: issuance ended in 2023, so it is not part of the issuer's live supply
function issuerIds(list, fees) {
  const names = new Set(R.feeLabelNames(fees).map(lc));
  return new Set(livePeg(list).filter((e) => (names.has(lc(e.name)) || UNLABELLED.has(e.gecko_id)) && !RETIRED.has(e.gecko_id)).map((e) => String(e.id)));
}
// The largest coins now or a month ago (so a coin that just collapsed is still shown), plus the issuer's.
function pickCoins(list, issuer) {
  const size = (e) => Math.max(usdOf(e) || 0, usdOf(e, e.circulatingPrevMonth) || 0);
  const rows = livePeg(list).filter((e) => size(e) > 0).sort((a, b) => size(b) - size(a));
  const top = rows.slice(0, TOP_COINS);
  return [...top, ...rows.filter((e) => issuer.has(String(e.id)) && !top.includes(e))];
}
function pickChains(list, issuer) {
  const rows = ((list && list.chains) || []).map((c) => ({ name: c.name, usd: pegVal(c.totalCirculatingUSD) || 0 })).filter((c) => c.usd > 0).sort((a, b) => b.usd - a.usd);
  const held = new Map();
  for (const e of livePeg(list)) if (issuer.has(String(e.id))) for (const [chain, cc] of Object.entries(e.chainCirculating || {})) {
    held.set(chain, (held.get(chain) || 0) + Math.max(pegVal(cc.current) || 0, pegVal(cc.circulatingPrevMonth) || 0));
  }
  const top = rows.slice(0, TOP_CHAINS);
  return [...top, ...rows.slice(TOP_CHAINS).filter((c) => (held.get(c.name) || 0) >= HOLD_USD)].map((c) => c.name);
}

// ---------- series ----------
// {t0, v[]}: contiguous days from t0; null = no observation.
const at = (s, t) => { if (!s) return null; const i = Math.round((t - s.t0) / DAY); return i >= 0 && i < s.v.length ? s.v[i] : null; };
const rowsToMap = (rows, pick) => { const m = new Map(); for (const r of rows || []) { const x = pick(r); if (x !== null) m.set(dayOf(r.date), x); } return m; };
// Contiguous series to `end`; missing days carry the last value and are listed as gaps. A gap still open at
// `end` is `open` (the history stopped), which the totals must not repair: nothing says the coin came back.
function carried(map, end) {
  const days = [...map.keys()].filter((t) => t <= end).sort((a, b) => a - b);
  const first = days.find((t) => map.get(t) > 0);
  if (first === undefined) return null;
  const v = [], gaps = [];
  let prev = null, gap = null;
  for (let t = first; t <= end; t += DAY) {
    const x = map.has(t) ? map.get(t) : null;
    if (x === null) {
      if (!gap) gaps.push((gap = { from: t, to: t, value: prev }));
      gap.to = t;
    } else {
      gap = null;
      prev = x;
    }
    v.push(prev);
  }
  for (const g of gaps) g.open = g.to === end;
  return { t0: first, v, gaps };
}
// Daily tail plus the whole history weekly (both end on the series' last day), in millions of USD: to the
// nearest $0.1M ($10K below $1B) daily and $1M ($0.1M below $1B) weekly.
const millions = (d) => (x) => (isNum(x) ? Number((x / 1e6).toFixed(d)) + 0 : null);
function compact(s) {
  if (!s || !s.v.length) return { daily: null, weekly: null };
  const big = s.v.some((x) => x >= 1e9), round = millions(big ? 1 : 2), roundW = millions(big ? 0 : 1);
  const n = s.v.length, i0 = Math.max(0, n - 1 - DAILY_DAYS);
  const daily = { start: iso(s.t0 + i0 * DAY), values: s.v.slice(i0).map(round) };
  if (n <= DAILY_DAYS + 1) return { daily, weekly: null }; // (the daily tail is the whole history)
  const w = [], off = (n - 1) % 7;
  for (let i = off; i < n; i += 7) w.push(roundW(s.v[i]));
  return { daily, weekly: { start: iso(s.t0 + off * DAY), step: 7, values: w } };
}
// Change per window. A series that starts inside the window grew from nothing: pct null, isNew true.
function changes(s, end) {
  const out = {};
  const curr = at(s, end);
  for (const [k, n] of WINDOWS) {
    if (!isNum(curr)) { out[k] = null; continue; }
    const t = end - n * DAY, prev = t < s.t0 ? 0 : at(s, t);
    out[k] = isNum(prev) ? { abs: r0(curr - prev), pct: prev > 0 ? s4((100 * (curr - prev)) / prev) : null, ...(t < s.t0 ? { isNew: true } : {}) } : null;
  }
  return out;
}
// The largest one-day move of the past year when it is large for the series: at least a quarter of the
// level before it and at least `minUsd`. (Not a trend; the page says how much of a change it is.)
function stepOf(s, end, minUsd) {
  let best = null;
  for (let t = Math.max(s.t0 + DAY, end - 365 * DAY); t <= end; t += DAY) {
    const a = at(s, t - DAY), b = at(s, t);
    if (!isNum(a) || !isNum(b) || !(a > 0)) continue;
    const d = b - a;
    if (Math.abs(d) >= minUsd && Math.abs(d) >= 0.25 * a && (!best || Math.abs(d) > Math.abs(best.usd))) best = { date: iso(t), usd: d };
  }
  return best ? { date: best.date, usd: r0(best.usd) } : null;
}
function peakOf(s) {
  let k = -1;
  s.v.forEach((x, i) => { if (isNum(x) && (k < 0 || x > s.v[k])) k = i; });
  return k < 0 ? null : { value: r0(s.v[k]), date: iso(s.t0 + k * DAY) };
}

// ---------- model ----------
// raw = { now, list, listAsOf, all, fees, issuers, coinRows: {id: rows}, chainRows: {name: rows},
//         gapDetails: {id: detail}, activity: {cmId: [[t, n]]}, sources, errors }
const backingOf = (m) => (/^fiat/.test(m || '') ? 'fiat' : /^algo/.test(m || '') ? 'algorithmic' : /backed$/.test(m || '') ? 'crypto' : null);

// One coin: native supply at today's price, gaps carried.
function coinSeries(rows, end) {
  const nat = carried(rowsToMap(rows, (r) => pegVal(r.totalCirculating)), end);
  if (!nat) return null;
  const usdMap = rowsToMap(rows, (r) => pegVal(r.totalCirculatingUSD));
  // Today's price: the last day DefiLlama reports both figures.
  let px = 1;
  for (const r of rows.slice().sort((a, b) => b.date - a.date)) {
    const n = pegVal(r.totalCirculating), u = pegVal(r.totalCirculatingUSD);
    if (n > 0 && u > 0) { const p = u / n; if (p > 0.5 && p < 1.5) px = p; break; }
  }
  return { t0: nat.t0, v: nat.v.map((x) => x * px), gaps: nat.gaps.map((g) => ({ ...g, value: g.value * px })), usdMap };
}
const inGap = (s, t) => s.gaps.some((g) => !g.open && t >= g.from && t <= g.to);

function buildMarket(raw) {
  const { list, all } = raw;
  const totalMap = rowsToMap(all, (r) => pegVal(r.totalCirculatingUSD));
  if (!totalMap.size || !list) throw new Error('no market total or coin list');
  const end = Math.max(...totalMap.keys());
  const issuer = issuerIds(list, raw.fees);
  const notes = [];

  // ----- coins -----
  const picked = pickCoins(list, issuer);
  const seriesById = new Map();
  for (const e of picked) { const rows = raw.coinRows[e.id]; const s = rows && rows.length ? coinSeries(rows, end) : null; if (s) seriesById.set(String(e.id), s); }
  // A ticker shared with a larger live coin (any currency) is printed with the coin's name.
  const bySymbol = new Map();
  for (const e of livePeg(list)) { const k = lc(e.symbol), u = usdOf(e) || 0; if (!bySymbol.has(k) || u > bySymbol.get(k).u) bySymbol.set(k, { id: String(e.id), u }); }
  const labelOf = (e) => (bySymbol.get(lc(e.symbol)) && bySymbol.get(lc(e.symbol)).id !== String(e.id) ? `${e.symbol} (${e.name})` : e.symbol || e.name);
  const byId = new Map(livePeg(list).map((e) => [String(e.id), e]));

  // ----- market total: DefiLlama's, with each tracked coin at its token-flow value and its gaps filled -----
  const t0 = Math.min(...totalMap.keys());
  const base = carried(totalMap, end);
  const n = Math.round((end - t0) / DAY) + 1;
  const total = { t0, v: new Array(n).fill(null) }, rest = { t0, v: new Array(n).fill(null) };
  for (let i = 0; i < n; i++) {
    const t = t0 + i * DAY, u = at(base, t);
    if (!isNum(u)) continue;
    let known = 0, reported = 0;
    for (const s of seriesById.values()) {
      const x = at(s, t), r = s.usdMap.get(t);
      // A day the coin has no value for and is not inside a gap: it is not in DefiLlama's total either.
      if (!isNum(x) || (r === undefined && !inGap(s, t))) continue;
      known += x;
      reported += isNum(r) ? r : 0;
    }
    rest.v[i] = Math.max(0, u - reported);
    total.v[i] = known + rest.v[i];
  }
  const totalNow = at(total, end);
  const covT = H.coverageStart({ t: total.v.map((_, i) => t0 + i * DAY), v: total.v });
  const from = isNum(covT) ? covT : t0;
  const clip = (s) => (s.t0 >= from ? s : { ...s, t0: from, v: s.v.slice(Math.round((from - s.t0) / DAY)) });
  const market = clip(total);

  const stepMin = Math.max(5e7, 0.0005 * totalNow);
  const holdersOf = (e) => Object.entries(e.chainCirculating || {}).map(([chain, cc]) => ({ chain, usd: usdOf(e, cc.current) || 0 })).filter((x) => x.usd > 0).sort((a, b) => b.usd - a.usd);
  const coins = picked.map((e) => {
    const id = String(e.id), s = seriesById.get(id) || null;
    const chains = holdersOf(e), sum = chains.reduce((a, x) => a + x.usd, 0);
    const now = s ? at(s, end) : usdOf(e);
    for (const g of s ? s.gaps : []) {
      if (g.open || !(g.to - g.from >= DAY) || g.to < end - 365 * DAY || !(g.value >= 0.0001 * totalNow)) continue;
      notes.push({ kind: 'gap', coin: id, label: labelOf(e), from: iso(g.from), to: iso(g.to), usd: r0(g.value) });
    }
    return {
      id, symbol: e.symbol, label: labelOf(e), name: e.name, backing: backingOf(e.pegMechanism), issuer: issuer.has(id),
      supplyUsd: r0(now), share: totalNow > 0 ? s6(now / totalNow) : null, price: isNum(e.price) ? s6(e.price) : null,
      change: s ? changes(s, end) : Object.fromEntries(WINDOWS.map(([k, d]) => { const p = d === 7 ? usdOf(e, e.circulatingPrevWeek) : d === 30 ? usdOf(e, e.circulatingPrevMonth) : null; return [k, isNum(p) && isNum(now) ? { abs: r0(now - p), pct: p > 0 ? s4((100 * (now - p)) / p) : null } : null]; })),
      first: s ? iso(s.t0) : null, firstUsd: s ? r0(s.v[0]) : null,
      step: s ? stepOf(s, end, stepMin) : null,
      chains: chains.slice(0, 3).map((x) => ({ chain: x.chain, share: s4(sum > 0 ? x.usd / sum : null) })), chainCount: chains.length,
      ...compact(s ? clip(s) : null),
    };
  }).filter((c) => c.supplyUsd > 0 || c.issuer).sort((a, b) => b.supplyUsd - a.supplyUsd);

  // ----- chains: DefiLlama's USD totals, with the chain balances of a gapped coin carried -----
  const fills = [];
  for (const [id, detail] of Object.entries(raw.gapDetails || {})) {
    const s = seriesById.get(id);
    if (!s || !detail) continue;
    for (const [chain, cb] of Object.entries(detail.chainBalances || {})) {
      const m = rowsToMap(cb.tokens, (r) => pegVal(r.circulating));
      for (const g of s.gaps) {
        if (g.open) continue;
        const before = [...m.keys()].filter((t) => t < g.from).sort((a, b) => b - a)[0];
        if (before !== undefined && m.get(before) > 0) fills.push({ chain, from: g.from, to: g.to, usd: m.get(before) });
      }
    }
  }
  const usdList = livePeg(list);
  const chains = pickChains(list, issuer).map((name) => {
    const rows = raw.chainRows[name];
    const m = rows ? rowsToMap(rows, (r) => pegVal(r.totalCirculatingUSD)) : null;
    if (m) for (const f of fills) if (f.chain === name) for (let t = f.from; t <= f.to; t += DAY) if (m.has(t)) m.set(t, m.get(t) + f.usd);
    const s = m ? carried(m, end) : null;
    // Who holds the chain: the hourly list's balances per coin (now, and what they were 7 and 30 days ago).
    const held = usdList.map((e) => {
      const cc = (e.chainCirculating || {})[name];
      const u = cc ? usdOf(e, cc.current) : null;
      return u > 0 ? { id: String(e.id), label: labelOf(e), issuer: issuer.has(String(e.id)), usd: u, d7: u - (usdOf(e, cc.circulatingPrevWeek) || 0), d30: u - (usdOf(e, cc.circulatingPrevMonth) || 0) } : null;
    }).filter(Boolean).sort((a, b) => b.usd - a.usd);
    const sum = held.reduce((a, x) => a + x.usd, 0);
    const keep = held.filter((x, i) => i < 5 || x.issuer);
    const now = s ? at(s, end) : sum;
    return {
      name, supplyUsd: r0(now), share: totalNow > 0 ? s6(now / totalNow) : null, change: s ? changes(s, end) : Object.fromEntries(WINDOWS.map(([k]) => [k, null])),
      first: s ? iso(s.t0) : null, step: s ? stepOf(s, end, stepMin) : null, coinCount: held.length, heldUsd: r0(sum),
      holders: keep.map((x) => ({ id: x.id, label: x.label, issuer: x.issuer, share: s4(sum > 0 ? x.usd / sum : null), usd: r0(x.usd), d7: r0(x.d7), d30: r0(x.d30) })),
      ...compact(s ? clip(s) : null),
    };
  }).filter((c) => c.supplyUsd >= MIN_CHAIN).sort((a, b) => b.supplyUsd - a.supplyUsd);

  // ----- other currencies: native supply at today's exchange rate, so a currency move is not growth -----
  const pegs = new Set((all || []).slice(-40).flatMap((r) => Object.keys(r.totalCirculatingUSD || {})));
  const currencies = [];
  for (const peg of pegs) {
    if (peg === USD || !/^pegged[A-Z]+$/.test(peg) || peg === 'peggedVAR') continue; // (VAR: no fixed peg)
    const nat = carried(rowsToMap(all, (r) => pegVal(r.totalCirculating, peg)), end);
    if (!nat) continue;
    let fx = null;
    for (const r of all.slice().sort((a, b) => b.date - a.date)) { const a = pegVal(r.totalCirculating, peg), u = pegVal(r.totalCirculatingUSD, peg); if (a > 0 && u > 0) { fx = u / a; break; } }
    if (!(fx > 0)) continue;
    const s = clip({ t0: nat.t0, v: nat.v.map((x) => x * fx) });
    // The coins behind it, from the hourly list, at the same exchange rate.
    const held = livePeg(list, peg).map((e) => ({ label: e.symbol || e.name, name: e.name, usd: (pegVal(e.circulating, peg) || 0) * fx, prev: (pegVal(e.circulatingPrevMonth, peg) || 0) * fx })).filter((x) => x.usd > 0).sort((a, b) => b.usd - a.usd);
    const sum = held.reduce((a, x) => a + x.usd, 0);
    currencies.push({ code: peg.slice(6), coinCount: held.length, holders: held.slice(0, 4).map((x) => ({ label: x.label, name: x.name, share: s4(sum > 0 ? x.usd / sum : null), usd: r0(x.usd), d30: r0(x.usd - x.prev) })), supplyUsd: r0(at(s, end)), change: changes(s, end), first: iso(s.t0), step: stepOf(s, end, 2.5e7), ...compact(s) });
  }
  currencies.sort((a, b) => b.supplyUsd - a.supplyUsd);

  // ----- activity: daily active addresses per coin and chain (Coin Metrics) -----
  const bySym = new Map(coins.map((c) => [lc(c.symbol).replace(/[^a-z0-9]/g, ''), c]).reverse()); // largest wins
  const activity = Object.entries(raw.activity || {}).map(([cmId, pts]) => {
    const [sym, suffix] = cmId.split('_'), coin = bySym.get(sym), chain = CM_CHAINS[suffix];
    if (!coin || !chain || pts.length < 60) return null;
    const m = new Map(pts), last = Math.max(...m.keys());
    if (last < end - 5 * DAY) return null; // stopped
    const start = Math.min(...m.keys()), v = [];
    for (let t = start; t <= last; t += DAY) v.push(m.has(t) ? m.get(t) : null);
    const mean = (xs) => { const ys = xs.filter(isNum); return ys.length ? ys.reduce((a, x) => a + x, 0) / ys.length : null; };
    return { coin: coin.id, label: coin.label, issuer: coin.issuer, chain, mean30: r0(mean(v.slice(-30))), daily: { start: iso(start), values: v.map(r0) } };
  }).filter((x) => x && x.mean30 >= (x.issuer ? 500 : 5e4)).sort((a, b) => b.mean30 - a.mean30);

  const issuers = (raw.issuers || []).filter((x) => x.d30 >= 5e5).sort((a, b) => b.d30 - a.d30).slice(0, 6)
    .map((x) => ({ name: x.name.replace(/\s+Stablecoin Issuer$/i, ''), issuer: x.slug === R.ISSUER.feesSlug, d30: r0(x.d30), prev30: r0(x.prev30), y1: r0(x.y1) }));

  const drawn = coins.filter((c) => c.daily);
  return {
    asOf: iso(end),
    seriesUnit: 1e6, // every daily/weekly value is in millions of USD (activity: a count)
    usd: {
      supplyUsd: r0(totalNow), change: changes(market, end), ath: peakOf(market), coverageFrom: iso(from),
      coins: usdList.filter((e) => usdOf(e) > 0).length, tracked: drawn.length, trackedShare: s4(drawn.reduce((a, c) => a + c.supplyUsd, 0) / totalNow),
      ...compact(market),
    },
    coins,
    rest: { supplyUsd: r0(at(rest, end)), change: changes(clip(rest), end), ...compact(clip(rest)) },
    chains,
    currencies: currencies.filter((c) => c.supplyUsd >= 1e6),
    issuers,
    activity,
    notes,
  };
}

// ---------- collection ----------
async function collectMarket({ fetch = globalThis.fetch, now = Math.floor(Date.now() / 1000), cache = sharedCache, budgetMs = 20000, timeoutMs = 9000, log = () => {} } = {}) {
  const t0 = Date.now();
  const c = createClient({ fetch, cache, deadline: t0 + budgetMs, now, sources: SOURCES });
  const get = (src, url, o = {}) => c.get(src, url, { timeoutMs, ...o });
  const data = (r) => (r && r.ok ? r.data : null);
  const none = () => null;
  const nonEmpty = (a) => Array.isArray(a) && a.length > 0;
  // (own cache keys: the Paxos build caches the same URLs slimmed to other fields)
  const history = (url, transform) => get('llama-market', url, { cacheKey: url + '#market', ttlMs: TTL.llama, transform, validate: nonEmpty, asOf: lastDate, cadenceHours: 24 });

  const issuersP = get('llama-fees', `${API}/overview/fees?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true&dataType=dailyFees`, { cacheKey: 'fees-overview#issuers', ttlMs: TTL.fees, timeoutMs: Math.max(timeoutMs, 12000), transform: slimIssuers, asOf: none });
  const catalogP = get('coinmetrics', `${CM}/catalog-v2/asset-metrics?metrics=AdrActCnt&page_size=10000`, { ttlMs: TTL.registry, transform: slimCatalog, validate: nonEmpty, asOf: none });
  const [listR, allR, feesR] = await Promise.all([
    get('llama-list', `${LLAMA}/stablecoins?includePrices=true`, { ttlMs: TTL.llama, transform: slim.list, validate: (j) => j.peggedAssets.length > 0 }),
    history(`${LLAMA}/stablecoincharts/all`, slim.charts),
    get('llama-fees', `${API}/summary/fees/${R.ISSUER.feesSlug}?dataType=dailyFees`, { ttlMs: TTL.fees, transform: slim.fees, asOf: none }),
  ]);
  const list = data(listR), all = data(allR), fees = data(feesR);
  const raw = { now, list, listAsOf: listR.ok && isNum(listR.asOf) ? Math.floor(listR.asOf / 1000) : null, all, fees, issuers: null, coinRows: {}, chainRows: {}, gapDetails: {}, activity: {} };
  if (list && all) {
    if (!R.feeLabelNames(fees).length) c.degrade('llama-fees', 'no fee label names a coin, so the issuer\'s coins are not marked');
    const issuer = issuerIds(list, fees);
    const coins = pickCoins(list, issuer);
    const activityP = (async () => {
      const ids = data(await catalogP);
      if (!ids) return;
      const syms = new Set([...coins.slice(0, 2), ...coins.filter((e) => issuer.has(String(e.id)))].map((e) => lc(e.symbol).replace(/[^a-z0-9]/g, '')));
      const want = ids.filter((id) => { const [s, x] = id.split('_'); return /^[a-z0-9]+_[a-z]+$/.test(id) && syms.has(s) && CM_CHAINS[x]; });
      if (!want.length) return;
      const r = await get('coinmetrics', `${CM}/timeseries/asset-metrics?assets=${want.join(',')}&metrics=AdrActCnt&frequency=1d&start_time=${iso(dayOf(now) - DAILY_DAYS * DAY)}&page_size=10000&ignore_unsupported_errors=true`, {
        ttlMs: TTL.cm, transform: slimActivity, asOf: (by) => { const ts = Object.values(by).flatMap((p) => p.map((x) => x[0])); return ts.length ? (Math.max(...ts) + DAY) * 1000 : null; }, cadenceHours: 24,
      });
      raw.activity = data(r) || {};
    })();
    await Promise.all([
      ...coins.map(async (e) => { const r = await history(`${LLAMA}/stablecoincharts/all?stablecoin=${e.id}`, slim.charts); if (r.ok) raw.coinRows[e.id] = r.data; }),
      ...pickChains(list, issuer).map(async (name) => { const r = await history(`${LLAMA}/stablecoincharts/${encodeURIComponent(name)}`, slim.totals); if (r.ok) raw.chainRows[name] = r.data; }),
    ]);
    // A coin whose history has a gap in the past year: its chain balances, to repair the chain totals too.
    const end = Math.max(...all.map((r) => dayOf(r.date)));
    const totalNow = pegVal((all.find((r) => dayOf(r.date) === end) || {}).totalCirculatingUSD) || 0;
    const gapped = coins.map((e) => {
      const s = raw.coinRows[e.id] ? coinSeries(raw.coinRows[e.id], end) : null;
      const worst = s ? Math.max(0, ...s.gaps.filter((g) => !g.open && g.to >= end - DAILY_DAYS * DAY).map((g) => g.value)) : 0;
      return { id: e.id, worst };
    }).filter((x) => x.worst >= GAP_SHARE * totalNow).sort((a, b) => b.worst - a.worst).slice(0, MAX_GAP_DETAILS);
    await Promise.all(gapped.map(async (g) => {
      const url = `${LLAMA}/stablecoin/${g.id}`;
      const r = await get('llama-market', url, { cacheKey: url + '#market', ttlMs: TTL.registry, transform: slim.detail, validate: (j) => String(j.id) === String(g.id), asOf: none });
      if (r.ok) raw.gapDetails[g.id] = r.data;
    }));
    await activityP;
  }
  raw.issuers = data(await issuersP);
  await catalogP;
  raw.sources = c.summary(now);
  raw.elapsedMs = Date.now() - t0;
  log(`[market] ${Object.keys(raw.coinRows).length} coins, ${Object.keys(raw.chainRows).length} chains in ${raw.elapsedMs} ms`);
  return raw;
}

// ---------- payload ----------
function statusOf(sources) {
  const reasons = sources.filter((s) => s.status === 'error' || s.status === 'stale').map((s) => ({ kind: 'source', id: s.id, status: s.status, message: s.message ? s.message.slice(0, 200) : null }));
  return { level: reasons.length ? 'degraded' : 'ok', reasons };
}
const cacheFor = (sources) => (sources.some((s) => CORE.has(s.id) && s.status === 'error') ? { ...CACHE, sMaxAge: 300 } : sources.some((s) => s.status === 'error') ? { ...CACHE, sMaxAge: 600 } : { ...CACHE });

async function build(opts = {}) {
  const { clock = Date.now, log = () => {} } = opts;
  const t0 = Date.now();
  const now = Number.isFinite(opts.now) ? opts.now : Math.floor(clock() / 1000);
  let raw = await collectMarket({ ...opts, now, log });
  // One more pass for what did not answer (the rest comes from the cache): a missing history would drop a
  // coin or a chain from the page until the next rebuild.
  const failures = (r) => r.sources.reduce((n, x) => n + x.failed, 0);
  if (failures(raw)) {
    await new Promise((r) => setTimeout(r, opts.retryPauseMs ?? 800));
    const again = await collectMarket({ ...opts, now, log });
    if (failures(again) <= failures(raw)) raw = again;
  }
  const t1 = Date.now();
  const body = buildMarket(raw);
  const sources = raw.sources.map((s) => ({ id: s.id, label: s.label, host: s.host, kind: s.kind, status: s.status, requests: s.requests, failed: s.failed, fetchedAt: s.fetchedAt, dataAsOf: s.dataAsOf, cadenceHours: s.cadenceHours, staleAfterHours: s.staleAfterHours, ageHours: s.ageHours, message: s.message ? s.message.slice(0, 300) : null }));
  const payload = { schemaVersion: 1, generatedAt: new Date(clock()).toISOString(), ...body, status: statusOf(sources), cache: cacheFor(sources), sources, timingsMs: { fetch: t1 - t0, model: Date.now() - t1, total: Date.now() - t0 } };
  return { payload, meta: { memo: 'miss', ageMs: 0 } };
}

let memo = null, inflight = null;
// Never throws for a partial upstream failure; throws when there is no market total or list (API: 502).
async function marketPayload(opts = {}) {
  const { clock = Date.now, memoize = true } = opts;
  if (!memoize) return build(opts);
  if (memo && clock() - memo.at < Math.min(REUSE_MS, memo.payload.cache.sMaxAge * 1000)) return { payload: memo.payload, meta: { memo: 'reuse', ageMs: Math.max(0, clock() - Date.parse(memo.payload.generatedAt)) } };
  if (!inflight) inflight = build(opts).then((r) => { memo = { payload: r.payload, at: clock() }; return r; }).finally(() => { inflight = null; });
  return inflight;
}
const resetMemo = () => { memo = null; inflight = null; };

module.exports = { marketPayload, collectMarket, buildMarket, resetMemo, SOURCES, CACHE, REUSE_MS, TOP_COINS, TOP_CHAINS, helpers: { carried, compact, changes, stepOf, coinSeries, pickCoins, pickChains, issuerIds, at } };
