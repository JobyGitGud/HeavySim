import './style.css';
import { HeavyArenaGame } from './game';
import { LeaderboardUiController } from './ui/leaderboardUi';

const landingEl = document.getElementById('landing-page') as HTMLElement | null;
const appEl = document.getElementById('app') as HTMLElement | null;
const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
const hudRoot = document.getElementById('hud-root') as HTMLElement | null;
const leaderboardRoot = document.getElementById('leaderboard-root') as HTMLElement | null;
const accountButtons = Array.from(
  document.querySelectorAll<HTMLButtonElement>('[data-open-account]')
);

if (!appEl || !canvas || !hudRoot) {
  throw new Error('Missing #app, #game-canvas, or #hud-root in index.html');
}

const leaderboardUi = new LeaderboardUiController(leaderboardRoot, accountButtons);

let game: HeavyArenaGame | null = null;

function showLanding(scrollToLeaderboard = false): void {
  if (game) {
    game.pauseGame();
  }
  document.body.classList.remove('is-arena-active');
  appEl!.classList.add('app-hidden');
  landingEl?.classList.remove('is-hidden');
  void leaderboardUi.refreshLeaderboard();
  if (scrollToLeaderboard) {
    const lbEl = document.getElementById('leaderboard');
    if (lbEl) {
      lbEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
}

function enterArena(mode: 'play' | 'settings'): void {
  leaderboardUi.closeModal();
  landingEl?.classList.add('is-hidden');
  appEl!.classList.remove('app-hidden');
  document.body.classList.add('is-arena-active');

  if (!game) {
    game = new HeavyArenaGame(canvas!, hudRoot!, {
      onReturnToLanding: landingEl ? () => showLanding(false) : undefined,
      onViewLeaderboard: landingEl ? () => showLanding(true) : undefined,
      onOpenAccountModal: () => leaderboardUi.openAccountModal(),
    });
    (window as unknown as { __TF2_GAME__?: HeavyArenaGame }).__TF2_GAME__ = game;
  }

  if (mode === 'play') {
    game.startNewRun();
  }
}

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
