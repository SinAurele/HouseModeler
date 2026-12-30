// Accès aux données. Deux implémentations de la même interface :
//  - http   : le site, données sur le serveur
//  - native : l'application Android, données dans le téléphone, synchronisation facultative
import { mergeProjects, validateProject, projectFiles, emptyProject } from '../../shared/model.js';

async function api(method, path, { body, headers, raw } = {}) {
  const bin = body instanceof Blob;
  let r;
  try {
    r = await fetch(path, { method, headers: { ...(body && { 'Content-Type': bin ? body.type || 'application/octet-stream' : 'application/json' }), ...headers }, body: bin ? body : body && JSON.stringify(body), credentials: 'same-origin' });
  } catch { throw Object.assign(new Error('Serveur injoignable. Vérifiez la connexion.'), { status: 0 }); }
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw Object.assign(new Error(j.error || `Erreur ${r.status}`), { status: r.status, ...j });
  }
  return raw ? r.blob() : r.json();
}

const revs = new Map();
export const http = {
  native: false,
  request: api,
  async list() { return (await api('GET', '/api/projects')).map((p) => ({ ...p, updatedAt: p.updated })); },
  async get(id) { const p = await api('GET', `/api/projects/${id}`); revs.set(id, p.rev); return p.doc; },
  async save(id, doc) {
    for (let tries = 0; ; tries++) {
      try { revs.set(id, (await api('PUT', `/api/projects/${id}`, { body: { rev: revs.get(id) ?? 0, doc } })).rev); return doc; } catch (e) {
        if (e.status !== 409 || tries > 2) throw e;
        doc = mergeProjects(doc, await this.get(id)); // modifié ailleurs entre-temps
      }
    }
  },
  remove: (id) => api('DELETE', `/api/projects/${id}`),
  putFile: (pid, fid, blob) => api('PUT', `/api/projects/${pid}/files/${fid}`, { body: blob }),
  getFile: (pid, fid) => api('GET', `/api/projects/${pid}/files/${fid}`, { raw: true }),
};
export const shareBackend = (token) => ({
  doc: async () => (await api('GET', '/api/share', { headers: { 'X-Share': token } })).doc,
  getFile: (fid) => api('GET', `/api/share/files/${fid}`, { headers: { 'X-Share': token }, raw: true }),
});

// --- Pont vers l'application Android ---
let seq = 0;
const calls = new Map();
window.__native = (id, ok, value) => { const c = calls.get(id); calls.delete(id); ok ? c?.[0](value) : c?.[1](Object.assign(new Error(value?.error || 'Erreur'), value)); };
const call = (method, args = {}) => new Promise((ok, ko) => { const id = ++seq; calls.set(id, [ok, ko]); window.HMNative.call(id, method, JSON.stringify(args)); });
const b64 = (blob) => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => ko(r.error); r.readAsDataURL(blob); });

export const native = {
  native: true,
  request: (method, path, { body } = {}) => call('request', { method, path, body: body ? JSON.stringify(body) : null }),
  info: () => call('info'),
  checkUpdate: () => call('checkUpdate'),
  installUpdate: () => call('installUpdate'),
  setServer: (url) => call('setServer', { url }),
  list: async () => (await call('list')).map((p) => ({ ...p, rooms: p.rooms ?? 0 })),
  get: (id) => call('get', { id }),
  async save(id, doc) { await call('save', { id, doc: JSON.stringify(doc) }); return doc; },
  remove: (id) => call('remove', { id }),
  putFile: async (pid, fid, blob) => call('putFile', { pid, fid, data: await b64(blob) }),
  getFile: async (pid, fid) => { const r = await fetch(`/files/${pid}/${fid}`); if (!r.ok) throw new Error('Fichier absent'); return r.blob(); },
  hasFiles: (pid, ids) => call('hasFiles', { pid, ids }),
  startAr: (args) => call('startAr', args),
  takeCaptures: (pid) => call('takeCaptures', { pid }),
  doneCapture: (pid, name) => call('doneCapture', { pid, name }),
  exportZip: (pid, name) => call('exportZip', { pid, name }),
  exportFile: async (blob, name) => call('exportFile', { name, mime: blob.type, data: await b64(blob) }),
};
export const backend = window.HMNative ? native : http;

/** Synchronise un projet du téléphone avec le serveur. meta = { rev, detached } mémorisé localement. */
export async function syncProject(id, remoteExists, progress = () => {}) {
  const key = `sync:${id}`, meta = JSON.parse(localStorage.getItem(key) ?? '{}');
  const local = await native.get(id).catch(() => null);
  const remote = remoteExists ? await native.request('GET', `/api/projects/${id}`) : null;
  if (!local && !remote) return;
  let rev = remote?.rev ?? 0;
  if (!remote) rev = (await native.request('PUT', `/api/projects/${id}`, { body: { rev: 0, doc: emptyProject(local.name) } })).rev;
  const doc = validateProject(local && remote ? mergeProjects(local, remote.doc) : local ?? remote.doc);
  const wanted = projectFiles(doc), onServer = new Set(await native.request('GET', `/api/projects/${id}/files`));
  const here = new Set(await native.hasFiles(id, wanted.map((f) => f.id)));
  const jobs = wanted.filter((f) => onServer.has(f.id) !== here.has(f.id));
  let done = 0, next = 0;
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (next < jobs.length) {
      const f = jobs[next++];
      await call(here.has(f.id) ? 'upload' : 'download', { pid: id, fid: f.id, kind: f.kind });
      progress(++done, jobs.length);
    }
  }));
  const text = JSON.stringify(doc);
  if (text !== JSON.stringify(remote?.doc)) rev = (await native.request('PUT', `/api/projects/${id}`, { body: { rev, doc } })).rev;
  if (text !== JSON.stringify(local)) await native.save(id, doc);
  localStorage.setItem(key, JSON.stringify({ ...meta, rev, detached: false }));
}
export async function syncAll(progress) {
  const remote = await native.request('GET', '/api/projects'), local = await native.list();
  const hidden = new Set(JSON.parse(localStorage.getItem('sync-hidden') ?? '[]'));
  const ids = new Set([...local.map((p) => p.id), ...remote.map((p) => p.id).filter((id) => !hidden.has(id))]);
  let n = 0;
  for (const id of ids) {
    const known = remote.some((p) => p.id === id), meta = JSON.parse(localStorage.getItem(`sync:${id}`) ?? '{}');
    n++;
    if (!known && (meta.rev || meta.detached)) { // supprimé en ligne : on le garde sur le téléphone sans le renvoyer
      localStorage.setItem(`sync:${id}`, JSON.stringify({ detached: true }));
      continue;
    }
    await syncProject(id, known, (a, b) => progress((n - 1 + a / b) / ids.size, `Projet ${n}/${ids.size} : fichier ${a}/${b}`));
  }
}
export function hideRemote(id) {
  localStorage.setItem('sync-hidden', JSON.stringify([...new Set([...JSON.parse(localStorage.getItem('sync-hidden') ?? '[]'), id])]));
  localStorage.removeItem(`sync:${id}`);
}
