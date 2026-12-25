export type PrngState = [number, number, number, number];

const UINT32_RANGE = 0x100000000;
const SPLITMIX_INCREMENT = 0x9e3779b9;
export const FNV1A_OFFSET_BASIS = 0x811c9dc5;
export const FNV1A_PRIME = 0x01000193;

function rotl32(value: number, shift: number): number {
  return ((value << shift) | (value >>> (32 - shift))) >>> 0;
}

function mixSplitMix32(state: number): number {
  let z = state >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
  return (z ^ (z >>> 16)) >>> 0;
}

export function isUint32(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value < UINT32_RANGE;
}

function previousFloat(value: number): number {
  if (value === 0) return -Number.MIN_VALUE;
  const float = new Float64Array([value]);
  const bits = new BigUint64Array(float.buffer);
  bits[0] += value > 0 ? -1n : 1n;
  return float[0];
}

export function fnv1aMixUint32(hash: number, value: number): number {
  let h = hash >>> 0;
  const v = value >>> 0;
  h = Math.imul(h ^ (v & 0xff), FNV1A_PRIME) >>> 0;
  h = Math.imul(h ^ ((v >>> 8) & 0xff), FNV1A_PRIME) >>> 0;
  h = Math.imul(h ^ ((v >>> 16) & 0xff), FNV1A_PRIME) >>> 0;
  h = Math.imul(h ^ ((v >>> 24) & 0xff), FNV1A_PRIME) >>> 0;
  return h;
}

export class SeededPrng {
  private readonly initialSeed: number;
  private s0: number;
  private s1: number;
  private s2: number;
  private s3: number;

  constructor(seed: number) {
    if (!isUint32(seed)) throw new RangeError('SeededPrng seed must be a uint32');
    this.initialSeed = seed >>> 0;
    let sm = this.initialSeed;
    sm = (sm + SPLITMIX_INCREMENT) >>> 0;
    this.s0 = mixSplitMix32(sm);
    sm = (sm + SPLITMIX_INCREMENT) >>> 0;
    this.s1 = mixSplitMix32(sm);
    sm = (sm + SPLITMIX_INCREMENT) >>> 0;
    this.s2 = mixSplitMix32(sm);
    sm = (sm + SPLITMIX_INCREMENT) >>> 0;
    this.s3 = mixSplitMix32(sm);
    if ((this.s0 | this.s1 | this.s2 | this.s3) === 0) {
      this.s0 = SPLITMIX_INCREMENT;
    }
  }

  public getSeed(): number {
    return this.initialSeed;
  }

  public nextUint32(): number {
    const result = Math.imul(rotl32(Math.imul(this.s1, 5) >>> 0, 7), 9) >>> 0;
    const t = (this.s1 << 9) >>> 0;

    this.s2 = (this.s2 ^ this.s0) >>> 0;
    this.s3 = (this.s3 ^ this.s1) >>> 0;
    this.s1 = (this.s1 ^ this.s2) >>> 0;
    this.s0 = (this.s0 ^ this.s3) >>> 0;
    this.s2 = (this.s2 ^ t) >>> 0;
    this.s3 = rotl32(this.s3, 11);

    return result;
  }

  public nextFloat(): number {
    return this.nextUint32() / UINT32_RANGE;
  }

  public nextSigned(): number {
    return this.nextFloat() * 2 - 1;
  }

  public nextRange(min: number, max: number): number {
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      throw new RangeError('nextRange bounds must be finite numbers');
    }
    if (max <= min) {
      return min;
    }
    const unit = this.nextFloat();
    const width = max - min;
    const value = Number.isFinite(width) ? min + unit * width : min * (1 - unit) + max * unit;
    return value < max ? value : previousFloat(max);
  }

  public nextInt(maxExclusive: number): number {
    if (!Number.isInteger(maxExclusive) || maxExclusive < 1 || maxExclusive > UINT32_RANGE) {
      throw new RangeError('maxExclusive must be an integer in [1, 2^32]');
    }
    if (maxExclusive === 1) {
      return 0;
    }
    if (maxExclusive === UINT32_RANGE) {
      return this.nextUint32();
    }
    const threshold = UINT32_RANGE - (UINT32_RANGE % maxExclusive);
    for (;;) {
      const value = this.nextUint32();
      if (value < threshold) {
        return value % maxExclusive;
      }
    }
  }

  public shuffleInPlace<T>(arr: T[]): T[] {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = this.nextInt(i + 1);
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  public getState(): PrngState {
    return [this.s0, this.s1, this.s2, this.s3];
  }

  public setState(state: Readonly<PrngState>): void {
    if (!Array.isArray(state) || state.length !== 4) {
      throw new RangeError('SeededPrng state must be a four-word array');
    }
    const [next0, next1, next2, next3] = state;
    if (!isUint32(next0) || !isUint32(next1) || !isUint32(next2) || !isUint32(next3)) {
      throw new RangeError('SeededPrng state words must be uint32 values');
    }
    if ((next0 | next1 | next2 | next3) === 0) {
      throw new RangeError('SeededPrng state cannot be all zeros');
    }
    this.s0 = next0 >>> 0;
    this.s1 = next1 >>> 0;
    this.s2 = next2 >>> 0;
    this.s3 = next3 >>> 0;
  }

  public hashState(): number {
    let hash = FNV1A_OFFSET_BASIS;
    hash = fnv1aMixUint32(hash, this.s0);
    hash = fnv1aMixUint32(hash, this.s1);
    hash = fnv1aMixUint32(hash, this.s2);
    hash = fnv1aMixUint32(hash, this.s3);
    return hash;
  }

  public clone(): SeededPrng {
    const copy = new SeededPrng(this.initialSeed);
    copy.setState([this.s0, this.s1, this.s2, this.s3]);
    return copy;
  }
}
