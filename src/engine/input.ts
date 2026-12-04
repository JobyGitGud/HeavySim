import { TF2 } from '../constants/tf2';

export interface InputState {
  forward: number;
  right: number;
  jumpHeld: boolean;
  jumpPressed: boolean;
  crouch: boolean;
  walk: boolean;
  fire: boolean;
  altFire: boolean;
}

interface PointerLockOptions {
  unadjustedMovement?: boolean;
}

const DEG_TO_RAD = Math.PI / 180;
const MAX_PITCH_RAD = TF2.MAX_PITCH_DEG * DEG_TO_RAD;
const JUMP_BUFFER_MS = 120;
const LOCK_SPIKE_WINDOW_MS = 120;
const LOCK_SPIKE_THRESHOLD = 450;

const PREVENT_DEFAULT_CODES = new Set<string>([
  'Space',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'ControlLeft',
  'ControlRight',
  'ShiftLeft',
  'ShiftRight',
]);

/**
 * Exact TF2 / Source Engine raw-input mouse & keyboard controller.
 * Zero smoothing, zero acceleration, zero interpolation.
 */
export class PlayerInput {
  private readonly canvas: HTMLCanvasElement;
  private sensitivity: number;
  private mYaw: number = TF2.M_YAW;
  private onLockChange: ((locked: boolean) => void) | null;

  private yaw = 0;
  private pitch = 0;

  private pointerLocked = false;
  private rawInputActive = false;
  private lockAcquiredAtMs = 0;

  private readonly keysDown = new Set<string>();
  private jumpBufferedUntilMs = 0;
  private fireHeld = false;
  private altFireHeld = false;
  private disposed = false;

  constructor(
    canvas: HTMLCanvasElement,
    sensitivity: number = TF2.DEFAULT_SENSITIVITY,
    onLockChange?: (locked: boolean) => void
  ) {
    this.canvas = canvas;
    this.sensitivity = sensitivity;
    this.onLockChange = onLockChange ?? null;

    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
    document.addEventListener('pointerlockerror', this.handlePointerLockError);
    document.addEventListener('mousemove', this.handleMouseMove);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('mousedown', this.handleMouseDown);
    window.addEventListener('mouseup', this.handleMouseUp);
    window.addEventListener('blur', this.handleWindowBlur);
    this.canvas.addEventListener('contextmenu', this.handleContextMenu);
  }

  public setSensitivity(sensitivity: number): void {
    if (Number.isFinite(sensitivity) && sensitivity > 0) {
      this.sensitivity = sensitivity;
    }
  }

  public setMYaw(mYaw: number): void {
    if (Number.isFinite(mYaw) && mYaw > 0) {
      this.mYaw = mYaw;
    }
  }

  public setOnLockChange(callback: ((locked: boolean) => void) | null): void {
    this.onLockChange = callback;
  }

  public requestLock(): void {
    if (this.disposed || this.pointerLocked) return;

    const req = this.canvas.requestPointerLock as unknown as (
      options?: PointerLockOptions
    ) => Promise<void> | void;

    if (typeof req !== 'function') return;

    try {
      const maybePromise = req.call(this.canvas, { unadjustedMovement: true });
      if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
        (maybePromise as Promise<void>)
          .then(() => {
            if (!this.disposed && document.pointerLockElement === this.canvas) {
              this.rawInputActive = true;
            }
          })
          .catch(() => {
            if (this.disposed) return;
            this.rawInputActive = false;
            this.requestLockFallback();
          });
      } else {
        // Older synchronous return without throwing — assume options accepted if lock succeeds
        this.rawInputActive = true;
      }
    } catch {
      this.rawInputActive = false;
      this.requestLockFallback();
    }
  }

  private requestLockFallback(): void {
    try {
      const maybePromise = this.canvas.requestPointerLock() as unknown as Promise<void> | void;
      if (maybePromise && typeof (maybePromise as Promise<void>).catch === 'function') {
        (maybePromise as Promise<void>).catch(() => {
          // User canceled or browser blocked pointer lock
        });
      }
    } catch {
      // Ignore fallback errors
    }
  }

  public exitLock(): void {
    if (document.pointerLockElement === this.canvas && typeof document.exitPointerLock === 'function') {
      try {
        document.exitPointerLock();
      } catch {
        // Ignore exit errors
      }
    }
  }

  public isLocked(): boolean {
    return this.pointerLocked;
  }

  public isRawInput(): boolean {
    return this.pointerLocked && this.rawInputActive;
  }

  public getYaw(): number {
    return this.yaw;
  }

  public getPitch(): number {
    return this.pitch;
  }

  public setAngles(yaw: number, pitch: number): void {
    this.yaw = PlayerInput.wrapYaw(yaw);
    this.pitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, pitch));
  }

  public getState(): InputState {
    const forwardPos = this.keysDown.has('KeyW') || this.keysDown.has('ArrowUp') ? 1 : 0;
    const forwardNeg = this.keysDown.has('KeyS') || this.keysDown.has('ArrowDown') ? 1 : 0;
    const rightPos = this.keysDown.has('KeyD') || this.keysDown.has('ArrowRight') ? 1 : 0;
    const rightNeg = this.keysDown.has('KeyA') || this.keysDown.has('ArrowLeft') ? 1 : 0;

    const jumpHeld = this.keysDown.has('Space');
    const jumpPressed = performance.now() <= this.jumpBufferedUntilMs;
    const crouch =
      this.keysDown.has('ControlLeft') ||
      this.keysDown.has('ControlRight');
    const walk =
      this.keysDown.has('ShiftLeft') ||
      this.keysDown.has('ShiftRight');

    return {
      forward: forwardPos - forwardNeg,
      right: rightPos - rightNeg,
      jumpHeld,
      jumpPressed,
      crouch,
      walk,
      fire: this.fireHeld,
      altFire: this.altFireHeld,
    };
  }

  public consumeJumpPressed(): void {
    this.jumpBufferedUntilMs = 0;
  }

  public clearKeys(): void {
    this.keysDown.clear();
    this.jumpBufferedUntilMs = 0;
    this.fireHeld = false;
    this.altFireHeld = false;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearKeys();
    this.exitLock();

    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    document.removeEventListener('pointerlockerror', this.handlePointerLockError);
    document.removeEventListener('mousemove', this.handleMouseMove);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('mousedown', this.handleMouseDown);
    window.removeEventListener('mouseup', this.handleMouseUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    this.canvas.removeEventListener('contextmenu', this.handleContextMenu);
  }

  private static wrapYaw(yaw: number): number {
    let y = yaw;
    while (y > Math.PI) y -= Math.PI * 2;
    while (y < -Math.PI) y += Math.PI * 2;
    return y;
  }

  private readonly handlePointerLockChange = (): void => {
    const nowLocked = document.pointerLockElement === this.canvas;
    const changed = nowLocked !== this.pointerLocked;
    this.pointerLocked = nowLocked;

    if (nowLocked) {
      this.lockAcquiredAtMs = performance.now();
    } else {
      this.rawInputActive = false;
      this.clearKeys();
    }

    if (changed && this.onLockChange) {
      this.onLockChange(nowLocked);
    }
  };

  private readonly handlePointerLockError = (): void => {
    this.rawInputActive = false;
  };

  private readonly handleMouseMove = (e: MouseEvent): void => {
    if (!this.pointerLocked) return;

    const dx = e.movementX;
    const dy = e.movementY;

    // Guard against Chromium's single-frame pointer-lock acquisition spike
    if (
      performance.now() - this.lockAcquiredAtMs <= LOCK_SPIKE_WINDOW_MS &&
      (Math.abs(dx) > LOCK_SPIKE_THRESHOLD || Math.abs(dy) > LOCK_SPIKE_THRESHOLD)
    ) {
      return;
    }

    this.yaw = PlayerInput.wrapYaw(this.yaw - dx * this.sensitivity * this.mYaw * DEG_TO_RAD);
    const nextPitch = this.pitch - dy * this.sensitivity * TF2.M_PITCH * DEG_TO_RAD;
    this.pitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, nextPitch));
  };

  private readonly handleKeyDown = (e: KeyboardEvent): void => {
    if (!this.pointerLocked) return;

    if (PREVENT_DEFAULT_CODES.has(e.code)) {
      e.preventDefault();
    }

    if (e.code === 'Space' && !e.repeat) {
      this.jumpBufferedUntilMs = performance.now() + JUMP_BUFFER_MS;
    }

    this.keysDown.add(e.code);
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    this.keysDown.delete(e.code);
  };

  private readonly handleMouseDown = (e: MouseEvent): void => {
    if (!this.pointerLocked) return;

    if (e.button === 0) {
      this.fireHeld = true;
    } else if (e.button === 2) {
      this.altFireHeld = true;
    }
  };

  private readonly handleMouseUp = (e: MouseEvent): void => {
    if (e.button === 0) {
      this.fireHeld = false;
    } else if (e.button === 2) {
      this.altFireHeld = false;
    }
  };

  private readonly handleWindowBlur = (): void => {
    this.clearKeys();
  };

  private readonly handleContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };
}
