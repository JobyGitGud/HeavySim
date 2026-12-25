import { CHECKPOINT_HP_SCALE, CHECKPOINT_POS_SCALE } from './demoFormat';
import { isUint32 } from './prng';
import type { ReplayCheckpoint } from './replayCheckpoint';

export type { ReplayCheckpoint } from './replayCheckpoint';

const counters = ['wave', 'kills'] as const;
const exactFields = ['stateHash', ...counters] as const;
const stateFields = ['hp', 'posX', 'posY', 'posZ'] as const;
type Field = typeof exactFields[number] | typeof stateFields[number];
type Side = 'expected' | 'observed';

interface Difference {
  field: Field;
  expected: number;
  observed: number;
}

interface Position {
  tick: number;
  occurrence: number;
}

interface InvalidCheckpoint {
  status: 'invalid';
  side: Side;
  tick: number | null;
  occurrence: number;
  field: keyof ReplayCheckpoint;
  value: unknown;
  reason: 'nonnegative-integer' | 'tick-regression' | 'uint32' | 'nonfinite' | 'int32-overflow';
  previousTick?: number;
}

export type ReplayComparison = { matched: number } & (
  | { status: 'empty' | 'match' }
  | InvalidCheckpoint
  | (Position & { status: 'missing' | 'unexpected'; field: 'tick'; expected: number | null; observed: number | null })
  | (Position & { status: 'mismatch'; differences: readonly Difference[] })
);

function isCounter(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

function recorderUnits(field: typeof stateFields[number], value: number): number {
  return Math.round(value * (field === 'hp' ? CHECKPOINT_HP_SCALE : CHECKPOINT_POS_SCALE));
}

function readHead(
  step: IteratorResult<ReplayCheckpoint>, side: Side, previous: Position,
): (Position & { status: 'ready'; checkpoint: ReplayCheckpoint }) | InvalidCheckpoint | null {
  if (step.done) return null;
  const checkpoint = step.value;
  const tick = checkpoint?.tick;
  const occurrence = tick === previous.tick ? previous.occurrence + 1 : 1;
  if (!isCounter(tick)) {
    return {
      status: 'invalid', side, tick: typeof tick === 'number' ? tick : null, occurrence,
      field: 'tick', value: tick, reason: 'nonnegative-integer',
    };
  }
  if (tick < previous.tick) {
    return {
      status: 'invalid', side, tick, occurrence, field: 'tick', value: tick,
      reason: 'tick-regression', previousTick: previous.tick,
    };
  }
  const { stateHash, wave, kills, hp, posX, posY, posZ } = checkpoint;
  return {
    status: 'ready', tick, occurrence,
    checkpoint: { tick, stateHash, wave, kills, hp, posX, posY, posZ },
  };
}

function validateState(checkpoint: ReplayCheckpoint, side: Side, occurrence: number): InvalidCheckpoint | null {
  const { tick, stateHash } = checkpoint;
  const invalid = (field: Field, reason: InvalidCheckpoint['reason']): InvalidCheckpoint =>
    ({ status: 'invalid', side, tick, occurrence, field, value: checkpoint[field], reason });

  if (!isUint32(stateHash)) return invalid('stateHash', 'uint32');
  for (const field of counters) {
    if (!isCounter(checkpoint[field])) return invalid(field, 'nonnegative-integer');
  }
  for (const field of stateFields) {
    if (!Number.isFinite(checkpoint[field])) return invalid(field, 'nonfinite');
    const rounded = recorderUnits(field, checkpoint[field]);
    if (rounded < -0x80000000 || rounded > 0x7fffffff) return invalid(field, 'int32-overflow');
  }
  return null;
}

function compareState(expected: ReplayCheckpoint, observed: ReplayCheckpoint): Difference[] {
  const differences: Difference[] = [];
  for (const field of exactFields) {
    if (expected[field] !== observed[field]) {
      differences.push({ field, expected: expected[field], observed: observed[field] });
    }
  }
  for (const field of stateFields) {
    if (recorderUnits(field, expected[field]) !== recorderUnits(field, observed[field])) {
      differences.push({ field, expected: expected[field], observed: observed[field] });
    }
  }
  return differences;
}

export function compareReplayCheckpoints(
  expected: Iterable<ReplayCheckpoint>, observed: Iterable<ReplayCheckpoint>,
): ReplayComparison {
  const left = expected[Symbol.iterator]();
  let right: Iterator<ReplayCheckpoint> | undefined;
  let matched = 0;
  let previous: Position = { tick: -1, occurrence: 0 };
  try {
    right = observed[Symbol.iterator]();
    while (true) {
      const a = readHead(left.next(), 'expected', previous);
      if (a?.status === 'invalid') return { matched, ...a };
      const b = readHead(right.next(), 'observed', previous);
      if (b?.status === 'invalid') return { matched, ...b };
      const first = !a || (b && b.tick < a.tick) ? b : a;
      if (!first) return { status: matched ? 'match' : 'empty', matched };

      const { tick, occurrence } = first;
      if (a?.tick === tick) {
        const invalid = validateState(a.checkpoint, 'expected', occurrence);
        if (invalid) return { matched, ...invalid };
      }
      if (b?.tick === tick) {
        const invalid = validateState(b.checkpoint, 'observed', occurrence);
        if (invalid) return { matched, ...invalid };
      }
      if (!a || !b || a.tick !== b.tick) {
        return {
          status: first === a ? 'missing' : 'unexpected', matched, tick, occurrence,
          field: 'tick', expected: a?.tick ?? null, observed: b?.tick ?? null,
        };
      }
      const differences = compareState(a.checkpoint, b.checkpoint);
      if (differences.length) return { status: 'mismatch', matched, tick, occurrence, differences };
      previous = { tick, occurrence };
      matched++;
    }
  } finally {
    try {
      left.return?.();
    } finally {
      right?.return?.();
    }
  }
}
