'use strict';

const { clampVolume } = require('./resources');
const { normalizeExtensions } = require('./extensions');
const { randomUUID } = require('node:crypto');
const { normalizeMosaic } = require('./ui/mosaic');
const { normalizeTheme } = require('./ui/themes');

const MAX_PROFILES = 80;
const MAX_ZOOM = 1.5;
const MIN_ZOOM = 0.5;
const VALID_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const trim = (value, max = 200) => typeof value === 'string' ? value.trim().slice(0, max) : '';

function validateAddress(raw) {
  if (typeof raw !== 'string' || raw.trim().length > 4096) throw new Error('Digite um endereço válido com até 4.096 caracteres.');
  const value = raw.trim();
  if (!value || /[\x00-\x20\x7f]/.test(value)) throw new Error('Digite um endereço válido, sem espaços.');
  // When no scheme is specified, do not mistake a domain:port for a scheme.
  const hasScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(value) ||
    /^[a-z][a-z\d+.-]*:(?!\d+(?:\/|$))/i.test(value);
  let parsed;
  try { parsed = new URL(hasScheme ? value : 'https://' + value); } catch {
    throw new Error('Não reconheci esse endereço. Use, por exemplo, https://jogo.com.');
  }
  if (parsed.username || parsed.password) throw new Error('Não inclua usuário ou senha no endereço.');
  const loopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
    throw new Error('Use um endereço HTTPS. HTTP é aceito apenas em localhost.');
  }
  if (!parsed.hostname) throw new Error('O endereço precisa de um domínio.');
  return parsed.href;
}
function isAllowedURL(raw) {
  try {
    if (typeof raw !== 'string' || /[\x00-\x20\x7f]/.test(raw)) return false;
    const parsed = new URL(raw);
    return (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)))
      && !!parsed.hostname && !parsed.username && !parsed.password;
  } catch { return false; }
}
function hostLabel(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; }
}
function clampZoom(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(n * 100) / 100)) : 1;
}
function createProfile(input = {}) {
  const url = validateAddress(input.url);
  return {
    id: randomUUID(), title: trim(input.title, 64) || hostLabel(url), url,
    open: true, muted: false, zoom: 1, volume:100, extensions:[], suspended:false
  };
}
function normalizeConfig(raw) {
  const out = { profiles: [], activeId: null, mode: 'home', sidebar: true, focusCompact: raw?.focusCompact === true, theme: normalizeTheme(raw?.theme), mosaic: normalizeMosaic(raw?.mosaic) };
  if (!raw || typeof raw !== 'object') return out;
  const ids = new Set();
  for (const item of Array.isArray(raw.profiles) ? raw.profiles.slice(0, MAX_PROFILES) : []) {
    if (!item || typeof item !== 'object' || !VALID_ID.test(item.id) || ids.has(item.id)) continue;
    try {
      const url = validateAddress(item.url);
      out.profiles.push({
        id: item.id, title: trim(item.title, 64) || hostLabel(url), url,
        open: item.open !== false, muted: item.muted === true, zoom: clampZoom(item.zoom),
        volume:clampVolume(item.volume), suspended:item.open!==false && item.suspended===true,
        extensions:normalizeExtensions(item.extensions)
      });
      ids.add(item.id);
    } catch { /* An invalid, old entry cannot navigate the app. */ }
  }
  const opens = out.profiles.filter(p => p.open);
  out.activeId = opens.some(p => p.id === raw.activeId) ? raw.activeId : opens[0]?.id || null;
  out.mode = ['home', 'focus', 'grid'].includes(raw.mode) ? raw.mode : 'home';
  if (!opens.length) out.mode = 'home';
  out.sidebar = raw.sidebar !== false;
  return out;
}
function visibleProfiles(config) {
  const open = config.profiles.filter(p => p.open);
  if (config.mode === 'home' || !open.length) return [];
  const idx = Math.max(0, open.findIndex(p => p.id === config.activeId));
  const size = normalizeMosaic(config.mosaic).limit;
  return config.mode === 'grid' ? open.slice(Math.floor(idx / size) * size, Math.floor(idx / size) * size + size) : [open[idx]];
}
function reorderOpenProfiles(profiles,order) {
  const opens=profiles.filter(p=>p.open);
  if(!Array.isArray(order)||order.length!==opens.length||new Set(order).size!==opens.length)
    throw new Error('A lista de abas abertas mudou. Tente organizar novamente.');
  const byId=new Map(opens.map(p=>[p.id,p]));
  if(order.some(id=>typeof id!=='string'||!byId.has(id)))throw new Error('A ordem contém uma aba inválida.');
  let index=0;
  // Closed profiles keep their original slots; existing object identities,
  // profile IDs and partitions are not recreated.
  return profiles.map(p=>p.open?byId.get(order[index++]):p);
}
module.exports = { reorderOpenProfiles, MAX_PROFILES, validateAddress, isAllowedURL, hostLabel, clampZoom, createProfile, normalizeConfig, visibleProfiles, trim };
