import { requireDefined } from '../../../src/invariant.js';

export type VariantName = 'baseline' | 'dsp' | 'hybrid' | 'model';

export interface VariantCandidate {
  readonly name: VariantName;
  readonly droppedCoreCount: number;
  readonly lineKeep: number;
  readonly fastSameHandCount: number;
  readonly quickJackCount: number;
}

const TIE_ORDER: readonly VariantName[] = ['hybrid', 'dsp', 'model'];

export function chooseVariant(candidates: readonly VariantCandidate[]): VariantName {
  const planned = candidates.filter((candidate) => candidate.name !== 'baseline');
  return requireDefined(
    planned.toSorted(
      (a, b) =>
        a.droppedCoreCount - b.droppedCoreCount ||
        b.lineKeep - a.lineKeep ||
        a.fastSameHandCount + a.quickJackCount - (b.fastSameHandCount + b.quickJackCount) ||
        TIE_ORDER.indexOf(a.name) - TIE_ORDER.indexOf(b.name),
    )[0] ?? candidates[0],
    'No valid chart variant to choose',
  ).name;
}
