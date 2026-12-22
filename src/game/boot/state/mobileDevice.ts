export interface DeviceSignals {
  readonly userAgent: string;
  readonly maxTouchPoints: number;
  readonly hasFinePointer: boolean;
}

const PHONE_USER_AGENT = /iPhone|iPod|Android.*Mobile/;
const TABLET_USER_AGENT = /iPad|Android/;
const DESKTOP_MODE_IPAD_USER_AGENT = /Macintosh/;

export function isMobileDevice(signals: DeviceSignals): boolean {
  if (PHONE_USER_AGENT.test(signals.userAgent)) {
    return true;
  }
  if (
    TABLET_USER_AGENT.test(signals.userAgent) ||
    (DESKTOP_MODE_IPAD_USER_AGENT.test(signals.userAgent) && signals.maxTouchPoints > 1)
  ) {
    return !signals.hasFinePointer;
  }
  return false;
}
