import { h, btn, icon, toast, run, dialog, confirmBox, ask, meters, sqm, day, save, fileName, parseMeters, newPassword } from './ui.js';
import { backend, http, native, shareBackend, syncAll, syncProject, hideRemote } from './backend.js';
import { planView } from './plan.js';
import { legalContent } from './legal.js';
import { emptyProject, newId, validateProject, applyCapture, projectFiles } from '../../shared/model.js';
import { areaAbove } from '../../shared/ceiling.js';
import { area, perimeter, scaleRoom, composeT, centroid, applyT } from '../../shared/geometry.js';

const root = document.getElementById('app'), app = backend.native;
let me = null, config = null, leave = null;
const go = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };
const show = (...kids) => root.replaceChildren(...kids.flat().filter(Boolean));
const bar = (title, back, ...actions) => h('header', { class: 'bar' }, back && btn('', () => go(back), { ico: 'back', title: 'Retour' }), h('h1', {}, title), actions);
const page = (...k) => h('main', { class: 'page' }, k);
const touch = (doc) => ({ ...doc, updatedAt: Date.now() });

async function session() {
  config ??= await (app ? native.info() : http.request('GET', '/api/config'));
  if (app) { config = await native.info(); return; }
  me = await http.request('GET', '/api/me').catch((e) => { if (e.status === 401) return null; throw e; });
}

// --- Accueil ---
async function home() {
  if (!app && !me) return authPage();
  const list = await backend.list();
  const create = async () => { const name = await ask('Nouveau projet', 'Nom du bâtiment', 'Ma maison', { maxLength: 120 }); if (!name) return; const id = newId(); await backend.save(id, emptyProject(name)); go(`#/p/${id}`); };
  show(bar('HouseModeler', null, app && btn('', sync, { ico: 'sync', title: 'Synchroniser' }), btn('', () => go('#/account'), { ico: 'user', title: 'Mon compte' })),
    page(h('div', { class: 'row' }, h('h1', { class: 'grow' }, 'Mes projets'), btn('Nouveau projet', create, { ico: 'plus', cls: 'main' })),
      list.length
        ? h('div', { class: 'grid' }, list.sort((a, b) => b.updatedAt - a.updatedAt).map((p) => h('button', { class: 'card', onclick: () => go(`#/p/${p.id}`) }, h('strong', {}, p.name), h('p', { class: 'muted' }, `${p.rooms} pièce${p.rooms > 1 ? 's' : ''} · ${day(p.updatedAt)}`))))
        : h('div', { class: 'card empty', style: null }, h('img', { src: './icon.svg', alt: '', width: 64, height: 64 }), h('h2', {}, 'Modélisez votre première pièce'), h('p', {}, 'Créez un projet, puis laissez-vous guider : on relève les coins, puis on prend les photos.')),
      h('p', { class: 'row' }, btn('Créer un projet de démonstration', demo, { ico: 'cube', cls: 'small' }))));
}
async function demo() {
  const { demoCapture } = await import('./demo.js');
  const load = loader('Création de la démonstration'); root.append(load.el);
  try {
    const { capture, files } = await demoCapture((k) => load.set(k * 0.5, 'Prises de vue virtuelles'));
    const id = newId(), base = emptyProject('Démonstration');
    await backend.save(id, base);
    let n = 0, next = 0;
    await Promise.all(Array.from({ length: 4 }, async () => { while (next < files.length) { const f = files[next++]; await backend.putFile(id, f.id, f.blob); load.set(0.5 + (++n / files.length) * 0.5, 'Enregistrement'); } }));
    await backend.save(id, applyCapture(base, capture).project);
    go(`#/p/${id}`);
  } finally { load.el.remove(); }
}
function loader(text) {
  const p = h('progress', { max: 1, value: 0 }), t = h('span', { role: 'status' }, text);
  return { el: h('div', { class: 'load' }, t, p), set: (v, s) => { if (Number.isFinite(v)) p.value = v; if (s) t.textContent = s; } };
}

// --- Connexion ---
function authForm(done) {
  let mode = 'login';
  const box = h('div', { class: 'card stack' });
  const draw = () => {
    const reg = mode === 'register', email = h('input', { type: 'email', required: true, autocomplete: 'username' }), twice = reg && newPassword('Mot de passe'), pw = twice ? twice.input : h('input', { type: 'password', required: true, autocomplete: 'current-password', maxLength: 200 });
    const code = h('input', { autocomplete: 'off' }), ok = h('input', { type: 'checkbox', required: true });
    box.replaceChildren(h('h2', {}, reg ? 'Créer un compte' : 'Connexion'), h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); run(async () => {
      const cfg = await backend.request('GET', '/api/config');
      await backend.request('POST', `/api/auth/${mode}`, { body: { email: email.value, password: pw.value, ...(reg && { terms: ok.checked ? cfg.terms : '', code: code.value }) } });
      await done();
    }, e.submitter); } },
    h('label', {}, 'Adresse e-mail', email), twice ? twice.fields : h('label', {}, 'Mot de passe', pw),
    reg && (app || config?.signupCode) && h('label', {}, 'Code d’invitation (si demandé)', code),
    reg && h('label', { class: 'check' }, ok, h('span', {}, 'J’ai lu et j’accepte les ', h('a', { href: '#/legal', target: app ? null : '_blank' }, 'conditions d’utilisation et la politique de confidentialité'), '.')),
    h('button', { class: 'btn main' }, reg ? 'Créer mon compte' : 'Se connecter')),
    (app || config?.signup) && btn(reg ? 'J’ai déjà un compte' : 'Créer un compte', () => { mode = reg ? 'login' : 'register'; draw(); }),
    !reg && h('p', { class: 'muted' }, 'Mot de passe oublié ? Contactez l’administrateur du site.'));
  };
  draw();
  return box;
}
function authPage() {
  show(bar('HouseModeler'), page(h('div', { class: 'grid' }, h('div', {}, h('h1', {}, 'Vos pièces en 3D, à partir de photos'), h('p', {}, 'Relevez une pièce avec votre téléphone, assemblez le bâtiment, prenez des mesures et visitez-le en ligne ou en réalité virtuelle.'), h('p', { class: 'muted' }, 'Vos projets sont privés. Vous choisissez ce que vous partagez.')), authForm(async () => { await session(); go('#/'); })), footer()));
}
const footer = () => h('p', { class: 'muted' }, h('a', { href: '#/legal' }, 'Mentions légales, confidentialité et conditions'));

async function sync() {
  config = await native.info();
  if (!config.server || !config.email) { toast('Connectez-vous à un serveur pour synchroniser.'); return go('#/account'); }
  const load = loader('Synchronisation'); load.el.classList.add('full'); root.append(load.el);
  try { await syncAll((v, t) => load.set(v, t)); toast('Projets synchronisés'); } finally { load.el.remove(); }
  route();
}

// --- Compte ---
async function account() {
  const reload = () => session().then(account);
  if (app) {
    config = await native.info();
    const url = h('input', { type: 'url', value: config.server || '', placeholder: 'https://…', autocapitalize: 'off' });
    const user = config.email && await native.request('GET', '/api/me').catch((e) => ({ error: e }));
    return show(bar('Compte et synchronisation', '#/'), page(h('div', { class: 'stack' },
      h('p', {}, 'Un compte est facultatif. Il sert à retrouver vos projets en ligne et à les visiter en VR.'),
      h('div', { class: 'card stack' }, h('label', {}, 'Adresse du serveur', url), h('p', { class: 'muted' }, 'Serveur de test sur votre PC : http://192.168.x.x:8420 (même Wi-Fi). Ailleurs, https est obligatoire.'), btn(config.server ? 'Modifier' : 'Enregistrer', async () => { await native.setServer(url.value.trim()); toast('Serveur enregistré'); await account(); })),
      config.server && !config.email && authForm(account),
      user?.error && h('p', { class: 'bad-text' }, user.error.message),
      user && accountCards(user, account), updateCard(), footer())));
  }
  if (!me) return authPage();
  show(bar('Mon compte', '#/'), page(h('div', { class: 'stack' }, accountCards(me, reload), footer())));
}
const updateCard = () => h('div', { class: 'card stack' }, h('h2', {}, 'Mise à jour'), h('p', { class: 'muted' }, 'Cherche la dernière version publiée sur GitHub. Vos projets sont conservés.'), h('div', {}, btn('Rechercher une mise à jour', async () => {
  const u = await native.checkUpdate();
  if (!u.newer) return toast(`Vous avez la dernière version (${u.current}).`);
  if (!await confirmBox(`Version ${u.latest} disponible`, `Vous avez la ${u.current}. Téléchargement : ${(u.size / 1048576).toFixed(1).replace('.', ',')} Mo. Android vous demandera de confirmer l’installation.`, 'Mettre à jour', false)) return;
  toast('Téléchargement en cours…');
  await native.installUpdate();
}, { ico: 'down' })));
function accountCards(user, reload) {
  const out = async () => { await backend.request('POST', '/api/auth/logout').catch((e) => { if (e.status !== 401) throw e; }); me = null; app ? await account() : go('#/'); };
  if (user.error) return h('div', { class: 'card' }, btn('Se déconnecter', out));
  const cur = h('input', { type: 'password', autocomplete: 'current-password', required: true }), next = newPassword('Nouveau mot de passe');
  return [
    h('div', { class: 'card stack' }, h('h2', {}, user.email), h('p', { class: 'muted' }, `${Math.round(user.used / 1048576)} Mo utilisés sur ${Math.round(user.quota / 1048576)} Mo`), h('div', { class: 'row' }, app && btn('Synchroniser', sync, { ico: 'sync', cls: 'main' }), btn('Se déconnecter', out), user.sessions > 1 && btn(`Déconnecter les autres appareils (${user.sessions - 1})`, async () => { await backend.request('POST', '/api/me/logout-others'); toast('Autres appareils déconnectés'); await reload(); }))),
    h('form', { class: 'card stack', onsubmit: (e) => { e.preventDefault(); run(async () => { await backend.request('POST', '/api/me/password', { body: { password: cur.value, next: next.input.value } }); toast('Mot de passe modifié. Les autres appareils sont déconnectés.'); await reload(); }, e.submitter); } }, h('h2', {}, 'Changer de mot de passe'), h('label', {}, 'Mot de passe actuel', cur), next.fields, h('div', {}, h('button', { class: 'btn' }, 'Modifier'))),
    h('div', { class: 'card stack' }, h('h2', {}, 'Mes données'), h('p', { class: 'muted' }, 'Récupérez les informations liées à votre compte. Chaque projet s’exporte aussi en entier depuis sa page.'), h('div', { class: 'row' },
      btn('Exporter les données du compte', async () => save(new Blob([JSON.stringify(await backend.request('GET', '/api/me/export'), null, 2)], { type: 'application/json' }), 'housemodeler-compte.json'), { ico: 'down' }),
      btn('Supprimer mon compte', async () => { const p = await ask('Supprimer définitivement le compte ?', 'Tous les projets en ligne et liens de partage seront effacés. Confirmez avec votre mot de passe.', '', { type: 'password' }); if (!p) return; await backend.request('POST', '/api/me/delete', { body: { password: p } }); toast('Compte supprimé'); me = null; go('#/'); }, { cls: 'bad' }))),
  ];
}

// --- Projet ---
async function project(id) {
  let doc = await backend.get(id), sel = null, level = doc.rooms[0]?.level ?? 0;
  if (app) doc = await takeCaptures(id, doc) ?? doc;
  const commit = async (next) => { doc = validateProject(touch(next)); doc = await backend.save(id, doc) ?? doc; draw(); };
  const edit = (rid, f) => commit({ ...doc, rooms: doc.rooms.map((r) => (r.id === rid ? { ...f(r), updatedAt: Date.now() } : r)) });

  function draw() {
    const room = doc.rooms.find((r) => r.id === sel), levels = [...new Set(doc.rooms.map((r) => r.level))].sort((a, b) => a - b);
    if (levels.length && !levels.includes(level)) level = levels[0];
    const plan = doc.rooms.length > 0 && planView({ rooms: doc.rooms, level, selected: sel, editable: true, onSelect: (s) => { sel = s; panel.replaceChildren(...details()); }, onMove: (rid, placement) => run(() => edit(rid, (r) => ({ ...r, placement }))) });
    const panel = h('div', { class: 'stack' }, details());
    show(bar(doc.name, '#/', btn('', menu, { ico: 'more', title: 'Options du projet' })), page(
      h('div', { class: 'row' }, btn('Ajouter une pièce', () => capture(null), { ico: 'plus', cls: 'main' }), doc.rooms.length > 0 && btn('Visiter en 3D', () => go(`#/v/${id}`), { ico: 'cube' }), !app && doc.rooms.length > 0 && btn('Partager', () => share(id), { ico: 'share' })),
      doc.rooms.length ? [
        h('div', { class: 'row', style: null }, h('p', { class: 'muted grow' }, 'Faites glisser les pièces : elles s’accrochent entre elles, porte contre porte.'), levels.length > 1 && h('select', { 'aria-label': 'Étage affiché', onchange: (e) => { level = +e.target.value; draw(); } }, levels.map((l) => h('option', { value: l, selected: l === level }, floorName(l))))),
        plan, h('p', { class: 'row muted' }, `Total : ${sqm(doc.rooms.reduce((s, r) => s + area(r.floor), 0))} au sol, ${doc.rooms.length} pièce${doc.rooms.length > 1 ? 's' : ''} (mesures indicatives)`), panel,
      ] : h('div', { class: 'card empty' }, icon('camera'), h('h2', {}, 'Aucune pièce pour l’instant'), h('p', {}, app ? 'Placez-vous dans une pièce, allumez la lumière et touchez « Ajouter une pièce ».' : 'Ouvrez cette page sur un téléphone pour relever une pièce, ou synchronisez depuis l’application Android.'))));
  }
  function details() {
    const r = doc.rooms.find((q) => q.id === sel);
    if (!r) return doc.rooms.length ? [h('p', { class: 'muted' }, 'Touchez une pièce pour la modifier ou la compléter.')] : [];
    const spin = (a) => edit(r.id, (q) => { const c = centroid(q.floor), m = applyT(q.placement, c), t = composeT({ x: m[0], z: m[1], rot: (a * Math.PI) / 180 }, composeT({ x: -m[0], z: -m[1], rot: 0 }, q.placement)); return { ...q, placement: t }; });
    return [h('div', { class: 'card stack' },
      h('div', { class: 'row' }, h('h2', { class: 'grow' }, r.name), h('span', { class: 'badge' }, r.calibrated ? 'Étalonnée' : { arcore: 'Précision AR', sensors: 'Approximatif', demo: 'Démonstration', arkit: 'Précision AR' }[r.method])),
      h('p', {}, `${sqm(area(r.floor))} · périmètre ${meters(perimeter(r.floor))} · hauteur ${meters(r.height)} · ${r.photos.length} photos`),
      r.slopes?.length > 0 && h('p', {}, `Sous toiture : ${sqm(areaAbove(r, 1.8))} à plus de 1,80 m de hauteur`),
      h('div', { class: 'row' }, btn('Ajouter des photos', () => capture(r), { ico: 'camera', cls: 'main small' }), btn('Visiter', () => go(`#/v/${id}/${r.id}`), { ico: 'walk', cls: 'small' }), btn('Pivoter 90°', () => spin(90), { ico: 'turn', cls: 'small' }), btn('Pivoter 5°', () => spin(5), { cls: 'small' })),
      h('div', { class: 'row' },
        btn('Renommer', async () => { const n = await ask('Renommer la pièce', 'Nom', r.name, { maxLength: 80 }); if (n) await edit(r.id, (q) => ({ ...q, name: n })); }, { cls: 'small' }),
        btn(floorName(r.level), async () => { const v = await dialog('Étage de la pièce', (close) => h('div', { class: 'row' }, [-2, -1, 0, 1, 2, 3, 4].map((l) => btn(floorName(l), () => close(l), { cls: l === r.level ? 'on' : '' })))); if (v != null) { level = v; await edit(r.id, (q) => ({ ...q, level: v })); } }, { cls: 'small' }),
        btn('Étalonner', () => calibrate(r), { ico: 'ruler', cls: 'small' }),
        btn('Plafond', () => ceiling(r), { cls: 'small' }),
        r.captures.length > 1 && btn('Prises de vue', () => captures(r), { cls: 'small' }),
        btn('Supprimer', async () => { if (await confirmBox('Supprimer la pièce ?', `« ${r.name} » et ses ${r.photos.length} photos seront supprimées.`, 'Supprimer')) { sel = null; await commit({ ...doc, rooms: doc.rooms.filter((q) => q.id !== r.id), deletedRooms: [...doc.deletedRooms, r.id] }); } }, { cls: 'small bad' })))];
  }
  async function calibrate(r) {
    const n = r.floor.length, len = (i) => Math.hypot(r.floor[i][0] - r.floor[(i + 1) % n][0], r.floor[i][1] - r.floor[(i + 1) % n][1]);
    const v = await dialog('Étalonner la pièce', (close) => {
      const wall = h('select', {}, r.floor.map((_, i) => h('option', { value: i }, `Mur de ${meters(len(i))}`)), h('option', { value: -1 }, `Hauteur de ${meters(r.height)}`)), real = h('input', { inputMode: 'decimal', placeholder: 'ex. 4,32' });
      return [h('p', {}, 'Mesurez une longueur au mètre ou au télémètre laser : toute la pièce sera corrigée en proportion. Choisissez la plus grande possible.'), h('label', {}, 'Longueur mesurée', wall), h('label', {}, 'Valeur réelle (m)', real), h('div', { class: 'row' }, btn('Annuler', () => close()), btn('Corriger', () => { const m = parseMeters(real.value); if (!m) throw new Error('Valeur invalide'); close([+wall.value, m]); }, { cls: 'main' }))];
    });
    if (v) await rescale(r.id, v[1] / (v[0] < 0 ? r.height : len(v[0])), edit);
  }
  /** Hauteur et pans inclinés, modifiables à la main (pièces sous toiture). */
  async function ceiling(r) {
    const n = r.floor.length, len = (i) => Math.hypot(r.floor[i][0] - r.floor[(i + 1) % n][0], r.floor[i][1] - r.floor[(i + 1) % n][1]), text = (v) => v.toFixed(2).replace('.', ',');
    const v = await dialog('Plafond de la pièce', (close) => {
      const top = h('input', { inputMode: 'decimal', value: text(r.height) }), rows = h('div', { class: 'stack' }), list = [];
      const xs = r.floor.map((p) => p[0]), zs = r.floor.map((p) => p[1]), pad = 0.7, u = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs)) / 100;
      const map = h('svg', { class: 'plan mini', role: 'img', 'aria-label': 'Murs numérotés', viewBox: `${Math.min(...xs) - pad} ${Math.min(...zs) - pad} ${Math.max(...xs) - Math.min(...xs) + 2 * pad} ${Math.max(...zs) - Math.min(...zs) + 2 * pad}` }, h('polygon', { class: 'room', points: r.floor.join(' '), 'stroke-width': u }),
        r.floor.map((a, i) => { const b = r.floor[(i + 1) % n], L = len(i); return h('text', { x: (a[0] + b[0]) / 2 + ((b[1] - a[1]) / L) * 0.35, y: (a[1] + b[1]) / 2 - ((b[0] - a[0]) / L) * 0.35, 'font-size': u * 9 }, i + 1); }));
      const add = (s = { wall: list.length ? (list.at(-1).wall.value * 1 + 2) % n : 0, low: 1, run: 1.5 }) => {
        const e = { wall: h('select', {}, r.floor.map((_, i) => h('option', { value: i, selected: i === s.wall }, `Mur ${i + 1} (${meters(len(i))})`))), low: h('input', { inputMode: 'decimal', value: text(s.low) }), run: h('input', { inputMode: 'decimal', value: text(s.run) }) };
        e.el = h('div', { class: 'card stack' }, h('label', {}, 'La pente part du', e.wall), h('label', {}, 'Hauteur au pied de la pente (m)', e.low), h('label', {}, 'Distance au mur où elle s’arrête (m)', e.run), btn('Retirer cette pente', () => { list.splice(list.indexOf(e), 1); e.el.remove(); }, { cls: 'small bad' }));
        list.push(e); rows.append(e.el);
      };
      (r.slopes ?? []).forEach((s) => add(s));
      return [map, h('label', {}, 'Hauteur au plus haut (m)', top), rows, btn('Ajouter une pente de toit', () => add(), { ico: 'plus', cls: 'small' }), h('div', { class: 'row' }, btn('Annuler', () => close()), btn('Enregistrer', () => {
        const height = parseMeters(top.value); if (!height || height < 1 || height > 15) throw new Error('Hauteur invalide');
        const slopes = list.map((e) => ({ wall: +e.wall.value, low: Number.parseFloat(e.low.value.replace(',', '.')), run: parseMeters(e.run.value) }));
        if (new Set(slopes.map((s) => s.wall)).size !== slopes.length) throw new Error('Une seule pente par mur');
        if (slopes.some((s) => !(s.low >= 0 && s.low < height - 0.05) || !(s.run > 0.05 && s.run < 100))) throw new Error('Le pied de la pente doit être plus bas que le plafond, et la distance positive.');
        close({ height, slopes });
      }, { cls: 'main' }))];
    });
    if (v) await edit(r.id, (q) => ({ ...q, ...v }));
  }
  async function captures(r) {
    const s = await dialog('Prises de vue', (close) => [r.captures.map((c, i) => h('div', { class: 'row' }, h('span', { class: 'grow' }, `${day(c.at)} · ${r.photos.filter((f) => f.set === c.id).length} photos`), i > 0 && btn('Supprimer', () => close(c.id), { cls: 'small bad' }))), h('p', { class: 'muted' }, 'La première prise définit la pièce : elle ne peut pas être supprimée seule.'), btn('Fermer', () => close())]);
    if (s) await edit(r.id, (q) => ({ ...q, captures: q.captures.filter((c) => c.id !== s), photos: q.photos.filter((f) => f.set !== s), depths: q.depths.filter((f) => f.set !== s) }));
  }
  async function capture(r) {
    if (app && config.arcore) {
      const how = r ? await dialog(`Compléter « ${r.name} »`, (c) => [h('p', {}, 'Que voulez-vous faire ?'), btn('Ajouter des vues pour améliorer', () => c('add')), btn('Mettre à jour : la pièce a changé', () => c('replace'))]) : 'new';
      if (!how) return;
      await native.startAr({ pid: id, room: r && { id: r.id, name: r.name, floor: r.floor, height: r.height, slopes: r.slopes }, replace: how === 'replace' });
      return; // au retour, onNativeResume intègre le résultat
    }
    return go(`#/c/${id}${r ? `/${r.id}` : ''}`);
  }
  async function menu() {
    const a = await dialog(doc.name, (close) => [
      btn('Renommer', () => close('name')), btn('Exporter le projet complet (ZIP)', () => close('zip'), { ico: 'down' }),
      app && config.email && btn('Synchroniser ce projet', () => close('sync'), { ico: 'sync' }), btn('Supprimer le projet', () => close('del'), { cls: 'bad', ico: 'trash' }), btn('Fermer', () => close())]);
    if (a === 'name') { const n = await ask('Renommer le projet', 'Nom', doc.name, { maxLength: 120 }); if (n) await commit({ ...doc, name: n }); }
    if (a === 'sync') { const remote = await native.request('GET', '/api/projects'); await syncProject(id, remote.some((p) => p.id === id)); toast('Projet synchronisé'); await project(id); }
    if (a === 'zip') await exportZip(id, doc);
    if (a === 'del' && await confirmBox('Supprimer le projet ?', `« ${doc.name} », ses photos et ses liens de visite seront définitivement supprimés${app ? ' de ce téléphone' : ''}.`, 'Supprimer')) {
      if (app && config.email && await dialog('Et la copie en ligne ?', (c) => [h('p', {}, 'Voulez-vous aussi la supprimer du serveur, si elle existe ?'), h('div', { class: 'row' }, btn('La garder', () => c(false)), btn('La supprimer', () => c(true), { cls: 'bad' }))])) await native.request('DELETE', `/api/projects/${id}`).catch((e) => { if (e.status !== 404) throw e; });
      await backend.remove(id); if (app) hideRemote(id);
      go('#/');
    }
  }
  draw();
}
const floorName = (l) => (l === 0 ? 'Rez-de-chaussée' : l < 0 ? `Sous-sol ${-l}` : `${l}${l === 1 ? 'er' : 'e'} étage`);
async function rescale(rid, k, edit) {
  if (!(k > 0.4 && k < 2.5)) throw new Error('Écart trop important : vérifiez la longueur choisie et la valeur saisie.');
  if (await confirmBox('Appliquer la correction ?', `La pièce sera ${k > 1 ? 'agrandie' : 'réduite'} de ${Math.abs((k - 1) * 100).toFixed(1).replace('.', ',')} %.`, 'Appliquer', false)) await edit(rid, (r) => ({ ...scaleRoom(r, k), calibrated: true }));
}
async function exportZip(id, doc) {
  if (app) return native.exportZip(id, `${fileName(doc.name)}.zip`); // écrit en flux par Android, sans tout charger en mémoire
  const { zipSync, strToU8 } = await import('fflate'), files = { 'projet.json': strToU8(JSON.stringify(doc, null, 1)) }, load = loader('Préparation de l’export'); load.el.classList.add('full'); root.append(load.el);
  try {
    const all = projectFiles(doc);
    for (const [i, f] of all.entries()) { const b = await backend.getFile(id, f.id).catch(() => null); if (b) files[f.kind === 'jpeg' ? `photos/${f.id}.jpg` : `profondeur/${f.id}.u16`] = new Uint8Array(await b.arrayBuffer()); load.set(i / all.length); }
    await save(new Blob([zipSync(files, { level: 0 })], { type: 'application/zip' }), `${fileName(doc.name)}.zip`);
  } finally { load.el.remove(); }
}
async function takeCaptures(id, doc) {
  const pending = await native.takeCaptures(id);
  let added = 0;
  for (const p of pending) {
    try { doc = applyCapture(doc, p.capture).project; await native.save(id, doc); added++; } catch (e) { toast(`Capture non intégrée : ${e.message}`, true); }
    await native.doneCapture(id, p.name);
  }
  if (added) toast('Pièce enregistrée');
  return doc;
}
async function share(id) {
  await dialog('Partager une visite', (close) => {
    const list = h('div', { class: 'stack' }), days = h('select', {}, [[7, '7 jours'], [30, '30 jours'], [90, '3 mois'], [365, '1 an']].map(([v, t]) => h('option', { value: v, selected: v === 30 }, t))), ok = h('input', { type: 'checkbox' });
    const refresh = async () => { const all = await http.request('GET', `/api/projects/${id}/shares`); list.replaceChildren(...all.map((s) => h('div', { class: 'row' }, h('span', { class: 'grow' }, `Lien valable jusqu’au ${day(s.expires)}`), btn('Révoquer', async () => { await http.request('DELETE', `/api/projects/${id}/shares/${s.id}`); await refresh(); }, { cls: 'small bad' })))); };
    run(refresh);
    return [h('p', {}, 'Toute personne ayant le lien pourra visiter ce projet, sans compte et sans pouvoir le modifier.'), h('label', {}, 'Durée', days),
      h('label', { class: 'check' }, ok, h('span', {}, 'J’ai vérifié que la visite ne montre ni personne ni document privé, et l’occupant du lieu est d’accord.')),
      btn('Créer et copier le lien', async () => {
        if (!ok.checked) throw new Error('Cochez la case de vérification avant de partager');
        const s = await http.request('POST', `/api/projects/${id}/shares`, { body: { days: +days.value } }), url = `${location.origin}${location.pathname}#/s/${s.token}`;
        await refresh(); list.prepend(h('label', {}, 'Lien à transmettre (affiché une seule fois)', h('input', { readOnly: true, value: url, onfocus: (e) => e.target.select() })));
        await navigator.clipboard?.writeText(url).then(() => toast('Lien copié'), () => {});
      }, { cls: 'main', ico: 'share' }), list, btn('Fermer', () => close())];
  });
}

// --- Capture par capteurs ---
async function sensorCapture(id, rid) {
  const { captureScreen } = await import('./capture.js');
  const doc = await backend.get(id), room = doc.rooms.find((r) => r.id === rid);
  show(h('div', { class: 'full capture' }));
  try {
    const cap = await captureScreen(root, { room, saveFile: (fid, blob) => backend.putFile(id, fid, blob) });
    if (cap) { await backend.save(id, validateProject(applyCapture(await backend.get(id), cap).project)); toast('Pièce enregistrée'); }
  } catch (e) { toast(e.message, true); }
  location.replace(`#/p/${id}`);
}

// --- Visite ---
async function visit({ doc, getFile, back, start, edit, title }) {
  if (!doc.rooms.length) { show(bar(title, back), page(h('p', {}, 'Ce projet ne contient encore aucune pièce.'))); return; }
  const { Viewer } = await import('./viewer/viewer.js');
  const el = h('div', { class: 'full' }), load = loader('Préparation de la visite'), info = h('div', { class: 'pill', hidden: true });
  const top = h('div', { class: 'hud top' }), bottom = h('div', { class: 'hud bottom' });
  el.append(top, bottom, load.el); show(el);
  let v;
  try {
    v = new Viewer(el, { rooms: doc.rooms, getFile, onMode: () => tools(), onMeasure: (m) => {
      info.hidden = !v.measuring;
      info.replaceChildren(...(m ? [h('strong', {}, meters(m.value)), h('span', { class: 'muted' }, ' (indicatif) '), edit && m.room && btn('Corriger', async () => { const r = parseMeters(await ask('Valeur réelle', 'Longueur mesurée sur place (m)', '', { inputMode: 'decimal' })); if (r) await rescale(m.room.id, r / m.value, edit); }, { cls: 'small' })] : ['Touchez deux points à mesurer']));
    } });
  } catch (e) { load.el.replaceChildren('La 3D n’est pas disponible sur cet appareil (WebGL).'); throw e; }
  leave = () => v.dispose();
  window.__viewer = v; // utilisé par les tests de bout en bout
  let furniture = true; const vr = await Viewer.vrSupported();
  function tools() {
    const pick = doc.rooms.length > 1 && h('select', { class: 'btn', 'aria-label': 'Aller dans une pièce', onchange: (e) => { v.goto(doc.rooms.find((r) => r.id === e.target.value)); e.target.selectedIndex = 0; } }, h('option', {}, 'Aller à…'), doc.rooms.map((r) => h('option', { value: r.id }, r.name)));
    top.replaceChildren(...[back && btn('', () => go(back), { ico: 'back', title: 'Retour' }), h('span', { class: 'pill hide-s' }, title), h('span', { class: 'grow' }), info, pick].filter(Boolean));
    bottom.replaceChildren(...[btn('Maquette', () => v.setMode('orbit'), { ico: 'cube', cls: v.mode === 'orbit' ? 'on' : '' }), btn('Visite', () => v.setMode('walk'), { ico: 'walk', cls: v.mode === 'walk' ? 'on' : '' }),
      btn('Mesurer', () => { v.setMeasuring(!v.measuring); v.onMeasure(null); tools(); }, { ico: 'ruler', cls: v.measuring ? 'on' : '' }),
      v.hasFurniture && btn('Volumes', () => { furniture = !furniture; v.setFurniture(furniture); tools(); }, { ico: 'sofa', cls: furniture ? 'on' : '' }),
      vr && btn('VR', () => v.enterVr(), { ico: 'vr', cls: 'main' }),
      edit && btn('', async () => save(await v.exportGlb(), `${fileName(title)}.glb`), { ico: 'down', title: 'Exporter en GLB' })].filter(Boolean));
  }
  const { missing } = await v.load((k, t) => load.set(k, t));
  if (v.disposed) return;
  load.el.remove(); tools();
  if (start) v.goto(doc.rooms.find((r) => r.id === start));
  if (missing) toast(`${missing} photo(s) absente(s) : synchronisez le téléphone pour les envoyer.`);
  el.dataset.ready = '1';
}

// --- Routage ---
async function route() {
  leave?.(); leave = null; document.querySelectorAll('dialog').forEach((d) => d.close());
  const [, r, a, b] = location.hash.split('/');
  try {
    if (r === 's') { const s = shareBackend(a), doc = await s.doc(); return await visit({ doc, getFile: s.getFile, title: doc.name }); }
    if (r === 'legal') { config ??= await (app ? native.info() : http.request('GET', '/api/config')); const c = app ? await native.request('GET', '/api/config').catch(() => null) : config; return show(bar('Informations légales', '#/'), page(legalContent(c, app))); }
    await session();
    if (r && !app && !me) return authPage();
    if (r === 'p') return await project(a);
    if (r === 'c') return await sensorCapture(a, b);
    if (r === 'account') return await account();
    if (r === 'v') {
      const doc = await backend.get(a);
      const edit = async (rid, f) => { const d = await backend.get(a); await backend.save(a, validateProject(touch({ ...d, rooms: d.rooms.map((q) => (q.id === rid ? { ...f(q), updatedAt: Date.now() } : q)) }))); route(); };
      return await visit({ doc, getFile: (f) => backend.getFile(a, f), back: `#/p/${a}`, start: b, edit, title: doc.name });
    }
    await home();
  } catch (e) {
    console.error(e);
    show(bar('HouseModeler', '#/'), page(h('div', { class: 'card stack' }, h('h2', {}, 'Impossible d’afficher cette page'), h('p', {}, e.message), h('div', {}, btn('Réessayer', () => route())))));
  }
}
window.addEventListener('hashchange', route);
// Appelés par l'application Android
window.onNativeArFailed = (msg, rid) => { toast(msg, true); const [, r, a] = location.hash.split('/'); if (r === 'p') go(`#/c/${a}${rid ? `/${rid}` : ''}`); };
window.onNativeResume = () => { if (location.hash.startsWith('#/p/')) route(); };
window.onNativeBack = () => { const d = document.querySelector('dialog[open]'); if (d) { d.close(); return true; } const [, r, a] = location.hash.split('/'); if (!r) return false; go(r === 'v' || r === 'c' ? `#/p/${a}` : '#/'); return true; };
route();
