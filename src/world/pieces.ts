import * as THREE from 'three';

/**
 * Cuts something large into squares of ground, so that only the ones in view are drawn. The points are shared: each
 * piece is a list of the triangles whose middle lies in its square.
 */
export function pieces(geo: THREE.BufferGeometry, size: number): THREE.BufferGeometry[] {
  const at = geo.getAttribute('position');
  const count = geo.index ? geo.index.count : at.count;
  const point = (i: number) => (geo.index ? geo.index.getX(i) : i);
  const squares = new Map<string, number[]>();
  for (let i = 0; i < count; i += 3) {
    const [a, b, c] = [point(i), point(i + 1), point(i + 2)];
    const key = `${Math.floor((at.getX(a) + at.getX(b) + at.getX(c)) / 3 / size)},${Math.floor((at.getZ(a) + at.getZ(b) + at.getZ(c)) / 3 / size)}`;
    (squares.get(key) ?? squares.set(key, []).get(key)!).push(a, b, c);
  }
  const p = new THREE.Vector3();
  return [...squares.values()].map((list) => {
    const g = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(geo.attributes)) g.setAttribute(name, attribute);
    g.setIndex(list);
    const box = new THREE.Box3();
    for (const i of list) box.expandByPoint(p.fromBufferAttribute(at, i));
    g.boundingBox = box;
    g.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    return g;
  });
}
