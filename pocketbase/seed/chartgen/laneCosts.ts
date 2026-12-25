import type { Lane } from '../../../src/rhythm/types.js';
import { type LaneCosts } from './laneSearchTypes.js';

const COST_TIERS: readonly (keyof LaneCosts)[] = [
  'coreLoss',
  'noteLoss',
  'lostEvidence',
  'replan',
  'moved',
  'balanced',
  'preference',
  'travel',
];

export const ZERO_COSTS: LaneCosts = {
  coreLoss: 0,
  noteLoss: 0,
  lostEvidence: 0,
  replan: 0,
  moved: 0,
  balanced: 0,
  preference: 0,
  travel: 0,
};

export function compareCosts(a: LaneCosts, b: LaneCosts): number {
  for (const tier of COST_TIERS) {
    if (a[tier] !== b[tier]) {
      return a[tier] - b[tier];
    }
  }
  return 0;
}

export function addCosts(a: LaneCosts, b: LaneCosts): LaneCosts {
  return {
    coreLoss: a.coreLoss + b.coreLoss,
    noteLoss: a.noteLoss + b.noteLoss,
    lostEvidence: a.lostEvidence + b.lostEvidence,
    replan: a.replan + b.replan,
    moved: a.moved + b.moved,
    balanced: a.balanced + b.balanced,
    preference: a.preference + b.preference,
    travel: a.travel + b.travel,
  };
}

export function isSameLaneSet(a: readonly Lane[], b: readonly Lane[]): boolean {
  return a.length === b.length && a.every((lane) => b.includes(lane));
}
