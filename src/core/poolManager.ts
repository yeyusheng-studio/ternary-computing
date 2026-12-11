/**
 * PoolManager —— 统一池调度器（容量 + QoS）
 *
 * 统一池 = 存储 + 内存 + 显存。没有独立显存可分家，所以容量调度是一等公民：
 *
 *   ① 预留（reserve）：显示环/内核这类实时工作集钉住，任何任务都不能抢
 *   ② 配额（quota）：每类/每任务上限；超限的分配标记 borrowed，可优先回收
 *   ③ 借用/回收（lend/reclaim）：空闲容量借出去；压力到来按
 *      borrowed → CACHE → 空闲 WORKING → 冷文件压缩 的顺序收回
 *   ④ 压缩换容量（compression as swap）：冷文件用 RLE 压回池里 = 三进制的 swap
 *   ⑤ 带宽 QoS：按帧发 credit；显示客户端保底，其他客户端超预算即节流
 *
 * 目标不是"池占用 100%"，而是：显示不丢帧、解码不断流、文件还能增长的前提下，
 * 尽量高的利用率。碎片用"最大空闲块"度量；分配用 first-fit + 相邻合并。
 */

import { rleEncode, rleDecode } from "./ternaryVideo.js";

/** 池后端只需这两个方法（字符串池 / 紧凑 Uint16 池都满足） */
export interface PoolStoreLike {
  raw: {
    readAt(i: number): string | null;
    writeRawAt(i: number, v: string): void;
  };
}

export type PoolClass = "RESERVED" | "DISPLAY" | "WORKING" | "PERSISTENT" | "CACHE";

export interface RegionOpts {
  pinned?: boolean;
  compressible?: boolean;
  /** 超出配额时是否允许借用（默认 true；借用区可被优先回收） */
  borrow?: boolean;
}

export interface Region {
  id: number;
  name: string;
  owner: string;
  cls: PoolClass;
  base: number;
  /** 当前占用的格数（压缩后 = 令牌数） */
  cells: number;
  /** 逻辑格数（压缩前）；未压缩时 = cells */
  logicalCells: number;
  pinned: boolean;
  compressible: boolean;
  compressed: boolean;
  borrowed: boolean;
  lastUsed: number;
}

export interface PoolStats {
  total: number;
  used: number;
  free: number;
  largestFree: number;
  utilization: number;
  perClass: Record<PoolClass, number>;
  borrowedCells: number;
  compressedSaved: number;
}

interface AllocRequest {
  name: string;
  owner: string;
  cls: PoolClass;
  cells: number;
  opts?: RegionOpts;
}

export class PoolManager {
  private regions: Region[] = [];
  private nextId = 1;
  private clock = 0;
  /** 每帧带宽预算（格/帧） */
  private bandwidthPerFrame: number;
  private budgets = new Map<string, number>();
  private remaining = new Map<string, number>();

  constructor(private store: PoolStoreLike, readonly totalCells: number, opts?: { bandwidthCellsPerSec?: number; frameRate?: number }) {
    this.bandwidthPerFrame = Math.floor((opts?.bandwidthCellsPerSec ?? 80_000_000) / (opts?.frameRate ?? 24));
  }

  /* ---------- 配额 / 带宽 ---------- */

  setClassQuota(cls: PoolClass, cells: number): void { this.quotas.set(cls, cells); }
  private quotas = new Map<PoolClass, number>();

  /** 每帧带宽预算；Infinity = 保底（显示） */
  setBudget(client: string, cellsPerFrame: number): void { this.budgets.set(client, cellsPerFrame); }
  beginFrame(): void {
    this.remaining.clear();
    for (const [c, b] of this.budgets) this.remaining.set(c, b);
    this.clock++;
  }
  /** 本帧还能不能花这么多带宽；true=允许 */
  charge(client: string, cells: number): boolean {
    if (!this.budgets.has(client)) return true; // 未注册 = 不受限
    const rem = this.remaining.get(client) ?? 0;
    if (rem < cells) return false;
    this.remaining.set(client, rem - cells);
    return true;
  }

  private usedByClass(cls: PoolClass): number {
    let s = 0;
    for (const r of this.regions) if (r.cls === cls) s += r.cells;
    return s;
  }

  /* ---------- 分配 ---------- */

  private freeGaps(): Array<{ base: number; cells: number }> {
    const sorted = [...this.regions].sort((a, b) => a.base - b.base);
    const gaps: Array<{ base: number; cells: number }> = [];
    let pos = 0;
    for (const r of sorted) {
      if (r.base > pos) gaps.push({ base: pos, cells: r.base - pos });
      pos = Math.max(pos, r.base + r.cells);
    }
    if (this.totalCells > pos) gaps.push({ base: pos, cells: this.totalCells - pos });
    return gaps;
  }

  private place(cells: number): { base: number; borrowed: boolean } | null {
    const gaps = this.freeGaps();
    // first-fit
    for (const g of gaps) {
      if (g.cells >= cells) return { base: g.base, borrowed: false };
    }
    const freeTotal = gaps.reduce((a, g) => a + g.cells, 0);
    if (freeTotal >= cells) {
      // 空间够但碎片化：取最大空块（真实实现此处做 compaction）
      const largest = gaps.reduce((a, g) => (g.cells > a.cells ? g : a));
      if (largest.cells >= cells) return { base: largest.base, borrowed: false };
    }
    return null;
  }

  private insert(r: Region): void {
    this.regions.push(r);
  }

  /** 从最低地址起预留（内核/显示环），钉住 */
  reserve(req: AllocRequest & { pinned?: boolean }): Region {
    const gaps = this.freeGaps();
    const g = gaps[0];
    if (!g || g.cells < req.cells) throw new Error(`reserve 失败：${req.name} 需要 ${req.cells} 格`);
    const r: Region = {
      id: this.nextId++, name: req.name, owner: req.owner, cls: req.cls,
      base: g.base, cells: req.cells, logicalCells: req.cells,
      pinned: req.pinned ?? true, compressible: req.opts?.compressible ?? false,
      compressed: false, borrowed: false, lastUsed: this.clock,
    };
    this.insert(r);
    return r;
  }

  alloc(req: AllocRequest): Region | null {
    const quota = this.quotas.get(req.cls);
    let borrowed = false;
    if (quota !== undefined && this.usedByClass(req.cls) + req.cells > quota) {
      if (req.opts?.borrow === false) return null;
      borrowed = true; // 超配额 = 借用，可被优先回收
    }
    let placed = this.place(req.cells);
    if (!placed) {
      const freed = this.reclaim(req.cells, { allowCompress: true, allowIdleWorking: true });
      if (freed < req.cells) return null;
      placed = this.place(req.cells);
      if (!placed) return null;
    }
    const r: Region = {
      id: this.nextId++, name: req.name, owner: req.owner, cls: req.cls,
      base: placed.base, cells: req.cells, logicalCells: req.cells,
      pinned: req.opts?.pinned ?? false, compressible: req.opts?.compressible ?? false,
      compressed: false, borrowed, lastUsed: this.clock,
    };
    this.insert(r);
    return r;
  }

  free(id: number): void {
    const i = this.regions.findIndex((r) => r.id === id);
    if (i >= 0) this.regions.splice(i, 1);
  }

  get(id: number): Region | undefined { return this.regions.find((r) => r.id === id); }
  regionsAll(): Region[] { return [...this.regions]; }

  /** v1.1：按确切基址还原区域（磁盘导入——与导出布局逐格对齐；信任导出数据） */
  restoreRegion(req: AllocRequest & { base: number }): Region {
    const r: Region = {
      id: this.nextId++, name: req.name, owner: req.owner, cls: req.cls,
      base: req.base, cells: req.cells, logicalCells: req.cells,
      pinned: req.opts?.pinned ?? false, compressible: req.opts?.compressible ?? false,
      compressed: false, borrowed: false, lastUsed: this.clock,
    };
    this.insert(r);
    return r;
  }

  pin(id: number): void { const r = this.get(id); if (r) r.pinned = true; }
  unpin(id: number): void { const r = this.get(id); if (r) r.pinned = false; }
  /** 活跃客户端每帧必须 touch 自己的工作集，否则会被当作空闲回收 */
  touch(id: number): void { const r = this.get(id); if (r) r.lastUsed = this.clock; }

  /* ---------- 回收（borrowed → CACHE → 空闲 WORKING → 压缩冷文件） ---------- */

  reclaim(target: number, opts?: { allowCompress?: boolean; allowIdleWorking?: boolean }): number {
    let freed = 0;
    const now = this.clock;
    const candidates = this.regions
      .filter((r) => !r.pinned)
      .sort((a, b) => {
        const rank = (r: Region): number =>
          r.borrowed ? 0 : r.cls === "CACHE" ? 1 : r.cls === "WORKING" && (opts?.allowIdleWorking ?? true) ? 2 : 3;
        return rank(a) - rank(b) || a.lastUsed - b.lastUsed;
      });

    for (const r of candidates) {
      if (freed >= target) break;
      if (r.borrowed) {
        freed += r.cells;
        this.free(r.id);
      } else if (r.cls === "CACHE") {
        freed += r.cells;
        this.free(r.id);
      } else if (r.cls === "WORKING" && (opts?.allowIdleWorking ?? true) && now - r.lastUsed >= 1) {
        freed += r.cells;
        this.free(r.id);
      } else if (r.cls === "PERSISTENT" && r.compressible && !r.compressed && (opts?.allowCompress ?? true)) {
        freed += this.compress(r.id);
      }
    }
    return freed;
  }

  /* ---------- 压缩换容量 ---------- */

  /** RLE 压缩一个可压缩区域（原地收缩，id 不变）；返回释放的格数 */
  compress(id: number): number {
    const r = this.get(id);
    if (!r || r.compressed || !r.compressible) return 0;
    const cells: string[] = [];
    for (let i = 0; i < r.logicalCells; i++) cells.push(this.store.raw.readAt(r.base + i) ?? "0");
    const tokens = rleEncode(cells);
    if (tokens.length >= r.cells) return 0; // 压不动
    const gaps = this.freeGaps();
    const g = gaps.find((x) => x.cells >= tokens.length);
    if (!g) return 0;
    for (let i = 0; i < tokens.length; i++) this.store.raw.writeRawAt(g.base + i, tokens[i]);
    const freed = r.cells - tokens.length;
    r.base = g.base;
    r.cells = tokens.length;
    r.compressed = true;
    return freed;
  }

  decompress(id: number): boolean {
    const r = this.get(id);
    if (!r || !r.compressed) return false;
    const tokens: string[] = [];
    for (let i = 0; i < r.cells; i++) tokens.push(this.store.raw.readAt(r.base + i) ?? "0");
    const cells = rleDecode(tokens, r.logicalCells).cells;
    const gaps = this.freeGaps();
    const g = gaps.find((x) => x.cells >= r.logicalCells);
    if (!g) return false;
    for (let i = 0; i < cells.length; i++) this.store.raw.writeRawAt(g.base + i, cells[i]);
    r.base = g.base;
    r.cells = r.logicalCells;
    r.compressed = false;
    return true;
  }

  /* ---------- 统计 ---------- */

  stats(): PoolStats {
    const used = this.regions.reduce((a, r) => a + r.cells, 0);
    const gaps = this.freeGaps();
    const largestFree = gaps.reduce((a, g) => Math.max(a, g.cells), 0);
    const perClass = { RESERVED: 0, DISPLAY: 0, WORKING: 0, PERSISTENT: 0, CACHE: 0 } as Record<PoolClass, number>;
    let borrowedCells = 0, compressedSaved = 0;
    for (const r of this.regions) {
      perClass[r.cls] += r.cells;
      if (r.borrowed) borrowedCells += r.cells;
      if (r.compressed) compressedSaved += r.logicalCells - r.cells;
    }
    return {
      total: this.totalCells, used, free: this.totalCells - used,
      largestFree, utilization: used / this.totalCells,
      perClass, borrowedCells, compressedSaved,
    };
  }

  /** 直写/直读某个区域的格（测试/解码用） */
  writeCell(id: number, i: number, v: string): void {
    const r = this.get(id);
    if (!r || i < 0 || i >= r.logicalCells) throw new Error(`越界写 @${id}[${i}]`);
    this.store.raw.writeRawAt(r.base + i, v);
  }
  readCell(id: number, i: number): string | null {
    const r = this.get(id);
    if (!r || i < 0 || i >= r.logicalCells) return null;
    return this.store.raw.readAt(r.base + i);
  }
}