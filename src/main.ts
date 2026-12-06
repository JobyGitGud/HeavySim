import './style.css';
import { HeavyArenaGame } from './game';
import { CreditsModalController } from './ui/creditsModal';
import { LeaderboardUiController } from './ui/leaderboardUi';

const landingEl = document.getElementById('landing-page') as HTMLElement | null;
const appEl = document.getElementById('app') as HTMLElement | null;
const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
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
  hasEnteredArena = true;
  leaderboardUi.closeModal();
  creditsModal.close();
  landingEl?.classList.add('is-hidden');
  appEl!.classList.remove('app-hidden');
  document.body.classList.add('is-arena-active');

  if (!game) {
    game = new HeavyArenaGame(canvas!, hudRoot!, {
      onReturnToLanding: landingEl ? () => showLanding(false) : undefined,
      onViewLeaderboard: landingEl ? () => showLanding(true) : undefined,
      onOpenAccountModal: () => leaderboardUi.openAccountModal(),
      onOpenCreditsModal: () => creditsModal.open(),
    });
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

const params = new URLSearchParams(window.location.search);
if (!landingEl || params.get('play') === '1' || window.location.hash === '#play') {
  enterArena('play');
} else if (params.get('settings') === '1' || window.location.hash === '#settings') {
  enterArena('settings');
}
