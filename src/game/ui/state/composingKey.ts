const IME_PROCESS_KEY_CODE = 229;

// Chrome 은 조합 중 keydown 에 isComposing 을, Safari 는 조합을 확정하는 Enter 를 keyCode 229 로 보낸다.
export function isComposingKey(event: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>): boolean {
  return event.isComposing || event.keyCode === IME_PROCESS_KEY_CODE;
}
