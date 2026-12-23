/**
 * Compact Int8-quantized AlphaHoldem Deep-CFR ResNet inference engine for browser & Node/Vitest.
 * Binary format (`AHDC` v1) matches PyTorch exporter (training/python/model.py) & C++20 nn_infer.hpp identically.
 */

import { FEATURE_DIM, HEAD_DIM, NUM_ACTIONS } from './features';

export const NN_MAGIC = 0x43444841; // "AHDC" little-endian
export const NN_VERSION = 1;
export const NN_VALUE_SCALE = 25.0;

export interface QuantizedLinear {
  outFeatures: number;
  inFeatures: number;
  weights: Int8Array;
  scales: Float32Array;
  bias: Float32Array;
}

export interface LayerNormParams {
  dim: number;
  gamma: Float32Array;
  beta: Float32Array;
}

export interface ResBlockWeights {
  fc1: QuantizedLinear;
  ln1: LayerNormParams;
  fc2: QuantizedLinear;
  ln2: LayerNormParams;
}

export type ModelTag = '25bb' | '50bb' | '100bb' | '200bb';

export interface AlphaHoldemModel {
  tag: ModelTag;
  inputDim: number;
  hiddenDim: number;
  numBlocks: number;
  fcIn: QuantizedLinear;
  lnIn: LayerNormParams;
  blocks: ResBlockWeights[];
  fcHead: QuantizedLinear;
}

export interface NNEvalResult {
  logits: number[];
  probs: number[];
  qValuesBB: number[];
  stateValueBB: number;
  modelTag: ModelTag;
}

class BinaryReader {
  private view: DataView;
  private bytes: Uint8Array;
  private offset = 0;

  constructor(buf: ArrayBuffer) {
    this.view = new DataView(buf);
    this.bytes = new Uint8Array(buf);
  }

  readU32(): number {
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readI8Array(len: number): Int8Array {
    const out = new Int8Array(len);
    out.set(new Int8Array(this.bytes.buffer, this.bytes.byteOffset + this.offset, len));
    this.offset += len;
    return out;
  }

  readF32Array(len: number): Float32Array {
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = this.view.getFloat32(this.offset + i * 4, true);
    }
    this.offset += len * 4;
    return out;
  }

  readLinear(outFeatures: number, inFeatures: number): QuantizedLinear {
    const weights = this.readI8Array(outFeatures * inFeatures);
    const scales = this.readF32Array(outFeatures);
    const bias = this.readF32Array(outFeatures);
    return { outFeatures, inFeatures, weights, scales, bias };
  }

  readLayerNorm(dim: number): LayerNormParams {
    const gamma = this.readF32Array(dim);
    const beta = this.readF32Array(dim);
    return { dim, gamma, beta };
  }
}

export function loadModelFromBuffer(
  buf: ArrayBuffer,
  tag: ModelTag = '100bb',
): AlphaHoldemModel {
  const r = new BinaryReader(buf);
  const magic = r.readU32();
  if (magic !== NN_MAGIC) {
    throw new Error(`Invalid AHDC model magic: 0x${magic.toString(16)}`);
  }
  const version = r.readU32();
  if (version !== NN_VERSION) {
    throw new Error(`Unsupported AHDC model version: ${version}`);
  }
  const inputDim = r.readU32();
  const hiddenDim = r.readU32();
  const numBlocks = r.readU32();
  if (inputDim !== FEATURE_DIM) {
    throw new Error(`Unexpected inputDim ${inputDim}, expected ${FEATURE_DIM}`);
  }

  const fcIn = r.readLinear(hiddenDim, inputDim);
  const lnIn = r.readLayerNorm(hiddenDim);
  const blocks: ResBlockWeights[] = [];
  for (let b = 0; b < numBlocks; b++) {
    const fc1 = r.readLinear(hiddenDim, hiddenDim);
    const ln1 = r.readLayerNorm(hiddenDim);
    const fc2 = r.readLinear(hiddenDim, hiddenDim);
    const ln2 = r.readLayerNorm(hiddenDim);
    blocks.push({ fc1, ln1, fc2, ln2 });
  }
  const fcHead = r.readLinear(HEAD_DIM, hiddenDim);

  return { tag, inputDim, hiddenDim, numBlocks, fcIn, lnIn, blocks, fcHead };
}

function linearForward(lin: QuantizedLinear, x: Float32Array, out: Float32Array): void {
  const { outFeatures, inFeatures, weights, scales, bias } = lin;
  for (let o = 0; o < outFeatures; o++) {
    const rowOff = o * inFeatures;
    let acc = 0;
    for (let i = 0; i < inFeatures; i++) {
      acc += weights[rowOff + i] * x[i];
    }
    out[o] = acc * scales[o] + bias[o];
  }
}

function layerNormRelu(
  ln: LayerNormParams,
  x: Float32Array,
  out: Float32Array,
  residual: Float32Array | null,
): void {
  const { dim, gamma, beta } = ln;
  let mean = 0;
  for (let i = 0; i < dim; i++) mean += x[i];
  mean /= dim;

  let variance = 0;
  for (let i = 0; i < dim; i++) {
    const d = x[i] - mean;
    variance += d * d;
  }
  variance /= dim;
  const invStd = 1 / Math.sqrt(variance + 1e-5);

  for (let i = 0; i < dim; i++) {
    let v = (x[i] - mean) * invStd * gamma[i] + beta[i];
    if (residual) v += residual[i];
    out[i] = v > 0 ? v : 0;
  }
}

export function evalModel(
  model: AlphaHoldemModel,
  features: Float32Array,
  legalMask: readonly boolean[],
  temperature = 1.0,
): NNEvalResult {
  const d = model.hiddenDim;
  const h = new Float32Array(d);
  const tmp = new Float32Array(d);
  const u = new Float32Array(d);

  linearForward(model.fcIn, features, tmp);
  layerNormRelu(model.lnIn, tmp, h, null);

  for (let b = 0; b < model.numBlocks; b++) {
    const blk = model.blocks[b];
    linearForward(blk.fc1, h, tmp);
    layerNormRelu(blk.ln1, tmp, u, null);
    linearForward(blk.fc2, u, tmp);
    layerNormRelu(blk.ln2, tmp, h, h);
  }

  const raw = new Float32Array(HEAD_DIM);
  linearForward(model.fcHead, h, raw);

  const logits: number[] = new Array(NUM_ACTIONS);
  const qValuesBB: number[] = new Array(NUM_ACTIONS);
  let maxLogit = -Infinity;

  for (let a = 0; a < NUM_ACTIONS; a++) {
    logits[a] = raw[a];
    qValuesBB[a] = raw[NUM_ACTIONS + a] * NN_VALUE_SCALE;
    if (legalMask[a]) {
      const scaled = logits[a] / temperature;
      if (scaled > maxLogit) maxLogit = scaled;
    }
  }

  const probs: number[] = new Array(NUM_ACTIONS).fill(0);
  let sum = 0;
  for (let a = 0; a < NUM_ACTIONS; a++) {
    if (legalMask[a]) {
      const e = Math.exp(logits[a] / temperature - maxLogit);
      probs[a] = e;
      sum += e;
    }
  }
  if (sum > 1e-8) {
    for (let a = 0; a < NUM_ACTIONS; a++) probs[a] /= sum;
  } else {
    const cnt = legalMask.filter(Boolean).length || 1;
    for (let a = 0; a < NUM_ACTIONS; a++) probs[a] = legalMask[a] ? 1 / cnt : 0;
  }

  return {
    logits,
    probs,
    qValuesBB,
    stateValueBB: raw[HEAD_DIM - 1] * NN_VALUE_SCALE,
    modelTag: model.tag,
  };
}

// Runtime model registry (loaded lazily inside Web Worker or browser)
const ALL_MODEL_TAGS: readonly ModelTag[] = ['25bb', '50bb', '100bb', '200bb'];

const MODEL_REGISTRY: Record<ModelTag, AlphaHoldemModel | null> = {
  '25bb': null,
  '50bb': null,
  '100bb': null,
  '200bb': null,
};
const LOADING_PROMISES: Partial<Record<ModelTag, Promise<AlphaHoldemModel | null>>> = {};

export function registerLoadedModel(model: AlphaHoldemModel): void {
  MODEL_REGISTRY[model.tag] = model;
}

export function preferredModelTag(effectiveBB: number): ModelTag {
  if (effectiveBB <= 36) return '25bb';
  if (effectiveBB <= 72) return '50bb';
  if (effectiveBB <= 145) return '100bb';
  return '200bb';
}

export function getLoadedModel(effectiveBB: number): AlphaHoldemModel | null {
  const order: ModelTag[] =
    effectiveBB <= 36
      ? ['25bb', '50bb', '100bb', '200bb']
      : effectiveBB <= 72
        ? ['50bb', '100bb', '25bb', '200bb']
        : effectiveBB <= 145
          ? ['100bb', '200bb', '50bb', '25bb']
          : ['200bb', '100bb', '50bb', '25bb'];
  for (const tag of order) {
    if (MODEL_REGISTRY[tag]) return MODEL_REGISTRY[tag];
  }
  return null;
}

export function getLoadedModelTags(): ModelTag[] {
  return ALL_MODEL_TAGS.filter((t) => MODEL_REGISTRY[t] !== null);
}

let cachedModelBaseUrl = './models';

export async function ensureModelsLoaded(
  baseUrl = './models',
  tags: readonly ModelTag[] = ['100bb'],
): Promise<ModelTag[]> {
  cachedModelBaseUrl = baseUrl.replace(/\/$/, '');
  if (typeof fetch === 'undefined') return getLoadedModelTags();

  const loadOne = async (tag: ModelTag): Promise<AlphaHoldemModel | null> => {
    if (MODEL_REGISTRY[tag]) return MODEL_REGISTRY[tag];
    if (LOADING_PROMISES[tag]) return LOADING_PROMISES[tag]!;
    LOADING_PROMISES[tag] = (async () => {
      try {
        const res = await fetch(`${cachedModelBaseUrl}/holdem_${tag}.bin`);
        if (!res.ok) return null;
        const buf = await res.arrayBuffer();
        const model = loadModelFromBuffer(buf, tag);
        MODEL_REGISTRY[tag] = model;
        return model;
      } catch {
        return null;
      }
    })();
    return LOADING_PROMISES[tag]!;
  };

  await Promise.all(tags.map((t) => loadOne(t)));
  return getLoadedModelTags();
}

export async function ensureModelForDepth(effectiveBB: number): Promise<void> {
  const tag = preferredModelTag(effectiveBB);
  if (MODEL_REGISTRY[tag]) return;
  await ensureModelsLoaded(cachedModelBaseUrl, [tag]);
}
