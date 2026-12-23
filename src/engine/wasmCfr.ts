/**
 * Native WebAssembly Discounted CFR+ Kernel Loader & Bridge (`public/wasm/cfr_kernel.wasm`).
 * Runs 600-1000 CFR+ iterations inside WASM linear memory (~5-10x faster than JS),
 * falling back transparently to TypeScript if WASM has not been loaded yet.
 */

interface WasmCfrExports {
  memory: WebAssembly.Memory;
  cfr_solve: (
    H: number,
    V: number,
    numHeroActs: number,
    numBetActs: number,
    facingBet: number,
    villainCanStab: number,
    iterations: number,
    hasLockedFold: number,
    P: number,
    F: number,
    stabSize: number,
    eqMatOff: number,
    hWOff: number,
    vWOff: number,
    betSizesOff: number,
    lockMaskOff: number,
    hRegOff: number,
    hStratSumOff: number,
    hLastQOff: number,
    vBetRegOff: number,
    vStabRegOff: number,
    hVsStabRegOff: number,
    hCurOff: number,
    vBetCallOff: number,
    vStabProbOff: number,
    hVsStabCallOff: number,
    tmpQOff: number,
  ) => void;
}

let wasmExports: WasmCfrExports | null = null;
let loadPromise: Promise<boolean> | null = null;

export function isWasmCfrReady(): boolean {
  return wasmExports !== null;
}

export async function loadWasmCfrFromBuffer(buf: ArrayBuffer | Uint8Array): Promise<boolean> {
  try {
    const bytes = new Uint8Array(buf instanceof Uint8Array ? buf : buf);
    const wa = WebAssembly as unknown as {
      instantiate: (
        src: BufferSource,
        imports?: Record<string, unknown>,
      ) => Promise<{ instance: WebAssembly.Instance } | WebAssembly.Instance>;
    };
    const res = await wa.instantiate(bytes, {});
    const instance = 'instance' in res ? res.instance : res;
    wasmExports = instance.exports as unknown as WasmCfrExports;
    return true;
  } catch {
    return false;
  }
}

export async function ensureWasmCfrLoaded(baseUrl = './wasm'): Promise<boolean> {
  if (wasmExports) return true;
  if (typeof fetch === 'undefined') return false;
  if (loadPromise) return loadPromise;

  loadPromise = (async () => {
    try {
      const clean = baseUrl.replace(/\/$/, '');
      const res = await fetch(`${clean}/cfr_kernel.wasm`);
      if (!res.ok) return false;
      const buf = await res.arrayBuffer();
      return await loadWasmCfrFromBuffer(buf);
    } catch {
      return false;
    }
  })();

  return loadPromise;
}

export function runWasmCfrKernel(params: {
  H: number;
  V: number;
  numHeroActs: number;
  numBetActs: number;
  facingBet: boolean;
  villainCanStab: boolean;
  iterations: number;
  P: number;
  F: number;
  stabSize: number;
  eqMat: Float32Array;
  hW: Float32Array;
  vW: Float32Array;
  betSizes: readonly number[];
  lockedVilFoldMask: Uint8Array | null;
}): { hStratSum: Float32Array; hLastQ: Float32Array } | null {
  if (!wasmExports) return null;
  const { H, V, numHeroActs, numBetActs, facingBet, villainCanStab, iterations, P, F, stabSize } = params;

  const align4 = (n: number) => (n + 3) & ~3;
  let off = 0;
  const allocF32 = (count: number) => {
    off = align4(off);
    const cur = off;
    off += count * 4;
    return cur;
  };
  const allocU8 = (count: number) => {
    off = align4(off);
    const cur = off;
    off += count;
    return cur;
  };

  const eqMatOff = allocF32(H * V);
  const hWOff = allocF32(H);
  const vWOff = allocF32(V);
  const betSizesOff = allocF32(Math.max(1, numBetActs));
  const lockMaskOff = allocU8(Math.max(4, V));
  const hRegOff = allocF32(H * numHeroActs);
  const hStratSumOff = allocF32(H * numHeroActs);
  const hLastQOff = allocF32(H * numHeroActs);
  const vBetRegOff = allocF32(Math.max(1, numBetActs) * V * 2);
  const vStabRegOff = allocF32(V * 2);
  const hVsStabRegOff = allocF32(H * 2);
  const hCurOff = allocF32(H * numHeroActs);
  const vBetCallOff = allocF32(Math.max(1, numBetActs) * V);
  const vStabProbOff = allocF32(V);
  const hVsStabCallOff = allocF32(H);
  const tmpQOff = allocF32(Math.max(8, numHeroActs));

  const memBytes = wasmExports.memory.buffer.byteLength;
  if (off > memBytes) {
    const neededPages = Math.ceil((off - memBytes) / 65536);
    wasmExports.memory.grow(neededPages);
  }

  const buf = wasmExports.memory.buffer;
  // Zero working/regret regions cleanly
  new Uint8Array(buf, hRegOff, off - hRegOff).fill(0);

  new Float32Array(buf, eqMatOff, H * V).set(params.eqMat);
  new Float32Array(buf, hWOff, H).set(params.hW);
  new Float32Array(buf, vWOff, V).set(params.vW);
  const betArr = new Float32Array(buf, betSizesOff, Math.max(1, numBetActs));
  for (let i = 0; i < numBetActs; i++) betArr[i] = params.betSizes[i];
  if (params.lockedVilFoldMask) {
    new Uint8Array(buf, lockMaskOff, V).set(params.lockedVilFoldMask);
  }

  wasmExports.cfr_solve(
    H,
    V,
    numHeroActs,
    numBetActs,
    facingBet ? 1 : 0,
    villainCanStab ? 1 : 0,
    iterations,
    params.lockedVilFoldMask ? 1 : 0,
    P,
    F,
    stabSize,
    eqMatOff,
    hWOff,
    vWOff,
    betSizesOff,
    lockMaskOff,
    hRegOff,
    hStratSumOff,
    hLastQOff,
    vBetRegOff,
    vStabRegOff,
    hVsStabRegOff,
    hCurOff,
    vBetCallOff,
    vStabProbOff,
    hVsStabCallOff,
    tmpQOff,
  );

  // Copy results out of linear memory
  const hStratSum = new Float32Array(new Float32Array(buf, hStratSumOff, H * numHeroActs));
  const hLastQ = new Float32Array(new Float32Array(buf, hLastQOff, H * numHeroActs));
  return { hStratSum, hLastQ };
}
