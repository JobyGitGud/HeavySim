import './style.css';
import { HeavyArenaGame } from './game';
import { CreditsModalController } from './ui/creditsModal';
import { LeaderboardUiController } from './ui/leaderboardUi';

const landingEl = document.getElementById('landing-page') as HTMLElement | null;
const appEl = document.getElementById('app') as HTMLElement | null;
let canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
const hudRoot = document.getElementById('hud-root') as HTMLElement | null;
const leaderboardRoot = document.getElementById('leaderboard-root') as HTMLElement | null;
const accountButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('[data-open-account]')
);
const creditsButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('[data-open-credits]')
);
const backToGameButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('[data-back-to-game-btn]')
);
const navCtaButton = document.querySelector<HTMLButtonElement>('.lp-nav-cta');

if (!appEl || !canvas || !hudRoot) {
  throw new Error('Missing #app, #game-canvas, or #hud-root in index.html');
}

const leaderboardUi = new LeaderboardUiController(leaderboardRoot, accountButtons);
const creditsModal = new CreditsModalController(creditsButtons);

let game: HeavyArenaGame | null = null;
let hasEnteredArena = false;
let webglFallbackEl: HTMLElement | null = null;

function clearWebglFallback(): void {
  if (webglFallbackEl) {
    webglFallbackEl.remove();
    webglFallbackEl = null;
  }
}

function replaceCanvasElement(): HTMLCanvasElement {
  const fresh = document.createElement('canvas');
  fresh.id = 'game-canvas';
  canvas!.replaceWith(fresh);
  canvas = fresh;
  return fresh;
}

function showWebglBlockedFallback(mode: 'play' | 'settings'): void {
  clearWebglFallback();
  const wrap = document.createElement('div');
  wrap.className = 'hs-webgl-fallback';
  wrap.setAttribute('role', 'alertdialog');
  wrap.setAttribute('aria-modal', 'true');

  const card = document.createElement('div');
  card.className = 'hs-webgl-fallback-card';

  const badge = document.createElement('div');
  badge.className = 'hs-webgl-fallback-badge';
  badge.textContent = '3D GRAPHICS BLOCKED';

  const title = document.createElement('h2');
  title.className = 'hs-webgl-fallback-title';
  title.textContent = 'WebGL Could Not Start';

  const body = document.createElement('p');
  body.className = 'hs-webgl-fallback-body';
  body.textContent =
    'Your browser blocked WebGL for this site or hardware acceleration is unavailable. Allow WebGL for playheavysim.com (check browser shields, site settings, or origin block flags) and retry.';

  const actions = document.createElement('div');
  actions.className = 'hs-webgl-fallback-actions';

  const retryBtn = document.createElement('button');
  retryBtn.type = 'button';
  retryBtn.className = 'hs-webgl-btn hs-webgl-btn-primary';
  retryBtn.textContent = 'RETRY ARENA';
  retryBtn.addEventListener('click', () => {
    clearWebglFallback();
    replaceCanvasElement();
    enterArena(mode);
  });

  actions.appendChild(retryBtn);

  if (landingEl) {
    const homeBtn = document.createElement('button');
    homeBtn.type = 'button';
    homeBtn.className = 'hs-webgl-btn hs-webgl-btn-secondary';
    homeBtn.textContent = 'BACK TO HOME';
    homeBtn.addEventListener('click', () => {
      clearWebglFallback();
      hasEnteredArena = false;
      showLanding(false);
    });
    actions.appendChild(homeBtn);
  }

  card.append(badge, title, body, actions);
  wrap.appendChild(card);
  appEl!.appendChild(wrap);
  webglFallbackEl = wrap;
}

function syncBackToGameLabels(): void {
  const label = hasEnteredArena ? 'BACK TO PLAYING' : 'PLAY NOW';
  for (const btn of backToGameButtons) {
    btn.textContent = label;
  }
  if (navCtaButton) {
    navCtaButton.textContent = label;
  }
}

function showLanding(scrollToLeaderboard = false): void {
  if (game) {
    game.pauseGame();
  }
  document.body.classList.remove('is-arena-active');
  appEl!.classList.add('app-hidden');
  landingEl?.classList.remove('is-hidden');
  syncBackToGameLabels();
  void leaderboardUi.refreshLeaderboard();
  if (scrollToLeaderboard) {
    const lbEl = document.getElementById('leaderboard');
    if (lbEl) {
      requestAnimationFrame(() => {
        lbEl.scrollIntoView({ behavior: 'auto', block: 'start' });
      });
    }
  }
}

function enterArena(mode: 'play' | 'settings'): void {
  clearWebglFallback();
  hasEnteredArena = true;
  leaderboardUi.closeModal();
  creditsModal.close();
  landingEl?.classList.add('is-hidden');
  appEl!.classList.remove('app-hidden');
  document.body.classList.add('is-arena-active');

  if (!game) {
    try {
      game = new HeavyArenaGame(canvas!, hudRoot!, {
        onReturnToLanding: landingEl ? () => showLanding(false) : undefined,
        onViewLeaderboard: landingEl ? () => showLanding(true) : undefined,
        onOpenAccountModal: () => leaderboardUi.openAccountModal(),
        onOpenCreditsModal: () => creditsModal.open(),
      });
    } catch {
      showWebglBlockedFallback(mode);
      return;
    }
  }

  if (mode === 'play') {
    if (game.getSnapshot().mode === 'paused') {
      game.resumeGame();
    } else {
      game.startNewRun();
    }
  }
}

window.addEventListener('keydown', (e: KeyboardEvent) => {
  if (e.code !== 'Escape' || !hasEnteredArena) return;
  if (document.body.classList.contains('is-arena-active')) return;
  const activeTag = document.activeElement?.tagName;
  if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') return;
  const modalRoot = document.getElementById('hs-modal-root');
  const creditsModalRoot = document.getElementById('hs-credits-modal-root');
  if (
    (modalRoot && modalRoot.childElementCount > 0) ||
    (creditsModalRoot && creditsModalRoot.childElementCount > 0)
  ) {
    return;
  }
  enterArena('play');
});

const launchButtons = document.querySelectorAll<HTMLButtonElement>('[data-launch-game]');
launchButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.launchGame === 'settings' ? 'settings' : 'play';
    enterArena(mode);
  });
});

function exposeBenchmark(): void {
  enterArena('settings');
  const arena = game;
  if (!arena) throw new Error('Benchmark renderer unavailable');
  Object.defineProperty(window, '__HEAVYSIM_BENCH__', {
    value: Object.freeze({
      ready: arena.prepareBenchmark(),
      startCombatBench: () => arena.startCombatBench(),
      showLineupBench: () => arena.showLineupBench(),
      waitForDecalsReady: () => arena.waitForDecalsReady(),
      spawnShowcaseBullets: () => arena.spawnShowcaseBullets(),
      setShowcaseView: (
        pos: [number, number, number],
        target: [number, number, number],
        hideHud?: boolean
      ) => arena.setShowcaseView(pos, target, hideHud),
      getStats: () => arena.getBenchmarkStats(),
    }),
  });
}

const params = new URLSearchParams(window.location.search);
if (params.get('bench') === '1') {
  exposeBenchmark();
} else if (!landingEl || params.get('play') === '1' || window.location.hash === '#play') {
  enterArena('play');
} else if (params.get('settings') === '1' || window.location.hash === '#settings') {
  enterArena('settings');
}
