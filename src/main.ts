import './style.css';
import { HeavyArenaGame } from './game';

const landingEl = document.getElementById('landing-page') as HTMLElement | null;
const appEl = document.getElementById('app') as HTMLElement | null;
const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
const hudRoot = document.getElementById('hud-root') as HTMLElement | null;

if (!appEl || !canvas || !hudRoot) {
  throw new Error('Missing #app, #game-canvas, or #hud-root in index.html');
}

let game: HeavyArenaGame | null = null;

function showLanding(): void {
  if (game) {
    game.pauseGame();
  }
  document.body.classList.remove('is-arena-active');
  appEl!.classList.add('app-hidden');
  landingEl?.classList.remove('is-hidden');
}

function enterArena(mode: 'play' | 'settings'): void {
  landingEl?.classList.add('is-hidden');
  appEl!.classList.remove('app-hidden');
  document.body.classList.add('is-arena-active');

  if (!game) {
    game = new HeavyArenaGame(canvas!, hudRoot!, landingEl ? showLanding : undefined);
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
