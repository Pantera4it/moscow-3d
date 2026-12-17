import { Cartesian3, type Viewer } from 'cesium';
import {
  clamp,
  ecefToGeodetic,
  enuBasis,
  enuVectorToEcef,
  headingPitchToEnu,
  normalizeVec3,
  type EnuBasis,
  type EnuVector,
  type Vec3,
} from '../three/GeoMath';
import { isEditableTarget } from '../utils/dom';

export interface FreeFlyState {
  active: boolean;
  locked: boolean;
  headingDeg: number;
  pitchDeg: number;
}

export interface FreeFlyOptions {
  getSpeed: () => number;
  onSpeedRequest: (speed: number) => void;
  onStateChange?: (state: FreeFlyState) => void;
}

const MOVE_CODES = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight',
]);

const LOOK_SENSITIVITY = 0.0023;
const MIN_ALTITUDE = -150;
const MAX_ALTITUDE = 60000;

/**
 * Режим свободного полёта (ПК: клавиатура + мышь).
 *
 *  - WASD / стрелки — движение вперёд-назад и в стороны;
 *  - Q / E — вниз / вверх по мировой вертикали;
 *  - Shift — ускорение ×4, Ctrl — точное перемещение ×0.2;
 *  - мышь — обзор (клик по карте захватывает курсор, Esc отпускает; без захвата — обзор перетаскиванием);
 *  - [ и ] — шаг скорости; скорость меняется только клавишами/слайдером, но никогда колесом мыши;
 *  - колесо мыши в этом режиме не обрабатывается (Cesium-управление отключено).
 *
 * Ввод изолирован: при входе в режим Cesium ScreenSpaceCameraController.enableInputs = false,
 * при выходе — восстанавливается. Режимы камеры не конфликтуют.
 */
export class FreeFlyController {
  active = false;
  locked = false;

  private heading = 0;
  private pitch = 0;
  private readonly keys = new Set<string>();
  private dragging = false;
  private lastClientX = 0;
  private lastClientY = 0;
  private rafId = 0;
  private lastTime = 0;
  private disposed = false;

  private readonly tmpBasis: EnuBasis | null = null;

  constructor(
    private readonly viewer: Viewer,
    private readonly container: HTMLElement,
    private readonly options: FreeFlyOptions,
  ) {}

  enter(): void {
    if (this.active || this.disposed) return;
    const cam = this.viewer.camera;
    cam.cancelFlight();
    this.active = true;
    this.heading = cam.heading;
    this.pitch = cam.pitch;
    this.keys.clear();
    this.viewer.scene.screenSpaceCameraController.enableInputs = false;

    window.addEventListener('keydown', this.onKeyDown, true);
    window.addEventListener('keyup', this.onKeyUp, true);
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('blur', this.onWindowBlur);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    this.container.addEventListener('pointerdown', this.onPointerDown);
    this.container.addEventListener('contextmenu', this.onContextMenu);

    this.lastTime = performance.now();
    this.rafId = requestAnimationFrame(this.tick);
    this.emitState();
  }

  exit(): void {
    if (!this.active) return;
    this.active = false;
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.unbind();
    this.keys.clear();
    this.dragging = false;
    if (this.locked) {
      this.locked = false;
      try {
        document.exitPointerLock();
      } catch {
        // ignore
      }
    }
    this.viewer.scene.screenSpaceCameraController.enableInputs = true;
    this.emitState();
  }

  toggle(): void {
    if (this.active) this.exit();
    else this.enter();
  }

  requestPointerLock(): void {
    if (!this.active) return;
    if (this.locked) return;
    try {
      const result = this.container.requestPointerLock() as unknown as Promise<void> | undefined;
      if (result && typeof result.catch === 'function') result.catch(() => undefined);
    } catch {
      // Захват курсора недоступен — остаётся обзор перетаскиванием
    }
  }

  private unbind(): void {
    window.removeEventListener('keydown', this.onKeyDown, true);
    window.removeEventListener('keyup', this.onKeyUp, true);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('blur', this.onWindowBlur);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    this.container.removeEventListener('pointerdown', this.onPointerDown);
    this.container.removeEventListener('contextmenu', this.onContextMenu);
  }

  private emitState(): void {
    this.options.onStateChange?.({
      active: this.active,
      locked: this.locked,
      headingDeg: (this.heading * 180) / Math.PI,
      pitchDeg: (this.pitch * 180) / Math.PI,
    });
  }

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    if (!this.active) return;
    if (isEditableTarget(e.target)) return;
    if (MOVE_CODES.has(e.code)) {
      this.keys.add(e.code);
      if (e.code.startsWith('Arrow')) e.preventDefault();
      return;
    }
    if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
      e.preventDefault();
      const factor = e.code === 'BracketRight' ? 1.25 : 0.8;
      this.options.onSpeedRequest(this.options.getSpeed() * factor);
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    if (!this.active) return;
    this.keys.delete(e.code);
  };

  private readonly onWindowBlur = (): void => {
    this.keys.clear();
    this.dragging = false;
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (!this.active) return;
    if (e.button !== 0) return;
    // Взаимодействие с картой: захватываем курсор для обзора мышью
    this.dragging = true;
    this.lastClientX = e.clientX;
    this.lastClientY = e.clientY;
    if (!this.locked) this.requestPointerLock();
  };

  private readonly onPointerUp = (): void => {
    this.dragging = false;
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (!this.active) return;
    let dx = 0;
    let dy = 0;
    if (this.locked) {
      dx = e.movementX || 0;
      dy = e.movementY || 0;
    } else if (this.dragging) {
      dx = e.clientX - this.lastClientX;
      dy = e.clientY - this.lastClientY;
      this.lastClientX = e.clientX;
      this.lastClientY = e.clientY;
    } else {
      return;
    }
    if (dx === 0 && dy === 0) return;
    this.heading += dx * LOOK_SENSITIVITY;
    this.pitch = clamp(this.pitch - dy * LOOK_SENSITIVITY, -1.45, 1.45);
  };

  private readonly onContextMenu = (e: MouseEvent): void => {
    if (this.active) e.preventDefault();
  };

  private readonly onPointerLockChange = (): void => {
    const locked = document.pointerLockElement === this.container;
    if (locked === this.locked) return;
    this.locked = locked;
    if (!locked) this.dragging = false;
    this.emitState();
  };

  private readonly tick = (): void => {
    if (!this.active) return;
    const now = performance.now();
    const dt = clamp((now - this.lastTime) / 1000, 0, 0.1);
    this.lastTime = now;
    this.applyMovement(dt);
    this.rafId = requestAnimationFrame(this.tick);
  };

  private applyMovement(dt: number): void {
    const cam = this.viewer.camera;
    const posWC = cam.positionWC;
    const position: Vec3 = { x: posWC.x, y: posWC.y, z: posWC.z };
    const geod = ecefToGeodetic(position);
    const basis = enuBasis(geod.lat, geod.lon);
    const dirs = headingPitchToEnu(this.heading, this.pitch);

    const k = this.keys;
    const forwardInput = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const strafeInput = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    const verticalInput = (k.has('KeyE') ? 1 : 0) - (k.has('KeyQ') ? 1 : 0);

    let newPositionEcef = position;
    if (forwardInput !== 0 || strafeInput !== 0 || verticalInput !== 0) {
      const move: EnuVector = {
        e: dirs.forward.e * forwardInput + dirs.right.e * strafeInput,
        n: dirs.forward.n * forwardInput + dirs.right.n * strafeInput,
        u: dirs.forward.u * forwardInput + dirs.right.u * strafeInput + verticalInput,
      };
      const moveVec = { x: move.e, y: move.n, z: move.u };
      const len = Math.hypot(moveVec.x, moveVec.y, moveVec.z);
      const norm = len > 1 ? normalizeVec3(moveVec) : moveVec;

      const boost = k.has('ShiftLeft') || k.has('ShiftRight') ? 4 : 1;
      const precision = k.has('ControlLeft') || k.has('ControlRight') ? 0.2 : 1;
      const speed = this.options.getSpeed() * boost * precision;
      const step = speed * dt;
      const deltaEnu: EnuVector = { e: norm.x * step, n: norm.y * step, u: norm.z * step };
      const offset = enuVectorToEcef(deltaEnu, basis);
      newPositionEcef = { x: position.x + offset.x, y: position.y + offset.y, z: position.z + offset.z };

      // Ограничение по высоте: не проваливаемся сквозь эллипсоид глубже -150 м и не улетаем в космос
      const nextGeod = ecefToGeodetic(newPositionEcef);
      let clampDelta = 0;
      if (nextGeod.h < MIN_ALTITUDE) clampDelta = MIN_ALTITUDE - nextGeod.h;
      else if (nextGeod.h > MAX_ALTITUDE) clampDelta = MAX_ALTITUDE - nextGeod.h;
      if (clampDelta !== 0) {
        const fix = enuVectorToEcef({ e: 0, n: 0, u: clampDelta }, basis);
        newPositionEcef = { x: newPositionEcef.x + fix.x, y: newPositionEcef.y + fix.y, z: newPositionEcef.z + fix.z };
      }
    }

    const directionEcef = enuVectorToEcef(dirs.forward, basis);
    const upEcef = enuVectorToEcef(dirs.up, basis);
    cam.setView({
      destination: new Cartesian3(newPositionEcef.x, newPositionEcef.y, newPositionEcef.z),
      orientation: {
        direction: new Cartesian3(directionEcef.x, directionEcef.y, directionEcef.z),
        up: new Cartesian3(upEcef.x, upEcef.y, upEcef.z),
      },
    });
  }

  dispose(): void {
    this.exit();
    this.disposed = true;
  }
}
