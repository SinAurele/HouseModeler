// Estimation de la focale d'une caméra inconnue : deux photos prises en tournant sur place
// ne se superposent que si la focale est la bonne, la rotation étant donnée par le gyroscope.
const mat = ([x, y, z, w]) => [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)];

/** frames : [{ gray: Float32Array, w, h, q }], guess : focale supposée en pixels de vignette. Renvoie { f, score } ou null. */
export function estimateFocal(frames, guess) {
  const R = frames.map((f) => mat(f.q)), pairs = [];
  for (let i = 0; i < frames.length; i++) for (let j = i + 1; j < frames.length; j++) {
    const cos = R[i][2] * R[j][2] + R[i][5] * R[j][5] + R[i][8] * R[j][8];
    if (cos > Math.cos(0.75) && cos < Math.cos(0.12)) pairs.push([i, j]);
  }
  if (pairs.length < 4) return null;
  const chosen = pairs.filter((_, k) => k % Math.ceil(pairs.length / 40) === 0);
  const score = (f) => {
    let total = 0, used = 0;
    for (const [i, j] of chosen) {
      const a = frames[i], b = frames[j], A = R[i], B = R[j];
      let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      for (let y = 2; y < a.h - 2; y += 3) for (let x = 2; x < a.w - 2; x += 3) {
        const u = x - a.w / 2, v = -(y - a.h / 2);
        const X = A[0] * u + A[1] * v - A[2] * f, Y = A[3] * u + A[4] * v - A[5] * f, Z = A[6] * u + A[7] * v - A[8] * f;
        const d = -(B[2] * X + B[5] * Y + B[8] * Z);
        if (d <= 0) continue;
        const px = b.w / 2 + (f * (B[0] * X + B[3] * Y + B[6] * Z)) / d, py = b.h / 2 - (f * (B[1] * X + B[4] * Y + B[7] * Z)) / d;
        const ix = Math.floor(px), iy = Math.floor(py);
        if (ix < 0 || iy < 0 || ix >= b.w - 1 || iy >= b.h - 1) continue;
        const fx = px - ix, fy = py - iy, o = iy * b.w + ix;
        const g = (b.gray[o] * (1 - fx) + b.gray[o + 1] * fx) * (1 - fy) + (b.gray[o + b.w] * (1 - fx) + b.gray[o + b.w + 1] * fx) * fy;
        const p = a.gray[y * a.w + x];
        n++; sa += p; sb += g; saa += p * p; sbb += g * g; sab += p * g;
      }
      if (n < 60) continue;
      const va = saa - (sa * sa) / n, vb = sbb - (sb * sb) / n;
      if (va < n * 1e-4 || vb < n * 1e-4) continue; // zone unie : aucune information
      total += (sab - (sa * sb) / n) / Math.sqrt(va * vb); used++;
    }
    return used >= 3 ? total / used : -1;
  };
  let best = { f: guess, score: -1 };
  const lo = guess * 0.7, hi = guess * 1.45;
  for (let f = lo; f <= hi; f *= 1.02) { const s = score(f); if (s > best.score) best = { f, score: s }; }
  for (const k of [0.99, 0.995, 1.005, 1.01]) { const f = best.f * k, s = score(f); if (s > best.score) best = { f, score: s }; }
  return best.score > 0.45 && best.f > lo * 1.03 && best.f < hi / 1.03 ? best : null;
}
