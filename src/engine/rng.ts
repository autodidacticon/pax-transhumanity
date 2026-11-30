/**
 * Deterministic 32-bit PRNG (Mulberry32) whose state is stored directly in GameState.rngState.
 */
export function nextRandom(stateObj: { rngState: number }): number {
  let t = (stateObj.rngState += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  stateObj.rngState = stateObj.rngState >>> 0;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function randomInt(stateObj: { rngState: number }, maxExclusive: number): number {
  if (maxExclusive <= 1) return 0;
  return Math.floor(nextRandom(stateObj) * maxExclusive);
}

export function shuffleInPlace<T>(arr: T[], stateObj: { rngState: number }): T[] {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randomInt(stateObj, i + 1);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}
