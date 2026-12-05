import { describe, expect, it, vi } from 'vitest';
import { AccountRejoinBlockedError } from '../../../src/data/account.js';
import type { AuthUser } from '../../../src/data/account.js';
import { parseNickname } from '../../../src/data/nickname.js';
import type { Language } from '../../../src/i18n/language.js';
import { SettingsController } from '../../../src/game/settings/SettingsController.js';
import type { SettingsRow } from '../../../src/game/settings/state/settingsAdjust.js';
import {
  getKeyBoxButton,
  getMuteButton,
  getShownSettings,
  getStepButton,
} from '../../../src/game/settings/state/settingsEditorState.js';
import type {
  SettingsButton,
  SettingsEditorState,
} from '../../../src/game/settings/state/settingsEditorState.js';
import { requireDefined } from '../../../src/invariant.js';
import { DEFAULT_SETTINGS } from '../../../src/storage/settings.js';
import type { Settings } from '../../../src/storage/settings.js';
import type { SoundEffect } from '../../../src/game/ui/view/soundEffects.js';

// 0: 배경음 볼륨, 1~2: 키 lane 0~1, 3: 언어, 4: 효과음 볼륨
const ROWS: readonly SettingsRow[] = [
  {
    kind: 'volume',
    field: 'backgroundVolume',
  },
  {
    kind: 'key',
    lane: 0,
  },
  {
    kind: 'key',
    lane: 1,
  },
  { kind: 'language' },
  {
    kind: 'volume',
    field: 'effectVolume',
  },
  { kind: 'scrollSpeedUnit' },
  { kind: 'scrollSpeed' },
];
const VOLUME_INDEX = 0;
const KEY_INDEX = 1;
const LANGUAGE_INDEX = 3;
const EFFECT_VOLUME_INDEX = 4;
const SPEED_UNIT_INDEX = 5;
const SPEED_INDEX = 6;
const DEFAULT_SPEED_PROGRESS = 1 / 3;

interface Pending<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function pending<T>(): Pending<T> {
  let resolve: (value: T) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return {
    promise,
    resolve,
    reject,
  };
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const USER: AuthUser = {
  id: 'user1',
  email: 'player@example.com',
  nickname: requireDefined(parseNickname('Star'), 'Invalid test nickname', 'Star'),
  isEditor: false,
  featuredAchievement: null,
};

type Event =
  | { readonly kind: 'save'; readonly settings: Settings }
  | { readonly kind: 'sound'; readonly sound: SoundEffect; readonly settings: Settings }
  | {
      readonly kind: 'render';
      readonly previous: SettingsEditorState | null;
      readonly next: SettingsEditorState;
    };

interface Harness {
  readonly controller: SettingsController;
  readonly events: Event[];
  readonly languageChanges: { readonly language: Language; readonly response: Pending<void> }[];
  readonly backgroundVolumes: Settings[];
  failSave(): void;
  leaveCount(): number;
  profileOpenCount(): number;
  signInCount(): number;
  accountRenderCount(): number;
  clickSoundCount(): number;
  closeSoundCount(): number;
  renders(): Extract<Event, { kind: 'render' }>[];
  lastRender(): Extract<Event, { kind: 'render' }>;
}

function createHarness(
  signIn: () => Promise<AuthUser | null> = () => Promise.resolve(null),
): Harness {
  let profileOpenCount = 0;
  let signInCount = 0;
  let accountRenderCount = 0;
  const events: Event[] = [];
  const languageChanges: { language: Language; response: Pending<void> }[] = [];
  const backgroundVolumes: Settings[] = [];
  let isSaveFailing = false;
  let leaveCount = 0;
  const controller = new SettingsController(
    {
      save: {
        saveSettings: (settings) => {
          if (isSaveFailing) {
            throw new Error('Storage is full');
          }
          events.push({
            kind: 'save',
            settings,
          });
        },
      },
      changeLanguage: (language) => {
        const response = pending<void>();
        languageChanges.push({
          language,
          response,
        });
        return response.promise;
      },
      signIn: () => {
        signInCount += 1;
        return signIn();
      },
    },
    {
      render: (previous, next) =>
        events.push({
          kind: 'render',
          previous,
          next,
        }),
      playSound: (sound, settings) =>
        events.push({
          kind: 'sound',
          sound,
          settings,
        }),
      setBackgroundVolume: (settings) => backgroundVolumes.push(settings),
      leave: () => {
        leaveCount += 1;
      },
      openProfile: () => {
        profileOpenCount += 1;
      },
      renderAccount: () => {
        accountRenderCount += 1;
      },
    },
    ROWS,
    DEFAULT_SETTINGS,
    'ko',
  );
  controller.start();
  const renders = () =>
    events.filter((event): event is Extract<Event, { kind: 'render' }> => event.kind === 'render');
  return {
    controller,
    events,
    languageChanges,
    backgroundVolumes,
    failSave: () => {
      isSaveFailing = true;
    },
    leaveCount: () => leaveCount,
    profileOpenCount: () => profileOpenCount,
    signInCount: () => signInCount,
    accountRenderCount: () => accountRenderCount,
    clickSoundCount: () => countSounds(events, 'click'),
    closeSoundCount: () => countSounds(events, 'close'),
    renders,
    lastRender: () => requireDefined(renders().at(-1), 'Missing render', events.length),
  };
}

function countSounds(events: readonly Event[], sound: SoundEffect): number {
  return events.filter((event) => event.kind === 'sound' && event.sound === sound).length;
}

function kinds(events: readonly Event[]): string[] {
  return events.map(({ kind }) => kind);
}

function click(harness: Harness, button: SettingsButton): void {
  harness.controller.pointerDown(button);
  harness.controller.pointerUp(button);
}

describe('SettingsController', () => {
  it('renders the first state once without saving or sounds', () => {
    const harness = createHarness();

    expect(kinds(harness.events)).toEqual(['render']);
    expect(harness.lastRender().previous).toBeNull();
  });

  it('only renders when the hover changes', () => {
    const harness = createHarness();

    harness.controller.hoverRow(KEY_INDEX);

    expect(kinds(harness.events)).toEqual(['render', 'render']);
    expect(harness.languageChanges).toEqual([]);
  });

  it('saves, plays the focus sound with the next settings and renders when another row is adjusted', () => {
    const harness = createHarness();
    harness.controller.handleMenuKey('down');
    harness.events.length = 0;

    click(harness, getStepButton(VOLUME_INDEX, 'previous'));

    expect(kinds(harness.events)).toEqual(['render', 'save', 'sound', 'sound', 'render']);
    const sound = requireDefined(harness.events[2], 'Missing focus sound', 2);
    expect(sound.kind === 'sound' && sound.sound).toBe('menuFocus');
    expect(sound.kind === 'sound' && sound.settings.backgroundVolume).toBe(0.9);
  });

  it('saves and renders with only the click sound when the focused row is adjusted', () => {
    const harness = createHarness();

    click(harness, getStepButton(VOLUME_INDEX, 'previous'));

    expect(kinds(harness.events)).toEqual(['render', 'render', 'save', 'sound', 'render']);
    expect(harness.clickSoundCount()).toBe(1);
  });

  it('applies the background volume right away when it changes', () => {
    const harness = createHarness();

    click(harness, getStepButton(VOLUME_INDEX, 'previous'));

    expect(harness.backgroundVolumes.map(({ backgroundVolume }) => backgroundVolume)).toEqual([
      0.9,
    ]);
  });

  it('leaves the background volume alone when another setting changes', () => {
    const harness = createHarness();

    click(harness, getStepButton(EFFECT_VOLUME_INDEX, 'previous'));
    click(harness, getStepButton(LANGUAGE_INDEX, 'next'));

    expect(harness.events.filter(({ kind }) => kind === 'save')).toHaveLength(2);
    expect(harness.backgroundVolumes).toEqual([]);
  });

  it('mutes a volume from its speaker and keeps the volume for when it is unmuted', () => {
    const harness = createHarness();

    click(harness, getMuteButton(VOLUME_INDEX));
    click(harness, getMuteButton(VOLUME_INDEX));

    expect(
      harness.events.flatMap((event) =>
        event.kind === 'save'
          ? [[event.settings.mutedVolumes, event.settings.backgroundVolume]]
          : [],
      ),
    ).toEqual([
      [['backgroundVolume'], 1],
      [[], 1],
    ]);
    expect(harness.backgroundVolumes.map(({ mutedVolumes }) => mutedVolumes)).toEqual([
      ['backgroundVolume'],
      [],
    ]);
  });

  it('toggles the mute of the focused volume row with confirm', () => {
    const harness = createHarness();
    harness.controller.pointRow(EFFECT_VOLUME_INDEX);

    harness.controller.handleMenuKey('confirm');

    expect(harness.lastRender().next.settings.mutedVolumes).toEqual(['effectVolume']);
    expect(harness.backgroundVolumes).toEqual([]);
  });

  it('unmutes a volume when it is adjusted', () => {
    const harness = createHarness();
    click(harness, getMuteButton(VOLUME_INDEX));

    click(harness, getStepButton(VOLUME_INDEX, 'previous'));

    const { settings } = harness.lastRender().next;
    expect(settings.mutedVolumes).toEqual([]);
    expect(settings.backgroundVolume).toBe(0.9);
  });

  it('does nothing when the setting cannot change further', () => {
    const harness = createHarness();

    click(harness, getStepButton(VOLUME_INDEX, 'next'));

    expect(kinds(harness.events)).toEqual(['render']);
  });

  it('changes the language and renders the displayed language when the change finishes', async () => {
    const harness = createHarness();

    click(harness, getStepButton(LANGUAGE_INDEX, 'next'));

    expect(harness.languageChanges.map(({ language }) => language)).toEqual(['ja']);
    expect(harness.lastRender().next.displayedLanguage).toBe('ko');
    const rendersBefore = harness.renders().length;

    requireDefined(harness.languageChanges[0], 'Missing language change', 0).response.resolve();
    await flush();

    expect(harness.renders()).toHaveLength(rendersBefore + 1);
    expect(harness.lastRender().next.displayedLanguage).toBe('ja');
  });

  it('does not render when the language change fails', async () => {
    const harness = createHarness();
    click(harness, getStepButton(LANGUAGE_INDEX, 'next'));
    const rendersBefore = harness.renders().length;

    requireDefined(harness.languageChanges[0], 'Missing language change', 0).response.reject(
      new Error('Failed to load messages'),
    );
    await flush();

    expect(harness.renders()).toHaveLength(rendersBefore);
  });

  it('does not render a language change that finishes after close', async () => {
    const harness = createHarness();
    click(harness, getStepButton(LANGUAGE_INDEX, 'next'));
    const rendersBefore = harness.renders().length;

    harness.controller.close();
    requireDefined(harness.languageChanges[0], 'Missing language change', 0).response.resolve();
    await flush();

    expect(harness.renders()).toHaveLength(rendersBefore);
  });

  it('renders even when saving throws', () => {
    const harness = createHarness();
    harness.failSave();

    click(harness, getStepButton(VOLUME_INDEX, 'previous'));

    expect(harness.renders()).toHaveLength(3);
    expect(harness.lastRender().next.settings.backgroundVolume).toBe(0.9);
  });

  it('saves a key pressed while waiting for a key', () => {
    const harness = createHarness();
    click(harness, getKeyBoxButton(KEY_INDEX));
    harness.events.length = 0;

    expect(
      harness.controller.captureKey({
        code: 'KeyA',
        repeat: false,
      }),
    ).toBe(true);

    expect(kinds(harness.events)).toEqual(['save', 'sound', 'render']);
  });

  it('only cancels waiting on a pointer action', () => {
    const harness = createHarness();
    click(harness, getKeyBoxButton(KEY_INDEX));
    harness.events.length = 0;

    click(harness, getStepButton(VOLUME_INDEX, 'previous'));

    expect(kinds(harness.events)).toEqual(['render', 'sound', 'render']);
    expect(harness.closeSoundCount()).toBe(1);
    expect(harness.lastRender().next.mode).toEqual({ kind: 'browsing' });
    expect(harness.lastRender().next.settings).toBe(DEFAULT_SETTINGS);
  });

  it('saves when the reset is accepted', () => {
    const harness = createHarness();
    click(harness, getStepButton(VOLUME_INDEX, 'previous'));
    click(harness, 'resetEntry');
    harness.events.length = 0;

    click(harness, 'resetAccept');

    expect(kinds(harness.events)).toEqual(['render', 'save', 'sound', 'render']);
  });

  it('leaves on back while browsing', () => {
    const harness = createHarness();

    harness.controller.handleMenuKey('back');

    expect(harness.leaveCount()).toBe(1);
  });

  it('cancels the prompt on back while asking', () => {
    const harness = createHarness();
    click(harness, getKeyBoxButton(KEY_INDEX));

    harness.controller.handleMenuKey('back');

    expect(harness.leaveCount()).toBe(0);
    expect(harness.lastRender().next.mode).toEqual({ kind: 'browsing' });
  });
});

const H_KEY = {
  code: 'KeyH',
  repeat: false,
};
const ESCAPE_KEY = {
  code: 'Escape',
  repeat: false,
};
const DOWN_KEY = {
  code: 'ArrowDown',
  repeat: false,
};

describe('SettingsController prompt sounds', () => {
  it('plays the click sound on opening a prompt and the close sound on cancelling it', () => {
    const harness = createHarness();

    click(harness, 'resetEntry');
    click(harness, 'resetCancel');
    harness.controller.pointRow(KEY_INDEX);
    harness.controller.handleMenuKey('confirm');
    harness.controller.captureKey({
      code: 'Escape',
      repeat: false,
    });

    expect(harness.clickSoundCount()).toBe(2);
    expect(harness.closeSoundCount()).toBe(2);
  });

  it('plays the click sound when a key binding or a reset changes the settings', () => {
    const harness = createHarness();
    harness.controller.pointRow(KEY_INDEX);
    harness.controller.handleMenuKey('confirm');

    harness.controller.captureKey({
      code: 'KeyZ',
      repeat: false,
    });
    click(harness, 'resetEntry');
    click(harness, 'resetAccept');

    expect(harness.clickSoundCount()).toBe(4);
    expect(harness.closeSoundCount()).toBe(0);
  });

  it('plays the click sound on H and the close sound on closing the controls or leaving', () => {
    const harness = createHarness();

    harness.controller.handleControlsKey(H_KEY);
    harness.controller.handleControlsKey(H_KEY);
    harness.controller.handleMenuKey('back');

    expect(harness.clickSoundCount()).toBe(1);
    expect(harness.closeSoundCount()).toBe(2);
    expect(harness.leaveCount()).toBe(1);
  });
});

describe('SettingsController key click sound', () => {
  it('plays the click sound when left, right or Enter changes the focused row', () => {
    const harness = createHarness();

    harness.controller.handleMenuKey('left');
    harness.controller.handleMenuKey('right');
    harness.controller.handleMenuKey('confirm');
    harness.controller.handleMenuKey('down');

    expect(harness.clickSoundCount()).toBe(3);
  });

  it('stays silent when the key changes nothing', () => {
    const harness = createHarness();
    harness.controller.handleMenuKey('right');
    harness.controller.handleMenuKey('down');

    harness.controller.handleMenuKey('left');
    harness.controller.handleMenuKey('right');

    expect(harness.lastRender().next.rowIndex).toBe(KEY_INDEX);
    expect(harness.clickSoundCount()).toBe(0);
  });
});

describe('SettingsController controls', () => {
  it('opens with H, closes with H and Esc, and blocks other keys while open', () => {
    const harness = createHarness();
    const isOpen = (): boolean => harness.lastRender().next.controls !== 'closed';

    expect(harness.controller.handleControlsKey(ESCAPE_KEY)).toBe(false);
    expect(harness.controller.handleControlsKey(H_KEY)).toBe(true);
    expect(isOpen()).toBe(true);
    expect(harness.controller.handleControlsKey(DOWN_KEY)).toBe(true);
    expect(harness.controller.handleControlsKey(H_KEY)).toBe(true);
    expect(isOpen()).toBe(false);
    harness.controller.handleControlsKey(H_KEY);
    expect(harness.controller.handleControlsKey(ESCAPE_KEY)).toBe(true);
    expect(isOpen()).toBe(false);
  });
});

describe('SettingsController button pointer', () => {
  it('runs the button once for over, down and up on it', () => {
    const harness = createHarness();

    harness.controller.pointerOver('back');
    harness.controller.pointerDown('back');
    harness.controller.pointerUp('back');
    harness.controller.pointerUp('back');

    expect(harness.leaveCount()).toBe(1);
  });

  it('neither changes the settings nor plays a sound for the input offset help', () => {
    const harness = createHarness();

    harness.controller.pointerOver('inputOffsetHelp');
    harness.controller.pointerDown('inputOffsetHelp');
    harness.controller.pointerUp('inputOffsetHelp');

    expect(harness.lastRender().next.settings).toBe(DEFAULT_SETTINGS);
    expect(harness.lastRender().next.mode).toEqual({ kind: 'browsing' });
    expect(harness.events.some((event) => event.kind === 'sound' || event.kind === 'save')).toBe(
      false,
    );
    expect(harness.leaveCount()).toBe(0);
  });

  it('does not run the button for an up that was pressed elsewhere', () => {
    const harness = createHarness();

    harness.controller.pointerOver(getStepButton(VOLUME_INDEX, 'previous'));
    harness.controller.pointerUp(getStepButton(VOLUME_INDEX, 'previous'));

    expect(harness.lastRender().next.settings).toBe(DEFAULT_SETTINGS);
  });

  it('ignores a press on an adjust button that cannot change the setting', () => {
    const harness = createHarness();
    const renderCount = harness.renders().length;

    harness.controller.pointerDown(getStepButton(VOLUME_INDEX, 'next'));

    expect(harness.renders()).toHaveLength(renderCount);
  });

  it('releases the press when the pointer leaves the button', () => {
    const harness = createHarness();

    harness.controller.pointerDown('back');
    harness.controller.pointerOut('back');
    harness.controller.pointerUp('back');

    expect(harness.leaveCount()).toBe(0);
    expect(harness.lastRender().next.hover).toBeNull();
  });

  it('releases the press of an adjust button that the keys make unusable', () => {
    const harness = createHarness();
    click(harness, getStepButton(VOLUME_INDEX, 'previous'));
    harness.controller.pointerDown(getStepButton(VOLUME_INDEX, 'next'));

    harness.controller.handleMenuKey('right');
    harness.controller.handleMenuKey('left');
    harness.controller.pointerUp(getStepButton(VOLUME_INDEX, 'next'));

    expect(harness.lastRender().next.settings.backgroundVolume).toBe(0.9);
  });

  it('releases the hover of the dialog buttons when the reset dialog closes', () => {
    const harness = createHarness();
    click(harness, 'resetEntry');
    harness.controller.pointerOver('resetCancel');

    harness.controller.handleMenuKey('back');

    expect(harness.lastRender().next.hover).toBeNull();
  });

  it('releases the hover of the close button when the controls close', () => {
    const harness = createHarness();
    harness.controller.handleControlsKey(H_KEY);
    harness.controller.pointerOver('controlsClose');

    harness.controller.handleControlsKey(ESCAPE_KEY);

    expect(harness.lastRender().next.hover).toBeNull();
  });

  it('opens the profile from the account panel', () => {
    const harness = createHarness();

    harness.controller.pointerDown('accountProfile');
    harness.controller.pointerUp('accountProfile');
    expect(harness.profileOpenCount()).toBe(1);

    expect(harness.leaveCount()).toBe(0);
    expect(harness.clickSoundCount()).toBe(1);
  });

  it('signs in from the guest account button and redraws the account', async () => {
    const harness = createHarness(() => Promise.resolve(USER));

    harness.controller.pointerOver('accountSignIn');
    harness.controller.pointerDown('accountSignIn');
    harness.controller.pointerUp('accountSignIn');
    expect(harness.signInCount()).toBe(1);
    expect(harness.clickSoundCount()).toBe(1);
    await flush();

    expect(harness.accountRenderCount()).toBe(1);
    expect(harness.lastRender().next.hover).toBeNull();
  });

  it('keeps the guest account when sign-in is cancelled', async () => {
    const harness = createHarness();

    harness.controller.pointerDown('accountSignIn');
    harness.controller.pointerUp('accountSignIn');
    await flush();

    expect(harness.signInCount()).toBe(1);
    expect(harness.accountRenderCount()).toBe(0);
  });
});

const ENTER_KEY = {
  code: 'Enter',
  repeat: false,
};

describe('SettingsController sign-in failure', () => {
  function pendingSignIns(): {
    readonly responses: Pending<AuthUser | null>[];
    readonly signIn: () => Promise<AuthUser | null>;
  } {
    const responses: Pending<AuthUser | null>[] = [];
    return {
      responses,
      signIn: () => {
        const response = pending<AuthUser | null>();
        responses.push(response);
        return response.promise;
      },
    };
  }

  function response(
    responses: readonly Pending<AuthUser | null>[],
    index: number,
  ): Pending<AuthUser | null> {
    return requireDefined(responses[index], 'Missing sign-in', index);
  }

  async function failedHarness(): Promise<Harness> {
    const { responses, signIn } = pendingSignIns();
    const harness = createHarness(signIn);
    click(harness, 'accountSignIn');
    response(responses, 0).reject(new Error('popup closed'));
    await flush();
    return harness;
  }

  it.each([
    ['an error', new Error('popup closed'), 'failed'],
    [
      'a deleted account',
      new AccountRejoinBlockedError(new Error('account_rejoin_blocked')),
      'rejoinBlocked',
    ],
  ] as const)(
    'opens the popup when the sign-in is rejected with %s',
    async (_name, error, kind) => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const { responses, signIn } = pendingSignIns();
      const harness = createHarness(signIn);
      click(harness, 'accountSignIn');

      response(responses, 0).reject(error);
      await flush();

      expect(harness.lastRender().next.signInFailure).toBe(kind);
      expect(consoleError).toHaveBeenCalledOnce();
      consoleError.mockRestore();
    },
  );

  it('opens no popup when the sign-in is cancelled', async () => {
    const harness = createHarness();
    click(harness, 'accountSignIn');
    await flush();

    expect(harness.lastRender().next.signInFailure).toBe('none');
  });

  it('closes with its button, releases its hover and plays the close sound', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const harness = await failedHarness();
    const closeSounds = harness.closeSoundCount();

    harness.controller.pointerOver('signInFailureClose');
    click(harness, 'signInFailureClose');

    expect(harness.lastRender().next.signInFailure).toBe('none');
    expect(harness.lastRender().next.hover).toBeNull();
    expect(harness.closeSoundCount()).toBe(closeSounds + 1);
    consoleError.mockRestore();
  });

  it.each([
    ['Enter', ENTER_KEY],
    ['Esc', ESCAPE_KEY],
  ] as const)('closes with %s', async (_name, key) => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const harness = await failedHarness();

    expect(harness.controller.captureKey(key)).toBe(true);
    expect(harness.lastRender().next.signInFailure).toBe('none');
    consoleError.mockRestore();
  });

  it('blocks other keys without changing the state', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const harness = await failedHarness();
    const renderCount = harness.renders().length;

    expect(harness.controller.captureKey(DOWN_KEY)).toBe(true);
    expect(harness.controller.captureKey(H_KEY)).toBe(true);

    expect(harness.renders()).toHaveLength(renderCount);
    expect(harness.lastRender().next.signInFailure).toBe('failed');
    consoleError.mockRestore();
  });

  it('ignores a rejection that arrives after closing', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { responses, signIn } = pendingSignIns();
    const harness = createHarness(signIn);
    click(harness, 'accountSignIn');
    harness.controller.close();
    const renderCount = harness.renders().length;

    response(responses, 0).reject(new Error('popup closed'));
    await flush();

    expect(harness.renders()).toHaveLength(renderCount);
    consoleError.mockRestore();
  });

  it('ignores a late rejection of an earlier attempt', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { responses, signIn } = pendingSignIns();
    const harness = createHarness(signIn);
    click(harness, 'accountSignIn');
    click(harness, 'accountSignIn');

    response(responses, 0).reject(new Error('popup closed'));
    await flush();

    expect(harness.lastRender().next.signInFailure).toBe('none');

    response(responses, 1).reject(new Error('popup closed'));
    await flush();

    expect(harness.lastRender().next.signInFailure).toBe('failed');
    consoleError.mockRestore();
  });

  describe('note speed', () => {
    function lastSettings(harness: Harness): Settings {
      return harness.lastRender().next.settings;
    }

    function shownSpeed(harness: Harness): number {
      return getShownSettings(harness.lastRender().next).scrollSpeedPxPerSecond;
    }

    it('switches the speed unit with left and right, saves it and stops at the ends', () => {
      const harness = createHarness();
      harness.controller.pointRow(SPEED_UNIT_INDEX);
      harness.events.length = 0;

      harness.controller.handleMenuKey('left');

      expect(lastSettings(harness).scrollSpeedUnit).toBe('pixel');
      expect(harness.events).toContainEqual({
        kind: 'save',
        settings: lastSettings(harness),
      });
      harness.events.length = 0;

      harness.controller.handleMenuKey('left');

      expect(harness.events).toEqual([]);

      harness.controller.handleMenuKey('right');

      expect(lastSettings(harness).scrollSpeedUnit).toBe('multiplier');
      expect(lastSettings(harness).scrollSpeedPxPerSecond).toBe(
        DEFAULT_SETTINGS.scrollSpeedPxPerSecond,
      );
    });

    it('steps 50px/s per left or right in the multiplier unit', () => {
      const harness = createHarness();
      harness.controller.pointRow(SPEED_INDEX);

      harness.controller.handleMenuKey('right');

      expect(lastSettings(harness).scrollSpeedPxPerSecond).toBe(850);

      harness.controller.handleMenuKey('left');
      harness.controller.handleMenuKey('left');

      expect(lastSettings(harness).scrollSpeedPxPerSecond).toBe(750);
    });

    it('focuses the row and snaps the slider to 50px/s steps between 200 and 2000', () => {
      const harness = createHarness();

      harness.controller.pressSpeedSlider(SPEED_INDEX, 0);

      expect(harness.lastRender().next.rowIndex).toBe(SPEED_INDEX);
      expect(shownSpeed(harness)).toBe(200);

      harness.controller.dragSpeedSlider(1);

      expect(shownSpeed(harness)).toBe(2000);

      harness.controller.dragSpeedSlider(0.51);

      expect(shownSpeed(harness)).toBe(1100);
    });

    it('saves the speed once on release instead of on every drag step', () => {
      const harness = createHarness();
      harness.events.length = 0;

      harness.controller.pressSpeedSlider(SPEED_INDEX, 0);
      harness.controller.dragSpeedSlider(1);
      harness.controller.dragSpeedSlider(0.51);

      expect(harness.events.filter((event) => event.kind === 'save')).toEqual([]);
      expect(lastSettings(harness).scrollSpeedPxPerSecond).toBe(
        DEFAULT_SETTINGS.scrollSpeedPxPerSecond,
      );

      harness.controller.releaseSpeedSlider();

      expect(lastSettings(harness).scrollSpeedPxPerSecond).toBe(1100);
      expect(harness.events.filter((event) => event.kind === 'save')).toEqual([
        {
          kind: 'save',
          settings: lastSettings(harness),
        },
      ]);
    });

    it('ends the drag and saves the speed on release even after a key prompt opened mid-drag', () => {
      const harness = createHarness();
      harness.controller.pressSpeedSlider(SPEED_INDEX, 0);
      harness.controller.pointRow(KEY_INDEX);
      harness.controller.handleMenuKey('confirm');

      expect(harness.lastRender().next.mode.kind).toBe('waitingKey');

      harness.controller.releaseSpeedSlider();

      const { next } = harness.lastRender();
      expect(next.speedSlider.kind).toBe('idle');
      expect(next.settings.scrollSpeedPxPerSecond).toBe(200);
      expect(getShownSettings(next)).toBe(next.settings);
    });

    it('plays no sound while dragging and one click on release when the speed changed', () => {
      const harness = createHarness();
      harness.controller.pointRow(SPEED_INDEX);
      harness.events.length = 0;

      harness.controller.pressSpeedSlider(SPEED_INDEX, 0);
      harness.controller.dragSpeedSlider(1);

      expect(countSounds(harness.events, 'click')).toBe(0);

      harness.controller.releaseSpeedSlider();

      expect(harness.clickSoundCount()).toBe(1);
      expect(lastSettings(harness).scrollSpeedPxPerSecond).toBe(2000);
    });

    it('plays no click on release when the drag ends at the starting speed', () => {
      const harness = createHarness();
      harness.controller.pointRow(SPEED_INDEX);
      harness.events.length = 0;

      harness.controller.pressSpeedSlider(SPEED_INDEX, 1);
      harness.controller.dragSpeedSlider(DEFAULT_SPEED_PROGRESS);
      harness.controller.releaseSpeedSlider();

      expect(harness.clickSoundCount()).toBe(0);
      expect(lastSettings(harness).scrollSpeedPxPerSecond).toBe(
        DEFAULT_SETTINGS.scrollSpeedPxPerSecond,
      );
    });

    it('returns to the multiplier unit on reset', () => {
      const harness = createHarness();
      harness.controller.pointRow(SPEED_UNIT_INDEX);
      harness.controller.handleMenuKey('left');
      click(harness, 'resetEntry');

      click(harness, 'resetAccept');

      expect(lastSettings(harness).scrollSpeedUnit).toBe('multiplier');
    });
  });
});
