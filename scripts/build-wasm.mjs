import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import wabtFactory from 'wabt';

const root = process.cwd();
const watPath = resolve(root, 'wasm/cfr_kernel.wat');
const outDir = resolve(root, 'public/wasm');
const outPath = resolve(outDir, 'cfr_kernel.wasm');

const wabt = await wabtFactory();
const src = readFileSync(watPath, 'utf8');
const mod = wabt.parseWat('cfr_kernel.wat', src, { simd: false });
mod.validate();
const { buffer } = mod.toBinary({ log: false, canonicalize_lebs: true });
mod.destroy();

if (!WebAssembly.validate(buffer)) {
  throw new Error('Generated WASM failed WebAssembly.validate');
}

mkdirSync(outDir, { recursive: true });
writeFileSync(outPath, Buffer.from(buffer));
console.log(`[wasm] Compiled ${watPath} -> ${outPath} (${buffer.byteLength} bytes, validated)`);
