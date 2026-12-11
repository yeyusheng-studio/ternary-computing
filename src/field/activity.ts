/**
 * 三态场活跃度机制（检索层淡出，不删权重）
 *
 * 哲学来源（引擎记忆系统）："明确拒绝遗忘，不检索=不存在"
 * - 存储层：权重永不删，记忆永存
 * - 检索层：联想只查"活跃"的记忆，低频记忆淡出视野但可唤醒
 *
 * 本模块独立于权重矩阵——它管"可访问性"，不管"存在性"。
 */

export interface ActivityState {
  /** 每个模式的活跃度（0~1，永不归 0） */
  scores: number[];
  /** 联想阈值：低于此值的模式不参与检索 */
  threshold: number;
  /** 每次联想命中的加成 */
  boost: number;
  /** 每次 tick 的衰减（低频淡出） */
  decay: number;
  /** 衰减下限（永不归零——完整>高效） */
  floor: number;
  /** 唤醒时的回升幅度 */
  wakeBoost: number;
}

export class ActivityTracker {
  private state: ActivityState;

  constructor(count: number, opts: Partial<ActivityState> = {}) {
    this.state = {
      scores: new Array(count).fill(0.5),
      threshold: 0.25,
      boost: 0.1,
      decay: 0.02,
      floor: 0.05,
      wakeBoost: 0.3,
      ...opts,
    };
  }

  get scores(): number[] {
    return [...this.state.scores];
  }

  /** 联想命中：活跃度上升（用进） */
  hit(idx: number): void {
    this.state.scores[idx] = Math.min(1, this.state.scores[idx] + this.state.boost);
  }

  /** 时间流逝：低频记忆淡出，但被"地板"兜住，永不归零 */
  tick(): void {
    this.state.scores = this.state.scores.map((s) =>
      Math.max(this.state.floor, s - this.state.decay)
    );
  }

  /** 外部提及/关联激活：休眠记忆被唤醒 */
  wake(idx: number): void {
    this.state.scores[idx] = Math.min(1, this.state.scores[idx] + this.state.wakeBoost);
  }

  /** 该模式当前是否"活跃"（参与检索） */
  isActive(idx: number): boolean {
    return this.state.scores[idx] >= this.state.threshold;
  }

  /** 活跃模式索引列表（检索候选） */
  activeIndices(): number[] {
    return this.state.scores
      .map((s, i) => ({ s, i }))
      .filter((x) => x.s >= this.state.threshold)
      .map((x) => x.i);
  }

  get threshold(): number {
    return this.state.threshold;
  }
}
