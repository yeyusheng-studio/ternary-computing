/**
 * TcFs —— 统一三态存储池上的文件系统 v0（TC-FS）
 *
 * 哲学：没有"外存"——文件 = 统一池的语义区块，目录也在池里，盘面自描述。
 * 二进制需要独立的文件系统层（分区表+inode 表+日志）因为 0/1 表达不了"空"；
 * 三进制：目录尾=未写=0=终止，未分配空间=空，文件边界=0 隔离带——盘面即目录。
 *
 * 盘面布局（全部是池内格子，重启后无需任何 JS 侧先验即可重建）：
 *   [超级块 @600] 3 字：[魔数][目录起始索引][目录容量（条目数）]
 *   [目录块 @602] 每条目 5 字：[inode][名字 trits 串（变宽格子）][contentLen][start][len]
 *                 尾条目不写 = EMPTY = 0 = 终止
 *   [数据区块]    内容按 9-trit 字拆块（机器码可装载），allocRaw 分配、0 隔离带划界
 *
 * 双名字体系（与真实文件系统同构）：
 *   inode = 机器的名字（目录条目首字，BIOS 机器码可比对）
 *   name  = 人的名字（tritCharsetCjk 编码，支持中文/π 等任意 BMP）
 *
 * v0 边界：write-once（同名拒绝）。覆盖/GC/追加留待后续版本。
 */

import { fromBalancedTernary, toBalancedTernary } from "./ternary.js";
import { TernaryFlatStore } from "./ternaryFlatStore.js";
import { textToTrits, tritsToText } from "./tritCharsetCjk.js";

export interface TcFsEntry {
  inode: number;
  name: string;        // 名字 trit 串
  nameText: string;    // 解码后的文本名
  contentLen: number;  // 内容 trit 数
  start: number;       // 数据区块起始内部索引
  len: number;         // 数据区块字数
}

const ENTRY_CELLS = 5;

export class TcFs {
  static MAGIC = "1T1T1T0T0";
  private pool: TernaryFlatStore;
  private superAt: number;
  private dirAt: number;
  private maxFiles: number;
  /** 内存索引（attach/format 后重建；真源在池内目录块） */
  private byInode = new Map<number, TcFsEntry>();
  private byName = new Map<string, number>(); // name trit 串 → inode

  constructor(pool: TernaryFlatStore, opts: { superAt?: number; dirAt?: number; maxFiles?: number } = {}) {
    this.pool = pool;
    this.superAt = opts.superAt ?? 600;   // 超级块 3 字：600..602
    this.dirAt = opts.dirAt ?? 604;       // 目录块（与超级块隔一空格）
    this.maxFiles = opts.maxFiles ?? 8;
  }

  /** 格式化：写超级块；目录区留空（EMPTY=0=没有文件） */
  format(): void {
    this.pool.createContainer(`TCFS_DIR`, this.maxFiles * ENTRY_CELLS, 1, this.dirAt);
    this.pool.raw.writeRaw(this.pool.raw.indexToAddr(this.superAt), TcFs.MAGIC);
    this.pool.raw.writeRaw(this.pool.raw.indexToAddr(this.superAt + 1), toBalancedTernary(this.dirAt));
    this.pool.raw.writeRaw(this.pool.raw.indexToAddr(this.superAt + 2), toBalancedTernary(this.maxFiles));
    this.byInode.clear();
    this.byName.clear();
  }

  /** 冷盘重建：只看池内超级块+目录块，重建索引（JS 侧零先验） */
  attach(): void {
    this.byInode.clear();
    this.byName.clear();
    const magic = this.cell(this.superAt);
    if (magic !== TcFs.MAGIC) throw new Error(`不是 TC-FS 盘（魔数=${magic}）`);
    const dirAt = fromBalancedTernary(this.cell(this.superAt + 1)!);
    const maxFiles = fromBalancedTernary(this.cell(this.superAt + 2)!);
    for (let i = 0; i < maxFiles; i++) {
      const base = dirAt + i * ENTRY_CELLS;
      const inodeCell = this.cell(base);
      if (inodeCell === null) break;          // 0=空=目录尾
      const inode = fromBalancedTernary(inodeCell);
      const name = this.cell(base + 1)!;
      const contentLen = fromBalancedTernary(this.cell(base + 2)!);
      const start = fromBalancedTernary(this.cell(base + 3)!);
      const len = fromBalancedTernary(this.cell(base + 4)!);
      const entry: TcFsEntry = { inode, name, nameText: tritsToText(name), contentLen, start, len };
      this.byInode.set(inode, entry);
      this.byName.set(name, inode);
    }
  }

  private cell(index: number): string | null {
    return this.pool.raw.read(this.pool.raw.indexToAddr(index));
  }

  /** 写文件（write-once）：内容按 9-trit 字拆块入池，目录登记。返回 inode。 */
  write(nameText: string, tritsContent: string, opts: { inode?: number } = {}): number {
    const name = textToTrits(nameText);
    if (this.byName.has(name)) throw new Error(`文件已存在（v0 write-once）: ${nameText}`);
    // 数据区块：9-trit 字拆块（尾字补 0），contentLen 保真
    const contentLen = tritsContent.length;
    const padded = tritsContent + "0".repeat((9 - (contentLen % 9)) % 9);
    const words: string[] = [];
    for (let i = 0; i < padded.length; i += 9) words.push(padded.slice(i, i + 9));
    const region = this.pool.allocRaw(`FILE_${nameText}`, words);
    const start = this.pool.raw.addrToIndex(region.start);
    // 目录条目：第一个空槽（inode 字未写）
    const dirAt = fromBalancedTernary(this.cell(this.superAt + 1)!);
    let slot = -1;
    for (let i = 0; i < this.maxFiles; i++) {
      if (this.cell(dirAt + i * ENTRY_CELLS) === null) { slot = i; break; }
    }
    if (slot < 0) throw new Error("目录已满");
    const inode = opts.inode ?? Math.max(0, ...[...this.byInode.keys()]) + 1;
    if ([...this.byInode.keys()].includes(inode)) throw new Error(`inode 冲突: ${inode}`);
    const base = dirAt + slot * ENTRY_CELLS;
    const w = (idx: number, v: string) => this.pool.raw.writeRaw(this.pool.raw.indexToAddr(idx), v);
    w(base, toBalancedTernary(inode));
    w(base + 1, name);
    w(base + 2, toBalancedTernary(contentLen));
    w(base + 3, toBalancedTernary(start));
    w(base + 4, toBalancedTernary(words.length));
    this.byInode.set(inode, { inode, name, nameText: tritsToText(name), contentLen, start, len: words.length });
    this.byName.set(name, inode);
    return inode;
  }

  /**
   * 覆盖写（v1）：同 inode 更新内容。旧数据块 release 归还池（格子清回 EMPTY，
   * 空间立即可复用），新块按 first-fit 分配；目录条目原位更新 start/contentLen/len。
   * inode 不变——文件的机器身份跨内容更新保持。
   */
  overwrite(nameText: string, tritsContent: string): number {
    const name = textToTrits(nameText);
    const inode = this.byName.get(name);
    if (inode === undefined) throw new Error(`文件不存在（无法覆盖）: ${nameText}`);
    const old = this.byInode.get(inode)!;
    this.pool.release(`FILE_${old.nameText}`);
    const contentLen = tritsContent.length;
    const padded = tritsContent + "0".repeat((9 - (contentLen % 9)) % 9);
    const words: string[] = [];
    for (let i = 0; i < padded.length; i += 9) words.push(padded.slice(i, i + 9));
    const region = this.pool.allocRaw(`FILE_${nameText}`, words);
    const start = this.pool.raw.addrToIndex(region.start);
    const dirAt = fromBalancedTernary(this.cell(this.superAt + 1)!);
    let slot = -1;
    for (let i = 0; i < this.maxFiles; i++) {
      const c = this.cell(dirAt + i * ENTRY_CELLS);
      if (c !== null && fromBalancedTernary(c) === inode) { slot = i; break; }
    }
    if (slot < 0) throw new Error("目录条目丢失（inode 无对应槽位）");
    const base = dirAt + slot * ENTRY_CELLS;
    const w = (idx: number, v: string) => this.pool.raw.writeRaw(this.pool.raw.indexToAddr(idx), v);
    w(base + 2, toBalancedTernary(contentLen));
    w(base + 3, toBalancedTernary(start));
    w(base + 4, toBalancedTernary(words.length));
    this.byInode.set(inode, { inode, name, nameText: tritsToText(name), contentLen, start, len: words.length });
    return inode;
  }

  /** 按名读：内容 trit 串（尾字补的 0 按 contentLen 切掉） */
  read(nameText: string): string {
    const name = textToTrits(nameText);
    const inode = this.byName.get(name);
    if (inode === undefined) throw new Error(`文件不存在: ${nameText}`);
    return this.readByInode(inode);
  }

  readByInode(inode: number): string {
    const e = this.byInode.get(inode);
    if (!e) throw new Error(`inode 不存在: ${inode}`);
    let s = "";
    for (let i = 0; i < e.len; i++) s += this.cell(e.start + i) ?? "000000000";
    return s.slice(0, e.contentLen);
  }

  /** 列出全部文件（按目录顺序） */
  list(): TcFsEntry[] {
    return [...this.byInode.values()].sort((a, b) => a.inode - b.inode);
  }

  has(nameText: string): boolean {
    return this.byName.has(textToTrits(nameText));
  }

  get fileCount(): number { return this.byInode.size; }
}
