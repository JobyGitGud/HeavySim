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

interface NavigatorKeyboard {
  lock?: (keyCodes?: string[]) => Promise<void>;
  unlock?: () => void;
}

const DEG_TO_RAD = Math.PI / 180;
const MAX_PITCH_RAD = TF2.MAX_PITCH_DEG * DEG_TO_RAD;
const JUMP_BUFFER_MS = 120;
const LOCK_SPIKE_WINDOW_MS = 120;
const LOCK_SPIKE_THRESHOLD = 450;

const KEYBOARD_LOCK_CODES: string[] = [
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
  'KeyR',
  'KeyT',
  'KeyN',
  'KeyQ',
  'KeyF',
  'KeyP',
  'KeyH',
  'KeyJ',
  'KeyK',
  'KeyL',
  'KeyU',
  'KeyO',
  'KeyG',
  'KeyB',
  'KeyE',
  'KeyI',
  'KeyC',
  'Tab',
  'Space',
  'Backspace',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'ControlLeft',
  'ControlRight',
  'ShiftLeft',
  'ShiftRight',
  'AltLeft',
  'AltRight',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F12',
];

const KEYUP_SUPPRESS_CODES = new Set<string>([
  'AltLeft',
  'AltRight',
  'F10',
  'ContextMenu',
  'Tab',
]);

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function hasOpenModal(): boolean {
  const modalRoot = document.getElementById('hs-modal-root');
  return Boolean(modalRoot && modalRoot.childElementCount > 0);
}

export function toggleDocumentFullscreen(): void {
  try {
    if (document.fullscreenElement) {
      const exitPromise = document.exitFullscreen?.();
      if (exitPromise && typeof exitPromise.catch === 'function') {
        exitPromise.catch(() => {
          void 0;
        });
      }
      return;
    }
    const reqPromise = document.documentElement.requestFullscreen?.();
    if (reqPromise && typeof reqPromise.catch === 'function') {
      reqPromise.catch(() => {
        void 0;
      });
    }
  } catch {
    void 0;
  }
}

export class PlayerInput {
  private readonly canvas: HTMLCanvasElement;
  private sensitivity: number;
  private mYaw: number = TF2.M_YAW;
  private onLockChange: ((locked: boolean) => void) | null;

  private yaw = 0;
  private pitch = 0;

  private pointerLocked = false;
  private gameplayActive = false;
  private keyboardLocked = false;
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
    document.addEventListener('fullscreenchange', this.handleFullscreenChange);
    document.addEventListener('mousemove', this.handleMouseMove);
    window.addEventListener('keydown', this.handleKeyDown, true);
    window.addEventListener('keyup', this.handleKeyUp, true);
    window.addEventListener('mousedown', this.handleMouseDown, true);
    window.addEventListener('mouseup', this.handleMouseUp);
    window.addEventListener('auxclick', this.handleAuxClick, true);
    window.addEventListener('wheel', this.handleWheel, { passive: false, capture: true });
    window.addEventListener('contextmenu', this.handleContextMenu, true);
    window.addEventListener('selectstart', this.handleSelectStart, true);
    window.addEventListener('dragstart', this.handleSelectStart, true);
    window.addEventListener('blur', this.handleWindowBlur);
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

  public setGameplayActive(active: boolean): void {
    this.gameplayActive = active;
    if (active) {
      const activeEl = document.activeElement;
      if (activeEl instanceof HTMLElement && activeEl !== document.body && activeEl !== this.canvas) {
        activeEl.blur();
      }
    }
    this.syncKeyboardLock();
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
          void 0;
        });
      }
    } catch {
      void 0;
    }
  }

  public exitLock(): void {
    if (document.pointerLockElement === this.canvas && typeof document.exitPointerLock === 'function') {
      try {
        document.exitPointerLock();
      } catch {
        void 0;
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

  public getState(state: InputState = {
    forward: 0, right: 0, jumpHeld: false, jumpPressed: false, crouch: false, walk: false, fire: false, altFire: false,
  }): InputState {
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

    state.forward = forwardPos - forwardNeg;
    state.right = rightPos - rightNeg;
    state.jumpHeld = jumpHeld;
    state.jumpPressed = jumpPressed;
    state.crouch = crouch;
    state.walk = walk;
    state.fire = this.fireHeld;
    state.altFire = this.altFireHeld;
    return state;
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
    this.gameplayActive = false;
    this.clearKeys();
    this.unlockKeyboard();
    this.exitLock();

    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    document.removeEventListener('pointerlockerror', this.handlePointerLockError);
    document.removeEventListener('fullscreenchange', this.handleFullscreenChange);
    document.removeEventListener('mousemove', this.handleMouseMove);
    window.removeEventListener('keydown', this.handleKeyDown, true);
    window.removeEventListener('keyup', this.handleKeyUp, true);
    window.removeEventListener('mousedown', this.handleMouseDown, true);
    window.removeEventListener('mouseup', this.handleMouseUp);
    window.removeEventListener('auxclick', this.handleAuxClick, true);
    window.removeEventListener('wheel', this.handleWheel, { capture: true });
    window.removeEventListener('contextmenu', this.handleContextMenu, true);
    window.removeEventListener('selectstart', this.handleSelectStart, true);
    window.removeEventListener('dragstart', this.handleSelectStart, true);
    window.removeEventListener('blur', this.handleWindowBlur);
  }

  private static wrapYaw(yaw: number): number {
    let y = yaw;
    while (y > Math.PI) y -= Math.PI * 2;
    while (y < -Math.PI) y += Math.PI * 2;
    return y;
  }

  private shouldSuppressBrowserEvents(target: EventTarget | null): boolean {
    if (this.disposed) return false;
    if (this.pointerLocked) return true;
    if (!this.gameplayActive) return false;
    if (isEditableTarget(target) || hasOpenModal()) return false;
    return true;
  }

  private syncKeyboardLock(): void {
    const kb = (navigator as Navigator & { keyboard?: NavigatorKeyboard }).keyboard;
    if (!kb) return;
    const shouldLock =
      !this.disposed &&
      this.gameplayActive &&
      document.fullscreenElement !== null;
    if (shouldLock && !this.keyboardLocked) {
      this.keyboardLocked = true;
      try {
        const res = kb.lock?.(KEYBOARD_LOCK_CODES);
        if (res && typeof res.catch === 'function') {
          res.catch(() => {
            this.keyboardLocked = false;
          });
        }
      } catch {
        this.keyboardLocked = false;
      }
    } else if (!shouldLock) {
      this.unlockKeyboard();
    }
  }

  private unlockKeyboard(): void {
    if (!this.keyboardLocked) return;
    this.keyboardLocked = false;
    const kb = (navigator as Navigator & { keyboard?: NavigatorKeyboard }).keyboard;
    try {
      kb?.unlock?.();
    } catch {
      void 0;
    }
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

    this.syncKeyboardLock();

    if (changed && this.onLockChange) {
      this.onLockChange(nowLocked);
    }
  };

  private readonly handlePointerLockError = (): void => {
    this.rawInputActive = false;
  };

  private readonly handleFullscreenChange = (): void => {
    this.syncKeyboardLock();
  };

  private readonly handleMouseMove = (e: MouseEvent): void => {
    if (!this.pointerLocked) return;

    const dx = e.movementX;
    const dy = e.movementY;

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
    if (this.shouldSuppressBrowserEvents(e.target)) {
      if (e.code === 'F11') {
        e.preventDefault();
        if (!e.repeat) {
          toggleDocumentFullscreen();
        }
        return;
      }
      if (e.code !== 'Escape') {
        e.preventDefault();
      }
    }

    if (!this.pointerLocked) return;

    if (e.code === 'Space' && !e.repeat) {
      this.jumpBufferedUntilMs = performance.now() + JUMP_BUFFER_MS;
    }

    this.keysDown.add(e.code);
  };

  private readonly handleKeyUp = (e: KeyboardEvent): void => {
    this.keysDown.delete(e.code);

    if (
      this.shouldSuppressBrowserEvents(e.target) &&
      e.code !== 'Escape' &&
      e.code !== 'F11' &&
      (KEYUP_SUPPRESS_CODES.has(e.code) || e.ctrlKey || e.altKey || e.metaKey)
    ) {
      e.preventDefault();
    }
  };

  private readonly handleMouseDown = (e: MouseEvent): void => {
    if (this.shouldSuppressBrowserEvents(e.target) && e.button !== 0) {
      e.preventDefault();
    }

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

  private readonly handleAuxClick = (e: MouseEvent): void => {
    if (this.shouldSuppressBrowserEvents(e.target)) {
      e.preventDefault();
    }
  };

  private readonly handleWheel = (e: WheelEvent): void => {
    if (this.shouldSuppressBrowserEvents(e.target)) {
      e.preventDefault();
    }
  };

  private readonly handleWindowBlur = (): void => {
    this.clearKeys();
    this.unlockKeyboard();
  };

  private readonly handleContextMenu = (e: MouseEvent): void => {
    if (e.target === this.canvas || this.shouldSuppressBrowserEvents(e.target)) {
      e.preventDefault();
    }
  };

  private readonly handleSelectStart = (e: Event): void => {
    if (this.shouldSuppressBrowserEvents(e.target)) {
      e.preventDefault();
    }
  };
}
