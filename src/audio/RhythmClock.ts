import { secToMs } from '../time.js';

export class RhythmClock {
  private readonly timeSource: { getTimeAt(atMs: number): number };
  private readonly inputOffsets: { judgmentMs: number; renderMs: number };
  private readonly chartOffsetMs: number;
  private readonly audioStartTimeSec: number;
  private readonly songStartMs: number;

  constructor(
    timeSource: { getTimeAt(atMs: number): number },
    inputOffsets: { judgmentMs: number; renderMs: number },
    chartOffsetMs: number,
    start: { audioStartTimeSec: number; songStartMs: number },
  ) {
    this.timeSource = timeSource;
    this.inputOffsets = inputOffsets;
    this.chartOffsetMs = chartOffsetMs;
    this.audioStartTimeSec = start.audioStartTimeSec;
    this.songStartMs = start.songStartMs;
  }

  getJudgmentTimeMs(atMs: number): number {
    return this.getPlaybackMs(atMs) + this.inputOffsets.judgmentMs + this.chartOffsetMs;
  }

  getRenderTimeMs(atMs: number): number {
    return this.getPlaybackMs(atMs) + this.inputOffsets.renderMs + this.chartOffsetMs;
  }

  getPlaybackMs(atMs: number): number {
    return secToMs(this.timeSource.getTimeAt(atMs) - this.audioStartTimeSec) + this.songStartMs;
  }
}
