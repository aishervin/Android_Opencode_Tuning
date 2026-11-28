#!/usr/bin/env node
// bank-proxy.js - OpenAI-compatible API key bank (v2)
// - multi-key rotation, per (key,model) cooldown, sticky per model
// - TRUE SSE streaming passthrough (no buffering)
// - rotate+retry on 401/402/403/408/409/425/429/5xx BEFORE first byte
// - smart wait inside the request so the client never sees a 429
// - mid-stream truncation -> SSE error event (client auto-retries)
'use strict';
const http = require('http');
const https = require('https');
const { URL } = require('url');
const fs = require('fs');

const keys = (process.env.PROXY_KEYS || '').split(',').map(s => s.trim()).filter(Boolean);
const PORT = Number(process.env.PROXY_PORT || 8100);
const UPSTREAM = (process.env.PROXY_BASE_URL || '').replace(/\/+$/, '');
const HOST = process.env.PROXY_HOST || '127.0.0.1';
const COOLDOWN_MS = Number(process.env.PROXY_COOLDOWN_MS || 60_000);
const AUTH_COOLDOWN_MS = Number(process.env.PROXY_AUTH_COOLDOWN_MS || 600_000);
const ERROR_COOLDOWN_MS = Number(process.env.PROXY_ERROR_COOLDOWN_MS || 5_000);
const TIMEOUT_MS = Number(process.env.PROXY_TIMEOUT_MS || 180_000);
const IDLE_TIMEOUT_MS = Number(process.env.PROXY_IDLE_TIMEOUT_MS || 300_000);
const MAX_WAIT_MS = Number(process.env.PROXY_MAX_WAIT_MS || 20_000);
const MAX_BODY = 2 * 1024 * 1024;
const NAME = process.env.PROXY_NAME || ('bank' + PORT);

if (!keys.length) { console.error(`[${NAME}] no keys`); process.exit(1); }
if (!UPSTREAM) { console.error(`[${NAME}] no PROXY_BASE_URL`); process.exit(1); }

const PIDFILE = `${process.env.TMPDIR || '/tmp'}/proxy-${PORT}.pid`;
try { fs.writeFileSync(PIDFILE, String(process.pid)); } catch (_) {}
process.on('exit', () => {
  try { if (fs.readFileSync(PIDFILE, 'utf8').trim() === String(process.pid)) fs.unlinkSync(PIDFILE); } catch (_) {}
});

const cooldown = new Map();   // "i|model" -> unix ms
const stickyByModel = new Map();
let sticky = 0;
let reqSeq = 0;
let startedAt = Date.now();
const stats = keys.map(() => ({ ok: 0, fail: 0, lastStatus: 0, lastUsed: 0, lastError: '' }));
let totals = { ok: 0, rotated: 0, exhausted: 0, waited: 0, interrupted: 0 };

const mask = k => k.length <= 10 ? k.slice(0, 3) + '...' : k.slice(0, 6) + '...' + k.slice(-4);
const now = () => Date.now();
const sleep = ms => new Promise(r => setTimeout(r, Math.max(0, ms)));
const cdKey = (i, model) => model ? `${i}|${model}` : String(i);

function isCooling(i, model) {
  const k = cdKey(i, model);
  const t = cooldown.get(k);
  if (!t) return false;
  if (t <= now()) { cooldown.delete(k); return false; }
  return true;
}
function coolFor(i, model, ms, note) {
  cooldown.set(cdKey(i, model), now() + ms);
  stats[i].lastError = `${note} (+${Math.round(ms / 1000)}s)`;
}
function earliestRetry(model) {
  let min = Infinity;
  for (let i = 0; i < keys.length; i++) {
    const t = cooldown.get(cdKey(i, model));
    if (t) min = Math.min(min, t);
  }
  if (!isFinite(min)) return 0;
  return Math.max(1, Math.ceil((min - now()) / 1000));
}
function stickyFor(model) {
  if (model && stickyByModel.has(model)) return stickyByModel.get(model) % keys.length;
  return sticky % keys.length;
}
function pinSticky(model, i) {
  sticky = i;
  if (model) stickyByModel.set(model, i);
}
const shouldRotate = s =>
  s === 401 || s === 402 || s === 403 || s === 408 || s === 409 || s === 425 || s === 429 || (s >= 500 && s < 600);
function retryAfterMs(h, fallback) {
  const raw = h && (h['retry-after'] || h['Retry-After']);
  if (!raw) return fallback;
  const n = Number(raw);
  if (isFinite(n) && n >= 0) return Math.min(n * 1000, 30 * 60_000);
  const t = Date.parse(raw);
  if (!isNaN(t)) return Math.min(Math.max(t - now(), 1000), 30 * 60_000);
  return fallback;
}
function cooldownForStatus(s, h) {
  if (s === 429) return retryAfterMs(h, COOLDOWN_MS);
  if (s === 401 || s === 402 || s === 403) return AUTH_COOLDOWN_MS;
  return ERROR_COOLDOWN_MS;
}
function modelFromBody(raw) {
  try { const j = JSON.parse(raw.toString('utf8')); return typeof j.model === 'string' ? j.model : ''; } catch { return ''; }
}
function pickOrder(model) {
  const start = stickyFor(model);
  const order = [];
  for (let i = 0; i < keys.length; i++) order.push((start + i) % keys.length);
  const healthy = order.filter(i => !isCooling(i, model));
  if (healthy.length) return healthy;
  return order.slice().sort((a, b) => (cooldown.get(cdKey(a, model)) || 0) - (cooldown.get(cdKey(b, model)) || 0));
}
function healthPayload() {
  const t = now();
  return {
    ok: true, name: NAME, upstream: UPSTREAM, keys: keys.length, sticky: sticky + 1,
    uptime_s: Math.round((t - startedAt) / 1000),
    max_wait_s: Math.round(MAX_WAIT_MS / 1000),
    timeout_ms: TIMEOUT_MS,
    totals,
    now: new Date(t).toISOString(),
    cooldowns: [...cooldown.entries()].filter(([, u]) => u > t).map(([k, u]) => {
      const [i, ...m] = k.split('|');
      return { key: Number(i) + 1, masked: mask(keys[Number(i)] || ''), model: m.join('|') || null, retry_in_s: Math.ceil((u - t) / 1000) };
    }).sort((a, b) => a.key - b.key),
    stats: stats.map((s, i) => ({ key: i + 1, masked: mask(keys[i]), ok: s.ok, fail: s.fail, lastStatus: s.lastStatus, lastError: s.lastError })),
  };
}

const HOP = new Set(['host', 'connection', 'keep-alive', 'transfer-encoding', 'accept-encoding', 'content-length', 'proxy-connection', 'te', 'trailer', 'upgrade']);

function attempt(ki, method, url, headers, raw, timeoutMs) {
  const proto = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const r = proto.request({
      hostname: url.hostname, family: 4, autoSelectFamily: false,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: url.pathname + url.search, method, headers,
    }, res => { res.setTimeout(timeoutMs, () => res.destroy(new Error('upstream idle timeout'))); resolve(res); });
    r.setTimeout(timeoutMs, () => r.destroy(new Error(`upstream timeout ${timeoutMs}ms`)));
    r.on('error', reject);
    r.end(raw.length ? raw : undefined);
  });
}
function readAll(stream, cap) {
  return new Promise(resolve => {
    const chunks = []; let n = 0;
    stream.on('data', c => { n += c.length; if (n <= cap) chunks.push(c); });
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', () => resolve(Buffer.concat(chunks)));
  });
}
function cleanHeaders(h, bodyLen) {
  const out = {};
  for (const k of Object.keys(h)) {
    if (HOP.has(k.toLowerCase())) continue;
    if (k.toLowerCase() === 'content-encoding') continue;
    out[k] = h[k];
  }
  if (bodyLen != null) out['content-length'] = String(bodyLen);
  return out;
}
function sendBuffered(res, status, headers, body) {
  try { res.writeHead(status, cleanHeaders(headers, body.length)); res.end(body); } catch (_) {}
}

function streamThrough(up, res, model, ki, ctx) {
  const ct = String(up.headers['content-type'] || '');
  const isSSE = ct.includes('text/event-stream');
  let sent = 0, ended = false;
  const finish = () => { if (!ended) { ended = true; } };

  res.writeHead(up.statusCode || 200, cleanHeaders(up.headers, null));
  if (typeof res.flushHeaders === 'function') res.flushHeaders();

  up.on('data', c => { sent += c.length; });
  up.on('end', () => { finish(); });
  up.on('error', () => {
    // upstream died mid-stream
    totals.interrupted++;
    ctx.log(`${ki + 1}/${keys.length} stream-interrupted after ${sent}B${model ? ' [' + model + ']' : ''}`);
    if (!ended) {
      ended = true;
      try {
        if (isSSE) { res.write(`data: {"error":{"message":"key_bank_stream_interrupted","type":"upstream_error"}}\n\n`); }
      } catch (_) {}
      try { res.end(); } catch (_) {}
    }
  });
  res.on('close', () => { if (!ended) { ended = true; try { up.destroy(); } catch (_) {} } });
  up.pipe(res);
}

const server = http.createServer((req, res) => {
  const id = ++reqSeq;
  const t0 = now();
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('error', () => {});
  req.on('end', async () => {
    const raw = Buffer.concat(chunks);
    const urlPath = req.url || '/';

    // health / root probe
    if (req.method === 'GET' && raw.length === 0 && !/\/chat\/completions|\/completions|\/embeddings|\/models|\/responses/.test(urlPath)) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(healthPayload()));
    }

    const model = modelFromBody(raw);
    const deadline = now() + MAX_WAIT_MS;
    let last = null;
    let attemptsMade = 0;
    const ctx = {
      log: (msg) => console.log(`[${NAME}] #${id} ${msg}`),
    };
    const preview = model ? ' ' + model : '';

    for (;;) {
      const order = pickOrder(model);
      for (const ki of order) {
        if (isCooling(ki, model)) continue;
        attemptsMade++;
        const reqPath = UPSTREAM.endsWith('/v1') && urlPath.startsWith('/v1/') ? urlPath.slice(3) : urlPath;
        let u;
        try { u = new URL(UPSTREAM + reqPath); } catch (e) {
          res.writeHead(400, { 'content-type': 'application/json' });
          return res.end(JSON.stringify({ error: { message: 'bad upstream url: ' + e.message } }));
        }
        const headers = {};
        for (const k of Object.keys(req.headers)) {
          if (HOP.has(k.toLowerCase())) continue;
          headers[k] = req.headers[k];
        }
        headers.host = u.host;
        headers.authorization = 'Bearer ' + keys[ki];
        if (raw.length) headers['content-length'] = String(raw.length);

        stats[ki].lastUsed = now();
        let up;
        try {
          up = await attempt(ki, req.method, u, headers, raw, TIMEOUT_MS);
        } catch (err) {
          stats[ki].fail++;
          stats[ki].lastError = err.message;
          coolFor(ki, model, ERROR_COOLDOWN_MS, 'net');
          totals.rotated++;
          ctx.log(`transport key#${ki + 1}/${keys.length}: ${err.code || err.message} -> next${preview}`);
          if (res.destroyed || res.writableEnded) return;
          continue;
        }

        const st = up.statusCode || 502;
        stats[ki].lastStatus = st;

        if (st >= 200 && st < 300) {
          stats[ki].ok++; stats[ki].lastError = '';
          totals.ok++;
          pinSticky(model, ki);
          cooldown.delete(cdKey(ki, model));
          ctx.log(`${st} key#${ki + 1}/${keys.length} stream${preview} (${now() - t0}ms)`);
          return streamThrough(up, res, model, ki, ctx);
        }

        const body = await readAll(up, MAX_BODY);
        last = { status: st, headers: up.headers, body };

        if (shouldRotate(st) && attemptsMade < keys.length * 2) {
          const ms = cooldownForStatus(st, up.headers);
          coolFor(ki, model, ms, String(st));
          stats[ki].fail++;
          totals.rotated++;
          ctx.log(`${st} key#${ki + 1}/${keys.length} -> cooldown ${Math.round(ms / 1000)}s, switching${preview}`);
          continue;
        }
        if (shouldRotate(st)) {
          coolFor(ki, model, cooldownForStatus(st, up.headers), String(st));
          stats[ki].fail++;
          totals.rotated++;
          continue;
        }
        // non-rotatable (400 bad request, 404 no such model, ...) -> passthrough
        ctx.log(`${st} key#${ki + 1}/${keys.length} passthrough${preview}`);
        return sendBuffered(res, st, up.headers, body);
      }

      // every key is cooling or failed: wait inside the request if budget allows
      const waitS = earliestRetry(model);
      const remaining = deadline - now();
      if (remaining > 500 && waitS > 0 && waitS * 1000 <= remaining + 50) {
        const ms = Math.min(waitS * 1000 + 100, remaining);
        totals.waited++;
        ctx.log(`all keys cooling, waiting ${Math.round(ms / 1000)}s for key#1..${keys.length}${preview}`);
        await sleep(ms);
        if (res.destroyed || res.writableEnded) return;
        continue;
      }
      break;
    }

    totals.exhausted++;
    const retryS = earliestRetry(model) || 1;
    const errBody = JSON.stringify({
      error: {
        message: `all ${keys.length} key(s) are rate-limited or failing; retry in ~${retryS}s`,
        type: 'rate_limit_error', code: 'key_bank_exhausted', retry_after: retryS,
      },
    });
    const hdr = { 'content-type': 'application/json', 'retry-after': String(retryS) };
    if (last && last.status && last.status !== 502) {
      res.writeHead(last.status, { ...hdr, ...(last.body && last.body.length ? {} : {}) });
      res.end(last.body && last.body.length ? last.body : Buffer.from(errBody));
    } else {
      res.writeHead(429, hdr);
      res.end(errBody);
    }
    console.error(`[${NAME}] #${id} EXHAUSTED retry_in=${retryS}s ${now() - t0}ms${preview}`);
  });
});
server.on('clientError', (_e, socket) => { try { socket.destroy(); } catch (_) {} });
server.keepAliveTimeout = 120_000;
server.headersTimeout = 125_000;
server.listen(PORT, HOST, () => console.log(`[${NAME}] ${keys.length} keys :${PORT} -> ${UPSTREAM} (stream=on, max_wait=${Math.round(MAX_WAIT_MS / 1000)}s)`));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { server.close(() => process.exit(0)); });
