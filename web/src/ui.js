// Petite boîte à outils d'interface. Tout texte passe par textContent : pas d'injection HTML possible.
const SVG = 'http://www.w3.org/2000/svg', SVG_TAGS = new Set(['svg', 'path', 'g', 'text', 'line', 'circle', 'polygon', 'polyline', 'rect']);
export function h(tag, props = {}, ...kids) {
  const svg = SVG_TAGS.has(tag), el = svg ? document.createElementNS(SVG, tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.setAttribute('class', v);
    else if (!svg && k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(3)) if (c != null && c !== false) el.append(c.nodeType ? c : String(c));
  return el;
}
const ICONS = {
  back: 'M15 5l-7 7 7 7', plus: 'M12 5v14M5 12h14', cube: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9', camera: 'M4 8h3l2-3h6l2 3h3v11H4zM12 17a4 4 0 100-8 4 4 0 000 8',
  user: 'M12 12a4 4 0 100-8 4 4 0 000 8M4 21c0-4 4-6 8-6s8 2 8 6', ruler: 'M3 16L16 3l5 5L8 21zM7 12l2 2M10 9l2 2M13 6l2 2', walk: 'M12 21s7-6 7-12a7 7 0 10-14 0c0 6 7 12 7 12M12 11a2 2 0 100-4 2 2 0 000 4',
  vr: 'M3 7h18v10h-6l-3-3-3 3H3zM7.5 13a1.5 1.5 0 100-3 1.5 1.5 0 000 3M16.5 13a1.5 1.5 0 100-3 1.5 1.5 0 000 3', share: 'M4 12v8h16v-8M12 15V3M8 7l4-4 4 4', sync: 'M4 12a8 8 0 0114-5l2 2M20 4v5h-5M20 12a8 8 0 01-14 5l-2-2M4 20v-5h5',
  trash: 'M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13', more: 'M12 6v.01M12 12v.01M12 18v.01', turn: 'M4 12a8 8 0 1114 5M4 12l-2-3M4 12l3-2', down: 'M12 4v12M7 11l5 5 5-5M5 20h14', sofa: 'M5 11V7h14v4M3 11h3v4h12v-4h3v7H3zM5 18v2M19 18v2',
};
export const icon = (n) => h('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': n === 'more' ? 3 : 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' }, h('path', { d: ICONS[n] }));
export const btn = (label, onclick, { ico, cls = '', title, ...p } = {}) => h('button', { type: 'button', class: `btn ${cls}`, title, 'aria-label': title, onclick: (e) => run(() => onclick(e), e.currentTarget), ...p }, ico && icon(ico), label);

export function toast(msg, bad = false) {
  document.querySelector('.toast')?.remove();
  const t = h('div', { class: `toast ${bad ? 'bad' : ''}`, role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), bad ? 7000 : 3500);
}
/** Exécute une action, désactive son bouton pendant ce temps et affiche l'erreur éventuelle. */
export async function run(fn, el) {
  if (el) el.disabled = true;
  try { return await fn(); } catch (e) { console.error(e); toast(e.message || 'Une erreur est survenue', true); } finally { if (el) el.disabled = false; }
}
/** Boîte de dialogue ; build(close) renvoie le contenu. La promesse donne la valeur passée à close. */
export function dialog(title, build) {
  return new Promise((ok) => {
    let result;
    const d = h('dialog', { onclose: () => { d.remove(); ok(result); } });
    const close = (v) => { result = v; d.close(); };
    d.append(h('h2', {}, title), h('div', { class: 'stack' }, build(close)));
    document.body.append(d);
    d.showModal();
  });
}
export const confirmBox = (title, text, action, bad = true) => dialog(title, (close) => [h('p', {}, text), h('div', { class: 'row' }, btn('Annuler', () => close(false)), btn(action, () => close(true), { cls: bad ? 'bad' : 'main' }))]);
export const ask = (title, label, value = '', props = {}) => dialog(title, (close) => {
  const i = h('input', { value, required: true, ...props });
  return h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); close(i.value.trim()); } }, h('label', {}, label, i), h('div', { class: 'row' }, btn('Annuler', () => close(null)), h('button', { class: 'btn main' }, 'Valider')));
});
/** Deux champs de mot de passe qui doivent être identiques. */
export function newPassword(label) {
  const make = () => h('input', { type: 'password', autocomplete: 'new-password', minLength: 12, maxLength: 200, required: true }), a = make(), b = make();
  const check = () => b.setCustomValidity(a.value === b.value ? '' : 'Les deux mots de passe ne sont pas identiques.');
  a.addEventListener('input', check); b.addEventListener('input', check);
  return { input: a, fields: [h('label', {}, `${label} (12 caractères minimum)`, a), h('label', {}, 'Confirmez le mot de passe', b)] };
}
export const parseMeters = (s) => { const v = Number.parseFloat(String(s).replace(',', '.')); return Number.isFinite(v) && v > 0 ? v : null; };
export const meters = (v) => `${v.toFixed(2).replace('.', ',')} m`;
export const sqm = (v) => `${v.toFixed(1).replace('.', ',')} m²`;
export const day = (t) => new Date(t).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
export async function save(blob, name) {
  if (window.HMNative) { const { native } = await import('./backend.js'); return native.exportFile(blob, name); }
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
export const fileName = (s) => s.normalize('NFD').replace(/[^\w -]/g, '').trim().replace(/\s+/g, '-') || 'projet';
