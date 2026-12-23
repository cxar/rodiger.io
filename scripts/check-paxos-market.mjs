#!/usr/bin/env node
// Offline checks for the stablecoin market half of /paxos (lib/paxos/market.js, api/stablecoins.js,
// pages/paxos/market.js), run by check-paxos-dashboard.mjs:
//   1. the payload on a small synthetic upstream with known answers: token-flow changes (a price wobble is
//      not a flow), a gap in a coin's history carried in the coin, the total and the chain, a one-day step
//      named, a new coin, the issuer's coins, currencies at a constant exchange rate, coins + rest = total
//      on every day, partial and total upstream failure
//   2. the API handler: headers, HEAD/OPTIONS/405, 502 no-store
//   3. the page under the DOM shim, market.js and app.js together: every dimension × measure × period with
//      no console error or NaN, controls and their URL state, a picked item, sorting, one market total for
//      both halves, upstream text never parsed as HTML, and each half standing when the other is down
//   4. static: scripts, CSP-safe code, deploy config, nothing about coins or chains hard-coded
// No network. PAXOS_CHECK_KEEP_GOING=1 lists every failure instead of stopping at the first.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { createFixtureFetch, loadFixture } from './fixtures/paxos/fixture-fetch.mjs';
import { createPage } from './fixtures/paxos/dom-shim.mjs';

const require = createRequire(import.meta.url);
const T0 = performance.now();
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
let checks = 0;
const failed = [], KEEP_GOING = process.env.PAXOS_CHECK_KEEP_GOING === '1';
const ok = (cond, msg) => { if (KEEP_GOING && !cond) return void failed.push(msg); assert.ok(cond, msg); checks++; };
const near = (a, b, tol = 1) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tol;

const MK = require('../lib/paxos/market.js');
const R = require('../lib/paxos/registry.js');
const { createCache } = require('../lib/paxos/cache.js');
const { createHandler } = require('../api/stablecoins.js');
const DAY = 86400;

// ---------- synthetic upstream ----------
const fixture = loadFixture(), NOW = fixture.now, END = Math.floor(NOW / DAY) * DAY, N = 800;
const B = 1e9, M = 1e6, EVIL = '<img src=x onerror=alert(1)>';
// native supply by age in days (0 = the last day); price by age; first age; missing ages
const COINS = [
  { id: 1, symbol: 'AAA', name: 'Alpha', gecko: 'alpha', nat: (a) => 100 * B + 10 * M * (N - a), px: (a) => (a === 0 ? 0.999 : 1.001), split: { One: 0.5, Two: 0.5 } }, // a 0.2% price move over a steady issue
  { id: 2, symbol: 'BBB', name: EVIL, gecko: 'beta', nat: () => 40 * B, px: () => 1, split: { One: 1 } },
  { id: 3, symbol: 'CCC', name: 'Gamma', gecko: 'gamma', nat: () => 2 * B, px: () => 1, gap: [20, 60], split: { Two: 1 } }, // no data for ages 20..60
  { id: 4, symbol: 'DDD', name: 'Delta', gecko: 'delta', nat: (a) => (a >= 10 ? 1 * B : 3 * B), px: () => 1, split: { One: 1 } }, // +$2B on one day
  { id: 5, symbol: 'EEE', name: 'Epsilon', gecko: 'epsilon', nat: (a) => (50 - a) * 10 * M + 10 * M, px: () => 1, first: 50, split: { Two: 1 } },
  { id: 6, symbol: 'PPP', name: 'Issued One', gecko: 'issued-one', nat: (a) => 3 * B - 2 * M * (N - a), px: () => 1, split: { One: 1 } },
  { id: 7, symbol: 'OLD', name: 'Issued Old', gecko: 'binance-usd', nat: () => 60 * M, px: () => 1, split: { One: 1 } },
  { id: 8, symbol: 'ZZZ', name: 'Dead', gecko: 'dead', nat: () => 9 * B, px: () => 1, dead: true, split: { One: 1 } },
];
const gone = (c, a) => (c.first !== undefined && a > c.first) || (c.gap && a >= c.gap[0] && a <= c.gap[1]);
const ages = [...Array(N).keys()].reverse(), live = COINS.filter((c) => !c.dead);
const fx = (a) => (a === 0 ? 1.2 : 1.0); // the euro rises 20% on the last day; its native supply does not
const row = (a, usdV, nat = usdV, eur = null) => ({ date: String(END - a * DAY), totalCirculating: { peggedUSD: nat, ...(eur ? { peggedEUR: eur } : {}) }, totalCirculatingUSD: { peggedUSD: usdV, ...(eur ? { peggedEUR: eur * fx(a) } : {}) } });
const LL = 'https://stablecoins.llama.fi', REST = 5 * B;
const sumAt = (a, f) => live.filter((c) => !gone(c, a)).reduce((s, c) => s + f(c, a), 0);
const entry = (c, peg = 'peggedUSD') => ({
  id: String(c.id), name: c.name, symbol: c.symbol, gecko_id: c.gecko, pegType: peg, pegMechanism: 'fiat-backed', price: c.px(0), ...(c.dead ? { deadFrom: '2024-01-01' } : {}),
  circulating: { [peg]: c.nat(0) }, circulatingPrevDay: { [peg]: c.nat(1) }, circulatingPrevWeek: { [peg]: c.nat(7) }, circulatingPrevMonth: { [peg]: c.nat(30) }, chains: Object.keys(c.split),
  chainCirculating: Object.fromEntries(Object.entries(c.split).map(([k, f]) => [k, { current: { [peg]: c.nat(0) * f }, circulatingPrevDay: { [peg]: c.nat(1) * f }, circulatingPrevWeek: { [peg]: c.nat(7) * f }, circulatingPrevMonth: { [peg]: c.nat(30) * f } }])),
});
const EUR = { id: 90, symbol: 'EUX', name: 'Euro One', gecko: 'eux', nat: () => 500 * M, px: () => 1.2, split: { One: 1 } };
const answers = {
  [`${LL}/stablecoins?includePrices=true`]: { peggedAssets: [...COINS.map((c) => entry(c)), entry(EUR, 'peggedEUR')], chains: ['One', 'Two'].map((name) => ({ name, gecko_id: null, tokenSymbol: null, totalCirculatingUSD: { peggedUSD: live.reduce((s, c) => s + c.nat(0) * (c.split[name] || 0), 0) } })) },
  [`${LL}/stablecoincharts/all`]: ages.map((a) => row(a, sumAt(a, (c) => c.nat(a) * c.px(a)) + REST, sumAt(a, (c) => c.nat(a)) + REST, 500 * M)),
  [`https://api.llama.fi/summary/fees/${R.ISSUER.feesSlug}?dataType=dailyFees`]: { name: 'x', totalDataChart: [[END - DAY, 10]], totalDataChartBreakdown: [[END - DAY, { Chain: { 'Issuer': { 'Issued One Yield': 5 } } }]], breakdownMethodology: {} },
  'https://api.llama.fi/overview/fees?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true&dataType=dailyFees': { protocols: [{ name: 'Big Issuer', slug: 'big', category: 'Stablecoin Issuer', total30d: 500 * M, total60dto30d: 490 * M, total1y: 5 * B }, { name: 'Us Stablecoin Issuer', slug: R.ISSUER.feesSlug, category: 'Stablecoin Issuer', total30d: 17 * M, total60dto30d: 18 * M, total1y: 200 * M }, { name: 'A DEX', slug: 'dex', category: 'Dexs', total30d: 900 * M }] },
  'https://community-api.coinmetrics.io/v4/catalog-v2/asset-metrics?metrics=AdrActCnt&page_size=10000': { data: [{ asset: 'aaa_eth' }, { asset: 'other_eth' }] },
};
for (const c of COINS) {
  answers[`${LL}/stablecoincharts/all?stablecoin=${c.id}`] = ages.filter((a) => !gone(c, a)).map((a) => row(a, c.nat(a) * c.px(a), c.nat(a)));
  answers[`${LL}/stablecoin/${c.id}`] = { id: String(c.id), name: c.name, symbol: c.symbol, chainBalances: Object.fromEntries(Object.entries(c.split).map(([k, f]) => [k, { tokens: ages.filter((a) => !gone(c, a)).map((a) => ({ date: END - a * DAY, circulating: { peggedUSD: c.nat(a) * f } })) }])) };
}
for (const name of ['One', 'Two']) answers[`${LL}/stablecoincharts/${name}`] = ages.map((a) => row(a, sumAt(a, (c) => c.nat(a) * c.px(a) * (c.split[name] || 0))));
const makeFetch = (broken = () => false) => {
  const f = async (url) => {
    const u = String(url);
    if (broken(u)) return new Response('down', { status: 503 });
    if (u.includes('/timeseries/asset-metrics')) return new Response(JSON.stringify({ data: ages.slice(-400).map((a) => ({ asset: 'aaa_eth', time: new Date((END - (a + 1) * DAY) * 1000).toISOString(), AdrActCnt: String(200000 + a) })) }));
    return u in answers ? new Response(JSON.stringify(answers[u])) : new Response('not found', { status: 404 });
  };
  f.noThrottle = true;
  return f;
};
// The issuer's coins come from fee labels; the synthetic one is named directly.
const labelNames = R.feeLabelNames;
R.feeLabelNames = () => ['Issued One', 'Issued Old'];
const build = (broken) => MK.marketPayload({ fetch: makeFetch(broken), cache: createCache(), now: NOW, clock: () => NOW * 1000 + 5000, memoize: false });
const { payload: P } = await build();
const { payload: PART } = await build((u) => u.includes('coinmetrics') || u.includes('/overview/fees') || /stablecoin=2$/.test(u));
let threw = null;
try { await build((u) => u.startsWith(LL)); } catch (e) { threw = e; }
R.feeLabelNames = labelNames;

// ---------- 1. payload ----------
{
  const coin = (s) => P.coins.find((c) => c.symbol === s), chain = (s) => P.chains.find((c) => c.name === s), U = P.seriesUnit;
  ok(P.schemaVersion === 1 && P.status.level === 'ok' && P.asOf === new Date(END * 1000).toISOString().slice(0, 10), `payload ok as of the last day (${P.status.level}, ${JSON.stringify(P.status.reasons)})`);
  ok(near(coin('AAA').change.d30.abs, 300 * M * 0.999, 1e4), `a 0.2% price move on $108B is not a flow: 30d change ${coin('AAA').change.d30.abs} = tokens issued at today's price`);
  ok(coin('BBB').change.d365.abs === 0, 'a flat coin has no change');
  const g = coin('CCC');
  ok(g.change.d30.abs === 0 && g.change.d90.abs === 0 && P.notes.length === 1 && P.notes[0].coin === '3' && P.notes[0].from < P.notes[0].to, `the gap is carried (30d and 90d change 0) and named (${JSON.stringify(P.notes)})`);
  ok(coin('DDD').step && near(coin('DDD').step.usd, 2 * B) && near(coin('DDD').change.d30.abs, 2 * B), `the one-day step is named (${JSON.stringify(coin('DDD').step)})`);
  ok(coin('EEE').change.d90.isNew && coin('EEE').change.d90.pct === null && near(coin('EEE').change.d90.abs, 510 * M) && !coin('EEE').change.d30.isNew, 'a coin that began inside the window is new, without a percentage');
  ok(P.coins.filter((c) => c.issuer).map((c) => c.symbol).join() === 'PPP' && !P.coins.some((c) => c.symbol === 'ZZZ'), `the issuer's live coin is marked, its retired one and dead coins are not (${P.coins.filter((c) => c.issuer).map((c) => c.symbol)})`);
  // The market: every coin's flow plus the rest (flat), whatever the raw total did in the gap.
  const want = (n) => 10 * M * n * 0.999 + (n > 10 ? 2 * B : 0) + 10 * M * Math.min(n, 51) - 2 * M * n;
  for (const [k, n] of [['d7', 7], ['d30', 30], ['d90', 90], ['d365', 365]]) ok(near(P.usd.change[k].abs, want(n), 1e5), `${k}: market change ${P.usd.change[k].abs} = the coins' flows ${want(n)}`);
  const at = (c, i) => { const d = c.daily, k = P.usd.daily.values.length - d.values.length; return i < k ? 0 : d.values[i - k]; };
  const worst = Math.max(...P.usd.daily.values.map((v, i) => Math.abs(v - [...P.coins, P.rest].reduce((s, c) => s + at(c, i), 0))));
  ok(worst <= 0.5, `coins + rest = total on every one of ${P.usd.daily.values.length} days (worst ${worst} of $1M)`);
  const two = chain('Two'), age = (c, a) => c.daily.values[c.daily.values.length - 1 - a] * U;
  ok(near(age(two, 40), (sumAt(40, (c) => c.nat(40) * c.px(40) * (c.split.Two || 0))) + 2 * B, 1e6), `the gap is repaired in its chain too (${age(two, 40)})`);
  ok(Math.abs(chain('One').holders.reduce((s, h) => s + h.share, 0) - 1) < 0.01 && chain('One').holders[0].label === 'AAA', 'chain holders add up to the chain, largest first');
  ok(P.currencies.length === 1 && P.currencies[0].code === 'EUR' && P.currencies[0].change.d30.abs === 0 && near(P.currencies[0].supplyUsd, 600 * M) && P.currencies[0].holders[0].label === 'EUX', `an exchange-rate move is not growth (${JSON.stringify(P.currencies.map((c) => c.change.d30))})`);
  ok(P.issuers.length === 2 && P.issuers[0].name === 'Big Issuer' && P.issuers[1].name === 'Us' && P.issuers[1].issuer, `issuer income: the category only, the issuer marked (${P.issuers.map((x) => x.name)})`);
  ok(P.activity.length === 1 && P.activity[0].chain === 'Ethereum' && near(P.activity[0].mean30, 200014, 1), `activity joined to its coin (${P.activity.map((x) => [x.label, x.mean30])})`);
  ok(P.usd.weekly.step === 7 && P.usd.weekly.values.at(-1) === Math.round(P.usd.daily.values.at(-1)), 'the weekly history ends on the last day');
  ok(!/NaN|Infinity|undefined/.test(JSON.stringify(P)), 'no NaN in the payload');
  ok(PART.status.level === 'degraded' && PART.usd.supplyUsd > 0 && PART.coins.some((c) => c.symbol === 'BBB' && c.supplyUsd === 40 * B) && near(PART.usd.supplyUsd, P.usd.supplyUsd, 1e6) && PART.cache.sMaxAge < P.cache.sMaxAge && !PART.activity.length, `parts missing: still a payload, degraded, with a shorter cache (${PART.status.level}, ${PART.cache.sMaxAge})`);
  ok(threw, 'without the market total there is no payload');
}

// ---------- 2. API ----------
{
  const call = async (method, b) => {
    const res = { h: {}, setHeader(k, v) { this.h[k.toLowerCase()] = v; }, status(c) { this.code = c; return this; }, json(x) { this.body = x; return this; }, end() { return this; } };
    await createHandler({ build: b, log: { log() {}, error() {} } })({ method, url: '/api/stablecoins?x=1' }, res);
    return res;
  };
  const good = async () => ({ payload: P, meta: { memo: 'reuse', ageMs: 60e3 } });
  const g = await call('GET', good);
  ok(g.code === 200 && g.h['cache-control'] === `public, s-maxage=${P.cache.sMaxAge - 60}, stale-while-revalidate=86400, stale-if-error=86400` && g.h['x-paxos-status'] === 'ok', `GET: the remaining freshness goes to the CDN (${g.h['cache-control']})`);
  ok((await call('HEAD', good)).code === 200 && (await call('OPTIONS', good)).code === 204 && (await call('POST', good)).code === 405, 'HEAD, OPTIONS, POST');
  const bad = await call('GET', async () => { throw new Error('secret upstream detail'); });
  ok(bad.code === 502 && bad.h['cache-control'] === 'no-store' && !/secret/.test(JSON.stringify(bad.body)), 'a failed build: 502, never cached, generic message');
}

// ---------- 3. page ----------
const HTML = read('../pages/paxos/index.html'), APP = read('../pages/paxos/app.js'), PAGE = read('../pages/paxos/market.js'), CSS = read('../pages/paxos/paxos.css');
const css = {};
for (const m of CSS.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) css['--' + m[1]] ??= m[2].trim();
const { buildPaxosHealth } = require('../lib/paxos/index.js');
const { payload: BASE } = await buildPaxosHealth({ fetch: createFixtureFetch(fixture), now: NOW, cache: createCache(), clock: () => NOW * 1000 + 5000, memoize: false, log: () => {} });
const open = async ({ search = '', market = P, paxos = BASE, ...o } = {}) => {
  const pg = await createPage({ html: HTML, app: PAGE + '\n' + APP, css, search, nowMs: Date.parse(BASE.generatedAt) + 60e3, ...o,
    fetch: async (u) => { const x = String(u) === '/api/stablecoins' ? market : paxos; return x ? new Response(JSON.stringify(x)) : new Response('down', { status: 502 }); } });
  await pg.load();
  await pg.settle();
  return pg;
};
const $ = (pg, id) => pg.doc.getElementById(id);
const clean = (pg, label) => {
  const bad = [...pg.errs, ...pg.warns, ...pg.problems], txt = ['market', 'explore', 'mix', 'money', 'why'].map((id) => $(pg, id).textContent).join(' ');
  if (/NaN|undefined|Infinity|\[object|null/.test(txt)) bad.push('bad text: ' + /.{30}(NaN|undefined|Infinity|\[object|null).{20}/.exec(txt));
  if (/couldn[’']t be drawn/.test(txt)) bad.push('a section failed to draw');
  pg.errs.length = pg.warns.length = 0;
  ok(!bad.length, `${label}: ${bad.slice(0, 3).join(' | ')}`);
};
let renders = 0;
{
  const pg = await open();
  clean(pg, 'default');
  const st = pg.P.state;
  ok(st.by === 'coins' && st.view === 'net' && st.range === '90d' && pg.win.location.search === '', 'opens on net flow by coin over 90 days, with a clean URL');
  ok(!pg.doc.querySelector('#content img') && $(pg, 'explore').querySelectorAll('[data-tip]').some((e) => e.getAttribute('data-tip').includes(EVIL)), 'upstream names stay text (no element is ever parsed from them)');
  ok($(pg, 'market').querySelector('[data-value]').getAttribute('data-value') === String(P.usd.change.d90.abs), 'the headline change is the payload\'s');
  // One market total for both halves: the Paxos half's denominator is this payload's where it has the day.
  const d = P.usd.daily, tot = pg.P.state.payload.market.usdTotal, i = (Date.parse(d.start) - Date.parse(tot.start)) / 864e5;
  ok(Math.abs(tot.values[i + 5] - d.values[5] * P.seriesUnit) < 1, 'the Paxos shares use the repaired market total');
  const btn = (a, v) => pg.doc.querySelectorAll(`button[data-${a}]`).find((b) => b.getAttribute('data-' + a) === v);
  for (const by of ['chains', 'fx', 'coins']) {
    await pg.click(btn('by', by));
    for (const view of ['supply', 'share', 'growth', 'net']) {
      await pg.click(btn('view', view));
      for (const r of ['7d', '30d', '1y', 'all', '90d']) {
        await pg.click(btn('range', r));
        renders++;
        clean(pg, `${by} ${view} ${r}`);
        const tb = $(pg, 'explore').querySelectorAll('button').find((b) => b.textContent.trim() === 'Table' || b.textContent.trim() === 'Hide table');
        ok(tb, `${by} ${view} ${r}: the chart has a table`);
      }
      const q = new URLSearchParams(pg.win.location.search);
      ok((q.get('by') || 'coins') === by && (q.get('view') || 'net') === view, `${by} ${view}: kept in the URL (${pg.win.location.search})`);
    }
  }
  // Net flow: the total line is the sum of the bars, and the buckets chain without a hole.
  const m = pg.win.PaxosMarket;
  for (const days of [90, 365, null]) {
    const b = m.bucketsOf(P, days);
    ok(b.length > 3 && b.every((x, k) => x.to > x.from && (!k || x.from === b[k - 1].to)) && b.at(-1).to === END, `net-flow buckets for ${days || 'all'} are contiguous to the last day (${b.length} ${b[0].kind}s)`);
  }
  for (const days of [7, 30, 90, 365, null]) { const r = pg.P.RANGES.find((x) => x.days === days); for (const per of [1, 5]) { const mv = m.moversOf(P, r, per); ok(near([...mv.up, ...mv.down].reduce((s, x) => s + x.ch.abs, 0) + mv.other, mv.net, 2), `${r.id}: ${per} mover(s) a side + others = the market's change`); } }
  // Pick, sort, leave out the two largest.
  const names = () => $(pg, 'explore').querySelectorAll('tbody [data-row]').map((e) => e.getAttribute('data-row'));
  await pg.click($(pg, 'explore').querySelectorAll('[data-row]').find((e) => e.getAttribute('data-row') === '4'));
  ok(new URLSearchParams(pg.win.location.search).get('pick') === '4' && /DDD/.test($(pg, 'explore').querySelector('[data-detail]').textContent) && pg.doc.activeElement.getAttribute('data-row') === '4', 'a picked coin: its detail, the URL, and focus stays on its row');
  await pg.click($(pg, 'explore').querySelector('[data-detail] button'));
  ok(!/pick/.test(pg.win.location.search) && !$(pg, 'explore').querySelector('[data-detail]'), 'and back to all coins');
  await pg.click(btn('sort', 'abs'));
  ok(names()[0] === '4' && $(pg, 'explore').querySelector('th[aria-sort]').getAttribute('aria-sort') === 'descending', `sorted by change (${names()})`);
  await pg.click(btn('sort', 'supply'));
  await pg.click(pg.doc.querySelector('button[data-ex]'));
  ok(!names().includes('1') && !names().includes('2') && names().includes('3'), `without the two largest (${names()})`);
  clean(pg, 'without the two largest');
  for (const x of ['move', 'issuer', 'size']) { await pg.click(btn('mix', x)); clean(pg, `mix ${x}`); }
  // Each half stands alone, and says what is missing.
  const a = await open({ market: null });
  ok(/Market data unavailable/.test($(a, 'market').textContent) && $(a, 'explore').hidden && /\$/.test($(a, 'hero').textContent), 'market down: a retry there, the Paxos half still renders');
  const b = await open({ paxos: null });
  ok(/\$/.test($(b, 'market').textContent) && !$(b, 'explore').hidden && b.doc.querySelector('.error-panel') && $(b, 'overview').hidden, 'Paxos down: the market half still renders');
  for (const search of ['?by=nope&view=nope&pick=%3Cscript%3E', '?by=fx&view=share&range=all&ex=1&pick=EUR', '?asset=PYUSD&range=30d&lens=market']) clean(await open({ search }), search);
  const young = JSON.parse(JSON.stringify(P));
  for (const c of young.currencies) for (const k of ['daily', 'weekly']) if (c[k]) c[k].values = c[k].values.map((v, i, a) => (i < a.length / 2 ? 0 : v));
  const ng = await open({ market: young, search: '?by=fx&view=growth&range=all' });
  clean(ng, 'growth without a starting point');
  ok(ng.doc.querySelector('[data-nogrowth]') && !ng.doc.querySelector('#explore canvas'), 'growth from nothing says so instead of drawing an empty chart');
  // Phone: a chart's reading is pinned to the edge of the screen, never drawn over the chart.
  const ph = await open({ width: 375 });
  clean(ph, 'phone width');
  const cv = ph.doc.querySelector('#explore canvas'), tt = cv._chart.config.options.plugins.tooltip;
  ok(tt.enabled === false && typeof tt.external === 'function', 'phone: no tooltip on the canvas');
  const fake = { canvas: cv, config: { type: 'bar' } };
  tt.external({ chart: fake, tooltip: { opacity: 1, title: ['Week to Oct 1'], body: [{ lines: [' +$1.2B  AAA'] }], dataPoints: [{ dataIndex: 0, dataset: { backgroundColor: '#112233' } }] } });
  const tipEl = ph.doc.querySelector('.tip');
  ok(!tipEl.hidden && /AAA/.test(tipEl.textContent) && /\+\$1\.2B/.test(tipEl.textContent), `phone: the reading is in the page (${tipEl.textContent})`);
  tt.external({ chart: { canvas: cv }, tooltip: { opacity: 0 } });
  ok(!tipEl.hidden, 'another chart going quiet does not hide it');
  tt.external({ chart: fake, tooltip: { opacity: 0 } });
  ok(tipEl.hidden, 'and goes away with the touch');
  ok(/tagName === 'CANVAS' && e\.target\._chart\)\) hideTip\(\)/.test(APP), 'touching a chart is not a tap elsewhere (which dismisses the reading)');
  // Safari runs deferred scripts before the stylesheets are in: nothing may be painted until they are.
  {
    const late = {}, pre = `document.querySelectorAll('link[rel="stylesheet"]').forEach((l) => { l.sheet = null; });\n`;
    const pg2 = await createPage({ html: HTML, app: pre + PAGE + '\n' + APP, css: late, nowMs: Date.parse(BASE.generatedAt) + 60e3, fetch: async (u) => new Response(JSON.stringify(String(u) === '/api/stablecoins' ? P : BASE)) });
    ok(!pg2.doc.querySelector('canvas') && !pg2.doc.querySelector('[data-market-hero]'), 'without stylesheets nothing is drawn yet');
    Object.assign(late, css);
    for (const l of pg2.doc.querySelectorAll('link[rel="stylesheet"]')) l.sheet = {};
    for (const l of pg2.doc.querySelectorAll('link[rel="stylesheet"]')) l.dispatchEvent({ type: 'load', target: l });
    await pg2.settle();
    await pg2.settle();
    const tt2 = pg2.win.Chart.defaults.plugins.tooltip, cols = pg2.doc.querySelectorAll('canvas').filter((c) => c._chart).flatMap((c) => c._chart.config.data.datasets.map((d) => String(d.backgroundColor)));
    ok(tt2.backgroundColor === css['--surface-2'] && cols.length && !cols.includes('#888888'), `once they are in, charts use their colours (${tt2.backgroundColor}, ${cols.slice(0, 3)})`);
  }
  clean(await open({ market: PART }), 'partial market payload');
}

// ---------- 3b. a second pass before an incomplete snapshot ----------
{
  let second = false;
  const base = createFixtureFetch(fixture);
  const outage = async (u, i) => (!second && /\/\/(coins|yields)\.llama\.fi/.test(String(u)) ? new Response('busy', { status: 503 }) : base(u, i));
  outage.noThrottle = true;
  const opts = { fetch: outage, now: NOW, clock: () => NOW * 1000 + 5000, memoize: false, retryPauseMs: 0 };
  const healed = await buildPaxosHealth({ ...opts, cache: createCache(), log: (m) => { if (/second pass/.test(m)) second = true; } });
  ok(second && healed.payload.status.level === 'ok' && !healed.payload.totals.allUsd.missing.length, `prices and pools down for the first pass only: a complete payload (${healed.payload.status.level}, ${JSON.stringify(healed.payload.status.reasons)})`);
  second = false;
  let passes = 0;
  const still = await buildPaxosHealth({ ...opts, cache: createCache(), log: (m) => { if (/second pass/.test(m)) passes++; } });
  ok(passes === 1 && still.payload.status.level === 'degraded' && still.payload.totals.usd.current > 0, 'down for both: one retry, then an honest degraded payload');
  // A rate-limited source next to a fixable one: the second pass must not turn its error into "not used".
  second = false;
  const limited = async (u, i) => (/api\.coingecko\.com/.test(String(u)) ? new Response('{}', { status: 429 }) : outage(u, i));
  limited.noThrottle = true;
  const lim = await buildPaxosHealth({ ...opts, fetch: limited, cache: createCache(), log: (m) => { if (/second pass/.test(m)) second = true; } });
  const st = Object.fromEntries(lim.payload.sources.map((x) => [x.id, x.status]));
  ok(second && st.coingecko === 'error' && st['llama-coins'] !== 'error' && lim.payload.status.level === 'degraded', `a rate limit stays an error after the second pass (${JSON.stringify(st)})`);
  let n = 0;
  const flaky = makeFetch((u) => /stablecoin=1$/.test(u) && n++ < 1);
  R.feeLabelNames = () => ['Issued One'];
  const { payload: q } = await MK.marketPayload({ fetch: flaky, cache: createCache(), now: NOW, clock: () => NOW * 1000 + 5000, memoize: false, retryPauseMs: 0 });
  R.feeLabelNames = labelNames;
  ok(q.status.level === 'ok' && q.coins.find((c) => c.symbol === 'AAA').daily && q.sources.every((x) => !x.failed), `a coin history that failed once is there after the second pass (${q.sources.map((x) => x.failed)})`);
}

// ---------- 4. static ----------
{
  const order = ['/paxos/vendor/chart.umd.min.js', '/paxos/market.js', '/paxos/app.js'].map((s) => HTML.indexOf(`src="${s}"`));
  ok(order.every((x) => x > 0) && order[0] < order[1] && order[1] < order[2], 'Chart.js, market.js, app.js, in that order');
  ok(/<link rel="preload" href="\/api\/stablecoins" as="fetch" crossorigin="anonymous"/.test(HTML), 'the market API is preloaded');
  ok(!/\.innerHTML\b|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function|\.cssText|setAttribute\(\s*['"]style/.test(PAGE), 'market.js: no HTML parsing, eval or style attributes');
  ok(/const API = '\/api\/stablecoins'/.test(PAGE) && [...PAGE.matchAll(/\bfetch\(([^)]*)/g)].every((x) => /^API\b/.test(x[1])), 'market.js fetches one same-origin URL');
  for (const s of ['USDT', 'USDC', 'PYUSD', 'USDG', 'Ethereum', 'Tron', 'Solana']) ok(!new RegExp(`['"\`]${s}['"\`]`).test(PAGE) && !HTML.includes(s), `the page hard-codes ${s}`);
  const v = JSON.parse(read('../vercel.json'));
  ok(v.functions['api/stablecoins.js'].maxDuration === 60 && v.headers.some((x) => x.source === '/api/stablecoins' && x.headers.some((y) => y.value.includes("default-src 'none'"))), 'vercel.json: the function limit and a deny-all CSP');
  ok(read('./build-vercel.sh').includes('api/stablecoins.js'), 'the build re-runs these checks when the API changes');
}

if (failed.length) {
  console.log(`check-paxos-market: ${failed.length} FAILED, ${checks} passed:\n  ${failed.join('\n  ')}`);
  process.exit(1);
}
console.log(`check-paxos-market: ${checks} checks passed in ${Math.round(performance.now() - T0)} ms (${renders} explorer renders)`);
