import type { SoundEffect } from '../state/soundEffect.js';
import Phaser from 'phaser';
import { requireDefined } from '../../../invariant.js';
import { publicAssetUrl } from '../../../publicAsset.js';
import { getAudibleVolume } from '../../../storage/settings.js';
import type { Settings } from '../../../storage/settings.js';
import { msToSec, secToMs } from '../../../time.js';
import { warnOnLoadError } from './textures/loadWarning.js';

type SoundEffectGroup = 'lane' | 'judgment' | 'menu' | 'calibration';

const GROUP_VOLUME_FIELDS: Readonly<Record<SoundEffectGroup, 'effectVolume' | 'musicVolume'>> = {
  lane: 'effectVolume',
  judgment: 'effectVolume',
  menu: 'effectVolume',
  calibration: 'musicVolume',
};

const SOUND_EFFECTS: Record<SoundEffect, { key: string; url: string; group: SoundEffectGroup }> = {
  lanePress: {
    key: 'sfx-lane-press',
    url: publicAssetUrl('/assets/audio/sfx/lane-press.wav'),
    group: 'lane',
  },
  judgeGood: {
    key: 'sfx-judge-good',
    url: publicAssetUrl('/assets/audio/sfx/judge-good.wav'),
    group: 'judgment',
  },
  judgeBad: {
    key: 'sfx-judge-bad',
    url: publicAssetUrl('/assets/audio/sfx/judge-bad.wav'),
    group: 'judgment',
  },
  judgeMiss: {
    key: 'sfx-judge-miss',
    url: publicAssetUrl('/assets/audio/sfx/judge-miss.wav'),
    group: 'judgment',
  },
  menuFocus: {
    key: 'sfx-menu-focus',
    url: publicAssetUrl('/assets/audio/sfx/menu-focus.wav'),
    group: 'menu',
  },
  equip: {
    key: 'sfx-equip',
    url: publicAssetUrl('/assets/audio/sfx/equip.wav'),
    group: 'menu',
  },
  unequip: {
    key: 'sfx-unequip',
    url: publicAssetUrl('/assets/audio/sfx/unequip.wav'),
    group: 'menu',
  },
  close: {
    key: 'sfx-close',
    url: publicAssetUrl('/assets/audio/sfx/close.wav'),
    group: 'menu',
  },
  click: {
    key: 'sfx-click',
    url: publicAssetUrl('/assets/audio/sfx/click.wav'),
    group: 'menu',
  },
  calibrationBeat: {
    key: 'sfx-calibration-beat',
    url: publicAssetUrl('/assets/audio/sfx/calibration-beat.wav'),
    group: 'calibration',
  },
};

const GROUP_KEYS = new Map<SoundEffectGroup, Set<string>>();
Object.values(SOUND_EFFECTS).forEach(({ key, group }) =>
  GROUP_KEYS.set(group, (GROUP_KEYS.get(group) ?? new Set()).add(key)),
);

const MAX_PLAYING_PER_GROUP = 4;
// 짧은 음원이 작게(피크 -4 ~ -8 dBFS) 마스터링돼 있어 음악에 묻히므로, 가장 큰 음원이 클리핑 직전에 닿을 만큼 키운다.
const SOUND_EFFECT_GAIN = 1.5;

export function queueSoundEffects(scene: Phaser.Scene): void {
  const missing = Object.values(SOUND_EFFECTS).filter(({ key }) => !scene.cache.audio.exists(key));
  if (missing.length === 0) {
    return;
  }
  missing.forEach(({ key, url }) => scene.load.audio(key, url));
  warnOnLoadError(
    scene,
    missing.map(({ key }) => key),
    'sound effect',
  );
}

export class SoundEffects {
  private readonly manager: Phaser.Sound.WebAudioSoundManager | null;
  private readonly loadedKeys: ReadonlySet<string>;

  constructor(
    scene: Phaser.Scene,
    private readonly settings: Pick<Settings, 'effectVolume' | 'musicVolume' | 'mutedVolumes'>,
  ) {
    const { sound } = scene;
    this.manager = sound instanceof Phaser.Sound.WebAudioSoundManager ? sound : null;
    this.loadedKeys = new Set(
      Object.values(SOUND_EFFECTS)
        .map(({ key }) => key)
        .filter((key) => scene.cache.audio.exists(key)),
    );
  }

  playHeardAfter(effect: SoundEffect, heardAfterMs: number): void {
    if (this.manager === null) {
      return;
    }
    const { context } = this.manager;
    const outputLatencySec = 'outputLatency' in context ? context.outputLatency : 0;
    const latencyMs = secToMs(context.baseLatency + outputLatencySec);
    this.play(effect, Math.max(0, heardAfterMs - latencyMs));
  }

  play(effect: SoundEffect, delayMs = 0): void {
    const { manager } = this;
    const { key, group } = SOUND_EFFECTS[effect];
    // locked 만 보면 창 비활성으로 suspend 된 동안 요청이 쌓였다가 복귀 때 몰아서 난다.
    if (manager === null || !this.loadedKeys.has(key) || manager.context.state !== 'running') {
      return;
    }
    const groupKeys = requireDefined(GROUP_KEYS.get(group), 'Unknown sound effect group', group);
    const playing = manager
      .getAllPlaying()
      .filter((playingSound) => groupKeys.has(playingSound.key));
    // stop() 만 하면 완료 이벤트가 없어 매니저에서 제거되지 않는다.
    playing.at(-MAX_PLAYING_PER_GROUP)?.destroy();
    manager.play(key, {
      volume: getAudibleVolume(this.settings, GROUP_VOLUME_FIELDS[group]) * SOUND_EFFECT_GAIN,
      delay: msToSec(delayMs),
    });
  }
}
