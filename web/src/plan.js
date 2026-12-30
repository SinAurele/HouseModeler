// Plan 2D interactif : cotes, déplacement et rotation des pièces, accrochage automatique.
import { h, meters, sqm } from './ui.js';
import { applyT, area, centroid, dist, snapPlacement, pointInPolygon } from '../../shared/geometry.js';
import { ceilingPieces } from '../../shared/ceiling.js';

export function planView({ rooms, level = 0, selected = null, editable = false, onSelect = () => {}, onMove = () => {} }) {
  const svg = h('svg', { class: 'plan', role: 'img', 'aria-label': 'Plan des pièces' });
  let drag = null;
  const pts = (r, pl = r.placement) => r.floor.map((p) => applyT(pl, p));
  const shown = rooms.filter((r) => r.level === level);
  const all = (shown.length ? shown : rooms).flatMap((r) => pts(r));
  const x0 = Math.min(...all.map((p) => p[0])) - 1, x1 = Math.max(...all.map((p) => p[0])) + 1;
  const z0 = Math.min(...all.map((p) => p[1])) - 1, z1 = Math.max(...all.map((p) => p[1])) + 1;
  svg.setAttribute('viewBox', `${x0} ${z0} ${x1 - x0} ${z1 - z0}`);
  const unit = Math.max(x1 - x0, z1 - z0) / 100;

  function draw() {
    svg.replaceChildren();
    for (const r of rooms.filter((q) => q.level === level - 1)) svg.append(h('polygon', { class: 'ghost', points: pts(r).join(' '), 'stroke-width': unit * 0.4 }));
    for (const r of shown) {
      const pl = drag?.id === r.id ? drag.placement : r.placement, P = pts(r, pl), sel = r.id === selected;
      const poly = h('polygon', { class: `room ${sel ? 'sel' : ''}`, points: P.join(' '), 'stroke-width': unit * 0.9, 'data-id': r.id });
      const g = h('g', {}, poly);
      for (const p of r.slopes?.length ? ceilingPieces(r) : []) g.append(h('polygon', { class: 'slope', points: p.poly.map((q) => applyT(pl, q)).join(' '), 'stroke-width': unit * 0.3, 'stroke-dasharray': `${unit} ${unit}` }));
      for (const o of r.openings) {
        const a = P[o.wall], b = P[(o.wall + 1) % P.length], L = dist(a, b), at = (u) => [a[0] + ((b[0] - a[0]) * u) / L, a[1] + ((b[1] - a[1]) * u) / L];
        const [s, e] = [at(o.offset), at(o.offset + o.width)];
        g.append(h('line', { class: `open ${o.kind}`, x1: s[0], y1: s[1], x2: e[0], y2: e[1], 'stroke-width': unit * 1.1 }));
      }
      let c = centroid(P);
      if (!pointInPolygon(c, P)) c = P[0];
      g.append(h('text', { x: c[0], y: c[1] - unit * 1.6, 'font-size': unit * 3.2 }, r.name), h('text', { class: 'dim', x: c[0], y: c[1] + unit * 2, 'font-size': unit * 2.6 }, sqm(area(r.floor))));
      if (sel || shown.length <= 4) P.forEach((a, i) => {
        const b = P[(i + 1) % P.length], L = dist(a, b);
        if (L < unit * 6) return;
        const x = (a[0] + b[0]) / 2 - ((b[1] - a[1]) / L) * unit * 2.4, y = (a[1] + b[1]) / 2 + ((b[0] - a[0]) / L) * unit * 2.4;
        let ang = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
        if (ang > 90 || ang <= -90) ang += 180;
        g.append(h('text', { class: 'dim', x, y, 'font-size': unit * 2.3, transform: `rotate(${ang} ${x} ${y})` }, meters(L)));
      });
      svg.append(g);
    }
  }
  const pos = (e) => { const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse()); return [p.x, p.y]; };
  svg.addEventListener('pointerdown', (e) => {
    const id = e.target.dataset?.id, r = shown.find((q) => q.id === id);
    if (r?.id !== selected) { selected = r?.id ?? null; onSelect(selected); }
    if (r && editable) { drag = { id, start: pos(e), from: r.placement, placement: r.placement, moved: false }; svg.setPointerCapture(e.pointerId); }
    draw();
  });
  svg.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const p = pos(e), dx = p[0] - drag.start[0], dz = p[1] - drag.start[1];
    if (!drag.moved && Math.hypot(dx, dz) < unit * 1.5) return;
    drag.moved = true;
    drag.placement = { ...drag.from, x: drag.from.x + dx, z: drag.from.z + dz };
    const r = shown.find((q) => q.id === drag.id);
    drag.placement = snapPlacement({ ...r, placement: drag.placement }, shown.filter((q) => q !== r)) ?? drag.placement;
    draw();
  });
  const end = () => { const d = drag; drag = null; if (d?.moved) onMove(d.id, d.placement); else draw(); };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', () => { drag = null; draw(); });
  draw();
  return svg;
}
