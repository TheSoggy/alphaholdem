import { chooseBotAction } from '../engine/ai';
import { analyzeSpot, auditPlayerAction } from '../engine/coach';
import type { ActionAudit, CoachAnalysis } from '../engine/coach';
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

export type WorkerRequest =
  | {
      id: number;
      type: 'bot_action';
      state: HandState;
      difficulty: BotDifficulty;
    }
  | {
      id: number;
      type: 'analyze_spot';
      state: HandState;
      heroSeat: SeatIndex;
      iterations?: number;
    }
  | {
      id: number;
      type: 'generate_spot';
      category: SpotCategory;
      seed?: number;
    }
  | {
      id: number;
      type: 'audit_hand';
      savedHand: SavedHand;
    };

export interface HandAuditItem {
  actionIndex: number; // 0-based index into decision actions (excluding posts)
  street: string;
  chosenType: string;
  analysis: CoachAnalysis;
  audit: ActionAudit;
}

export type WorkerResponse =
  | { id: number; ok: true; type: 'bot_action'; action: PlayerAction }
  | { id: number; ok: true; type: 'analyze_spot'; analysis: CoachAnalysis | null }
  | { id: number; ok: true; type: 'generate_spot'; spot: TrainingSpot }
  | { id: number; ok: true; type: 'audit_hand'; items: HandAuditItem[] }
  | { id: number; ok: false; error: string };

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    if (req.type === 'bot_action') {
      const action = chooseBotAction(req.state, req.difficulty);
      const res: WorkerResponse = { id: req.id, ok: true, type: 'bot_action', action };
      self.postMessage(res);
    } else if (req.type === 'analyze_spot') {
      const analysis = analyzeSpot(req.state, req.heroSeat, {
        iterations: req.iterations ?? 550,
      });
      const res: WorkerResponse = { id: req.id, ok: true, type: 'analyze_spot', analysis };
      self.postMessage(res);
    } else if (req.type === 'generate_spot') {
      const spot = generateTrainingSpot(req.category, req.seed);
      const res: WorkerResponse = { id: req.id, ok: true, type: 'generate_spot', spot };
      self.postMessage(res);
    } else if (req.type === 'audit_hand') {
      const items: HandAuditItem[] = [];
      const decisions = req.savedHand.actions.filter(
        (a) => a.type !== 'post_sb' && a.type !== 'post_bb',
      );
      for (let i = 0; i < decisions.length; i++) {
        const rec = decisions[i];
        if (rec.seat !== req.savedHand.heroSeat) continue;
        const preState = replayHandToAction(req.savedHand, i);
        const analysis = analyzeSpot(preState, req.savedHand.heroSeat, { iterations: 320 });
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
