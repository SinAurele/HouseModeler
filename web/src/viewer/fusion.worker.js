import { fuse } from './fusion.js';
self.onmessage = ({ data }) => {
  try {
    const r = fuse(data);
    self.postMessage({ ok: r }, [r.position.buffer, r.uv.buffer]);
  } catch (e) { self.postMessage({ error: String(e?.message ?? e) }); }
};
