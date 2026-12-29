import type { CarInput } from '../types';

type ControlAction = 'left' | 'right' | 'gas' | 'brake' | 'drift';

export interface TouchCallbacks {
  onShiftUp?: () => void;
  onShiftDown?: () => void;
}

function detectTouchCapable(): boolean {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('touch') === '1') return true;
    if (window.matchMedia('(pointer: coarse)').matches) return true;
    if ('ontouchstart' in window) return true;
    if (navigator.maxTouchPoints > 0) return true;
  } catch {
    // Default false when environment probes unavailable.
  }
  return false;
}

export class TouchControls {
  readonly element: HTMLDivElement;
  private readonly pads: Map<ControlAction, HTMLButtonElement> = new Map();
  private readonly steerCluster: HTMLDivElement;
  private readonly shiftPads: HTMLButtonElement[] = [];
  private readonly activePointers: Map<number, ControlAction> = new Map();
  private visible = false;
  private manual = false;
  private touchDetected = false;
  private readonly onFirstTouch = (): void => {
    this.touchDetected = true;
    this.syncVisibility();
  };
  private readonly boundHandlers: Array<() => void> = [];

  constructor(private readonly callbacks: TouchCallbacks = {}) {
    this.touchDetected = detectTouchCapable();

    this.element = document.createElement('div');
    this.element.className = 'hud-touch';
    this.element.setAttribute('aria-label', 'Touch driving controls');
    this.element.hidden = true;

    // Left cluster: Steering arrows (supports sliding thumb across left/right)
    this.steerCluster = document.createElement('div');
    this.steerCluster.className = 'touch-cluster touch-left';

    const leftPad = this.createPad(
      'left',
      'Steer left',
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 5.5 8.5 12l7 6.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square" stroke-linejoin="miter"/></svg>',
      'touch-pad touch-steer',
    );
    const rightPad = this.createPad(
      'right',
      'Steer right',
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 5.5 15.5 12l-7 6.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="square" stroke-linejoin="miter"/></svg>',
      'touch-pad touch-steer',
    );
    this.steerCluster.append(leftPad, rightPad);

    // Right cluster: Drift (upper row), Brake + Gas (primary thumb row)
    const actionCluster = document.createElement('div');
    actionCluster.className = 'touch-cluster touch-right';

    const auxRow = document.createElement('div');
    auxRow.className = 'touch-row';
    const shiftDownPad = this.createTapPad('Shift down', '<span>−</span>', 'touch-pad touch-aux', () => this.callbacks.onShiftDown?.());
    const shiftUpPad = this.createTapPad('Shift up', '<span>+</span>', 'touch-pad touch-aux', () => this.callbacks.onShiftUp?.());
    shiftDownPad.hidden = true;
    shiftUpPad.hidden = true;
    this.shiftPads.push(shiftDownPad, shiftUpPad);
    const driftPad = this.createPad('drift', 'Drift', '<span>DRIFT</span>', 'touch-pad touch-aux touch-drift');
    auxRow.append(shiftDownPad, shiftUpPad, driftPad);

    const driveRow = document.createElement('div');
    driveRow.className = 'touch-row';
    const brakePad = this.createPad('brake', 'Brake', '<span>BRK</span>', 'touch-pad touch-pedal touch-brake');
    const gasPad = this.createPad('gas', 'Accelerate', '<span>GAS</span>', 'touch-pad touch-pedal touch-gas');
    driveRow.append(brakePad, gasPad);

    actionCluster.append(auxRow, driveRow);
    this.element.append(this.steerCluster, actionCluster);

    // Allow smooth sliding between left and right steering pads on one finger
    this.bindPointerSteerCluster();

    // Detect touch interaction later on hybrid laptops
    window.addEventListener('touchstart', this.onFirstTouch, { once: true, passive: true });
  }

  private createPad(action: ControlAction, label: string, innerHtml: string, className: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.dataset.action = action;
    btn.setAttribute('aria-label', label);
    btn.innerHTML = innerHtml;
    this.pads.set(action, btn);

    if (action !== 'left' && action !== 'right') {
      const onDown = (e: PointerEvent) => {
        e.preventDefault();
        try {
          btn.setPointerCapture(e.pointerId);
        } catch {
          // Safe fallback if browser declines capture.
        }
        this.activePointers.set(e.pointerId, action);
        this.syncPressedClasses();
      };
      const onEnd = (e: PointerEvent) => {
        if (this.activePointers.delete(e.pointerId)) {
          this.syncPressedClasses();
        }
      };
      btn.addEventListener('pointerdown', onDown);
      btn.addEventListener('pointerup', onEnd);
      btn.addEventListener('pointercancel', onEnd);
      btn.addEventListener('lostpointercapture', onEnd);
      btn.addEventListener('contextmenu', (e) => e.preventDefault());
      this.boundHandlers.push(() => {
        btn.removeEventListener('pointerdown', onDown);
        btn.removeEventListener('pointerup', onEnd);
        btn.removeEventListener('pointercancel', onEnd);
        btn.removeEventListener('lostpointercapture', onEnd);
      });
    }

    return btn;
  }

  private createTapPad(label: string, innerHtml: string, className: string, onTap: () => void): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.setAttribute('aria-label', label);
    btn.innerHTML = innerHtml;
    const onDown = (e: PointerEvent) => {
      e.preventDefault();
      btn.classList.add('is-active');
      onTap();
    };
    const onEnd = () => btn.classList.remove('is-active');
    btn.addEventListener('pointerdown', onDown);
    btn.addEventListener('pointerup', onEnd);
    btn.addEventListener('pointercancel', onEnd);
    btn.addEventListener('pointerleave', onEnd);
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
    this.boundHandlers.push(() => {
      btn.removeEventListener('pointerdown', onDown);
      btn.removeEventListener('pointerup', onEnd);
      btn.removeEventListener('pointercancel', onEnd);
      btn.removeEventListener('pointerleave', onEnd);
    });
    return btn;
  }

  private bindPointerSteerCluster(): void {
    const resolveSteerAction = (clientX: number): ControlAction => {
      const rect = this.steerCluster.getBoundingClientRect();
      return clientX < rect.left + rect.width * 0.5 ? 'left' : 'right';
    };

    const onDown = (e: PointerEvent) => {
      e.preventDefault();
      try {
        this.steerCluster.setPointerCapture(e.pointerId);
      } catch {
        // Ignore if capture unavailable.
      }
      this.activePointers.set(e.pointerId, resolveSteerAction(e.clientX));
      this.syncPressedClasses();
    };

    const onMove = (e: PointerEvent) => {
      if (!this.activePointers.has(e.pointerId)) return;
      const cur = this.activePointers.get(e.pointerId);
      if (cur !== 'left' && cur !== 'right') return;
      const next = resolveSteerAction(e.clientX);
      if (next !== cur) {
        this.activePointers.set(e.pointerId, next);
        this.syncPressedClasses();
      }
    };

    const onEnd = (e: PointerEvent) => {
      if (this.activePointers.delete(e.pointerId)) {
        this.syncPressedClasses();
      }
    };

    this.steerCluster.addEventListener('pointerdown', onDown);
    this.steerCluster.addEventListener('pointermove', onMove);
    this.steerCluster.addEventListener('pointerup', onEnd);
    this.steerCluster.addEventListener('pointercancel', onEnd);
    this.steerCluster.addEventListener('lostpointercapture', onEnd);
    this.steerCluster.addEventListener('contextmenu', (e) => e.preventDefault());

    this.boundHandlers.push(() => {
      this.steerCluster.removeEventListener('pointerdown', onDown);
      this.steerCluster.removeEventListener('pointermove', onMove);
      this.steerCluster.removeEventListener('pointerup', onEnd);
      this.steerCluster.removeEventListener('pointercancel', onEnd);
      this.steerCluster.removeEventListener('lostpointercapture', onEnd);
    });
  }

  private syncPressedClasses(): void {
    const held = new Set<ControlAction>(this.activePointers.values());
    for (const [action, btn] of this.pads) {
      btn.classList.toggle('is-active', held.has(action));
    }
  }

  private syncVisibility(): void {
    const shouldShow = this.visible && this.touchDetected;
    this.element.hidden = !shouldShow;
    if (!shouldShow && this.activePointers.size > 0) {
      this.activePointers.clear();
      this.syncPressedClasses();
    }
  }

  show(): void {
    this.visible = true;
    this.syncVisibility();
  }

  hide(): void {
    this.visible = false;
    this.syncVisibility();
  }

  setManual(manual: boolean): void {
    this.manual = manual;
    for (const pad of this.shiftPads) pad.hidden = !this.manual;
  }

  isTouchCapable(): boolean {
    return this.touchDetected;
  }

  isActive(): boolean {
    return this.activePointers.size > 0;
  }

  getInput(): CarInput {
    let left = false;
    let right = false;
    let gas = false;
    let brake = false;
    let drift = false;

    for (const action of this.activePointers.values()) {
      switch (action) {
        case 'left': left = true; break;
        case 'right': right = true; break;
        case 'gas': gas = true; break;
        case 'brake': brake = true; break;
        case 'drift': drift = true; break;
      }
    }

    // Match types.ts: +1 left (+yaw CCW), -1 right
    const steer = (left ? 1 : 0) - (right ? 1 : 0);

    return {
      throttle: gas ? 1 : 0,
      brake: brake ? 1 : 0,
      steer,
      handbrake: drift,
    };
  }

  dispose(): void {
    window.removeEventListener('touchstart', this.onFirstTouch);
    for (const unbind of this.boundHandlers) unbind();
    this.boundHandlers.length = 0;
    this.activePointers.clear();
    this.element.remove();
  }
}
