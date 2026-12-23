import { chooseBotAction } from '../engine/ai';
import { analyzeSpot, auditPlayerAction } from '../engine/coach';
import type { CoachAnalysis, CoachMode } from '../engine/coach';
import type { OpponentProfile } from '../engine/exploiter';
import { replayHandToAction } from '../engine/game';
import { ensureModelsLoaded } from '../engine/nn';
import { ensureWasmCfrLoaded } from '../engine/wasmCfr';
import { computeRunoutHeatmap } from '../engine/runouts';
import type { RunoutHeatmapResult } from '../engine/runouts';
import { generateTrainingSpot } from '../engine/spots';
import type { SpotCategory, SpotFilter, TrainingSpot } from '../engine/spots';
import { solvePostflopSubgame } from '../engine/subgameCfr';
import type { SubgameSolution, SubgameSolveRequest } from '../engine/subgameCfr';
import type {
  BotDifficulty,
  HandState,
  PlayerAction,
  SavedHand,
  SeatIndex,
} from '../engine/types';
import type { HandAuditItem, WorkerRequest, WorkerResponse } from './engineWorker';

type PendingResolver = {
  resolve: (value: WorkerResponse) => void;
  reject: (err: Error) => void;
};

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type WorkerPayload = DistributiveOmit<WorkerRequest, 'id'>;

class EngineClient {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingResolver>();

  private ensureWorker(): Worker | null {
    if (typeof Worker === 'undefined') return null;
    if (this.worker) return this.worker;
    try {
      const w = new Worker(new URL('./engineWorker.ts', import.meta.url), {
        type: 'module',
      });
      w.onmessage = (e: MessageEvent<WorkerResponse>) => {
        const res = e.data;
        const entry = this.pending.get(res.id);
        if (!entry) return;
        this.pending.delete(res.id);
        if (res.ok) entry.resolve(res);
        else entry.reject(new Error(res.error));
      };
      w.onerror = () => {
        this.worker = null;
      };
      this.worker = w;
      return w;
    } catch {
      return null;
    }
  }

  private call(req: WorkerPayload): Promise<WorkerResponse> {
    const w = this.ensureWorker();
    const id = this.nextId++;
    if (!w) {
      return this.runOnMainThread({ ...req, id } as WorkerRequest);
    }
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      w.postMessage({ ...req, id });
    });
  }

  private async runOnMainThread(req: WorkerRequest): Promise<WorkerResponse> {
    if (req.type === 'init_models') {
      const wasmBase = req.baseUrl.replace(/\/models\/?$/, '/wasm');
      const [loaded] = await Promise.all([
        ensureModelsLoaded(req.baseUrl),
        ensureWasmCfrLoaded(wasmBase).catch(() => false),
      ]);
      return { id: req.id, ok: true, type: 'init_models', loaded };
    }
    if (req.type === 'bot_action') {
      return {
        id: req.id,
        ok: true,
        type: 'bot_action',
        action: chooseBotAction(req.state, {
          difficulty: req.difficulty,
          heroProfile: req.heroProfile,
          exploitStrength: req.exploitStrength,
        }),
      };
    }
    if (req.type === 'analyze_spot') {
      return {
        id: req.id,
        ok: true,
        type: 'analyze_spot',
        analysis: analyzeSpot(req.state, req.heroSeat, {
          iterations: req.iterations,
          mode: req.mode,
          villainProfile: req.villainProfile,
        }),
      };
    }
    if (req.type === 'generate_spot') {
      return {
        id: req.id,
        ok: true,
        type: 'generate_spot',
        spot: generateTrainingSpot(req.filter ?? req.category, req.seed),
      };
    }
    if (req.type === 'solve_subgame') {
      return {
        id: req.id,
        ok: true,
        type: 'solve_subgame',
        solution: solvePostflopSubgame(req.request),
      };
    }
    if (req.type === 'runout_heatmap') {
      return {
        id: req.id,
        ok: true,
        type: 'runout_heatmap',
        heatmap: computeRunoutHeatmap(req.state, req.heroSeat, req.mode ?? 'hero'),
      };
    }
    const items: HandAuditItem[] = [];
    const decisions = req.savedHand.actions.filter(
      (a) => a.type !== 'post_sb' && a.type !== 'post_bb',
    );
    for (let i = 0; i < decisions.length; i++) {
      const rec = decisions[i];
      if (rec.seat !== req.savedHand.heroSeat) continue;
      const preState = replayHandToAction(req.savedHand, i);
      const analysis = analyzeSpot(preState, req.savedHand.heroSeat, { iterations: 6000 });
      if (!analysis) continue;
      const audit = auditPlayerAction(analysis, {
        type: rec.type as PlayerAction['type'],
        streetTotal: rec.streetTotal,
      });
      items.push({ actionIndex: i, street: rec.street, chosenType: rec.type, analysis, audit });
    }
    return { id: req.id, ok: true, type: 'audit_hand', items };
  }

  async initModels(): Promise<('25bb' | '50bb' | '100bb' | '200bb')[]> {
    const baseUrl =
      typeof window !== 'undefined'
        ? new URL('./models', window.location.href).toString()
        : './models';
    const res = await this.call({ type: 'init_models', baseUrl });
    if (res.ok && res.type === 'init_models') return res.loaded;
    return [];
  }

  async getBotAction(
    state: HandState,
    difficulty: BotDifficulty,
    heroProfile?: OpponentProfile,
    exploitStrength?: number,
  ): Promise<PlayerAction> {
    const res = await this.call({
      type: 'bot_action',
      state,
      difficulty,
      heroProfile,
      exploitStrength,
    });
    if (res.ok && res.type === 'bot_action') return res.action;
    throw new Error('Unexpected worker response');
  }

  async analyzeSpot(
    state: HandState,
    heroSeat: SeatIndex,
    options: {
      iterations?: number;
      mode?: CoachMode;
      villainProfile?: OpponentProfile;
    } = {},
  ): Promise<CoachAnalysis | null> {
    const res = await this.call({
      type: 'analyze_spot',
      state,
      heroSeat,
      iterations: options.iterations ?? 20000,
      mode: options.mode ?? 'gto',
      villainProfile: options.villainProfile,
    });
    if (res.ok && res.type === 'analyze_spot') return res.analysis;
    return null;
  }

  async generateSpot(
    category: SpotCategory,
    seed?: number,
    filter?: SpotFilter,
  ): Promise<TrainingSpot> {
    const res = await this.call({ type: 'generate_spot', category, filter, seed });
    if (res.ok && res.type === 'generate_spot') return res.spot;
    throw new Error('Unexpected worker response');
  }

  async solveSubgame(request: SubgameSolveRequest): Promise<SubgameSolution> {
    const res = await this.call({ type: 'solve_subgame', request });
    if (res.ok && res.type === 'solve_subgame') return res.solution;
    throw new Error('Unexpected worker response');
  }

  async getRunoutHeatmap(
    state: HandState,
    heroSeat: SeatIndex,
    mode: 'hero' | 'range' = 'hero',
  ): Promise<RunoutHeatmapResult | null> {
    const res = await this.call({ type: 'runout_heatmap', state, heroSeat, mode });
    if (res.ok && res.type === 'runout_heatmap') return res.heatmap;
    return null;
  }

  async auditHand(savedHand: SavedHand): Promise<HandAuditItem[]> {
    const res = await this.call({ type: 'audit_hand', savedHand });
    if (res.ok && res.type === 'audit_hand') return res.items;
    return [];
  }
}

export const engineClient = new EngineClient();
