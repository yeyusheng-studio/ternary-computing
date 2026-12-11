/**
 * MediaFS —— 统一池上的媒体文件系统 + Shell
 *
 * 在 PoolScheduler 上加一层文件语义：
 *   · store(name, type, data) → 分配 PERSISTENT 区域，写入数据
 *   · load(name) → 读回数据
 *   · list() → 列出所有文件
 *   · remove(name) → 释放区域
 *   · Shell：parse 命令 → 路由到子系统
 *
 * 文件元数据驻池头区域（RESERVED），数据区由 PoolScheduler PERSISTENT 类管理。
 */

import { PoolManager } from "./poolManager.js";
import type { PoolStoreLike } from "./poolManager.js";
import { TernaryDiskDevice } from "./tdd.js";
import { crc16OfCells } from "./crc16.js";

export type FileType = "video" | "audio" | "text" | "raw";

export interface FileEntry {
  name: string;
  type: FileType;
  cells: number;
  /** 旧式校验和（前 100 格线性累加，保留兼容） */
  checksum: number;
  /** CRC-16/CCITT 覆盖全部格（新；缺省表示旧数据） */
  crc16?: number;
}

export interface ShellResult {
  ok: boolean;
  output: string;
}

const FILE_MAGIC = "1T0T1T1T1";
const HEADER_CELLS = 200;  // 文件元数据区

export class MediaFS {
  private pm: PoolManager;
  private files = new Map<string, FileEntry>();
  private raw: PoolStoreLike["raw"];

  constructor(store: PoolStoreLike, totalCells: number) {
    this.raw = store.raw;
    this.pm = new PoolManager(store, totalCells, { bandwidthCellsPerSec: 80_000_000, frameRate: 24 });
    this.pm.reserve({ name: "kernel", owner: "system", cls: "RESERVED", cells: 50_000, pinned: true });
    this.pm.reserve({ name: "fs-meta", owner: "fs", cls: "RESERVED", cells: HEADER_CELLS, pinned: true });
  }

  /** 预留显示双槽（播放器用） */
  reserveDisplay(w: number, h: number): { front: number; back: number } {
    const front = this.pm.reserve({ name: "display-front", owner: "display", cls: "DISPLAY", cells: w * h, pinned: true });
    const back = this.pm.reserve({ name: "display-back", owner: "display", cls: "DISPLAY", cells: w * h, pinned: true });
    return { front: front.base, back: back.base };
  }

  /** 存文件 */
  store(name: string, type: FileType, data: string[]): FileEntry | null {
    if (this.files.has(name)) return null;  // 已存在
    const r = this.pm.alloc({ name: `file:${name}`, owner: "fs", cls: "PERSISTENT", cells: data.length, opts: { compressible: type !== "raw" } });
    if (!r) return null;
    for (let i = 0; i < data.length; i++) this.raw.writeRawAt(r.base + i, data[i]);
    let cs = 0;
    for (let i = 0; i < Math.min(100, data.length); i++) cs += fromBal(data[i]);
    const crc16 = crc16OfCells(data);
    const entry: FileEntry = { name, type, cells: data.length, checksum: cs, crc16 };
    this.files.set(name, entry);
    return entry;
  }

  /** 读文件 */
  load(name: string): string[] | null {
    if (!this.files.has(name)) return null;
    const entry = this.files.get(name)!;
    const r = this.pm.regionsAll().find(r => r.name === `file:${name}`);
    if (!r) return null;
    const out: string[] = [];
    for (let i = 0; i < r.cells; i++) out.push(this.raw.readAt(r.base + i) ?? "0");
    if (entry.crc16 !== undefined) {
      if (crc16OfCells(out) !== entry.crc16) return null;   // 全格 CRC 校验
    } else {
      let cs = 0;
      for (let i = 0; i < Math.min(100, out.length); i++) cs += fromBal(out[i]);
      if (cs !== entry.checksum) return null;               // 旧数据退回旧校验
    }
    return out;
  }

  /** 列文件 */
  list(): FileEntry[] {
    return [...this.files.values()];
  }

  /** 删文件 */
  remove(name: string): boolean {
    if (!this.files.has(name)) return false;
    const r = this.pm.regionsAll().find(r => r.name === `file:${name}`);
    if (r) this.pm.free(r.id);
    this.files.delete(name);
    return true;
  }

  has(name: string): boolean { return this.files.has(name); }

  /**
   * v1.1 状态导出：文件元数据 + 区域布局 + 全池格的 TDD 打包（base64）——持久化用。
   * 盘面序列化格式就是 TDD 协议本身：磁盘的"镜像"与"真盘"是同一格式。
   */
  exportState(): {
    files: FileEntry[];
    regions: { name: string; owner: string; cls: string; base: number; cells: number; pinned: boolean; compressible: boolean }[];
    tdd: string;
  } {
    const total = this.pm.stats().total;
    const words: (string | null)[] = new Array(total);
    for (let i = 0; i < total; i++) words[i] = this.raw.readAt(i);
    const bytes = TernaryDiskDevice.packWords(words);
    const CH = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let b64 = "";
    for (let i = 0; i < bytes.length; i += 3) {
      const b0 = bytes[i], b1 = bytes[i + 1] ?? 0, b2 = bytes[i + 2] ?? 0;
      b64 += CH[b0 >> 2] + CH[((b0 & 3) << 4) | (b1 >> 4)]
        + (i + 1 < bytes.length ? CH[((b1 & 15) << 2) | (b2 >> 6)] : "=")
        + (i + 2 < bytes.length ? CH[b2 & 63] : "=");
    }
    const regions = this.pm.regionsAll().map(r => ({
      name: r.name, owner: r.owner, cls: r.cls, base: r.base, cells: r.cells,
      pinned: r.pinned, compressible: r.compressible,
    }));
    return { files: Array.from(this.files.values()), regions, tdd: b64 };
  }

  /** v1.1 状态导入：还原区域布局、池格与文件表（与 exportState 严格互逆） */
  importState(st: {
    files: FileEntry[];
    regions: { name: string; owner: string; cls: string; base: number; cells: number; pinned: boolean; compressible: boolean }[];
    tdd: string;
  }): void {
    const CH = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const clean = st.tdd.replace(/=/g, "");
    const bytes = new Uint8Array(Math.floor((clean.length * 6) / 8));
    let bl = 0, acc = 0, nbits = 0;
    for (const ch of clean) {
      const v = CH.indexOf(ch);
      if (v < 0) throw new Error("TDD base64 非法字符");
      acc = ((acc << 6) | v) >>> 0;
      nbits += 6;
      if (nbits >= 8) { nbits -= 8; bytes[bl++] = (acc >>> nbits) & 255; }
    }
    const total = this.pm.stats().total;
    const words = TernaryDiskDevice.unpackWords(bytes, total);
    for (let i = 0; i < total; i++) {
      const w = words[i];
      if (w !== null) this.raw.writeRawAt(i, w);
    }
    // 区域布局还原（按基址升序，与导出布局逐格对齐）
    for (const r of [...st.regions].sort((a, b) => a.base - b.base))
      this.pm.restoreRegion({ name: r.name, owner: r.owner, cls: r.cls as never, cells: r.cells, base: r.base, opts: { pinned: r.pinned, compressible: r.compressible } });
    for (const f of st.files) this.files.set(f.name, f);
  }

  getPool(): PoolManager { return this.pm; }
}

function fromBal(s: string): number {
  let val = 0, pow = 1;
  for (let k = s.length - 1; k >= 0; k--, pow *= 3) {
    const ch = s[k];
    val += (ch === "T" ? -1 : ch === "1" ? 1 : 0) * pow;
  }
  return val;
}

/* ---------- Shell ---------- */

export interface PlayState {
  playing: boolean;
  type: "" | "video" | "audio";
  file: string;
  frameIdx: number;
  totalFrames: number;
  sampleIdx: number;
  totalSamples: number;
}

export class Shell {
  private mfs: MediaFS;
  private history: string[] = [];
  private playState: PlayState = { playing: false, type: "", file: "", frameIdx: 0, totalFrames: 0, sampleIdx: 0, totalSamples: 0 };
  private videoDec: { next: () => { type: string; index: number } | null } | null = null;
  private audioData: Int16Array | null = null;
  private audioPos = 0;

  constructor(mfs: MediaFS) { this.mfs = mfs; }

  getPlayState(): PlayState { return { ...this.playState }; }

  /** 注册解码器（由外部编解码器注入） */
  registerVideoDec(dec: { next: () => { type: string; index: number } | null }): void { this.videoDec = dec; }
  registerAudioData(data: Int16Array): void { this.audioData = data; this.playState.totalSamples = data.length; }

  exec(cmd: string): ShellResult {
    this.history.push(cmd);
    const parts = cmd.trim().split(/\s+/);
    const cmd0 = parts[0];

    switch (cmd0) {
      case "ls": {
        const files = this.mfs.list();
        if (!files.length) return { ok: true, output: "(空)" };
        const lines = files.map(f => `${f.name.padEnd(20)} ${f.type.padEnd(8)} ${f.cells.toLocaleString()} 格`);
        return { ok: true, output: lines.join("\n") };
      }
      case "free": {
        const st = this.mfs.getPool().stats();
        return { ok: true, output: `已用 ${st.used.toLocaleString()} / ${st.total.toLocaleString()} 格（${(st.utilization * 100).toFixed(1)}%）· 余 ${st.free.toLocaleString()} 格 · 最大空闲块 ${st.largestFree.toLocaleString()}` };
      }
      case "rm": {
        if (!parts[1]) return { ok: false, output: "用法: rm <文件名>" };
        const ok = this.mfs.remove(parts[1]);
        return { ok, output: ok ? `已删除 ${parts[1]}` : `未找到 ${parts[1]}` };
      }
      case "info": {
        if (!parts[1]) return { ok: false, output: "用法: info <文件名>" };
        const f = this.mfs.list().find(f => f.name === parts[1]);
        if (!f) return { ok: false, output: `未找到 ${parts[1]}` };
        return { ok: true, output: `${f.name} · 类型 ${f.type} · ${f.cells.toLocaleString()} 格 · 校验和 ${f.checksum}` };
      }
      case "play": {
        if (!parts[1]) return { ok: false, output: "用法: play <文件名>" };
        const name = parts[1];
        const f = this.mfs.list().find(f => f.name === name);
        if (!f) return { ok: false, output: `未找到 ${name}` };
        if (f.type === "video") {
          if (!this.videoDec) return { ok: false, output: "视频解码器未注册" };
          this.playState = { playing: true, type: "video", file: name, frameIdx: 0, totalFrames: 0, sampleIdx: 0, totalSamples: 0 };
          return { ok: true, output: `播放视频 ${name}` };
        } else if (f.type === "audio") {
          if (!this.audioData) return { ok: false, output: "音频数据未注册" };
          this.playState = { playing: true, type: "audio", file: name, frameIdx: 0, totalFrames: 0, sampleIdx: 0, totalSamples: this.audioData.length };
          return { ok: true, output: `播放音频 ${name}（${this.audioData.length} 样本）` };
        }
        return { ok: false, output: `不支持的播放类型: ${f.type}` };
      }
      case "stop": {
        this.playState.playing = false;
        return { ok: true, output: "已停止" };
      }
      case "status": {
        const p = this.playState;
        if (!p.playing) return { ok: true, output: "未在播放" };
        if (p.type === "video") return { ok: true, output: `播放视频 ${p.file} · 帧 ${p.frameIdx}/${p.totalFrames}` };
        return { ok: true, output: `播放音频 ${p.file} · 样本 ${p.sampleIdx}/${p.totalSamples}` };
      }
      case "tick": {
        if (!this.playState.playing) return { ok: false, output: "未在播放" };
        if (this.playState.type === "video" && this.videoDec) {
          const got = this.videoDec.next();
          if (!got) { this.playState.playing = false; return { ok: true, output: "播放完毕" }; }
          this.playState.frameIdx = got.index + 1;
          return { ok: true, output: `帧 ${this.playState.frameIdx}` };
        }
        if (this.playState.type === "audio" && this.audioData) {
          this.audioPos += 44100 / 30;  // 30fps tick
          if (this.audioPos >= this.audioData.length) { this.playState.playing = false; return { ok: true, output: "播放完毕" }; }
          this.playState.sampleIdx = Math.floor(this.audioPos);
          return { ok: true, output: `样本 ${this.playState.sampleIdx}` };
        }
        return { ok: false, output: "无播放内容" };
      }
      case "help":
        return { ok: true, output: "命令: ls · free · rm <名> · info <名> · play <名> · stop · status · tick · help" };
      default:
        return { ok: false, output: `未知命令: ${cmd0}（help 查看可用命令）` };
    }
  }

  getHistory(): string[] { return [...this.history]; }
}