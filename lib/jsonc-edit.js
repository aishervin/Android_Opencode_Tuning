#!/usr/bin/env node
// jsonc-edit.js — offset-aware JSONC editor (comments + trailing commas safe).
// Used to upsert/remove an opencode provider without reformatting the user's file.
//
// usage:
//   node jsonc-edit.js upsert <config> <id> <models.json|-> <baseURL> [v1|v2|auto] [display name]
//   node jsonc-edit.js remove <config> <id>
//   node jsonc-edit.js check  <config>
'use strict';
const fs = require('fs');

const isWs = c => c === ' ' || c === '\t' || c === '\n' || c === '\r';

function skipWs(s, i) {
  for (;;) {
    while (i < s.length && isWs(s[i])) i++;
    if (s[i] === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (s[i] === '/' && s[i + 1] === '*') { const e = s.indexOf('*/', i + 2); i = e < 0 ? s.length : e + 2; continue; }
    return i;
  }
}
function endString(s, i) {
  let j = i + 1;
  while (j < s.length) {
    const c = s[j];
    if (c === '\\') { j += 2; continue; }
    if (c === '"') return j + 1;
    j++;
  }
  throw new Error('unterminated string at ' + i);
}
function parseValue(s, i) {
  i = skipWs(s, i);
  const c = s[i];
  if (c === '{') return parseObject(s, i);
  if (c === '[') return parseArray(s, i);
  if (c === '"') return { type: 'string', start: i, end: endString(s, i) };
  let j = i;
  while (j < s.length && !',}] \t\n\r'.includes(s[j])) j++;
  return { type: 'scalar', start: i, end: j };
}
function parseObject(s, i) {
  const node = { type: 'object', start: i, props: [], end: 0 };
  i = skipWs(s, i + 1);
  if (s[i] === '}') { node.end = i + 1; return node; }
  for (;;) {
    i = skipWs(s, i);
    if (s[i] !== '"') throw new Error('expected key at ' + i);
    const keyStart = i;
    const keyEnd = endString(s, i);
    const key = JSON.parse(s.slice(keyStart, keyEnd));
    i = skipWs(s, keyEnd);
    if (s[i] !== ':') throw new Error('expected ":" at ' + i);
    const val = parseValue(s, i + 1);
    node.props.push({ key, keyStart, keyEnd, valStart: val.start, valEnd: val.end, node: val });
    i = skipWs(s, val.end);
    if (s[i] === ',') { i++; continue; }
    if (s[i] === '}') { node.end = i + 1; return node; }
    throw new Error('expected "," or "}" at ' + i);
  }
}
function parseArray(s, i) {
  const node = { type: 'array', start: i, items: [], end: 0 };
  i = skipWs(s, i + 1);
  if (s[i] === ']') { node.end = i + 1; return node; }
  for (;;) {
    const v = parseValue(s, i);
    node.items.push(v);
    i = skipWs(s, v.end);
    if (s[i] === ',') { i++; continue; }
    if (s[i] === ']') { node.end = i + 1; return node; }
    throw new Error('expected "," or "]" at ' + i);
  }
}
function stripJsonc(s) {
  let out = '';
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c === '"') { const e = endString(s, i); out += s.slice(i, e); i = e; continue; }
    if (c === '/' && s[i + 1] === '/') { while (i < s.length && s[i] !== '\n') i++; continue; }
    if (c === '/' && s[i + 1] === '*') { const e = s.indexOf('*/', i + 2); i = e < 0 ? s.length : e + 2; continue; }
    out += c; i++;
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}
const lineStart = (s, pos) => { const n = s.lastIndexOf('\n', pos - 1); return n + 1; };
const indentAt = (s, pos) => { const ls = lineStart(s, pos); let i = ls; while (i < s.length && (s[i] === ' ' || s[i] === '\t')) i++; return s.slice(ls, i); };
function detectUnit(s) {
  const m = s.match(/\n([ \t]+)"/);
  if (!m) return '  ';
  return m[1].length % 2 === 0 ? m[1].slice(0, Math.min(2, m[1].length)) : m[1].slice(0, 1);
}
function serialize(obj, unit) { return JSON.stringify(obj, null, unit); }
function indentBlock(json, indent) {
  return json.split('\n').map((l, i) => (i === 0 ? l : indent + l)).join('\n');
}

function loadModels(p) {
  if (!p || p === '-') return null;
  const raw = fs.readFileSync(p, 'utf8');
  const parsed = JSON.parse(stripJsonc(raw));
  return parsed.models && typeof parsed.models === 'object' && !Array.isArray(parsed.models) ? parsed.models : parsed;
}

function buildV2(name, displayName, baseURL, models) {
  return {
    name: displayName || name,
    package: '@opencode/ai/providers/openai-compatible',
    settings: { baseURL, apiKey: 'bank-managed', headerTimeout: 900000, timeout: false },
    ...(models && Object.keys(models).length ? { models } : {}),
  };
}
function toV1Model(m) {
  const c = m.capabilities || {};
  const out = { name: m.name || '' };
  if (c.tools != null) out.tool_call = c.tools;
  if (c.reasoning && c.reasoning.supported) out.reasoning = true;
  if (m.limit) out.limit = m.limit;
  out.modalities = { input: c.input || ['text'], output: c.output || ['text'] };
  return out;
}
function buildV1(name, displayName, baseURL, models) {
  const m = {};
  for (const k of Object.keys(models || {})) m[k] = toV1Model(models[k]);
  return { npm: '@ai-sdk/openai-compatible', name: displayName || name, options: { baseURL, apiKey: 'bank-managed' }, ...(Object.keys(m).length ? { models: m } : {}) };
}

function detectFormat(src, requested) {
  if (requested === 'v1' || requested === 'v2') return requested;
  const root = parseValue(src, 0);
  const hasProviders = root.type === 'object' && root.props.some(p => p.key === 'providers');
  if (hasProviders) return 'v2';
  const hasProvider = root.type === 'object' && root.props.some(p => p.key === 'provider');
  return hasProvider ? 'v1' : 'v2';
}

function upsertInContainer(src, containerProp, id, objText, unit) {
  const root = parseValue(src, 0);
  if (root.type !== 'object') throw new Error('config root must be an object');
  const cont = root.props.find(p => p.key === containerProp);
  const idJson = JSON.stringify(id);
  if (!cont) {
    const rootIndent = indentAt(src, root.props[0] ? root.props[0].keyStart : root.end);
    const close = root.end - 1;
    const tail = src.slice(close - 1, close);
    const bodyJson = indentBlock(serialize({ [id]: null }, unit), rootIndent + unit);
    // build without the null placeholder: serialize provider object directly
    const obj = JSON.parse(objText);
    const propJson = indentBlock(serialize(obj, unit), rootIndent + unit + unit);
    const ins = `\n${rootIndent}${unit}${JSON.stringify(containerProp)}: {\n${rootIndent}${unit}${unit}${idJson}: ${propJson}\n${rootIndent}${unit}}\n`;
    // insert before root closing brace, adding a comma if needed
    let pos = close;
    while (pos > 0 && isWs(src[pos - 1])) pos--;
    const needsComma = src.slice(0, pos).trimEnd().endsWith('}') || src.slice(0, pos).trimEnd().endsWith('"') || /[\w\]}]$/.test(src.slice(0, pos).trimEnd());
    const insert = (needsComma ? ',' : '') + ins.replace(/\n$/, '\n');
    return src.slice(0, pos) + insert + src.slice(pos);
  }
  const contNode = cont.node;
  if (contNode.type !== 'object') throw new Error(containerProp + ' is not an object');
  const baseIndent = indentAt(src, cont.keyStart);
  const propIndent = contNode.props.length ? indentAt(src, contNode.props[0].keyStart) : baseIndent + unit;
  const existing = contNode.props.find(p => p.key === id);
  const obj = JSON.parse(objText);
  if (existing) {
    const rendered = indentBlock(serialize(obj, unit), propIndent);
    return src.slice(0, existing.valStart) + rendered + src.slice(existing.valEnd);
  }
  const close = contNode.end - 1;
  let pos = close;
  while (pos > 0 && isWs(src[pos - 1])) pos--;
  const rendered = indentBlock(serialize(obj, unit), propIndent);
  if (contNode.props.length === 0) {
    return src.slice(0, close) + `\n${propIndent}${idJson}: ${rendered}\n${baseIndent}` + src.slice(close);
  }
  return src.slice(0, pos) + `,\n${propIndent}${idJson}: ${rendered}` + src.slice(pos);
}

function removeFromContainer(src, containerProp, id) {
  const root = parseValue(src, 0);
  const cont = root.props.find(p => p.key === containerProp);
  if (!cont === undefined || cont.node.type !== 'object') return src;
  const contNode = cont.node;
  const idx = contNode.props.findIndex(p => p.key === id);
  if (idx < 0) return src;
  const p = contNode.props[idx];
  if (contNode.props.length === 1) {
    return src.slice(0, p.keyStart) + src.slice(p.valEnd).replace(/^\s*,?/, '');
  }
  if (idx < contNode.props.length - 1) {
    const next = contNode.props[idx + 1];
    return src.slice(0, p.keyStart) + src.slice(next.keyStart);
  }
  const prev = contNode.props[idx - 1];
  return src.slice(0, prev.valEnd) + src.slice(p.valEnd);
}

function main() {
  const [cmd, file, ...rest] = process.argv.slice(2);
  if (!cmd || !file) { console.error('usage: jsonc-edit.js upsert|remove|check <config> ...'); process.exit(2); }
  const src = fs.readFileSync(file, 'utf8');
  const validate = (out) => { JSON.parse(stripJsonc(out)); return out; };

  if (cmd === 'check') { validate(src); console.log('ok'); return; }

  if (cmd === 'upsert') {
    const [id, modelsPath, baseURL, fmtArg, displayName] = rest;
    if (!id || !baseURL) { console.error('upsert needs <id> <models|-> <baseURL>'); process.exit(2); }
    const fmt = detectFormat(src, fmtArg || 'auto');
    const models = loadModels(modelsPath);
    const obj = fmt === 'v1' ? buildV1(id, displayName, baseURL, models) : buildV2(id, displayName, baseURL, models);
    const unit = detectUnit(src);
    const out = validate(upsertInContainer(src, fmt === 'v1' ? 'provider' : 'providers', id, JSON.stringify(obj), unit));
    fs.writeFileSync(file, out);
    console.log(`upserted ${id} (${fmt}) into ${file}`);
    return;
  }
  if (cmd === 'remove') {
    const id = rest[0];
    let out = removeFromContainer(src, 'providers', id);
    out = removeFromContainer(out, 'provider', id);
    fs.writeFileSync(file, validate(out));
    console.log(`removed ${id}`);
    return;
  }
  console.error('unknown command ' + cmd); process.exit(2);
}
main();
