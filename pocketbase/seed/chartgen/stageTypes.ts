import type { Touch } from './stageTexture.js';
import type { ChartEvent, EventAttack } from './beatGrid.js';
import type { Phrase } from './phrasePlan.js';

export type StageTheme = 'pulse' | 'lyric' | 'bass' | 'spark' | 'flow' | 'swing';
export type StageShape =
  'stair' | 'orbit' | 'pedal' | 'reply' | 'cascade' | 'trill' | 'lift' | 'break';
export interface StageHit {
  readonly touch?: Touch;
  readonly timeMs: number;
  readonly event: ChartEvent;
  readonly attack: EventAttack;
  readonly phrase: Phrase;
  readonly energy: number;
  readonly theme: StageTheme;
  readonly shape: StageShape;
  readonly hook: string;
  readonly motifSlot: string | null;
  readonly step: number;
  readonly groupLength: number;
  readonly response: number;
  readonly chord: EventAttack | null;
}
