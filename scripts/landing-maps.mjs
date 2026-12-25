/**
 * Draws the landing page's flat maps: the ground under each overhead photo of the game, in the same position and scale.
 *
 *   npm run landing-maps
 *
 * The photos (public/landing/above-*.jpg) are the game's own picture from straight above the route point given here.
 */
import fs from 'node:fs';

const W = 1600;
const H = 900;
export const VIEWS = {
  'marina-bay': { file: 'city.json', index: 448, up: 900, fov: 28 },
  orchard: { file: 'orchard.json', index: 180, up: 900, fov: 28 },
  hakone: { file: 'hakone.json', index: 136, up: 900, fov: 28 },
};

for (const [id, view] of Object.entries(VIEWS)) {
  const d = JSON.parse(fs.readFileSync(`public/${view.file}`, 'utf8'));
  const at = d.route[view.index];
  const k = H / 2 / (view.up * Math.tan((view.fov * Math.PI) / 360));
  const X = (x) => Math.round((W / 2 + (x - at.x) * k) * 10) / 10;
  const Y = (z) => Math.round((H / 2 + (z - at.z) * k) * 10) / 10;
  const pairs = (flat) => flat.reduce((out, v, i) => (i % 2 ? out : [...out, [X(v), Y(flat[i + 1])]]), []);
  const seen = (pts) => Math.max(...pts.map((p) => p[0])) > -40 && Math.min(...pts.map((p) => p[0])) < W + 40 && Math.max(...pts.map((p) => p[1])) > -40 && Math.min(...pts.map((p) => p[1])) < H + 40;
  const line = (pts, close) => `M${pts.map((p) => p.join(' ')).join('L')}${close ? 'Z' : ''}`;
  const areas = (list) => list.map((a) => pairs(a.outer)).filter(seen).map((p) => line(p, true)).join('');

  const roads = d.roads.map((r) => ({ ...r, pts: pairs(r.points) })).filter((r) => seen(r.pts)).sort((a, b) => a.width - b.width);
  const byWidth = new Map();
  for (const r of roads) {
    const w = Math.max(3, Math.round(r.width * k));
    byWidth.set(w, (byWidth.get(w) ?? '') + line(r.pts));
  }
  // A name goes on the longest straight piece of each street
  const names = new Map();
  for (const r of roads) {
    if (!r.name) continue;
    for (let i = 1; i < r.pts.length; i++) {
      const [ax, ay] = r.pts[i - 1];
      const [bx, by] = r.pts[i];
      const mx = (ax + bx) / 2;
      const my = (ay + by) / 2;
      const len = Math.hypot(bx - ax, by - ay);
      if (mx < 90 || mx > W - 90 || my < 60 || my > H - 60 || len < 46) continue;
      if (len > (names.get(r.name)?.len ?? 0)) names.set(r.name, { len, mx, my, turn: (Math.atan2(by - ay, bx - ax) * 180) / Math.PI });
    }
  }
  const taken = [];
  const labels = [...names].sort((a, b) => b[1].len - a[1].len).filter(([, n]) => {
    if (taken.some((t) => Math.hypot(t.mx - n.mx, t.my - n.my) < 120)) return false;
    return taken.push(n);
  }).slice(0, 14).map(([name, n]) => {
    const turn = n.turn > 90 ? n.turn - 180 : n.turn <= -90 ? n.turn + 180 : n.turn;
    return `<text transform="translate(${n.mx.toFixed(1)} ${n.my.toFixed(1)}) rotate(${turn.toFixed(1)})" dy="6">${name.replace(/&/g, '&amp;')}</text>`;
  });
  const trees = [];
  for (let i = 0; i + 1 < (d.details?.trees?.length ?? 0); i += 2) {
    const [x, y] = [X(d.details.trees[i]), Y(d.details.trees[i + 1])];
    if (x > 0 && x < W && y > 0 && y < H) trees.push(`M${x} ${y}h0`);
  }
  const route = line(d.route.map((p) => [X(p.x), Y(p.z)]), true);
  const strokes = (extra, colour) => [...byWidth].map(([w, p]) => `<path d="${p}" stroke="${colour}" stroke-width="${w + extra}"/>`).join('');
  const half = Math.round(at.halfWidth * 2 * k);
  fs.writeFileSync(`public/landing/map-${id}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#e7edec"/><path d="${areas(d.parks ?? [])}" fill="#c4dcc3"/><path d="${areas(d.water)}" fill="#a3cbdc"/><path d="${trees.join('')}" stroke="#8fbb92" stroke-width="9" stroke-linecap="round"/><g fill="none" stroke-linecap="round" stroke-linejoin="round">${strokes(3, '#a9b4b3')}${strokes(0, '#fff')}</g><path d="${areas(d.buildings)}" fill="#cfd3d1" stroke="#8d9795" stroke-width="1.5"/><g fill="none" stroke-linejoin="round"><path d="${route}" stroke="#00492b" stroke-width="${half + 5}"/><path d="${route}" stroke="#006b3f" stroke-width="${half}"/><path d="${route}" stroke="#fff" stroke-width="2" stroke-dasharray="14 12"/></g><g font-family="Overpass,Helvetica Neue,Arial,sans-serif" font-size="18" font-weight="700" text-anchor="middle" fill="#2b2d2f" stroke="#fff" stroke-width="5" stroke-linejoin="round" paint-order="stroke">${labels.join('')}</g></svg>`);
}
