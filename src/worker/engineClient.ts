import { chooseBotAction } from '../engine/ai';
import { analyzeSpot, auditPlayerAction } from '../engine/coach';
import type { CoachAnalysis } from '../engine/coach';
import { replayHandToAction } from '../engine/game';
import { generateTrainingSpot } from '../engine/spots';
import type { SpotCategory, TrainingSpot } from '../engine/spots';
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
        // Fallback cleanly to main thread if worker fails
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
      return Promise.resolve(this.runOnMainThread({ ...req, id } as WorkerRequest));
    }
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      w.postMessage({ ...req, id });
    });
  }

  private runOnMainThread(req: WorkerRequest): WorkerResponse {
    if (req.type === 'bot_action') {
      return {
        id: req.id,
        ok: true,
        type: 'bot_action',
        action: chooseBotAction(req.state, req.difficulty),
      };
    }
    if (req.type === 'analyze_spot') {
      return {
        id: req.id,
        ok: true,
        type: 'analyze_spot',
        analysis: analyzeSpot(req.state, req.heroSeat, { iterations: req.iterations }),
      };
    }
    if (req.type === 'generate_spot') {
      return {
        id: req.id,
        ok: true,
        type: 'generate_spot',
        spot: generateTrainingSpot(req.category, req.seed),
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
      const analysis = analyzeSpot(preState, req.savedHand.heroSeat, { iterations: 260 });
      if (!analysis) continue;
      const audit = auditPlayerAction(analysis, {
        type: rec.type as PlayerAction['type'],
        streetTotal: rec.streetTotal,
      });
      items.push({ actionIndex: i, street: rec.street, chosenType: rec.type, analysis, audit });
    }
    return { id: req.id, ok: true, type: 'audit_hand', items };
  }

  async getBotAction(state: HandState, difficulty: BotDifficulty): Promise<PlayerAction> {
    const res = await this.call({ type: 'bot_action', state, difficulty });
    if (res.ok && res.type === 'bot_action') return res.action;
    throw new Error('Unexpected worker response');
  }

  async analyzeSpot(
    state: HandState,
    heroSeat: SeatIndex,
    iterations = 550,
  ): Promise<CoachAnalysis | null> {
    const res = await this.call({ type: 'analyze_spot', state, heroSeat, iterations });
    if (res.ok && res.type === 'analyze_spot') return res.analysis;
    return null;
  }

  async generateSpot(category: SpotCategory, seed?: number): Promise<TrainingSpot> {
    const res = await this.call({ type: 'generate_spot', category, seed });
    if (res.ok && res.type === 'generate_spot') return res.spot;
    throw new Error('Unexpected worker response');
  }

  async auditHand(savedHand: SavedHand): Promise<HandAuditItem[]> {
    const res = await this.call({ type: 'audit_hand', savedHand });
    if (res.ok && res.type === 'audit_hand') return res.items;
    return [];
  }
}

export const engineClient = new EngineClient();
