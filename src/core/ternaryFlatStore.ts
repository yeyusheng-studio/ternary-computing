/**
 * TernaryFlatStore —— 无分区存储（存储自主论实验）
 *
 * 存储自主论（讨论第 24/25 场）的落地验证：
 * "0=空 作分区边界"——不用预先划分代码段/数据段/栈区，
 * 所有格子平等，区块由数据+0隔离带自然划出。
 *
 * 二进制为什么需要"内存/硬盘/分区"：二态表达不了"空"，
 * 只能靠地址范围预先划分 + 操作系统虚拟化弥补。
 * 三进制用 0=空 一个语义就表达完：谁在用、边界在哪、哪里是空白。
 *
 * 本模块演示"无分区"的三态存储组织：
 * - 物理：同一块（3^4=81 格），无预先划分
 * - 逻辑：靠 0 隔离带（空格）自然分出"程序区/数据区/栈"
 * - 写入"数据块"时，自动用空隔离带与其他区块隔开（可配置间距）
 * - 不用"地址段"这个概念——区块边界 = 空格的集合
 */

import { TernaryMem, MEM_WORDS, EMPTY } from "./ternaryMem.js";

export interface FlatRegion {
  name: string;
  /** 区块的平衡三进制地址（首格） */
  start: string;
  /** 区块占用格数（含内容，不含隔离带） */
  size: number;
  /** 区块之后隔离带格数 */
  gapAfter: number;
  addresses: string[];
}

/** 固定容量容器信息 */
export interface FlatContainer {
  name: string;
  start: string;
  capacity: number;
  gapAfter: number;
  /** 已填槽位数（空槽不算） */
  filled: number;
}

export class TernaryFlatStore {
  private mem: TernaryMem;
  private regions: Map<string, { startIndex: number; size: number; gapAfter: number }>;
  /** 占用掩码：内容格 + 隔离带格都标记为 used（隔离带刻意留空，不能被别区块占用） */
  private used: boolean[];

  constructor(addrTrits = 4) {
    this.mem = new TernaryMem(addrTrits);
    this.regions = new Map();
    this.used = new Array<boolean>(this.mem.memWords).fill(false);
  }

  /** 标记一段为占用（内容+隔离带） */
  private markUsed(from: number, len: number): void {
    for (let i = from; i < from + len; i++) this.used[i] = true;
  }

  /** 底层内存（可视化用） */
  get raw(): TernaryMem {
    return this.mem;
  }

  /**
   * 写入一个数据块（可自动分配起始位置，或指定位置）
   * - values：平衡三进制串数组
   * - gap：块后隔离带格数（默认 1，即一个空隔离格）
   * - startHint：可选起始地址（默认自动找第一个连续空位）
   * 返回值：区块描述
   */
  alloc(name: string, values: string[], gapAfter = 1, startHint?: number): FlatRegion {
    if (this.regions.has(name)) throw new Error(`区块 ${name} 已存在`);
    const n = values.length;
    if (n === 0) throw new Error("区块内容为空");

    // 找起始位置：指定 hint，或自动找第一个能容纳 n 的连续"未占用"位
    // （隔离带格也是 used，不会被子区块占用——"刻意留空"与"空闲空间"区分）
    const sizeWithGap = n + gapAfter;
    let startIndex = -1;
    if (startHint !== undefined) {
      if (startHint < 0 || startHint + sizeWithGap > this.mem.memWords) throw new Error("起始位置越界");
      for (let j = 0; j < sizeWithGap; j++) {
        if (this.used[startHint + j]) throw new Error(`起始位置冲突：${name} 与已有占用重叠 @${startHint + j}`);
      }
      startIndex = startHint;
    } else {
      outer: for (let i = 0; i + sizeWithGap <= this.mem.memWords; i++) {
        for (let j = 0; j < sizeWithGap; j++) {
          if (this.used[i + j]) continue outer;
        }
        startIndex = i;
        break;
      }
      if (startIndex < 0) throw new Error("存储空间不足：找不到连续空位");
    }

    // 写入内容
    values.forEach((v, idx) => {
      this.mem.write(this.mem.indexToAddr(startIndex + idx), v);
    });
    // 隔离带：保持空白（不写任何东西，0=空 就是边界），但标记 used 预留
    this.markUsed(startIndex, sizeWithGap);

    this.regions.set(name, { startIndex, size: n, gapAfter });
    return this.describe(name);
  }

  /** 读取一个区块的内容（按地址顺序） */
  readRegion(name: string): string[] {
    const r = this.regions.get(name);
    if (!r) throw new Error(`区块 ${name} 不存在`);
    const out: string[] = [];
    for (let i = 0; i < r.size; i++) {
      out.push(this.mem.read(this.mem.indexToAddr(r.startIndex + i)) as string);
    }
    return out;
  }

  /**
   * 原始写入区块（机器码程序区用）：不 normalize，保留定宽字的前导 0。
   * 机器码字是固定 9 trit 宽，normalize 会破坏定宽（如 000000010 → 10）。
   */
  allocRaw(name: string, words: string[], gapAfter = 1, startHint?: number): FlatRegion {
    if (this.regions.has(name)) throw new Error(`区块 ${name} 已存在`);
    const n = words.length;
    if (n === 0) throw new Error("区块内容为空");

    const sizeWithGap = n + gapAfter;
    let startIndex = -1;
    if (startHint !== undefined) {
      if (startHint < 0 || startHint + sizeWithGap > this.mem.memWords) throw new Error("起始位置越界");
      for (let j = 0; j < sizeWithGap; j++) {
        if (this.used[startHint + j]) throw new Error(`起始位置冲突：${name} 与已有占用重叠 @${startHint + j}`);
      }
      startIndex = startHint;
    } else {
      outer: for (let i = 0; i + sizeWithGap <= this.mem.memWords; i++) {
        for (let j = 0; j < sizeWithGap; j++) {
          if (this.used[i + j]) continue outer;
        }
        startIndex = i;
        break;
      }
      if (startIndex < 0) throw new Error("存储空间不足：找不到连续空位");
    }

    // 原始写入（保留定宽字）
    words.forEach((w, idx) => {
      this.mem.writeRaw(this.mem.indexToAddr(startIndex + idx), w);
    });
    this.markUsed(startIndex, sizeWithGap);

    this.regions.set(name, { startIndex, size: n, gapAfter });
    return this.describe(name);
  }

  /** 区块描述 */
  describe(name: string): FlatRegion {
    const r = this.regions.get(name);
    if (!r) throw new Error(`区块 ${name} 不存在`);
    return {
      name,
      start: this.mem.indexToAddr(r.startIndex),
      size: r.size,
      gapAfter: r.gapAfter,
      addresses: Array.from({ length: r.size }, (_, i) => this.mem.indexToAddr(r.startIndex + i)),
    };
  }

  /** 列出所有区块 */
  listRegions(): FlatRegion[] {
    return [...this.regions.keys()].map((k) => this.describe(k));
  }

  /** 两个区块之间的边界：中间有多少空隔离格 */
  gapBetween(a: string, b: string): number {
    const ra = this.regions.get(a);
    const rb = this.regions.get(b);
    if (!ra || !rb) throw new Error("区块不存在");
    const aEnd = ra.startIndex + ra.size;
    const bStart = rb.startIndex;
    if (bStart < aEnd) throw new Error(`区块 ${a} 与 ${b} 重叠`);
    return bStart - aEnd;
  }

  // ---------- 固定容量容器 ----------

  /**
   * 创建一个固定容量容器：预留 capacity 格，但槽位初始都是「空」。
   * 三进制语义：未填槽 = EMPTY（可被 TESTE 检测），不是 0。
   * 二进制预分配数组初始全 0，分不清"没填"和"填了 0"——三进制能。
   */
  createContainer(name: string, capacity: number, gapAfter = 1, startHint?: number): FlatContainer {
    if (this.regions.has(name)) throw new Error(`区块 ${name} 已存在`);
    if (capacity <= 0) throw new Error("容量必须 > 0");

    const sizeWithGap = capacity + gapAfter;
    let startIndex = -1;
    if (startHint !== undefined) {
      if (startHint < 0 || startHint + sizeWithGap > this.mem.memWords) throw new Error("起始位置越界");
      for (let j = 0; j < sizeWithGap; j++) {
        if (this.used[startHint + j]) throw new Error(`起始位置冲突：${name} 与已有占用重叠 @${startHint + j}`);
      }
      startIndex = startHint;
    } else {
      outer: for (let i = 0; i + sizeWithGap <= this.mem.memWords; i++) {
        for (let j = 0; j < sizeWithGap; j++) {
          if (this.used[i + j]) continue outer;
        }
        startIndex = i;
        break;
      }
      if (startIndex < 0) throw new Error("存储空间不足：找不到连续空位");
    }

    // 预留：槽位保持 EMPTY（不写 0），只标记 used
    this.markUsed(startIndex, sizeWithGap);
    this.regions.set(name, { startIndex, size: capacity, gapAfter });
    return this.containerInfo(name);
  }

  /** 写一个槽位：idx 越界（>= capacity）报错——"塞入超过固定大小的东西" */
  writeSlot(name: string, idx: number, value: string): void {
    const r = this.regions.get(name);
    if (!r) throw new Error(`区块 ${name} 不存在`);
    if (idx < 0 || idx >= r.size) {
      throw new Error(`写入越界：槽位 ${idx} 超出容量 ${r.size}（区块 ${name}）`);
    }
    this.mem.write(this.mem.indexToAddr(r.startIndex + idx), value);
  }

  /** 读一个槽位：空槽返回 EMPTY */
  readSlot(name: string, idx: number): string | null {
    const r = this.regions.get(name);
    if (!r) throw new Error(`区块 ${name} 不存在`);
    if (idx < 0 || idx >= r.size) throw new Error(`读取越界：槽位 ${idx} 超出容量 ${r.size}`);
    return this.mem.read(this.mem.indexToAddr(r.startIndex + idx));
  }

  /** 容器里已填槽数（空槽 = EMPTY，不算） */
  containerFilled(name: string): number {
    const r = this.regions.get(name);
    if (!r) throw new Error(`区块 ${name} 不存在`);
    let n = 0;
    for (let i = 0; i < r.size; i++) {
      if (this.mem.isWritten(this.mem.indexToAddr(r.startIndex + i))) n++;
    }
    return n;
  }

  private containerInfo(name: string): FlatContainer {
    const r = this.regions.get(name);
    if (!r) throw new Error(`区块 ${name} 不存在`);
    return {
      name,
      start: this.mem.indexToAddr(r.startIndex),
      capacity: r.size,
      gapAfter: r.gapAfter,
      filled: this.containerFilled(name),
    };
  }

  // ---------- 借空间（无分区存储的实战优势） ----------

  /**
   * 扩容：给区块追加 k 格。优先借用右侧相邻的空区（先吃掉自己的隔离带，再往右找空白）。
   * 无分区存储的"借"是轻操作——空格就在旁边，拿就是了；
   * 二进制分区制的"扩"是重操作（改分区表/迁移数据）。
   */
  extend(name: string, k: number): FlatContainer {
    const r = this.regions.get(name);
    if (!r) throw new Error(`区块 ${name} 不存在`);
    if (k <= 0) throw new Error(`扩容格数必须 > 0，得到 ${k}`);
    const oldEnd = r.startIndex + r.size;

    // 借空白：向右找 k 个"未写数据"的格（空槽/隔离带/纯空白都可借）。
    // 判断只看 mem 是否写入（written）——used 掩码是"预留"标记，
    // 而隔离带是"本区块自己的预留"，扩容时先吃掉它。
    let borrow = 0;
    let cursor = oldEnd;
    while (borrow < k && cursor < this.mem.memWords) {
      if (this.mem.isWritten(this.mem.indexToAddr(cursor))) break; // 别人的数据，不能借
      borrow++;
      cursor++;
    }
    if (borrow < k) throw new Error(`扩容失败：右侧只找到 ${borrow} 格空白（需 ${k} 格）`);

    // 借到：标记 used（含吃掉的原隔离带），更新区块大小
    this.markUsed(oldEnd, k);
    r.size += k;
    return this.containerInfo(name);
  }

  /**
   * 释放区块：内容格清回 EMPTY（0=空=不存在），解除占用掩码（含隔离带），
   * 空间立即可被后续分配复用。三进制语义：释放=归空，不需要二进制式的
   * "零填充+位图回收"——格子回到"没写过"就是自由空间。
   */
  release(name: string): void {
    const r = this.regions.get(name);
    if (!r) throw new Error(`区块 ${name} 不存在`);
    for (let i = 0; i < r.size; i++) {
      this.mem.clear(this.mem.indexToAddr(r.startIndex + i));
    }
    for (let i = 0; i < r.size + r.gapAfter; i++) {
      this.used[r.startIndex + i] = false;
    }
    this.regions.delete(name);
  }

  /**
   * 缩容：归还末尾 k 格给空白池。
   * 只允许归还"空槽"（EMPTY）——有内容的格子不能还，否则丢数据。
   */
  shrink(name: string, k: number): FlatContainer {
    const r = this.regions.get(name);
    if (!r) throw new Error(`区块 ${name} 不存在`);
    if (k <= 0) throw new Error(`缩容格数必须 > 0，得到 ${k}`);
    if (k > r.size) throw new Error(`缩容 ${k} 格超出当前大小 ${r.size}`);
    const newSize = r.size - k;
    // 只允许归还末尾的空槽
    for (let i = r.size - 1; i >= newSize; i--) {
      if (this.mem.isWritten(this.mem.indexToAddr(r.startIndex + i))) {
        throw new Error(`缩容失败：末尾第 ${r.size - i} 格有内容，不能归还`);
      }
    }
    // 归还：解除 used 标记
    for (let i = r.size - 1; i >= newSize; i--) this.used[r.startIndex + i] = false;
    r.size = newSize;
    return this.containerInfo(name);
  }

  /** 统计：物理格数 / 已用 / 空白（空=隔离带+未用） */
  stats(): { total: number; written: number; empty: number } {
    return {
      total: this.mem.memWords,
      written: this.mem.writtenCount,
      empty: this.mem.emptyCount,
    };
  }
}
