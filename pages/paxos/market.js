// The stablecoin market sections of /paxos: total, what moved it, the explorer (coins, chains, currencies),
// what each chain runs on, issuer income and activity. Data: GET /api/stablecoins (lib/paxos/market.js,
// docs/paxos-dashboard.md "Market payload"). Loaded before app.js, which calls init(ui) with its DOM and
// chart helpers and then render() on every state change; this file never reads the Paxos payload except for
// the coin colours the two halves share. No coin or chain is named here: everything comes from the payload.
(function (root) {
  'use strict';

  const API = '/api/stablecoins';
  const TIMEOUT_MS = 25000;
  const DAY = 86400;
  const SHOWN = 8; // series drawn on their own (one palette slot each); the rest is "All others"
  const ROWS = 12; // table rows before "Show all"
  const MOVERS = 5; // per side
  const STEP_SHARE = 0.4; // a one-day move is named when it is at least this much of the period's change
  const GROW_MIN = 1e9; // "Fastest growing" needs this much supply at the period start
  // Palette slots. Coins the Paxos half colours keep that colour; the others take these, largest first.
  const COIN_SLOTS = ['c1', 'c7', 'c5', 'c6', 'c4', 'c0'];
  const SLOTS = ['c0', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7'];
  const CCY = { EUR: 'Euro', RUB: 'Russian ruble', REAL: 'Brazilian real', JPY: 'Japanese yen', CHF: 'Swiss franc', GBP: 'British pound', CAD: 'Canadian dollar', ARS: 'Argentine peso', AUD: 'Australian dollar', SGD: 'Singapore dollar', HKD: 'Hong Kong dollar', AED: 'UAE dirham', ZAR: 'South African rand', IDR: 'Indonesian rupiah', COP: 'Colombian peso', PHP: 'Philippine peso', TRY: 'Turkish lira', MXN: 'Mexican peso', NGN: 'Nigerian naira', MYR: 'Malaysian ringgit', CNH: 'Offshore yuan', CNY: 'Chinese yuan', KRW: 'Korean won', INR: 'Indian rupee', NZD: 'New Zealand dollar', THB: 'Thai baht', VND: 'Vietnamese dong', KES: 'Kenyan shilling', UAH: 'Ukrainian hryvnia' };
  const BY = [['coins', 'Coins'], ['chains', 'Chains'], ['fx', 'Other currencies']];
  const VIEWS = [['net', 'Net flow'], ['supply', 'Supply'], ['share', 'Share'], ['growth', 'Growth']];
  const MIX = [['size', 'Largest'], ['move', 'Moved most'], ['issuer', 'Most Paxos']];

  // ===== Pure helpers (exported for the checks) =====
  const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
  const tOf = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 1000;
  const isoOf = (t) => new Date(t * 1000).toISOString().slice(0, 10);

  // Value in USD of an item's series on a day: the daily tail, else the weekly history (last point at or
  // before the day). null before the series starts.
  function valueAt(item, t, unit) {
    const d = item && item.daily, w = item && item.weekly;
    if (d) {
      const i = Math.round((t - tOf(d.start)) / DAY);
      if (i >= d.values.length) return null;
      if (i >= 0) return isNum(d.values[i]) ? d.values[i] * unit : null;
    }
    if (w) {
      const i = Math.floor((t - tOf(w.start)) / DAY / w.step);
      if (i >= 0 && i < w.values.length) return isNum(w.values[i]) ? w.values[i] * unit : null;
    }
    return null;
  }
  const firstDay = (item) => { const c = item && (item.weekly || item.daily); return c ? tOf(c.start) : null; };
  // Days drawn: every day for a period (at least 90 of them), every seventh day for the whole history.
  function gridOf(m, days) {
    const end = tOf(m.asOf);
    const n = isNum(days) ? days : Math.floor((end - firstDay(m.usd)) / DAY / 7) * 7;
    const step = isNum(days) ? 1 : 7, out = [];
    for (let k = n; k >= 0; k -= step) out.push(end - k * DAY);
    return out;
  }
  // Change over the selected window (days null = since the market series starts, where it began from 0).
  function changeOf(m, item, r) {
    if (isNum(r.days)) return (item.change && item.change[r.win]) || null;
    const v = item.supplyUsd, t0 = firstDay(m.usd), f = firstDay(item);
    if (!isNum(v) || f === null) return null;
    const prev = f > t0 ? 0 : valueAt(item, t0, m.seriesUnit) || 0;
    return { abs: v - prev, pct: null, isNew: f > t0 };
  }
  // Buckets for net flow: weeks for up to 90 days, calendar months for a year, quarters beyond. [from, to]
  // are the levels compared, so the bars of a chart add up to the change over its span.
  function bucketsOf(m, days) {
    const end = tOf(m.asOf), start = gridOf(m, days)[0], out = [];
    if (isNum(days) && days <= 90) {
      for (let t = end; t - 7 * DAY >= start; t -= 7 * DAY) out.unshift({ from: t - 7 * DAY, to: t, kind: 'week' });
      return out;
    }
    const months = isNum(days) ? 1 : 3;
    let to = end;
    while (to > start) {
      const d = new Date(to * 1000), mo = months === 1 ? d.getUTCMonth() : d.getUTCMonth() - (d.getUTCMonth() % 3);
      const from = Math.max(start, Date.UTC(d.getUTCFullYear(), mo, 1) / 1000 - DAY); // (the last day of the bucket before)
      if (from >= to) { to -= DAY; continue; }
      out.unshift({ from, to, kind: months === 1 ? 'month' : 'quarter' });
      to = from;
    }
    return out;
  }
  // Largest contributors to the market's change, and the remainder: gain + loss + other = net.
  function moversOf(m, r, per = MOVERS) {
    const rows = m.coins.map((c) => ({ c, ch: changeOf(m, c, r) })).filter((x) => x.ch && isNum(x.ch.abs) && x.ch.abs !== 0);
    const up = rows.filter((x) => x.ch.abs > 0).sort((a, b) => b.ch.abs - a.ch.abs).slice(0, per);
    const down = rows.filter((x) => x.ch.abs < 0).sort((a, b) => a.ch.abs - b.ch.abs).slice(0, per);
    const tot = changeOf(m, m.usd, r);
    if (!tot) return null;
    const named = [...up, ...down].reduce((s, x) => s + x.ch.abs, 0);
    return { up, down, other: tot.abs - named, net: tot.abs, pct: tot.pct };
  }
  // A one-day step inside the window that makes up most of the change (it may be a coverage change).
  function stepIn(m, item, r, ch) {
    const s = item.step;
    if (!s || !ch || !isNum(ch.abs) || !isNum(r.days)) return null;
    if (tOf(s.date) <= tOf(m.asOf) - r.days * DAY) return null;
    return Math.sign(s.usd) === Math.sign(ch.abs) && Math.abs(s.usd) >= STEP_SHARE * Math.abs(ch.abs) ? s : null;
  }
  // Share of the market now and at the window's start.
  function shareOf(m, supply, ch, r) {
    const tot = changeOf(m, m.usd, r), now = m.usd.supplyUsd;
    if (!isNum(supply) || !(now > 0)) return null;
    const s1 = supply / now;
    if (!ch || !tot || !isNum(r.days) || !(now - tot.abs > 0)) return { s1, pp: null };
    return { s1, pp: (s1 - (supply - ch.abs) / (now - tot.abs)) * 100 };
  }
  function validate(p) {
    if (!p || typeof p !== 'object' || p.schemaVersion !== 1 || !p.usd || !p.usd.daily || !Array.isArray(p.coins) || !p.coins.length || !Array.isArray(p.chains)) throw new Error('This page cannot read the market data it was sent');
  }
  const M = { valueAt, firstDay, gridOf, changeOf, bucketsOf, moversOf, stepIn, shareOf, validate, SHOWN };
  root.PaxosMarket = M;
  if (typeof document === 'undefined' || !root.document) return;

  // ===== Browser =====
  let U = null; // app.js helpers
  const S = { data: null, error: null, loading: false, at: 0, sort: null, all: false, mix: 'size' };
  M.state = S;
  const $ = (id) => document.getElementById(id);
  const rng = () => U.rangeById(U.state.range);
  const spanDays = () => U.spanOf(rng());
  const md = (iso) => U.fmtMD(iso, S.data.asOf.slice(0, 4));
  const over = () => (isNum(rng().days) ? `over ${rng().words}` : `since ${U.fmtMonthYear(isoOf(firstDay(S.data.usd)))}`);
  const spanWords = () => (isNum(spanDays()) ? (spanDays() === 365 ? '12 months' : `${spanDays()} days`) : 'all time');
  const usd = (x, o) => U.fmtUsd(x, o);
  const tone = (x) => (!isNum(x) || x === 0 ? '' : x > 0 ? 'up' : 'down');
  const arrow = (x) => (!isNum(x) || Math.abs(x) < 0.5 ? '' : x > 0 ? '▲ ' : '▼ ');
  const signed = (x) => U.nw(usd(x, { signed: true }));
  // From ten times up a multiple reads better than a percentage (+48,920% is 490×).
  const pctNode = (ch) => (!ch ? '—' : ch.isNew ? 'new' : !isNum(ch.pct) ? '—' : ch.pct >= 900 ? `${Math.round(ch.pct / 100 + 1)}×` : U.nw(U.fmtPct(ch.pct)));
  const axis = (v, o) => usd(v, o).replace(/\.0+(?=[A-Z]|$)/, '');

  // ----- colours -----
  function coinColors() {
    const out = {}, own = {};
    // (until the Paxos payload is there: the slots its colour rule gives the larger issuer coins, oldest first)
    const iss = S.data.coins.filter((c) => c.issuer && c.supplyUsd >= 5e7).sort((a, b) => String(a.first).localeCompare(String(b.first)));
    iss.forEach((c, i) => (own[c.id] = U.issuerColor(c.id) || U.TOK[['c2', 'c3'][i]] || U.TOK.neutral));
    const rest = S.data.coins.filter((c) => !c.issuer);
    rest.slice(0, COIN_SLOTS.length).forEach((c, i) => (out[c.id] = U.TOK[COIN_SLOTS[i]]));
    // With the two largest left out their slots are free for the next two.
    if (U.state.ex) rest.slice(COIN_SLOTS.length, COIN_SLOTS.length + 2).forEach((c, i) => (out[c.id] = U.TOK[COIN_SLOTS[i]]));
    return { ...out, ...own };
  }
  // ----- the explorer's items for the selected dimension -----
  function itemsOf() {
    const m = S.data, by = U.state.by;
    if (by === 'chains') {
      const items = m.chains.map((c) => ({ key: c.name, label: c.name, name: null, raw: c, ...pick(c) }));
      items.forEach((x, i) => (x.color = i < SLOTS.length ? U.TOK[SLOTS[i]] : U.state.ex && i < SLOTS.length + 2 ? U.TOK[SLOTS[i - SLOTS.length]] : null));
      return { items, total: m.usd, noun: 'chain', what: 'US dollar stablecoins' };
    }
    if (by === 'fx') {
      const items = m.currencies.map((c, i) => ({ key: c.code, label: c.code === 'REAL' ? 'BRL' : c.code, name: CCY[c.code] || null, raw: c, color: U.TOK[SLOTS[i]] || null, ...pick(c) }));
      return { items, total: sumItem(items), noun: 'currency', what: 'stablecoins in other currencies' };
    }
    const col = coinColors();
    return { items: m.coins.map((c) => ({ key: c.id, label: c.label, name: c.name, raw: c, color: col[c.id] || null, ...pick(c) })), total: m.usd, noun: 'coin', what: 'US dollar stablecoins' };
  }
  const pick = (c) => ({ supplyUsd: c.supplyUsd, change: c.change, daily: c.daily, weekly: c.weekly, step: c.step || null });
  function sumItem(items) {
    const add = (k) => { const o = {}; for (const w of ['d7', 'd30', 'd90', 'd365']) { const abs = items.reduce((s, x) => s + ((x.change[w] && x.change[w].abs) || 0), 0), prev = k - abs; o[w] = { abs, pct: prev > 0 ? (100 * abs) / prev : null }; } return o; };
    const now = items.reduce((s, x) => s + x.supplyUsd, 0);
    return { supplyUsd: now, change: add(now), daily: null, weekly: null, parts: items };
  }
  const at = (item, t) => (item.parts ? item.parts.reduce((s, x) => s + (valueAt(x, t, S.data.seriesUnit) || 0), 0) : valueAt(item, t, S.data.seriesUnit));

  // ===== 1. The market: total, what moved it, four readings =====
  function heroNode() {
    const m = S.data, r = rng(), ch = changeOf(m, m.usd, r);
    const days = isNum(r.days) ? 365 : null, g = gridOf(m, days), labels = g.map(isoOf), vals = g.map((t) => at(m.usd, t));
    const peak = m.usd.ath, dd = peak && peak.value > 0 ? 100 * (m.usd.supplyUsd / peak.value - 1) : null;
    const word = days ? '12 months' : `since ${U.fmtMonthYear(labels[0])}`;
    const fig = U.figure({
      key: 'x-total', late: [], title: `Total supply, ${word}`, sub: days && r.days < days ? `Last ${r.label} shaded. The axis does not start at zero` : days ? 'The axis does not start at zero' : null, size: 'sm', label: `Total supply of US dollar stablecoins, ${word}`,
      config: () => U.lineConfig({ labels, datasets: [U.lineDs('All US dollar stablecoins', vals, U.TOK.ink)], yFmt: axis, tipFmt: (v) => usd(v), spanDays: (g[g.length - 1] - g[0]) / DAY, band: bandOf(g, r) }),
      table: () => seriesTable(labels, [{ label: 'Supply' }], [vals], (v) => usd(v), false),
    });
    return U.h('div', { class: 'hero', 'data-market-hero': '' },
      U.h('div', { class: 'h-label' }, `US dollar stablecoins in circulation · ${md(m.asOf)}`),
      U.h('div', { class: 'h-fig' }, usd(m.usd.supplyUsd)),
      U.h('div', { class: 'h-delta', 'data-value': ch && ch.abs }, ch ? [U.nw(arrow(ch.abs) + usd(Math.abs(ch.abs))), isNum(ch.pct) ? [' · ', U.nw(U.fmtPct(ch.pct))] : null, ` ${over()}`] : ''),
      U.h('p', { class: 'h-sub' }, dd !== null && dd > -0.05 ? `At its all-time high` : `${U.fmtPct(dd)} from the ${usd(peak.value)} peak on ${md(peak.date)}`),
      U.h('p', { class: 'h-sub muted' }, `${U.fmtCount(m.usd.coins)} coins · the ${m.usd.tracked} tracked here are ${U.fmtPortion(m.usd.trackedShare)} of it`),
      fig);
  }
  const stepNote = (s) => `${usd(s.usd, { signed: true })} of this came on one day (${md(s.date)}). It can be a real issue or redemption, or a change in what DefiLlama counts.`;
  function moversNode() {
    const m = S.data, r = rng(), mv = moversOf(m, r);
    if (!mv) return U.h('p', { class: 'fail' }, 'No change data for this period.');
    const all = [...mv.up, ...mv.down], vs = [mv.other, ...all.map((x) => x.ch.abs)], hi = Math.max(0, ...vs), lo = Math.max(0, ...vs.map((x) => -x)), span = hi + lo || 1, zero = (100 * lo) / span;
    const track = (v, cls) => {
      const f = U.h('span', { class: `fill ${cls || (v > 0 ? 'pos' : 'neg')}` }), w = Math.max(0.4, (100 * Math.abs(v)) / span);
      f.style.width = w + '%';
      f.style.left = (v > 0 ? zero : zero - w) + '%';
      const a = U.h('span', { class: 'axis0' });
      a.style.left = zero + '%';
      return U.h('span', { class: 'track' }, a, f);
    };
    const row = ({ c, ch }) => {
      const s = stepIn(m, c, r, ch);
      return U.h('button', { type: 'button', class: 'brow mv', 'data-pick': c.id, 'data-row': c.id, 'data-pickby': 'coins', 'data-tip': [`${c.name}: ${usd(c.supplyUsd)}, ${usd(ch.abs, { signed: true })} ${over()}`, ch.isNew ? `First tracked ${U.fmtDate(c.first)}` : null, s ? stepNote(s) : null].filter(Boolean).join('\n') },
        U.h('span', { class: 'bl' }, U.h('span', null, c.label), s ? U.h('span', { class: 'badge' }, '1 day') : null), track(ch.abs), U.h('span', { class: 'bv' }, usd(ch.abs, { signed: true })), U.h('span', { class: 'bp' }, pctNode(ch)));
    };
    const plain = (label, v, cls, pct) => U.h('div', { class: 'brow mv ' + cls }, U.h('span', { class: 'bl' }, U.h('span', null, label)), track(v, cls === 'net' ? 'net' : null), U.h('span', { class: 'bv' }, usd(v, { signed: true })), U.h('span', { class: 'bp' }, pct || ''));
    const rows = [...mv.up.map(row), ...mv.down.slice().reverse().map(row)];
    const lead = mv.net < 0 ? mv.down[0] : mv.up[0];
    // "X% of the decline" only when the lead moved the way the market did and is not more than all of it.
    const part = lead && Math.sign(lead.ch.abs) === Math.sign(mv.net) && Math.abs(lead.ch.abs) <= Math.abs(mv.net) ? lead.ch.abs / mv.net : null;
    const title = isNum(part) && part > 0.15 ? `${lead.c.label} is ${U.fmtPortion(part)} of the ${mv.net < 0 ? 'decline' : 'growth'}` : 'What moved the market';
    return U.h('div', { class: 'movers' }, U.h('h3', null, title, U.h('span', { class: 'cap-sub' }, `Change in supply per coin ${over()}`)),
      U.h('div', { class: 'bars', 'data-graphic': 'bars' }, rows, Math.abs(mv.other) >= 5e5 ? plain('All other coins', mv.other, 'oth') : null, netRow(mv)));
  }
  const netRow = (mv) => U.h('div', { class: 'brow mv net' }, U.h('span', { class: 'bl' }, U.h('span', null, 'Whole market')), U.h('span', { class: 'track' }), U.h('span', { class: 'bv' }, usd(mv.net, { signed: true })), U.h('span', { class: 'bp' }, isNum(mv.pct) ? U.nw(U.fmtPct(mv.pct)) : ''));

  function tilesNode() {
    const m = S.data, r = rng(), out = [];
    const tile = (label, value, ...meta) => U.h('div', { class: 'tile' }, U.h('span', { class: 'tl' }, label), U.h('span', { class: 'tv' }, value), U.h('span', { class: 'tm' }, meta));
    const pp = (s) => (s && isNum(s.pp) ? (Math.abs(s.pp) < 0.005 ? 'flat' : U.nw(`${s.pp > 0 ? '▲' : '▼'} ${U.fmtPP(s.pp)}`)) : null);
    const chg = (abs, prev) => [signed(abs), prev > 0 && isNum(r.days) ? [' · ', U.nw(U.fmtPct((100 * abs) / prev))] : null, ` ${over()}`];
    const sum = (xs) => xs.reduce((a, c) => { const ch = changeOf(m, c, r); return { v: a.v + c.supplyUsd, abs: a.abs + (ch ? ch.abs : 0) }; }, { v: 0, abs: 0 });
    const top = m.coins.slice(0, 2), duo = sum(top), tot = changeOf(m, m.usd, r);
    const sd = shareOf(m, duo.v, duo, r);
    out.push(tile(`${top.map((c) => c.label).join(' + ')} share`, U.fmtShare(sd.s1), pp(sd) ? [pp(sd), ` ${over()}`] : `of ${usd(m.usd.supplyUsd)}`));
    if (tot) { const v = m.usd.supplyUsd - duo.v, abs = tot.abs - duo.abs; out.push(tile('Everyone else', usd(v), chg(abs, v - abs))); }
    if (isNum(r.days)) {
      const g = m.coins.map((c) => ({ c, ch: changeOf(m, c, r) })).filter((x) => x.ch && isNum(x.ch.pct) && x.c.supplyUsd - x.ch.abs >= GROW_MIN && x.ch.pct > 0).sort((a, b) => b.ch.pct - a.ch.pct)[0];
      if (g) { const t = tile('Fastest growing', g.c.label, U.nw(U.fmtPct(g.ch.pct)), ` to ${usd(g.c.supplyUsd)}`); t.dataset.tip = `Largest percentage gain ${over()} among coins that started it with at least ${usd(GROW_MIN)}.`; out.push(t); }
    }
    const cs = m.chains.map((c) => ({ c, ch: changeOf(m, c, r) })).filter((x) => x.ch && isNum(x.ch.abs)).sort((a, b) => b.ch.abs - a.ch.abs);
    if (cs.length > 1 && cs[0].ch.abs > 0) { const lo = cs[cs.length - 1]; out.push(tile('Largest chain gain', cs[0].c.name, signed(cs[0].ch.abs), lo.ch.abs < 0 ? [' · largest loss ', lo.c.name, ' ', signed(lo.ch.abs)] : null)); }
    const pax = m.coins.filter((c) => c.issuer);
    if (pax.length) { const x = sum(pax), s = shareOf(m, x.v, x, r); out.push(tile('Paxos-issued coins', usd(x.v), signed(x.abs), ` · ${U.fmtShare(s.s1)} of the market`, pp(s) ? [' (', pp(s), ')'] : null)); }
    return U.h('div', { class: 'tiles', 'data-tiles': '' }, out);
  }

  // ===== 2. Explorer =====
  const seg = (attr, list, cur, label) => U.h('div', { class: 'seg', role: 'group', 'aria-label': label }, list.map(([id, t]) => U.h('button', { type: 'button', ['data-' + attr]: id, 'aria-pressed': String(id === cur) }, t)));
  function controlsNode(ctx) {
    const st = U.state, two = ctx.items.slice(0, 2).map((x) => x.label).join(' and ');
    return U.h('div', { class: 'xctl' }, seg('by', BY, st.by, 'Show by'), seg('view', VIEWS, st.view, 'Measure'),
      st.by !== 'fx' ? U.h('div', { class: 'seg' }, U.h('button', { type: 'button', 'data-ex': '', 'aria-pressed': String(st.ex) }, `Without ${two}`)) : null);
  }
  const bandOf = (g, r) => { const i = isNum(r.days) ? g.findIndex((t) => t > tOf(S.data.asOf) - r.days * DAY) : -1; return i > 1 ? [{ i0: i, i1: g.length - 1, color: U.TOK.raised, label: r.label }] : []; };
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  // What the chart draws: the picked item alone, or the largest items plus the rest.
  function plan(ctx) {
    const st = U.state, off = st.ex && st.by !== 'fx' ? 2 : 0;
    const sel = st.pick ? ctx.items.find((x) => x.key === st.pick) || null : null;
    const pool = ctx.items.slice(off), shown = pool.filter((x) => x.color && (x.daily || x.weekly)).slice(0, SHOWN);
    const base = (t) => (at(ctx.total, t) || 0) - ctx.items.slice(0, off).reduce((s, x) => s + (at(x, t) || 0), 0);
    return { sel, off, pool, shown, base };
  }
  function explorerFigure(ctx) {
    const { sel, shown, base, off } = plan(ctx), st = U.state, r = rng(), m = S.data;
    const what = off ? `${ctx.what} without ${ctx.items.slice(0, 2).map((x) => x.label).join(' and ')}` : ctx.what;
    const nm = { coins: 'coin', chains: 'chain', fx: 'currency' }[st.by];
    const key = `x-${st.by}-${st.view}`;
    if (st.view === 'net') return netFigure(ctx, { sel, shown, base, what, nm, key });
    if (st.view === 'growth') return growthFigure({ sel, shown, nm, key });
    const share = st.view === 'share', g = gridOf(m, spanDays()), labels = g.map(isoOf);
    const tot = g.map(base), raw = (sel ? [sel] : shown).map((x) => g.map((t) => at(x, t)));
    const rows = raw.map((v) => v.map((x, i) => { const y = x === null ? (sel ? null : 0) : x; return y === null ? null : share ? (tot[i] > 0 ? (100 * y) / tot[i] : null) : y; }));
    const list = (sel ? [sel] : shown).map((x) => ({ label: x.label, color: x.color || U.TOK.neutral }));
    if (!sel) {
      rows.push(g.map((_, i) => { const v = Math.max(0, tot[i] - raw.reduce((s, q) => s + (q[i] || 0), 0)); return share ? (tot[i] > 0 ? (100 * v) / tot[i] : null) : v; }));
      list.push({ label: 'Others', color: U.TOK.neutral });
    }
    const fmt = share ? (v) => `${Number(v.toFixed(v < 1 ? 2 : 1))}%` : (v) => usd(v);
    const span = (g[g.length - 1] - g[0]) / DAY;
    const datasets = list.map((x, i) => U.lineDs(x.label, rows[i], x.color, { fill: sel ? 'origin' : i ? '-1' : 'origin', backgroundColor: U.alpha(x.color, sel ? 0.16 : 0.42), borderWidth: sel ? 2 : 1.25, pointStyle: 'rect' }));
    return U.figure({
      key, late: [], size: 'lg',
      title: sel ? `${sel.label}: ${share ? `share of ${what}` : 'supply'}` : share ? `Share of ${what}, by ${nm}` : `${cap(what)}: ${usd(tot[tot.length - 1])}, by ${nm}`,
      sub: `${spanWords()}${isNum(r.days) && r.days < spanDays() ? ` · last ${r.label} shaded` : ''}`,
      config: () => {
        const c = U.lineConfig({ labels, datasets, yFmt: fmt, spanDays: span, stacked: !sel, endLabel: sel ? false : { fmt, spread: true, short: true, pad: 142 }, yExtra: share && !sel ? { min: 0, max: 100 } : { beginAtZero: true }, band: bandOf(g, r) });
        if (share) delete c.options.plugins.tooltip.callbacks.footer;
        else c.options.scales.y.ticks.callback = (v) => axis(v);
        return c;
      },
      table: () => seriesTable(labels, list, rows, fmt, !sel && !share),
    });
  }
  function seriesTable(labels, list, rows, fmt, total) {
    const step = labels.length > 120 && tOf(labels[1]) - tOf(labels[0]) === DAY ? 7 : 1, idx = [];
    for (let i = labels.length - 1; i >= 0; i -= step) idx.push(i);
    return U.table({ wrap: 'tall', caption: 'Newest first.', head: ['Date', ...list.map((x) => x.label), ...(total ? ['Total'] : [])],
      rows: idx.map((i) => ({ cells: [U.fmtDate(labels[i]), ...rows.map((r) => (isNum(r[i]) ? fmt(r[i]) : '—')), ...(total ? [fmt(rows.reduce((s, r) => s + (r[i] || 0), 0))] : [])] })) });
  }
  function growthFigure({ sel, shown, nm, key }) {
    const m = S.data, r = rng(), days = isNum(r.days) ? r.days : null, g = gridOf(m, days), labels = g.map(isoOf), t0 = g[0];
    const want = sel && !shown.includes(sel) ? [sel, ...shown] : shown;
    // A series needs a level at the start; one that began at a few hundred thousand dollars has no rate worth drawing.
    const ok = want.filter((x) => (at(x, t0) || 0) >= 1e7), out = want.filter((x) => !ok.includes(x));
    if (!ok.length) return U.h('figure', { class: 'viz' }, U.h('figcaption', null, `Growth in supply by ${nm} ${over()}`), U.h('p', { class: 'note-line', 'data-nogrowth': '' }, `No ${nm} had $10M of supply on ${U.fmtDate(labels[0])}, so there is nothing to measure growth from. Choose a shorter period.`));
    const rows = ok.map((x) => { const b = at(x, t0); return g.map((t) => { const v = at(x, t); return isNum(v) ? 100 * (v / b - 1) : null; }); });
    const list = ok.map((x) => ({ label: x.label, color: sel ? (x === sel ? x.color || U.TOK.ink : U.TOK.neutral) : x.color }));
    const mk = g.map((t) => at(m.usd, t)), mkRow = mk.map((v) => 100 * (v / mk[0] - 1));
    if (U.state.by !== 'fx') { rows.push(mkRow); list.push({ label: 'Market', color: U.TOK.ink, dash: true }); }
    const fmt = (v) => (v === 0 ? '0%' : U.fmtPct(v, { signed: true }));
    return U.figure({
      key, late: [], size: 'lg', title: `Growth in supply by ${nm} ${over()}`,
      sub: [`Percent change from ${U.fmtDate(labels[0])}${U.state.by === 'fx' ? '' : '; dashed: the whole market'}`, out.length ? `. Not drawn (under $10M then): ${out.map((x) => x.label).join(', ')}` : null],
      config: () => U.lineConfig({ labels, yFmt: fmt, spanDays: (g[g.length - 1] - g[0]) / DAY, endLabel: { fmt, spread: true, short: true, pad: 142 },
        datasets: list.map((x, i) => U.lineDs(x.label, rows[i], x.color, { borderWidth: x.dash || (sel && list[i].label === sel.label) ? 2.5 : 1.75, borderDash: x.dash ? [5, 4] : undefined })) }),
      table: () => seriesTable(labels, list, rows, fmt, false),
    });
  }
  function netFigure(ctx, { sel, shown, base, what, nm, key }) {
    const m = S.data, b = bucketsOf(m, spanDays()), kind = b.length ? b[0].kind : 'week';
    const diff = (f) => b.map((x) => { const a = f(x.from) || 0, z = f(x.to) || 0; return z - a; });
    // The coins (chains, currencies) with the largest flows of the span are drawn: five on a phone.
    const size = (x) => x.v.reduce((a, v) => a + Math.abs(v), 0), own = (sel ? [sel] : shown).map((x) => ({ label: x.label, color: x.color || U.TOK.neutral, v: diff((t) => at(x, t)) }));
    const keep = new Set(own.slice().sort((a, b2) => size(b2) - size(a)).slice(0, U.narrow() ? 5 : SHOWN)), list = own.filter((x) => keep.has(x));
    const net = sel ? list[0].v : diff(base);
    if (!sel) list.push({ label: 'Others', color: U.TOK.neutral, v: net.map((n, i) => n - list.reduce((s, x) => s + x.v[i], 0)) });
    // The running month or quarter says how far it goes.
    const open = (x) => x.kind !== 'week' && x.to === tOf(m.asOf) && new Date((x.to + DAY) * 1000).getUTCDate() !== 1;
    const name = (x) => `${bucketName(x)}${open(x) ? ` (to ${md(m.asOf)})` : ''}`;
    const bucketName = (x) => (x.kind === 'quarter' ? `Q${Math.floor(new Date(x.to * 1000).getUTCMonth() / 3) + 1} ${isoOf(x.to).slice(0, 4)}` : x.kind === 'month' ? U.fmtMonthYear(isoOf(x.to)) : `Week to ${md(isoOf(x.to))}`);
    const tick = (x) => (x.kind === 'quarter' ? `Q${Math.floor(new Date(x.to * 1000).getUTCMonth() / 3) + 1} ’${isoOf(x.to).slice(2, 4)}` : x.kind === 'month' ? U.fmtMonthYear(isoOf(x.to)).slice(0, 3) : md(isoOf(x.to)));
    const fmt = (v) => usd(v, { signed: true }), down = net.filter((x) => x < 0).length;
    const up = b.length - down, title = `${sel ? sel.label : cap(what)}: supply ${down > up ? 'fell' : 'rose'} in ${Math.max(down, up)} of the last ${b.length} ${kind}s`;
    return U.figure({
      key, late: [], size: 'lg', title, sub: `Net new supply per ${kind}${sel ? '' : `, by ${nm}; the white dot is the total`}`,
      config: () => ({
        type: 'bar',
        data: { labels: b.map(tick), datasets: [
          ...(sel ? [] : [{ type: 'line', label: 'Total', data: net, showLine: false, borderColor: U.TOK.ink, backgroundColor: U.TOK.ink, pointBackgroundColor: '#ffffff', pointBorderColor: U.TOK.page, pointBorderWidth: 1.5, pointRadius: b.length > 20 ? 3.5 : 5, pointHoverRadius: 6, pointStyle: 'circle', stack: 'net', order: 0 }]),
          ...list.map((x) => ({ label: x.label, data: x.v, backgroundColor: sel ? x.v.map((v) => (v < 0 ? U.TOK['div-neg'] : U.TOK['div-pos'])) : U.alpha(x.color, 0.85), stack: 'bars', order: 1, maxBarThickness: 44, pointStyle: 'rect' })),
        ] },
        options: {
          interaction: { mode: 'index', intersect: false },
          scales: {
            x: { stacked: true, grid: { display: false }, border: { color: U.TOK.axis }, ticks: { color: U.TOK['ink-muted'], maxRotation: 0, autoSkip: true, autoSkipPadding: 12 } },
            y: { stacked: true, grid: { color: (c) => (c.tick && c.tick.value === 0 ? U.TOK['ink-muted'] : U.TOK.hair), drawTicks: false }, border: { display: false }, ticks: { color: U.TOK['ink-muted'], maxTicksLimit: 6, padding: 6, callback: (v) => axis(v, { signed: true }) } },
          },
          plugins: { tooltip: { filter: (c) => c.datasetIndex === 0 || Math.abs(c.parsed.y) >= 5e5, callbacks: { title: (it) => (it[0] ? name(b[it[0].dataIndex]) : ''), label: (c) => ` ${fmt(c.parsed.y)}  ${c.dataset.label}` } } },
        },
      }),
      legend: list, table: () => U.table({ wrap: 'tall', caption: 'Newest first.', head: [cap(kind), ...list.map((x) => x.label), ...(sel ? [] : ['Total'])], rows: b.map((x, i) => ({ cells: [name(x), ...list.map((q) => fmt(q.v[i])), ...(sel ? [] : [fmt(net[i])])] })).reverse() }),
    });
  }

  // The picked item in words and numbers.
  function detailNode(ctx) {
    const x = plan(ctx).sel, m = S.data;
    if (!x) return null;
    const c = x.raw, by = U.state.by, facts = [];
    if (by === 'coins') {
      if (c.backing) facts.push(['Backing', { fiat: 'Cash and Treasuries', crypto: 'Crypto or on-chain assets', algorithmic: 'Algorithmic' }[c.backing]]);
      if (isNum(c.price)) facts.push(['Price', `$${c.price.toFixed(4)}`]);
      if (c.chains.length) facts.push([`On ${U.plural(c.chainCount, 'chain')}`, c.chains.map((q) => `${q.chain} ${U.fmtPortion(q.share)}`).join(', ')]);
    } else if (c.holders) {
      const hs = c.holders.filter((q) => q.share >= 0.005).slice(0, 5);
      facts.push([`Holds ${U.plural(c.coinCount, 'coin')}`, hs.map((q) => `${q.label} ${U.fmtPortion(q.share)}`).join(', ')]);
      const mv = c.holders.slice().sort((a, b) => Math.abs(b.d30) - Math.abs(a.d30)).slice(0, 3).filter((q) => Math.abs(q.d30) >= 1e6);
      if (mv.length) facts.push(['Largest moves, 30 days', mv.map((q) => `${q.label} ${usd(q.d30, { signed: true })}`).join(', ')]);
    }
    if (c.first) facts.push(['In the data since', U.fmtDate(c.first)]);
    if (c.step) facts.push(['Largest one-day move, 12 months', `${usd(c.step.usd, { signed: true })} on ${U.fmtDate(c.step.date)}`]);
    const gap = by === 'coins' ? m.notes.filter((n) => n.kind === 'gap' && n.coin === c.id) : [];
    for (const n of gap) facts.push(['Data gap', `No data ${U.fmtDate(n.from)} to ${U.fmtDate(n.to)}; the last value is carried`]);
    const wins = [['d7', '7d'], ['d30', '30d'], ['d90', '90d'], ['d365', '1y']];
    return U.h('div', { class: 'xdetail', 'data-detail': x.key },
      U.h('div', { class: 'xd-head' }, U.h('b', null, x.label), x.name && x.name !== x.label ? U.h('span', { class: 'muted' }, x.name) : null, U.h('span', null, usd(x.supplyUsd)), U.h('button', { type: 'button', class: 'btn', 'data-pick': '' }, `Show all`)),
      U.h('div', { class: 'xd-wins' }, wins.map(([w, l]) => { const ch = c.change[w]; return U.h('div', { class: 'xd-win' }, U.h('span', { class: 'muted' }, l), U.h('b', null, ch ? usd(ch.abs, { signed: true }) : '—'), U.h('span', null, pctNode(ch))); })),
      U.h('dl', { class: 'facts' }, facts.map(([k, v]) => U.h('div', null, U.h('dt', null, k), U.h('dd', null, v)))));
  }
  const SORTS = { supply: (x) => x.supplyUsd, abs: (x) => (x.ch ? x.ch.abs : null), pct: (x) => (x.ch ? (x.ch.isNew ? Infinity : x.ch.pct) : null), pp: (x) => (x.sh ? x.sh.pp : null), price: (x) => (isNum(x.raw.price) ? Math.abs(x.raw.price - 1) : null) };
  function rankTable(ctx) {
    const m = S.data, r = rng(), by = U.state.by, g = gridOf(m, spanDays());
    const every = Math.max(1, Math.floor(g.length / 90)), sg = g.filter((_, i) => (g.length - 1 - i) % every === 0);
    const total = ctx.total.supplyUsd, tch = changeOf(m, { ...ctx.total, daily: ctx.total.daily }, r);
    const rows = plan(ctx).pool.map((x) => {
      const ch = changeOf(m, x, r), prevT = tch && isNum(r.days) ? total - tch.abs : null;
      return { ...x, ch, sh: { s1: x.supplyUsd / total, pp: ch && prevT > 0 ? (x.supplyUsd / total - (x.supplyUsd - ch.abs) / prevT) * 100 : null } };
    });
    const s = S.sort || { k: 'supply', dir: -1 }, val = SORTS[s.k];
    rows.sort((a, b) => { const x = val(a), y = val(b); if (!isNum(x) && x !== Infinity) return 1; if (!isNum(y) && y !== Infinity) return -1; return x === y ? b.supplyUsd - a.supplyUsd : (x - y) * s.dir; });
    const shown = S.all ? rows : rows.slice(0, ROWS);
    const th = (k, t, cls, tip) => U.h('th', { scope: 'col', class: cls || null, 'aria-sort': s.k === k ? (s.dir < 0 ? 'descending' : 'ascending') : null }, U.h('button', { type: 'button', class: 'thb', 'data-sort': k, 'data-tip': tip || null }, t, s.k === k ? (s.dir < 0 ? ' ↓' : ' ↑') : ''));
    const last = { coins: 'Main chain', chains: 'Main coin', fx: 'Main coin' }[by];
    const tail = (x) => (by === 'coins' ? (x.raw.chains[0] ? `${x.raw.chains[0].chain} ${U.fmtPortion(x.raw.chains[0].share)}` : '—') : x.raw.holders && x.raw.holders[0] ? `${x.raw.holders[0].label} ${U.fmtPortion(x.raw.holders[0].share)}` : '—');
    const body = shown.map((x) => {
      const vals = sg.map((t) => at(x, t)), stp = stepIn(m, x, r, x.ch), on = U.state.pick === x.key;
      const spark = x.daily ? U.mini({ n: sg.length, series: [{ values: vals, color: x.ch && x.ch.abs < 0 ? U.TOK['div-neg'] : U.TOK['div-pos'] }], h: 24, label: null }) : '—';
      const off = isNum(x.raw.price) ? x.raw.price - 1 : null;
      return U.h('tr', { class: on ? 'on' : null }, U.h('th', { scope: 'row', class: 'l' }, U.h('button', { type: 'button', class: 'rowb', 'data-pick': on ? '' : x.key, 'data-row': x.key, 'aria-pressed': String(on), 'data-tip': x.name && x.name !== x.label ? x.name : null }, x.color ? U.swatch(x.color) : U.h('span', { class: 'swatch none' }), U.h('span', null, x.label), x.raw.issuer ? U.h('span', { class: 'badge' }, 'Paxos') : null)),
        U.h('td', { class: 'tspark' }, spark), U.h('td', null, usd(x.supplyUsd)),
        U.h('td', { class: 'd-' + tone(x.ch && x.ch.abs) }, x.ch ? usd(x.ch.abs, { signed: true }) : '—', stp ? U.h('span', { class: 'stepmark', 'data-tip': stepNote(stp), tabindex: '0', 'aria-label': stepNote(stp) }, '*') : null),
        isNum(r.days) ? U.h('td', { class: 'd-' + tone(x.ch && x.ch.abs) }, pctNode(x.ch)) : null, U.h('td', { class: 'opt' }, U.fmtShare(x.sh.s1)),
        U.h('td', { class: 'opt' }, isNum(x.sh.pp) ? (Math.abs(x.sh.pp) < 0.005 ? '0.00' : `${x.sh.pp > 0 ? '+' : '−'}${Math.abs(x.sh.pp).toFixed(2)}`) : '—'),
        by === 'coins' ? U.h('td', { class: 'opt' + (isNum(off) && Math.abs(off) >= 0.005 ? ' s-warn' : ''), 'data-tip': isNum(off) ? U.pegWords(off) : null }, isNum(x.raw.price) ? `$${x.raw.price.toFixed(3)}` : '—') : null,
        last ? U.h('td', { class: 'opt l' }, tail(x)) : null);
    });
    const starred = shown.some((x) => stepIn(m, x, r, x.ch));
    return [U.h('div', { class: 'tw' }, U.h('table', { class: 'rank' }, U.h('caption', { class: 'sr-only' }, `${cap(ctx.what)}, by ${ctx.noun}, ${over()}`),
      U.h('thead', null, U.h('tr', null, U.h('th', { scope: 'col', class: 'l' }, cap(ctx.noun)), U.h('th', { scope: 'col', class: 'tspark' }, U.narrow() ? 'Trend' : spanWords()), th('supply', 'Supply'), th('abs', U.narrow() ? 'Change' : isNum(r.days) ? `Change ${r.label}` : 'Change, all time'), isNum(r.days) ? th('pct', '%') : null, U.h('th', { scope: 'col', class: 'opt' }, 'Share'), th('pp', 'Share, pp', 'opt', 'Change in share, percentage points'), by === 'coins' ? th('price', 'Price', 'opt', 'Sorted by distance from $1') : null, last ? U.h('th', { scope: 'col', class: 'opt l' }, last) : null)),
      U.h('tbody', null, body))),
    U.h('div', { class: 'rank-foot' }, rows.length > ROWS ? U.h('button', { type: 'button', class: 'linkbtn', 'data-allrows': '', 'aria-expanded': String(S.all) }, S.all ? `Show the first ${ROWS}` : `Show all ${rows.length}`) : null, starred ? U.h('span', { class: 'note-line' }, '* mostly one day’s move') : null)];
  }

  // ===== 3. What each chain runs on =====
  function mixNode() {
    const m = S.data, r = rng(), col = coinColors(), top = m.coins.slice(0, 2);
    const iss = m.coins.filter((c) => c.issuer && col[c.id]);
    const cols = [...top, ...iss.filter((c) => m.chains.some((x) => x.holders.some((q) => q.id === c.id && q.share >= 0.005)))];
    const rows = m.chains.map((c) => {
      const by = new Map(c.holders.map((q) => [q.id, q])), ch = changeOf(m, c, r);
      return { c, ch, parts: cols.map((k) => ({ k, share: (by.get(k.id) || {}).share || 0 })), iss: c.holders.filter((q) => q.issuer).reduce((s, q) => s + q.usd, 0) / (c.heldUsd || 1) };
    });
    const pool = S.mix === 'issuer' ? rows.filter((x) => x.iss >= 0.005).sort((a, b) => b.iss - a.iss) : S.mix === 'move' ? rows.filter((x) => x.ch).sort((a, b) => Math.abs(b.ch.abs) - Math.abs(a.ch.abs)) : rows;
    const list = pool.slice(0, 12);
    const legend = [...cols.map((k) => ({ label: k.label, color: col[k.id] })), { label: 'Other coins', color: U.TOK.axis }];
    const node = list.map((x) => {
      const tr = U.h('span', { class: 'track stack mixbar' }), known = x.parts.reduce((s, q) => s + q.share, 0);
      for (const q of [...x.parts.map((y) => ({ w: y.share, color: col[y.k.id] })), { w: Math.max(0, 1 - known), color: U.TOK.axis }]) if (q.w > 0.002) { const s = U.h('span', { class: 'seg-fill', color: q.color }); s.style.width = q.w * 100 + '%'; tr.append(s); }
      const s = stepIn(m, x.c, r, x.ch), lead = x.c.holders[0];
      return U.h('button', { type: 'button', class: 'brow mix', 'data-pick': x.c.name, 'data-row': x.c.name, 'data-pickby': 'chains', 'data-tip': [x.c.name, ...x.c.holders.filter((q) => q.share >= 0.005).map((q) => `${q.label} ${U.fmtPortion(q.share)} · ${usd(q.usd)} (${usd(q.d30, { signed: true })} in 30d)`), s ? stepNote(s) : null].filter(Boolean).join('\n') },
        U.h('span', { class: 'bl' }, U.h('span', null, x.c.name)), tr, U.h('span', { class: 'ld' }, lead ? `${lead.label} ${U.fmtPortion(lead.share)}` : ''), U.h('span', { class: 'bv' }, usd(x.c.supplyUsd)), U.h('span', { class: 'bv d-' + tone(x.ch && x.ch.abs) }, x.ch ? usd(x.ch.abs, { signed: true }) : '—'));
    });
    const two = m.chains.slice(0, 2), sh = two.reduce((s, c) => s + c.supplyUsd, 0) / m.usd.supplyUsd;
    return [U.h('div', { class: 'sec-head' }, U.h('h2', { id: 'h-mix' }, 'What each chain runs on'), seg('mix', MIX, S.mix, 'Chains shown')),
      U.h('p', { class: 'note-line' }, `${two.map((c) => c.name).join(' and ')} hold ${U.fmtPortion(sh)} of all dollar stablecoins. Change ${over()}.`),
      U.h('div', { class: 'legend', 'aria-hidden': 'true' }, legend.map((l) => U.h('span', null, U.swatch(l.color), l.label))),
      U.h('div', { class: 'bars', 'data-graphic': 'bars' }, node)];
  }

  // ===== 4. Income and activity =====
  function incomeNode() {
    const xs = S.data.issuers;
    if (!xs.length) return null;
    const max = xs[0].d30, tot = xs.reduce((s, x) => s + x.d30, 0);
    return U.figure({ key: 'x-income', late: [], title: `${xs[0].name} earns ${U.fmtPortion(xs[0].d30 / tot)} of what reserve-backed issuers make`, sub: 'Estimated reserve income, last 30 days (DefiLlama model), and change on the 30 days before',
      body: () => U.h('div', { class: 'bars', 'data-graphic': 'bars' }, xs.map((x) => {
        const f = U.h('span', { class: 'solid', color: x.issuer ? U.TOK.ink : U.TOK.neutral }), p = x.prev30 > 0 ? (100 * (x.d30 - x.prev30)) / x.prev30 : null;
        f.style.width = Math.max(0.5, (100 * x.d30) / max) + '%';
        return U.h('div', { class: 'brow mv', 'data-tip': isNum(x.y1) ? `${x.name}: ${usd(x.y1)} over 12 months` : null }, U.h('span', { class: 'bl' }, U.h('span', null, x.name)), U.h('span', { class: 'track' }, f), U.h('span', { class: 'bv' }, usd(x.d30)), U.h('span', { class: 'bp' }, isNum(p) ? U.nw(U.fmtPct(p)) : ''));
      })),
      table: () => U.table({ head: ['Issuer', '30 days', '30 days before', '12 months'], rows: xs.map((x) => ({ cells: [x.name, usd(x.d30), usd(x.prev30), usd(x.y1)] })) }) });
  }
  function activityNode() {
    const xs = S.data.activity, m = S.data;
    if (!xs.length) return null;
    const col = coinColors(), mean = (v) => { const y = v.filter(isNum); return y.length > 15 ? y.reduce((a, b) => a + b, 0) / y.length : null; };
    const days = isNum(spanDays()) ? spanDays() : 400;
    const rows = xs.map((a) => {
      const v = a.daily.values, sm = v.map((_, i) => { const w = v.slice(Math.max(0, i - 6), i + 1).filter(isNum); return w.length ? w.reduce((p, q) => p + q, 0) / w.length : null; });
      const yr = v.length >= 395 ? mean(v.slice(-395, -365)) : null;
      return { a, sm: sm.slice(-Math.min(days, sm.length)), yoy: yr > 0 ? 100 * (a.mean30 / yr - 1) : null };
    });
    return U.figure({ key: 'x-activity', late: [], title: 'Addresses using each coin per day', sub: `30-day average, change on a year earlier; lines are 7-day averages, ${days === 400 ? '13 months' : spanWords()}, each on its own scale`,
      body: () => U.h('div', { class: 'actlist', 'data-graphic': 'multiples' }, rows.map((x) => U.h('div', { class: 'act' }, U.h('span', { class: 'bl' }, U.swatch(col[x.a.coin] || U.TOK.neutral), U.h('span', null, `${x.a.label} on ${x.a.chain}`)), U.mini({ n: x.sm.length, series: [{ values: x.sm, color: col[x.a.coin] || U.TOK.neutral }], h: 30 }), U.h('span', { class: 'bv' }, x.a.mean30 >= 1e6 ? `${(x.a.mean30 / 1e6).toFixed(2)}M` : x.a.mean30 >= 1e4 ? `${Math.round(x.a.mean30 / 1e3)}K` : U.fmtCount(x.a.mean30)), U.h('span', { class: 'bp' }, isNum(x.yoy) ? U.nw(U.fmtPct(x.yoy)) : '—')))),
      table: () => U.table({ head: ['Coin and chain', '30-day average', 'Year on year'], rows: rows.map((x) => ({ cells: [`${x.a.label} on ${x.a.chain}`, U.fmtCount(x.a.mean30), isNum(x.yoy) ? U.fmtPct(x.yoy) : '—'] })) }) });
  }
  function notesNode() {
    const m = S.data, gaps = m.notes.filter((n) => n.kind === 'gap');
    return [U.h('p', { class: 'note-line' }, `Supply, chains and income: DefiLlama. Addresses: Coin Metrics, for the chains it covers. Changes count tokens at today’s price, so a small price wobble is not shown as a flow.`,
      gaps.length ? ` DefiLlama has no data for ${U.joinAnd(gaps.map((n) => `${n.label} (${md(n.from)} to ${md(n.to)})`))}; the last value is carried across, so totals here can differ from DefiLlama’s for those days.` : ''),
    U.h('p', { class: 'note-line' }, U.h('a', { href: API }, 'Market data (JSON)'))];
  }

  // ===== Render =====
  const PARTS = {
    market: () => [U.h('div', { class: 'overview' }, heroNode(), moversNode()), tilesNode()],
    explore: () => { const ctx = itemsOf(); return [U.h('h2', { id: 'h-explore' }, 'Explore the trend'), controlsNode(ctx), explorerFigure(ctx), detailNode(ctx), rankTable(ctx)]; },
    mix: mixNode,
    money: () => { const xs = [incomeNode(), activityNode()].filter(Boolean); return [U.h('h2', { id: 'h-money' }, 'Income and activity'), U.h('div', { class: 'lens-grid' + (xs.length < 2 ? ' one' : '') }, xs), notesNode()]; },
  };
  M.parts = PARTS;
  const sigs = {};
  function render() {
    if (!U || !$('market')) return;
    const m = S.data, st = U.state;
    $('market').setAttribute('aria-busy', String(S.loading));
    if (!m) {
      for (const id of ['explore', 'mix', 'money']) $(id).hidden = true;
      const sig = S.error ? 'error' : 'loading';
      if (sigs.market === sig) return;
      sigs.market = sig;
      $('market').replaceChildren(S.error ? U.h('div', { class: 'error-panel', role: 'alert' }, U.h('h2', null, 'Market data unavailable'), U.h('p', null, `${S.error.message}. The Paxos section below has its own data.`), U.h('p', null, U.h('button', { type: 'button', class: 'btn', 'data-reload-market': '' }, 'Retry'))) : U.h('div', { class: 'overview' }, U.h('div', { class: 'hero' }, U.h('div', { class: 'h-label', role: 'status' }, 'Loading the market…'), U.h('div', { class: 'h-fig empty' }, '—'))));
      return;
    }
    const w = `${m.generatedAt}|${st.range}|${U.narrow()}|${U.colorSig()}`;
    const sig = { market: w, explore: `${w}|${st.by}|${st.view}|${st.ex}|${st.pick}|${S.all}|${S.sort ? S.sort.k + S.sort.dir : ''}`, mix: `${w}|${S.mix}`, money: w };
    for (const [id, build] of Object.entries(PARTS)) {
      const el = $(id);
      el.hidden = false;
      if (sigs[id] === sig[id]) continue;
      sigs[id] = sig[id];
      U.destroyCharts(el);
      try {
        U.put(el, build());
      } catch (e) {
        console.error(`market section ${id} failed`, e);
        el.replaceChildren(U.h('p', { class: 'fail' }, 'This part couldn’t be drawn.'));
      }
    }
  }
  async function load() {
    if (S.loading) return;
    S.loading = true;
    render();
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null, timer = setTimeout(() => ctrl && ctrl.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(API, ctrl ? { signal: ctrl.signal } : undefined);
      if (!res.ok) throw new Error(`The market data service answered HTTP ${res.status}`);
      const p = await res.json();
      validate(p);
      const old = S.data ? Date.parse(S.data.generatedAt) : NaN;
      if (!(Date.parse(p.generatedAt) < old)) S.data = p; // an older copy never replaces a newer one
      S.error = null;
      S.at = Date.now();
    } catch (e) {
      S.error = e && e.name === 'AbortError' ? new Error('The market data service did not respond') : e instanceof Error ? e : new Error(String(e));
    } finally {
      clearTimeout(timer);
      S.loading = false;
      if (S.data && U.state.pick && !itemsOf().items.some((x) => x.key === U.state.pick)) U.state.pick = null;
      U.onMarket(S.data);
    }
  }
  const expired = () => !S.data || (Date.now() - Date.parse(S.data.generatedAt) > ((S.data.cache && S.data.cache.sMaxAge) || 1800) * 1000 && Date.now() - S.at > 60000);
  // Returns true when the click was one of this file's controls.
  function onClick(t) {
    const ds = t.dataset;
    if (ds.reloadMarket !== undefined) return void load() || true;
    if (!S.data) return false;
    if (ds.by) {
      S.sort = null;
      S.all = false;
      return U.setState({ by: ds.by, pick: null, ex: ds.by === 'fx' ? false : U.state.ex }), true;
    }
    if (ds.view) return U.setState({ view: ds.view }), true;
    if (ds.ex !== undefined) {
      const ex = !U.state.ex, two = itemsOf().items.slice(0, 2).map((x) => x.key);
      return U.setState({ ex, pick: ex && two.includes(U.state.pick) ? null : U.state.pick }), true;
    }
    if (ds.pick !== undefined) {
      const by = ds.pickby || U.state.by;
      U.setState({ by, pick: ds.pick || null, ex: ds.pick ? false : U.state.ex });
      if (ds.pickby) U.scrollToEl($('explore'));
      return true;
    }
    if (ds.sort) return (S.sort = S.sort && S.sort.k === ds.sort ? { k: ds.sort, dir: -S.sort.dir } : { k: ds.sort, dir: -1 }), U.render(), true;
    if (ds.allrows !== undefined) return (S.all = !S.all), U.render(), true;
    if (ds.mix) return (S.mix = ds.mix), U.render(), true;
    return false;
  }
  Object.assign(M, { init(ui) { U = ui; }, render, load, expired, onClick, data: () => S.data });
})(typeof window !== 'undefined' ? window : globalThis);
