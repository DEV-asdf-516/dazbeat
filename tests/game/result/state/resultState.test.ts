import { describe, expect, it } from 'vitest';
import type { ChartRef, Song } from '../../../../src/data/songs.js';
import type {
  AchievementId,
  NamedAchievementDefinition,
} from '../../../../src/data/achievements.js';
import {
  applyRankingSubmission,
  createResultState,
  dismissToast,
  getChangedRegions,
  getRetryTabAppearance,
  getToastChanges,
  hoverDifficulty,
  hoverResultButton,
  hoverToastClose,
  moveResultFocus,
  pressResultButton,
  removeToast,
  selectRetryDifficulty,
  stepRetryChart,
  unhoverDifficulty,
} from '../../../../src/game/result/state/resultState.js';
import type { ResultState } from '../../../../src/game/result/state/resultState.js';

const SONG: Song = {
  id: 'easy-hard',
  title: 'easy-hard',
  category: 'original',
  youtubeVideoId: 'aaaaaaaaaaa',
  jacketUrl: 'http://pb.test/api/files/songs/easy-hard/jacket.png',
  accentColor: 0xffffff,
  constellation: 'gemini',
  gameStartMs: 0,
  gameEndMs: 30000,
  charts: {
    4: {
      easy: {
        id: 'easy.json',
        level: 1,
      },
      hard: {
        id: 'hard.json',
        level: 1,
      },
      expert: {
        id: 'expert.json',
        level: 1,
      },
    },
  },
};

function chartOf(difficulty: ChartRef['difficulty'], chartId: string): ChartRef {
  return {
    song: SONG,
    laneCount: 4,
    difficulty,
    chartId,
    level: 1,
  };
}

describe('selectRetryDifficulty', () => {
  it('keeps the same state for the selected difficulty', () => {
    const state = createResultState(chartOf('easy', 'easy.json'), { kind: 'none' }, true);

    expect(selectRetryDifficulty(state, 'easy')).toBe(state);
  });

  it('keeps the same state for a difficulty without a chart', () => {
    const state = createResultState(chartOf('easy', 'easy.json'), { kind: 'none' }, true);

    expect(selectRetryDifficulty(state, 'normal')).toBe(state);
  });

  it('switches to the chart of another difficulty', () => {
    const state = createResultState(chartOf('easy', 'easy.json'), { kind: 'none' }, true);

    expect(selectRetryDifficulty(state, 'hard').retryChart).toEqual(chartOf('hard', 'hard.json'));
  });
});

describe('stepRetryChart', () => {
  it('moves to the next and previous difficulty with a chart', () => {
    const state = createResultState(chartOf('easy', 'easy.json'), { kind: 'none' }, true);
    const next = stepRetryChart(state, 'next');

    expect(next.retryChart).toEqual(chartOf('hard', 'hard.json'));
    expect(stepRetryChart(next, 'previous').retryChart).toEqual(chartOf('easy', 'easy.json'));
  });

  it('keeps the same state at either end', () => {
    const first = createResultState(chartOf('easy', 'easy.json'), { kind: 'none' }, true);
    const last = createResultState(chartOf('expert', 'expert.json'), { kind: 'none' }, true);

    expect(stepRetryChart(first, 'previous')).toBe(first);
    expect(stepRetryChart(last, 'next')).toBe(last);
  });
});

describe('getRetryTabAppearance', () => {
  it('reads selection, chart availability and hover', () => {
    const state = createResultState(chartOf('easy', 'easy.json'), { kind: 'none' }, true);

    expect(getRetryTabAppearance(state, 'easy')).toBe('selected');
    expect(getRetryTabAppearance(state, 'normal')).toBe('disabled');
    expect(getRetryTabAppearance(hoverDifficulty(state, 'normal'), 'normal')).toBe('disabled');
    expect(getRetryTabAppearance(hoverDifficulty(state, 'hard'), 'hard')).toBe('emphasized');
    expect(getRetryTabAppearance(state, 'hard')).toBe('normal');
  });
});

describe('hover', () => {
  it('keeps the same state when hovering the hovered difficulty again', () => {
    const hovered = hoverDifficulty(
      createResultState(chartOf('easy', 'easy.json'), { kind: 'none' }, true),
      'hard',
    );

    expect(hoverDifficulty(hovered, 'hard')).toBe(hovered);
  });

  it('clears hover only for the hovered difficulty', () => {
    const hovered = hoverDifficulty(
      createResultState(chartOf('easy', 'easy.json'), { kind: 'none' }, true),
      'hard',
    );

    expect(unhoverDifficulty(hovered, 'expert')).toBe(hovered);
    expect(unhoverDifficulty(hovered, 'hard').hover).toBeNull();
  });
});

function achievementOf(id: AchievementId): NamedAchievementDefinition {
  return {
    id,
    set: 'rhythm',
    category: 'play',
    rule: {
      kind: 'plays',
      target: 1,
    },
    isRetired: false,
    names: {
      ko: id,
      ja: id,
      en: id,
    },
  };
}
const FIRST_FINISH = achievementOf('FIRST_FINISH');
const FIRST_CLEAR = achievementOf('FIRST_CLEAR');

function receiveAchievements(
  state: ResultState,
  newAchievements: readonly NamedAchievementDefinition[],
): ResultState {
  return applyRankingSubmission(state, {
    kind: 'saved',
    play: {
      score: 0,
      accuracy: 0,
      maxCombo: 0,
      review: {
        kind: 'approved',
        ranking: null,
      },
      newAchievements,
    },
  });
}

describe('getChangedRegions', () => {
  const state = createResultState(chartOf('easy', 'easy.json'), { kind: 'none' }, true);

  it('redraws only the controls when only the controls open', () => {
    expect(
      getChangedRegions(state, {
        ...state,
        controls: 'open',
      }),
    ).toEqual(['controls']);
  });

  it('redraws every button and plays the focus motion for the first render', () => {
    expect(getChangedRegions(null, state)).toEqual([
      'tabs',
      'retryButton',
      'songSelectButton',
      'toasts',
      'toastClose',
      'controls',
      'controlsEntry',
      'accountButton',
      'controlsClose',
      'controlsHelpCard',
      'controlsHelpButton',
      'rankingNotice',
      'rankingNoticeButtons',
      'guestNotice',
      'guestNoticeButtons',
      'recordStatus',
      'signInFailure',
      'signInFailureButtons',
      'menuFocusMotion',
    ]);
  });

  it('redraws only the tabs for a difficulty hover', () => {
    expect(getChangedRegions(state, hoverDifficulty(state, 'hard'))).toEqual(['tabs']);
  });

  it('redraws the focused buttons and plays the focus motion when the focus moves', () => {
    expect(getChangedRegions(state, moveResultFocus(state, 'next'))).toEqual([
      'retryButton',
      'songSelectButton',
      'menuFocusMotion',
    ]);
  });

  it('redraws only the hovered button when the button hover changes', () => {
    const hovered = hoverResultButton(state, 'retry');

    expect(getChangedRegions(state, hovered)).toEqual(['retryButton']);
    expect(getChangedRegions(hovered, pressResultButton(hovered, 'retry'))).toEqual([
      'retryButton',
    ]);
    expect(getChangedRegions(hovered, hoverResultButton(hovered, 'songSelect'))).toEqual([
      'retryButton',
      'songSelectButton',
    ]);
  });

  it('redraws only the record status when only the record status changes', () => {
    const checking = createResultState(
      chartOf('easy', 'easy.json'),
      {
        kind: 'submitted',
        submission: new Promise(() => undefined),
      },
      true,
    );
    const answered = applyRankingSubmission(checking, {
      kind: 'saved',
      play: {
        score: 0,
        accuracy: 0,
        maxCombo: 0,
        review: {
          kind: 'approved',
          ranking: null,
        },
        newAchievements: [],
      },
    });

    expect(getChangedRegions(checking, answered)).toEqual(['recordStatus']);
    expect(getChangedRegions(answered, hoverDifficulty(answered, 'hard'))).toEqual(['tabs']);
  });

  it('redraws the toasts when the queue changes', () => {
    expect(getChangedRegions(state, receiveAchievements(state, [FIRST_FINISH]))).toEqual([
      'toasts',
      'toastClose',
    ]);
  });
});

describe('getToastChanges', () => {
  const state = createResultState(chartOf('easy', 'easy.json'), { kind: 'none' }, true);

  it('reports entered toasts and the toasts moved by a removal', () => {
    const received = receiveAchievements(state, [
      FIRST_FINISH,
      FIRST_CLEAR,
      achievementOf('PLAY_3'),
      achievementOf('PLAY_10'),
    ]);
    const leaving = dismissToast(received, 0);
    const removed = removeToast(leaving, 0);

    expect(getToastChanges(state, received)).toEqual({
      entered: received.toasts.shown,
      moved: [],
      leaving: [],
    });
    expect(getToastChanges(leaving, removed)).toEqual({
      entered: [removed.toasts.shown[2]],
      moved: [removed.toasts.shown[0], removed.toasts.shown[1]],
      leaving: [],
    });
  });

  it('reports leaving toasts once', () => {
    const shown = receiveAchievements(state, [FIRST_FINISH]);
    const leaving = dismissToast(shown, 0);

    expect(getToastChanges(shown, leaving)).toEqual({
      entered: [],
      moved: [],
      leaving: [0],
    });
    expect(dismissToast(leaving, 0)).toBe(leaving);
  });

  it('releases the close hover of a removed toast', () => {
    const hovered = hoverToastClose(receiveAchievements(state, [FIRST_FINISH]), 0);

    expect(removeToast(dismissToast(hovered, 0), 0).hover).toBeNull();
  });
});
