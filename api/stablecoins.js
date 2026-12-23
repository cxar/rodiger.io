'use strict';

const { marketPayload } = require('../lib/paxos/market');

// GET|HEAD /api/stablecoins: the stablecoin market payload behind /paxos (schemaVersion 1,
// docs/paxos-dashboard.md "Market payload"). The same rules as /api/paxos: only the method is read, query
// strings are ignored, the module-scope memo bounds rebuilds per instance, the CDN gets the payload's
// remaining freshness, and a failed build answers a generic 502 that is never cached (the CDN keeps serving
// the last good copy). createHandler({ build }) exists for the offline checks.
const METHODS = 'GET, HEAD, OPTIONS';

function createHandler({ build = marketPayload, log = console } = {}) {
  return async function handler(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Methods', METHODS);
      return res.status(204).end();
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', METHODS);
      return res.status(405).json({ error: 'method_not_allowed' });
    }
    try {
      const { payload, meta } = await build({});
      const { cache } = payload;
      const sMaxAge = Math.max(0, cache.sMaxAge - Math.floor((meta.ageMs || 0) / 1000));
      res.setHeader('Cache-Control', `public, s-maxage=${sMaxAge}, stale-while-revalidate=${cache.staleWhileRevalidate}, stale-if-error=${cache.staleIfError}`);
      res.setHeader('Server-Timing', meta.memo === 'reuse' ? 'memo;desc="reuse", total;dur=0' : `memo;desc="${meta.memo}", fetch;dur=${payload.timingsMs.fetch}, model;dur=${payload.timingsMs.model}, total;dur=${payload.timingsMs.total}`);
      res.setHeader('X-Paxos-Status', payload.status.level);
      res.setHeader('X-Paxos-Generated-At', payload.generatedAt);
      if (meta.memo !== 'reuse') log.log(JSON.stringify({ evt: 'stablecoins.build', status: payload.status.level, totalMs: payload.timingsMs.total, coins: payload.coins.length, chains: payload.chains.length, notes: payload.notes.length, bytes: Buffer.byteLength(JSON.stringify(payload)) }));
      return res.status(200).json(payload);
    } catch (error) {
      log.error(JSON.stringify({ evt: 'stablecoins.build_failed', error: String(error instanceof Error ? error.message : error).slice(0, 300) }));
      res.setHeader('Cache-Control', 'no-store');
      return res.status(502).json({ schemaVersion: 1, generatedAt: new Date().toISOString(), error: 'stablecoins_unavailable', message: 'The stablecoin market payload could not be built from the upstream data right now.' });
    }
  };
}

module.exports = createHandler();
module.exports.createHandler = createHandler;
