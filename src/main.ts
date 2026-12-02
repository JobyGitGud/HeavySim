import './style.css';
import { HeavyArenaGame } from './game';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
const hudRoot = document.getElementById('hud-root') as HTMLElement | null;

if (!canvas || !hudRoot) {
  throw new Error('Missing #game-canvas or #hud-root in index.html');
}

const game = new HeavyArenaGame(canvas, hudRoot);

// Expose read-only reference for debugging/telemetry inspection
(window as unknown as { __TF2_GAME__?: HeavyArenaGame }).__TF2_GAME__ = game;
