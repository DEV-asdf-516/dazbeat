import type { MaintenanceWindow } from '../../maintenance.js';
import {
  createBootErrorState,
  getBootFailure,
  hoverBootErrorButton,
  pressBootErrorButton,
  releaseBootErrorButton,
  unhoverBootErrorButton,
} from './state/bootErrorState.js';
import type { BootErrorButton, BootErrorState } from './state/bootErrorState.js';

export interface BootErrorScreen {
  render(previous: BootErrorState | null, next: BootErrorState): void;
}

export interface BootErrorPorts {
  retry(): void;
  loadMaintenanceWindow(): MaintenanceWindow | null;
  now(): number;
}

// 닫힌 뒤에는 입력을 받지 않는다.
type ControllerState = BootErrorState | { readonly kind: 'closed' };

export class BootErrorController {
  private state: ControllerState;

  constructor(
    private readonly ports: BootErrorPorts,
    private readonly screen: BootErrorScreen,
  ) {
    this.state = createBootErrorState(getBootFailure(ports.loadMaintenanceWindow(), ports.now()));
  }

  start(): void {
    if (this.state.kind === 'closed') {
      return;
    }
    this.screen.render(null, this.state);
  }

  pointerOver(button: BootErrorButton): void {
    this.apply((state) => hoverBootErrorButton(state, button));
  }

  pointerOut(button: BootErrorButton): void {
    this.apply((state) => unhoverBootErrorButton(state, button));
  }

  pointerDown(button: BootErrorButton): void {
    this.apply((state) => pressBootErrorButton(state, button));
  }

  pointerUp(button: BootErrorButton): void {
    const previous = this.state;
    this.apply((state) => releaseBootErrorButton(state, button));
    // 눌린 그 버튼이었을 때만 눌림이 풀려 state 가 바뀐다.
    if (this.state !== previous) {
      this.ports.retry();
    }
  }

  retry(): void {
    this.ports.retry();
  }

  close(): void {
    this.state = { kind: 'closed' };
  }

  private apply(transition: (state: BootErrorState) => BootErrorState): void {
    if (this.state.kind === 'closed') {
      return;
    }
    const previous = this.state;
    const next = transition(previous);
    if (next === previous) {
      return;
    }
    this.state = next;
    this.screen.render(previous, next);
  }
}
