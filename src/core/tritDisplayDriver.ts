/**
 * TritDisplayDriver —— 三进制显示驱动协议
 *
 * 用户洞察："原生三进制最后还是要用1来转成二进制吗？"
 * 回答：不需要"翻译"，需要"显示协议"。
 *
 * 关键区分：
 * - 翻译（套皮）：三态 → 强行压回二态 → 丢掉第三态 → 没意义
 * - 显示映射（这个协议）：第三态有真实视觉身份 →
 *   0=暗（不参与/透明）、1=绿（正/有内容）、T=红（负/对立）
 *   → 三个状态都被看见，第三态没被压回二态
 *
 * 协议：输入"三态像素流"（每像素 18 trit = R6+G6+B6），
 *       输出"屏幕信号"（每三态像素由驱动实现自己决定怎么画）。
 * 替换实现：VirtualTritDisplay（网页三态像素块）/ 未来可接 WS2812 灯带等。
 */

export type Trit = -1 | 0 | 1;

/** 三态像素（一张照片像素的三进制表示） */
export interface TritPixel {
  /** 平衡三进制 RGB 三通道，各 6 trit */
  r: string;
  g: string;
  b: string;
}

/** 显示驱动接口：把"三态像素流"渲染到屏幕 */
export interface TritDisplayDriver {
  /** 屏幕宽（像素） */
  width: number;
  /** 屏幕高（像素） */
  height: number;
  /** 接收一帧三态像素流并渲染 */
  render(pixels: TritPixel[], width: number, height: number): void;
  /** 清屏 */
  clear(): void;
}

/**
 * 虚拟三进制显示驱动（网页实现）
 * 每个三态像素 → 8×8 块，三个状态各有视觉身份：
 *   0（不参与/空）= 深灰透明（透明感）
 *   1（正/有内容）= 绿
 *   T（负/对立）  = 红
 *
 * 三进制驱动软件化：将来换 WS2812 灯带/单片机，只需新写一个类实现。
 */
export class VirtualTritDisplay implements TritDisplayDriver {
  width = 0;
  height = 0;
  private ctx: CanvasRenderingContext2D;
  private blockSize: number;

  constructor(canvas: HTMLCanvasElement, blockSize = 8) {
    this.ctx = canvas.getContext("2d")!;
    this.blockSize = blockSize;
  }

  /** 单通道 6 trit 三态串 → 该通道的视觉颜色贡献 */
  private channelToColor(t: string): string {
    // 三态合并成单一显示色：统计 1/T/0 个数，按主导色显示
    const ones = (t.match(/1/g) || []).length;
    const trits = (t.match(/T/g) || []).length;
    const zeros = (t.match(/0/g) || []).length;
    if (zeros >= ones && zeros >= trits) return "rgba(80,80,80,0.3)"; // 0 主导 → 暗透明
    if (ones > trits) {
      const v = Math.min(255, 50 + ones * 35);
      return `rgba(34,${v},90,0.85)`; // 1 主导 → 绿
    }
    const v = Math.min(255, 50 + trits * 35);
    return `rgba(239,${Math.max(60, v - 60)},${Math.max(60, v - 60)},0.85)`; // T 主导 → 红
  }

  /** 单三态像素 → 渲染颜色（三通道融合） */
  pixelToColor(p: TritPixel): string {
    const cR = this.channelToColor(p.r);
    const cG = this.channelToColor(p.g);
    const cB = this.channelToColor(p.b);
    // 三通道用加色合成（每通道透明度叠加）
    const r = this.extractAvg(cR, 0) + this.extractAvg(cG, 0) + this.extractAvg(cB, 0);
    const g = this.extractAvg(cR, 1) + this.extractAvg(cG, 1) + this.extractAvg(cB, 1);
    const b = this.extractAvg(cR, 2) + this.extractAvg(cG, 2) + this.extractAvg(cB, 2);
    return `rgb(${Math.min(255, r)}, ${Math.min(255, g)}, ${Math.min(255, b)})`;
  }

  private extractAvg(rgba: string, idx: number): number {
    const m = rgba.match(/(\d+(?:\.\d+)?)/g);
    if (!m) return 0;
    const a = m.length >= 4 ? parseFloat(m[3]) : 1;
    return parseFloat(m[idx]) * a;
  }

  render(pixels: TritPixel[], width: number, height: number): void {
    this.width = width;
    this.height = height;
    const w = width * this.blockSize;
    const h = height * this.blockSize;
    const canvas = (this.ctx.canvas as HTMLCanvasElement);
    canvas.width = w;
    canvas.height = h;
    this.ctx.clearRect(0, 0, w, h);
    for (let i = 0; i < pixels.length; i++) {
      const col = i % width;
      const row = Math.floor(i / width);
      this.ctx.fillStyle = this.pixelToColor(pixels[i]);
      this.ctx.fillRect(col * this.blockSize, row * this.blockSize, this.blockSize, this.blockSize);
    }
  }

  clear(): void {
    this.ctx.clearRect(0, 0, this.ctx.canvas.width, this.ctx.canvas.height);
  }
}