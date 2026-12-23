import { chooseBotAction } from '../engine/ai';
import { analyzeSpot, auditPlayerAction } from '../engine/coach';
import type { ActionAudit, CoachAnalysis, CoachMode } from '../engine/coach';
import type { OpponentProfile } from '../engine/exploiter';
import { replayHandToAction } from '../engine/game';
import { ensureModelForDepth, ensureModelsLoaded, getLoadedModelTags } from '../engine/nn';
import { computeRunoutHeatmap } from '../engine/runouts';
import type { RunoutHeatmapMode, RunoutHeatmapResult } from '../engine/runouts';
import { generateTrainingSpot } from '../engine/spots';
import type { SpotCategory, SpotFilter, TrainingSpot } from '../engine/spots';
import { solvePostflopSubgame } from '../engine/subgameCfr';
import type { SubgameSolution, SubgameSolveRequest } from '../engine/subgameCfr';
import { ensureWasmCfrLoaded } from '../engine/wasmCfr';
import type {
  BotDifficulty,
  HandState,
  PlayerAction,
  SavedHand,
  SeatIndex,
} from '../engine/types';

export type WorkerRequest =
  | { id: number; type: 'init_models'; baseUrl: string }
  | {
      id: number;
      type: 'bot_action';
      state: HandState;
      difficulty: BotDifficulty;
      heroProfile?: OpponentProfile;
      exploitStrength?: number;
    }
  | {
      id: number;
      type: 'analyze_spot';
      state: HandState;
      heroSeat: SeatIndex;
      iterations?: number;
      mode?: CoachMode;
      villainProfile?: OpponentProfile;
    }
  | {
      id: number;
      type: 'generate_spot';
      category: SpotCategory;
      filter?: SpotFilter;
      seed?: number;
    }
  | {
      id: number;
      type: 'audit_hand';
      savedHand: SavedHand;
    }
  | {
      id: number;
      type: 'solve_subgame';
      request: SubgameSolveRequest;
    }
  | {
      id: number;
      type: 'runout_heatmap';
      state: HandState;
      heroSeat: SeatIndex;
      mode?: RunoutHeatmapMode;
    };

export interface HandAuditItem {
  actionIndex: number;
  street: string;
  chosenType: string;
  analysis: CoachAnalysis;
  audit: ActionAudit;
}

export type WorkerResponse =
  | { id: number; ok: true; type: 'init_models'; loaded: ('25bb' | '50bb' | '100bb' | '200bb')[] }
  | { id: number; ok: true; type: 'bot_action'; action: PlayerAction }
  | { id: number; ok: true; type: 'analyze_spot'; analysis: CoachAnalysis | null }
  | { id: number; ok: true; type: 'generate_spot'; spot: TrainingSpot }
  | { id: number; ok: true; type: 'audit_hand'; items: HandAuditItem[] }
  | { id: number; ok: true; type: 'solve_subgame'; solution: SubgameSolution }
  | { id: number; ok: true; type: 'runout_heatmap'; heatmap: RunoutHeatmapResult | null }
  | { id: number; ok: false; error: string };

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'init_models') {
      // Load 100bb eagerly on startup + native WASM CFR+ kernel (~2.2 KB) in parallel!
      const wasmBase = req.baseUrl.replace(/\/models\/?$/, '/wasm');
      const [loaded] = await Promise.all([
        ensureModelsLoaded(req.baseUrl, ['100bb']),
        ensureWasmCfrLoaded(wasmBase),
      ]);
      const res: WorkerResponse = { id: req.id, ok: true, type: 'init_models', loaded };
      self.postMessage(res);
      return;
    }
    if (req.type === 'bot_action') {
      const effBB =
        Math.min(req.state.startingStacks[0], req.state.startingStacks[1]) /
        Math.max(1, req.state.bigBlind);
      await ensureModelForDepth(effBB);
      const action = chooseBotAction(req.state, {
        difficulty: req.difficulty,
        heroProfile: req.heroProfile,
        exploitStrength: req.exploitStrength,
      });
      const res: WorkerResponse = { id: req.id, ok: true, type: 'bot_action', action };
      self.postMessage(res);
    } else if (req.type === 'analyze_spot') {
      const effBB =
        Math.min(req.state.startingStacks[0], req.state.startingStacks[1]) /
        Math.max(1, req.state.bigBlind);
      await ensureModelForDepth(effBB);
      const analysis = analyzeSpot(req.state, req.heroSeat, {
        iterations: req.iterations ?? 20000,
        mode: req.mode ?? 'gto',
        villainProfile: req.villainProfile,
      });
      const res: WorkerResponse = { id: req.id, ok: true, type: 'analyze_spot', analysis };
      self.postMessage(res);
    } else if (req.type === 'generate_spot') {
      if (req.filter?.stackDepth && req.filter.stackDepth !== 'all') {
        await ensureModelForDepth(req.filter.stackDepth);
      }
      const spot = generateTrainingSpot(req.filter ?? req.category, req.seed);
      const res: WorkerResponse = { id: req.id, ok: true, type: 'generate_spot', spot };
      self.postMessage(res);
    } else if (req.type === 'solve_subgame') {
      const solution = solvePostflopSubgame(req.request);
      const res: WorkerResponse = { id: req.id, ok: true, type: 'solve_subgame', solution };
      self.postMessage(res);
    } else if (req.type === 'runout_heatmap') {
      const heatmap = computeRunoutHeatmap(req.state, req.heroSeat, req.mode ?? 'hero');
      const res: WorkerResponse = { id: req.id, ok: true, type: 'runout_heatmap', heatmap };
      self.postMessage(res);
    } else if (req.type === 'audit_hand') {
      const effBB =
        Math.min(req.savedHand.startingStacks[0], req.savedHand.startingStacks[1]) /
        Math.max(1, req.savedHand.bigBlind);
      await ensureModelForDepth(effBB);
      const items: HandAuditItem[] = [];
      const decisions = req.savedHand.actions.filter(
        (a) => a.type !== 'post_sb' && a.type !== 'post_bb',
      );
      for (let i = 0; i < decisions.length; i++) {
        const rec = decisions[i];
        if (rec.seat !== req.savedHand.heroSeat) continue;
        const preState = replayHandToAction(req.savedHand, i);
        const analysis = analyzeSpot(preState, req.savedHand.heroSeat, { iterations: 8000 });
        if (!analysis) continue;
        const audit = auditPlayerAction(analysis, {
          type: rec.type as PlayerAction['type'],
          streetTotal: rec.streetTotal,
        });
        items.push({
          actionIndex: i,
          street: rec.street,
          chosenType: rec.type,
          analysis,
          audit,
        });
      }
      const res: WorkerResponse = { id: req.id, ok: true, type: 'audit_hand', items };
      self.postMessage(res);
    }
  } catch (err) {
    const res: WorkerResponse = {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(res);
  }
};

// Keep TS happy about getLoadedModelTags export usage if needed
void getLoadedModelTags;
