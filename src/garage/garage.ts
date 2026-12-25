import * as THREE from 'three';
import type { CarModelHandle } from '../car/carModel';
import { SUN_DIR, sunUniforms, type SunShadows } from '../world/atmosphere';
import type { CarState } from '../types';
import type { AirCar } from './airGrid';
import { Smoke, loadAir, type AirField } from './airflow';
import { GaragePanel, type Angle, type Look, type PanelCallbacks } from './panel';
import { Room } from './room';

interface Eye {
  /** 0 looks at the tail, half a turn looks at the nose. */
  yaw: number;
  pitch: number;
  dist: number;
}

const ANGLES: Record<Angle, Eye> = {
  front: { yaw: Math.PI - 0.62, pitch: 0.16, dist: 6.2 },
  side: { yaw: Math.PI / 2, pitch: 0.1, dist: 6.2 },
  back: { yaw: 0.56, pitch: 0.2, dist: 5.9 },
  top: { yaw: Math.PI / 2 + 0.001, pitch: 1.25, dist: 6.6 },
};

const ease = (from: number, to: number, rate: number, dt: number) => from + (to - from) * (1 - Math.exp(-rate * dt));

/** Where the cars can be looked at from all sides, and stood in the wind. Built the first time it is opened. */
export class Garage {
  readonly panel: GaragePanel;
  readonly scene = new THREE.Scene();
  private readonly room: Room;
  private readonly key = new THREE.DirectionalLight(0xfff4e6, 1.5);
  private readonly fields = new Map<string, Promise<{ field: AirField; smoke: Smoke }>>();
  private readonly cityShadow = new THREE.Matrix4();
  private smoke: Smoke | null = null;
  private model: CarModelHandle | null = null;
  private carId: AirCar = 'wedge';
  private look: Look = 'studio';
  private wind = 160;
  private readonly now: Eye = { ...ANGLES.front };
  private readonly goal: Eye = { ...ANGLES.front };
  private light = 1;
  private smokeOn = 0;
  private skinOn = 0;
  private steer = 0.2;
  private spin = 0;
  private time = 0;
  private idle = 0;
  private open = false;
  private readonly touches = new Map<number, { x: number; y: number }>();

  constructor(
    renderer: THREE.WebGLRenderer,
    private readonly canvas: HTMLCanvasElement,
    private readonly shadows: SunShadows,
    callbacks: Pick<PanelCallbacks, 'onCar' | 'onDrive' | 'onLeave'>,
  ) {
    this.room = new Room(renderer);
    this.key.position.copy(SUN_DIR);
    this.scene.add(this.room.group, this.key);
    this.scene.environment = this.room.environment;
    this.panel = new GaragePanel({
      ...callbacks,
      onLook: (l) => this.setLook(l),
      onAngle: (a) => this.setAngle(a),
      onWind: (kmh) => (this.wind = kmh),
    });
    canvas.addEventListener('pointerdown', this.down);
    canvas.addEventListener('pointermove', this.move);
    for (const type of ['pointerup', 'pointercancel'] as const) canvas.addEventListener(type, this.up);
    canvas.addEventListener('wheel', this.wheel, { passive: false });
  }

  enter(id: string, model: CarModelHandle): void {
    this.open = true;
    // The city's baked shadows would fall in here too: look them up far outside the map instead
    this.cityShadow.copy(sunUniforms.uCityShadowMat.value);
    sunUniforms.uCityShadowMat.value.set(0, 0, 0, -1, 0, 0, 0, -1, 0, 0, 0, 0, 0, 0, 0, 1);
    this.setCar(id, model);
    this.setLook('studio');
    this.setAngle('front');
    Object.assign(this.now, this.goal);
    this.now.dist += 1.2;
    this.light = 1;
    this.panel.show();
  }

  leave(camera: THREE.PerspectiveCamera): void {
    this.open = false;
    this.touches.clear();
    sunUniforms.uCityShadowMat.value.copy(this.cityShadow);
    this.model?.setPressure(null, 0);
    this.smokeOn = this.skinOn = 0;
    camera.clearViewOffset();
    this.panel.hide();
  }

  setCar(id: string, model: CarModelHandle): void {
    this.model?.setPressure(null, 0);
    this.model = model;
    this.carId = id as AirCar;
    this.scene.add(model.group);
    this.panel.setCar(id);
    if (this.smoke) this.scene.remove(this.smoke.mesh);
    this.smoke = null;
    this.smokeOn = this.skinOn = 0;
    if (this.look !== 'studio') void this.loadField();
  }

  private setLook(look: Look): void {
    this.look = look;
    this.panel.setLook(look);
    if (look !== 'studio') void this.loadField();
  }

  private setAngle(angle: Angle): void {
    const to = ANGLES[angle];
    // The short way round
    const turn = Math.PI * 2;
    this.now.yaw = to.yaw + ((((this.now.yaw - to.yaw + Math.PI) % turn) + turn) % turn) - Math.PI;
    Object.assign(this.goal, to);
    this.idle = -14;
    this.panel.setAngle(angle);
  }

  private async loadField(): Promise<void> {
    const id = this.carId;
    let load = this.fields.get(id);
    if (!load) {
      load = loadAir(id).then((field) => ({ field, smoke: new Smoke(field) }));
      this.fields.set(id, load);
    }
    try {
      const { field, smoke } = await load;
      if (id !== this.carId || this.smoke === smoke) return;
      this.smoke = smoke;
      this.scene.add(smoke.mesh);
      this.model?.setPressure(field.texture, 0);
    } catch {
      this.fields.delete(id); // so that choosing it again tries again
      if (id === this.carId) this.panel.setProblem('The airflow did not load. Check your connection, then choose it again.');
    }
  }

  private readonly down = (e: PointerEvent) => {
    if (!this.open) return;
    this.canvas.setPointerCapture(e.pointerId);
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };
  private readonly up = (e: PointerEvent) => this.touches.delete(e.pointerId);
  private readonly move = (e: PointerEvent) => {
    const at = this.touches.get(e.pointerId);
    if (!at || !this.open) return;
    const others = [...this.touches].filter(([id]) => id !== e.pointerId).map(([, p]) => p);
    if (others.length) {
      const before = Math.hypot(at.x - others[0].x, at.y - others[0].y);
      const after = Math.hypot(e.clientX - others[0].x, e.clientY - others[0].y);
      this.zoom(before / Math.max(1, after));
    } else {
      this.goal.yaw -= (e.clientX - at.x) * 0.0062;
      this.goal.pitch = Math.max(0.02, Math.min(1.35, this.goal.pitch + (e.clientY - at.y) * 0.005));
      this.panel.setAngle(null);
    }
    at.x = e.clientX;
    at.y = e.clientY;
    this.idle = -8;
  };
  private readonly wheel = (e: WheelEvent) => {
    if (!this.open) return;
    e.preventDefault();
    this.zoom(Math.exp(Math.max(-60, Math.min(60, e.deltaY)) * 0.002));
  };
  private zoom(by: number): void {
    this.goal.dist = Math.max(3.4, Math.min(8, this.goal.dist * by));
    this.idle = -8;
  }

  /** Moves everything on by one frame and points the camera. The caller draws it. */
  update(dt: number, state: CarState, camera: THREE.PerspectiveCamera, still: boolean): void {
    if (!this.model) return;
    const blowing = this.look !== 'studio';
    this.time += dt;
    this.idle += dt;
    this.light = ease(this.light, this.look === 'smoke' ? 0.16 : this.look === 'pressure' ? 0.5 : 1, 3.2, dt);
    this.smokeOn = ease(this.smokeOn, this.look === 'smoke' && this.smoke ? 1 : 0, 3.5, dt);
    this.skinOn = ease(this.skinOn, this.look === 'pressure' && this.smoke ? 1 : 0, 6, dt);
    this.steer = ease(this.steer, blowing ? 0 : 0.2, 4, dt);
    const speed = blowing && !still ? this.wind / 3.6 : 0;
    this.spin += speed * dt;
    this.room.update(this.light, speed, dt);
    this.scene.environmentIntensity = 0.42 + 0.78 * this.light;
    this.key.intensity = 0.35 + 1.4 * this.light;
    this.model.setSkin(this.skinOn);
    if (this.smoke) {
      const u = this.smoke.mesh.material.uniforms;
      // Real speed would only be a blur: a sixth of it, but still in proportion
      u.uTime.value = still ? 0 : (u.uTime.value as number) + (this.wind / 3.6 / 6) * dt;
      u.uOn.value = this.smokeOn;
      this.smoke.mesh.visible = this.smokeOn > 0.01;
    }
    this.model.update(
      {
        ...state,
        x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, heave: 0, speedAbs: 0, braking: false, reversing: false,
        steerAngle: this.steer,
        wheelSpin: [0.34, 0.34, 0.355, 0.355].map((r) => this.spin / r),
        wheelLift: [0, 0, 0, 0],
      },
      dt,
    );

    // Left alone, the view drifts slowly round the car
    if (this.idle > 0 && !still && this.look === 'studio') {
      this.goal.yaw += 0.09 * Math.min(1, this.idle / 2) * dt;
      if (this.idle > 1) this.panel.setAngle(null);
    }
    const rate = still ? 60 : 6;
    this.now.yaw = ease(this.now.yaw, this.goal.yaw, rate, dt);
    this.now.pitch = ease(this.now.pitch, this.goal.pitch, rate, dt);
    this.now.dist = ease(this.now.dist, this.goal.dist, still ? 60 : 3.5, dt);
    const portrait = camera.aspect < 0.9;
    const dist = Math.min(this.now.dist * (portrait ? 1.42 : 1), 11);
    const flat = Math.cos(this.now.pitch) * dist;
    const [x, z] = [Math.sin(this.now.yaw) * flat, Math.cos(this.now.yaw) * flat];
    // Never through a wall
    const fit = Math.min(1, 6.7 / Math.max(0.01, Math.abs(x)));
    camera.position.set(x * fit, Math.min(4.6, 0.55 + Math.sin(this.now.pitch) * dist), z * fit);
    camera.fov = portrait ? 60 : 38;
    camera.lookAt(0, 0.56, 0);
    // Words sit on the left of a wide screen and at the foot of an upright one, so the car moves the other way
    const { innerWidth: w, innerHeight: h } = window;
    camera.setViewOffset(w, h, portrait ? 0 : -w * (h < 500 ? 0.13 : 0.09), portrait ? h * (blowing ? 0.11 : 0.06) : 0, w, h);
    camera.updateMatrixWorld();
    this.shadows.updateNear(this.scene, 0, 0, 0, camera);
  }

  dispose(): void {
    for (const load of this.fields.values()) {
      void load.then(({ field, smoke }) => {
        field.texture.dispose();
        smoke.dispose();
      }, () => {});
    }
    this.room.dispose();
    this.panel.element.remove();
  }
}
