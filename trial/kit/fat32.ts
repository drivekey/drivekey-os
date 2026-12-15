// Minimal FAT32 access to the stick's exchange partition inside a raw disk image (the VM's "USB stick").
// Small files in one folder only: list, read, write (new file), remove. Used only while the VM is off.
import {openSync, closeSync, readSync, writeSync, fsyncSync} from 'node:fs';

type Entry = {name: string; short: string; attr: number; cluster: number; size: number; slots: number[]};
const EOC = 0x0fffffff;

export class Fat32 {
  private fd: number; private bps: number; private spc: number; private reserved: number; private fats: number; private fatSize: number;
  private root: number; private clusters: number; private dataStart: number; private fsInfo: number;
  constructor(path: string, private base: number, private length: number, writable = false) {
    this.fd = openSync(path, writable ? 'r+' : 'r');
    try {
      const b = this.read(0, 512);
      if (b.readUInt16LE(510) !== 0xaa55 || b.toString('latin1', 82, 87) !== 'FAT32') throw Error('The exchange partition is not FAT32.');
      this.bps = b.readUInt16LE(11); this.spc = b[13]; this.reserved = b.readUInt16LE(14); this.fats = b[16]; this.fatSize = b.readUInt32LE(36);
      this.root = b.readUInt32LE(44); this.fsInfo = b.readUInt16LE(48);
      const total = b.readUInt32LE(32) || b.readUInt16LE(19);
      if (this.bps !== 512 || !this.spc || this.fats < 1 || this.fats > 2 || total * this.bps > length) throw Error('Unexpected FAT32 layout.');
      this.dataStart = this.reserved + this.fats * this.fatSize; this.clusters = Math.floor((total - this.dataStart) / this.spc);
    } catch (error) {closeSync(this.fd); throw error;}
  }
  close() {try {fsyncSync(this.fd);} catch {/* read-only */} closeSync(this.fd);}
  private read(at: number, size: number) {
    if (at < 0 || at + size > this.length) throw Error('Read outside the exchange partition.');
    const b = Buffer.alloc(size); if (readSync(this.fd, b, 0, size, this.base + at) !== size) throw Error('Short read from the stick image.'); return b;
  }
  private write(at: number, b: Buffer) {
    if (at < 0 || at + b.length > this.length) throw Error('Write outside the exchange partition.');
    if (writeSync(this.fd, b, 0, b.length, this.base + at) !== b.length) throw Error('Short write to the stick image.');
  }
  private get clusterBytes() {return this.bps * this.spc;}
  private clusterAt(n: number) {if (n < 2 || n >= this.clusters + 2) throw Error('Invalid cluster in the stick image.'); return (this.dataStart + (n - 2) * this.spc) * this.bps;}
  private fat(n: number) {return this.read(this.reserved * this.bps + n * 4, 4).readUInt32LE(0) & 0x0fffffff;}
  private setFat(n: number, value: number) {
    for (let copy = 0; copy < this.fats; copy++) {
      const at = (this.reserved + copy * this.fatSize) * this.bps + n * 4, old = this.read(at, 4).readUInt32LE(0), b = Buffer.alloc(4);
      b.writeUInt32LE(((old & 0xf0000000) | (value & 0x0fffffff)) >>> 0); this.write(at, b);
    }
  }
  private chain(start: number) {
    const out: number[] = [];
    for (let n = start; n >= 2 && n < 0x0ffffff8; n = this.fat(n)) {if (out.length > this.clusters) throw Error('Looping cluster chain in the stick image.'); out.push(n);}
    return out;
  }
  private freeCount(delta: number) {
    if (!this.fsInfo) return;
    const at = this.fsInfo * this.bps, b = this.read(at, 512);
    if (b.readUInt32LE(0) !== 0x41615252 || b.readUInt32LE(484) !== 0x61417272) return;
    const free = b.readUInt32LE(488); if (free !== 0xffffffff) b.writeUInt32LE(Math.max(0, free + delta), 488);
    b.writeUInt32LE(0xffffffff, 492); this.write(at, b);
  }
  private allocate(count: number) {
    const found: number[] = [], table = this.read(this.reserved * this.bps, Math.min(this.fatSize * this.bps, (this.clusters + 2) * 4));
    for (let n = 2; n < this.clusters + 2 && found.length < count; n++) if ((table.readUInt32LE(n * 4) & 0x0fffffff) === 0) found.push(n);
    if (found.length < count) throw Error('The stick has no free space.');
    found.forEach((n, i) => {this.setFat(n, i + 1 < found.length ? found[i + 1] : EOC); this.write(this.clusterAt(n), Buffer.alloc(this.clusterBytes));});
    this.freeCount(-count); return found;
  }
  private entries(dir: number): {list: Entry[]; slots: {at: number; free: boolean}[]} {
    const list: Entry[] = [], slots: {at: number; free: boolean}[] = []; let long: {order: number; text: string; at: number}[] = [], ended = false;
    for (const cluster of this.chain(dir)) {
      const at = this.clusterAt(cluster), data = this.read(at, this.clusterBytes);
      for (let i = 0; i < data.length; i += 32) {
        const e = data.subarray(i, i + 32), slot = at + i;
        if (ended || e[0] === 0) {ended = true; slots.push({at: slot, free: true}); continue;}
        if (e[0] === 0xe5) {slots.push({at: slot, free: true}); long = []; continue;}
        slots.push({at: slot, free: false});
        if ((e[11] & 0x3f) === 0x0f) {
          let text = ''; for (const o of [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30]) {const c = e.readUInt16LE(o); if (c === 0 || c === 0xffff) break; text += String.fromCharCode(c);}
          long.push({order: e[0] & 0x1f, text, at: slot}); continue;
        }
        const base = e.toString('latin1', 0, 8).trimEnd(), ext = e.toString('latin1', 8, 11).trimEnd(), short = ext ? base + '.' + ext : base;
        const name = long.length ? long.sort((a, b) => a.order - b.order).map(part => part.text).join('') : ((e[12] & 0x08) ? base.toLowerCase() : base) + (ext ? '.' + ((e[12] & 0x10) ? ext.toLowerCase() : ext) : '');
        if (!(e[11] & 0x08)) list.push({name, short, attr: e[11], cluster: (e.readUInt16LE(20) << 16 | e.readUInt16LE(26)) >>> 0, size: e.readUInt32LE(28), slots: [...long.map(part => part.at), slot]});
        long = [];
      }
    }
    return {list, slots};
  }
  private folder(name: string): number | null {
    const found = this.entries(this.root).list.find(e => e.name.toLowerCase() === name.toLowerCase() && (e.attr & 0x10));
    return found ? found.cluster : null;
  }
  /** Names and sizes of the files in a top-level folder; null when the folder does not exist. */
  list(folder: string): {name: string; size: number}[] | null {
    const dir = this.folder(folder); if (dir === null) return null;
    return this.entries(dir).list.filter(e => !(e.attr & 0x10)).map(e => ({name: e.name, size: e.size}));
  }
  readFile(folder: string, name: string, limit = 65536): Buffer | null {
    const dir = this.folder(folder); if (dir === null) return null;
    const entry = this.entries(dir).list.find(e => e.name.toLowerCase() === name.toLowerCase() && !(e.attr & 0x10)); if (!entry) return null;
    if (entry.size > limit) throw Error('File on the stick is larger than expected.');
    const parts = this.chain(entry.cluster).map(n => this.read(this.clusterAt(n), this.clusterBytes));
    const all = Buffer.concat(parts); if (all.length < entry.size) throw Error('File on the stick is cut short.');
    return all.subarray(0, entry.size);
  }
  remove(folder: string, name: string): boolean {
    const dir = this.folder(folder); if (dir === null) return false;
    const entry = this.entries(dir).list.find(e => e.name.toLowerCase() === name.toLowerCase() && !(e.attr & 0x10)); if (!entry) return false;
    const freed = entry.cluster >= 2 ? this.chain(entry.cluster) : [];
    for (const at of entry.slots) this.write(at, Buffer.from([0xe5]));
    for (const n of freed) this.setFat(n, 0);
    this.freeCount(freed.length); return true;
  }
  /** Writes a new file; an existing file of that name is an error (remove it first). */
  writeFile(folder: string, name: string, data: Buffer) {
    if (!/^[A-Za-z0-9._-]{1,80}$/.test(name) || !data.length || data.length > 65536) throw Error('Unsupported file for the stick.');
    const dir = this.folder(folder); if (dir === null) throw Error('The stick has no ' + folder + ' folder yet. Boot it once and create a wallet.');
    let {list, slots} = this.entries(dir);
    if (list.some(e => e.name.toLowerCase() === name.toLowerCase())) throw Error('A file of that name is already on the stick.');
    // 8.3 alias: six characters, ~N, three of the extension; unique in this folder.
    const dot = name.lastIndexOf('.'), stem = (dot > 0 ? name.slice(0, dot) : name).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'FILE';
    const ext = (dot > 0 ? name.slice(dot + 1) : '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 3);
    let short = Buffer.alloc(11, 0x20), tail = 1;
    for (;; tail++) {
      const base = (stem.slice(0, 8 - 1 - String(tail).length) + '~' + tail);
      short = Buffer.alloc(11, 0x20); short.write(base, 0, 'latin1'); short.write(ext, 8, 'latin1');
      const text = ext ? base + '.' + ext : base;
      if (!list.some(e => e.short === text)) break;
      if (tail > 9999) throw Error('No free short name on the stick.');
    }
    let sum = 0; for (const c of short) sum = (((sum & 1) << 7) + (sum >> 1) + c) & 0xff;
    const parts = Math.ceil(name.length / 13), need = parts + 1;
    const run = () => {for (let i = 0; i + need <= slots.length; i++) if (slots.slice(i, i + need).every(s => s.free)) return i; return -1;};
    let first = run();
    if (first < 0) {                                           // extend the folder by one zeroed cluster
      const chain = this.chain(dir), [added] = this.allocate(1); this.setFat(chain[chain.length - 1], added);
      ({list, slots} = this.entries(dir)); first = run(); if (first < 0) throw Error('The stick folder is full.');
    }
    const clusters = this.allocate(Math.ceil(data.length / this.clusterBytes));
    clusters.forEach((n, i) => this.write(this.clusterAt(n), data.subarray(i * this.clusterBytes, (i + 1) * this.clusterBytes)));
    for (let p = parts; p >= 1; p--) {                         // long-name entries come first, last part first
      const e = Buffer.alloc(32, 0xff), piece = name.slice((p - 1) * 13, p * 13);
      e[0] = p | (p === parts ? 0x40 : 0); e[11] = 0x0f; e[12] = 0; e[13] = sum; e.writeUInt16LE(0, 26);
      [1, 3, 5, 7, 9, 14, 16, 18, 20, 22, 24, 28, 30].forEach((o, i) => e.writeUInt16LE(i < piece.length ? piece.charCodeAt(i) : i === piece.length ? 0 : 0xffff, o));
      this.write(slots[first + parts - p].at, e);
    }
    const now = new Date(), date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate(), time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const e = Buffer.alloc(32); short.copy(e, 0); e[11] = 0x20;
    e.writeUInt16LE(time, 14); e.writeUInt16LE(date, 16); e.writeUInt16LE(date, 18); e.writeUInt16LE(clusters[0] >>> 16, 20);
    e.writeUInt16LE(time, 22); e.writeUInt16LE(date, 24); e.writeUInt16LE(clusters[0] & 0xffff, 26); e.writeUInt32LE(data.length, 28);
    this.write(slots[first + parts].at, e);
  }
}
