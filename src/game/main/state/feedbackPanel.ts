import type { FeedbackKind } from '../../../data/feedback.js';

export type FeedbackPhase = 'editing' | 'sending' | 'failed';

export type FeedbackPanel =
  | {
      readonly kind: 'closed';
      readonly selectedKind: FeedbackKind | null;
      readonly body: string;
    }
  | {
      readonly kind: 'open';
      readonly selectedKind: FeedbackKind | null;
      readonly body: string;
      readonly phase: FeedbackPhase;
    };

export const CLOSED_FEEDBACK_PANEL: FeedbackPanel = {
  kind: 'closed',
  selectedKind: null,
  body: '',
};

export function openFeedbackDraft(panel: FeedbackPanel): FeedbackPanel {
  return {
    kind: 'open',
    selectedKind: panel.selectedKind,
    body: panel.body,
    phase: 'editing',
  };
}

export function closeFeedbackDraft(panel: FeedbackPanel): FeedbackPanel {
  return {
    kind: 'closed',
    selectedKind: panel.selectedKind,
    body: panel.body,
  };
}

export interface FeedbackSending {
  readonly kind: FeedbackKind;
  readonly body: string;
}

function editedPhase(phase: FeedbackPhase): FeedbackPhase {
  return phase === 'failed' ? 'editing' : phase;
}

export function pickFeedbackKind(panel: FeedbackPanel, kind: FeedbackKind): FeedbackPanel {
  if (panel.kind !== 'open') {
    return panel;
  }
  return {
    ...panel,
    selectedKind: panel.selectedKind === kind ? null : kind,
    phase: editedPhase(panel.phase),
  };
}

export function changeFeedbackBody(panel: FeedbackPanel, body: string): FeedbackPanel {
  if (panel.kind !== 'open' || panel.body === body) {
    return panel;
  }
  return {
    ...panel,
    body,
    phase: editedPhase(panel.phase),
  };
}

export function canSendFeedback(panel: FeedbackPanel): boolean {
  return panel.kind === 'open' && panel.phase !== 'sending' && panel.body.trim() !== '';
}

export function startFeedbackSend(panel: FeedbackPanel): {
  readonly panel: FeedbackPanel;
  readonly sending: FeedbackSending | null;
} {
  if (panel.kind !== 'open' || !canSendFeedback(panel)) {
    return {
      panel,
      sending: null,
    };
  }
  return {
    panel: {
      ...panel,
      phase: 'sending',
    },
    sending: {
      kind: panel.selectedKind ?? 'other',
      body: panel.body,
    },
  };
}

export function failFeedbackSend(panel: FeedbackPanel): FeedbackPanel {
  return isFeedbackSending(panel)
    ? {
        ...panel,
        phase: 'failed',
      }
    : panel;
}

export function isFeedbackSending(
  panel: FeedbackPanel,
): panel is Extract<FeedbackPanel, { readonly kind: 'open' }> & { readonly phase: 'sending' } {
  return panel.kind === 'open' && panel.phase === 'sending';
}
