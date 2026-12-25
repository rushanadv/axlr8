import * as THREE from 'three';
import { DAYLIGHT_GLSL, sunUniforms } from '../world/atmosphere';

/** Half width, height and half length of the wind tunnel. */
const W = 7;
const H = 4.8;
const L = 12;
const FAN = { y: 2.35, r: 2 };

/**
 * A wind tunnel's test hall: honeycomb inlet ahead of the car, fan behind it, a rolling road underneath.
 * The hall is one box. Its shader also answers "what does this ray hit", which gives the floor its reflections.
 */
const ROOM_GLSL = /* glsl */ `
  ${DAYLIGHT_GLSL}
  uniform float uLight;
  uniform float uBelt;
  varying vec3 vPos;
  const vec3 HALL = vec3(${W.toFixed(1)}, ${H.toFixed(1)}, ${L.toFixed(1)});

  float edge(float d, float w) { return 1.0 - smoothstep(-w, w, d); }

  // Light leaving the hall's surface at p. soft blurs detail, for reflections.
  vec3 surface(vec3 p, float soft) {
    vec3 a = abs(p);
    if (p.y > HALL.y - 0.01) {
      float strip = min(abs(a.x - 3.1), a.x) - 0.36;
      float on = edge(strip, 0.01 + soft) * edge(a.z - 8.5, 0.02 + soft);
      return mix(vec3(0.16) * (0.15 + 0.85 * uLight), vec3(4.6, 4.5, 4.3) * uLight, on);
    }
    float px = 0.004 + soft;
    // Panels lit from above, darker into the corners
    float light = 0.72 + 0.52 * smoothstep(0.0, HALL.y, p.y) * (1.0 - smoothstep(3.6, 4.8, p.y) * 0.35);
    vec3 col = vec3(0.70, 0.715, 0.72);
    float u;
    if (a.x > HALL.x - 0.01) {
      u = p.z;
      light *= 1.0 - 0.45 * smoothstep(7.0, 12.0, a.z);
    } else {
      u = p.x;
      light *= 0.85 - 0.3 * smoothstep(4.0, 7.0, a.x);
    }
    float joint = min(abs(fract(u / 2.0 + 0.5) - 0.5) * 2.0, abs(p.y - 1.15));
    col *= 1.0 - 0.4 * edge(joint - 0.012, px) * step(soft, 0.1);
    col = mix(vec3(0.235, 0.25, 0.255), col, smoothstep(1.15 - px, 1.15 + px, p.y));
    col *= light * uLight;
    if (p.z > HALL.z - 0.01) {
      float d = length(p.xy - vec2(0.0, ${FAN.y.toFixed(2)})) - ${FAN.r.toFixed(1)};
      col = mix(col, vec3(0.30, 0.31, 0.32) * uLight, edge(d - 0.22, px));
      col = mix(col, vec3(0.012), edge(d, px));
    } else if (p.z < -HALL.z + 0.01) {
      vec2 q = abs(p.xy - vec2(0.0, 2.05)) - vec2(3.4, 1.55);
      float d = max(q.x, q.y);
      col = mix(col, vec3(0.30, 0.31, 0.32) * uLight, edge(d - 0.16, px));
      vec2 s = vec2(1.0, 1.7320508);
      vec2 h1 = mod(p.xy * 4.5, s) - s * 0.5;
      vec2 h2 = mod(p.xy * 4.5 + s * 0.5, s) - s * 0.5;
      vec2 c = abs(dot(h1, h1) < dot(h2, h2) ? h1 : h2);
      float wall = smoothstep(0.42, 0.45, max(c.x, dot(c, vec2(0.5, 0.8660254))));
      col = mix(col, mix(vec3(0.02, 0.025, 0.03), vec3(0.34) * uLight, soft > 0.1 ? 0.3 : wall), edge(d, px));
    }
    return col;
  }

  vec3 hall(vec3 p, vec3 d, float soft) {
    vec3 t = (HALL * sign(d) - p * vec3(1.0, 1.0, 1.0)) / d;
    if (d.y < 0.0) t.y = 1e5;
    float s = min(t.x, min(t.y, t.z));
    return surface(clamp(p + d * s, vec3(-HALL.x, 0.0, -HALL.z), HALL), soft * (0.3 + s * 0.12));
  }
`;

const VERTEX = /* glsl */ `
  varying vec3 vPos;
  void main() {
    vPos = position;
    gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  }
`;

export class Room {
  readonly group = new THREE.Group();
  /** Light from the hall itself, for everything standing in it. */
  readonly environment: THREE.Texture;
  private readonly envTarget: THREE.WebGLRenderTarget;
  private readonly uniforms = { ...sunUniforms, uLight: { value: 1 }, uBelt: { value: 0 } };
  private readonly fan = new THREE.Group();
  private readonly trash: Array<{ dispose: () => void }> = [];

  constructor(renderer: THREE.WebGLRenderer) {
    const keep = <T extends { dispose: () => void }>(x: T): T => {
      this.trash.push(x);
      return x;
    };
    const shell = new THREE.Mesh(
      keep(new THREE.BoxGeometry(W * 2, H, L * 2).translate(0, H / 2, 0)),
      keep(new THREE.ShaderMaterial({ side: THREE.BackSide, uniforms: this.uniforms, vertexShader: VERTEX, fragmentShader: `${ROOM_GLSL}\nvoid main() { gl_FragColor = vec4(vPos.y < 0.01 ? vec3(0.09) * uLight : surface(vPos, 0.0), 1.0); }` })),
    );
    const floor = new THREE.Mesh(
      keep(new THREE.PlaneGeometry(W * 2, L * 2).rotateX(-Math.PI / 2).translate(0, 0.001, 0)),
      keep(
        new THREE.ShaderMaterial({
          uniforms: this.uniforms,
          vertexShader: VERTEX,
          fragmentShader: `${ROOM_GLSL}
          void main() {
            vec3 p = vPos;
            vec2 a = abs(p.xz);
            vec3 v = normalize(cameraPosition - p);
            float worn = texture2D(uNoise, p.xz * 0.11).b;
            float px = max(fwidth(p.x) + fwidth(p.z), 0.001);
            vec3 base = vec3(0.17, 0.175, 0.18) * (0.85 + 0.3 * worn);
            float gloss = 0.55 + 0.35 * worn;
            // Turntable, then the belt that runs under the wheels
            float ring = abs(length(p.xz) - 3.35);
            base *= 1.0 - 0.75 * edge(ring - 0.012, px);
            float belt = max(a.x - 1.22, a.y - 2.95);
            float onBelt = edge(belt, px);
            float weave = 0.8 + 0.4 * texture2D(uNoise, vec2(p.x * 3.0, (p.z - uBelt) * 0.8)).r;
            float seam = edge(abs(fract((p.z - uBelt) / 1.6) - 0.5) * 1.6 - 0.012, px + 0.02 * step(0.001, uBelt));
            base = mix(base, vec3(0.030) * weave * (1.0 + 0.9 * seam), onBelt);
            gloss = mix(gloss, 0.18, onBelt);
            base = mix(base, vec3(0.75, 0.46, 0.02), edge(abs(belt - 0.09) - 0.028, px) * step(0.25, fract((p.x + p.z) * 2.2)));
            // The car keeps light off the floor around and under it
            vec2 q = max(a - vec2(0.78, 2.0), 0.0);
            float shade = 1.0 - 0.90 * exp(-dot(q, q) * 7.0) * (1.0 - 0.25 * smoothstep(0.5, 1.0, a.x));
            float key = sunVisibility(p, vec3(0.0, 1.0, 0.0));
            float spread = 1.0 - 0.55 * smoothstep(4.0, 12.0, length(p.xz));
            vec3 col = base * (0.95 * spread * shade + 0.35 * key) * uLight * 1.5;
            vec3 r = reflect(-v, normalize(vec3((worn - 0.5) * 0.03, 1.0, (worn - 0.5) * 0.02)));
            float f = 0.035 + 0.75 * pow(1.0 - max(v.y, 0.0), 5.0);
            col += hall(p + vec3(0.0, 0.001, 0.0), r, 0.35) * f * gloss * mix(1.0, shade, 0.85);
            gl_FragColor = vec4(col, 1.0);
          }`,
        }),
      ),
    );
    this.group.add(shell, floor);

    // Fan: nine twisted blades on a hub, three struts in front
    const metal = keep(new THREE.MeshStandardMaterial({ color: 0x8b9094, metalness: 0.6, roughness: 0.45, side: THREE.DoubleSide }));
    const blade = keep(new THREE.PlaneGeometry(1, 1, 3, 10));
    const at = blade.getAttribute('position');
    for (let i = 0; i < at.count; i++) {
      const s = at.getY(i) + 0.5;
      const r = 0.42 + s * (FAN.r - 0.5);
      const twist = 1.05 - s * 0.62;
      const c = at.getX(i) * (0.62 + 0.2 * s);
      at.setXYZ(i, c * Math.cos(twist), r, c * Math.sin(twist) + 0.05 * Math.cos(at.getX(i) * Math.PI));
    }
    blade.computeVertexNormals();
    for (let i = 0; i < 9; i++) {
      const m = new THREE.Mesh(blade, metal);
      m.rotation.z = (i / 9) * Math.PI * 2;
      this.fan.add(m);
    }
    const hub = new THREE.Mesh(keep(new THREE.SphereGeometry(0.46, 32, 16).scale(1, 1, 1.3)), metal);
    this.fan.add(hub);
    this.fan.position.set(0, FAN.y, L - 0.75);
    this.group.add(this.fan);
    const strut = keep(new THREE.BoxGeometry(0.1, FAN.r, 0.16).translate(0, FAN.r / 2, 0));
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(strut, metal);
      m.position.set(0, FAN.y, L - 1.35);
      m.rotation.z = (i / 3) * Math.PI * 2 + Math.PI;
      this.group.add(m);
    }
    const collar = new THREE.Mesh(keep(new THREE.CylinderGeometry(FAN.r + 0.04, FAN.r + 0.2, 1.3, 64, 1, true).rotateX(-Math.PI / 2)), metal);
    collar.position.set(0, FAN.y, L - 0.65);
    this.group.add(collar);

    // The name, painted on both side walls
    const c = document.createElement('canvas');
    c.width = 1024;
    c.height = 300;
    const ctx = c.getContext('2d')!;
    ctx.font = '700 300px Oxanium, "Helvetica Neue", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#006b3f';
    ctx.fillText('axlr8', 512, 160);
    const paint = keep(new THREE.CanvasTexture(c));
    paint.colorSpace = THREE.SRGBColorSpace;
    paint.anisotropy = 8;
    this.lettering = keep(new THREE.MeshBasicMaterial({ map: paint, transparent: true }));
    const sign = keep(new THREE.PlaneGeometry(6.6, 1.93));
    for (const side of [-1, 1]) {
      const m = new THREE.Mesh(sign, this.lettering);
      m.position.set(side * (W - 0.02), 2.6, -1);
      m.rotation.y = -side * (Math.PI / 2);
      this.group.add(m);
    }

    const pmrem = new THREE.PMREMGenerator(renderer);
    const lit = new THREE.Scene();
    lit.add(this.group);
    this.envTarget = pmrem.fromScene(lit, 0.02, 0.1, 60, { position: new THREE.Vector3(0, 1.1, 0) });
    pmrem.dispose();
    this.environment = this.envTarget.texture;
  }

  private readonly lettering: THREE.MeshBasicMaterial;

  /** `light` 0..1, wind in m/s. */
  update(light: number, wind: number, dt: number): void {
    this.uniforms.uLight.value = light;
    this.uniforms.uBelt.value = (this.uniforms.uBelt.value + wind * dt) % 800;
    this.lettering.color.setScalar(0.75 * light);
    this.fan.rotation.z -= Math.min(9, wind * 0.16) * dt;
  }

  dispose(): void {
    this.envTarget.dispose();
    for (const x of this.trash) x.dispose();
  }
}
