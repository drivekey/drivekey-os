import type {HinkalEvmExpectedRequest} from '../core/hinkal-prepared-witness';

export class W {
  chunks: Buffer[] = [];
  bytes(b: Uint8Array) { this.chunks.push(Buffer.from(b)); }
  count(n: number) { if (!Number.isInteger(n) || n < 0 || n > 255) throw Error('Invalid Hinkal count.'); this.bytes(Buffer.from([n])); }
  field(b: Uint8Array, max: number) {
    if (b.length > max || b.length > 65535) throw Error('Hinkal field exceeds limit.');
    const n = Buffer.alloc(2); n.writeUInt16BE(b.length); this.bytes(n); this.bytes(b);
  }
  text(s: string, max: number) {
    const b = Buffer.from(s, 'utf8');
    try {
      if (new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(b) !== s) throw Error('Lossy Hinkal text.');
      this.field(b, max);
    } finally { b.fill(0); }
  }
  list(values: string[], max = 78) { this.count(values.length); values.forEach(s => this.text(s, max)); }
  matrix(values: string[][]) { this.count(values.length); values.forEach(r => this.list(r)); }
  finish(max: number) {
    try { const b = Buffer.concat(this.chunks); if (b.length > max) { b.fill(0); throw Error('Hinkal frame exceeds limit.'); } return b; }
    finally { this.chunks.forEach(b => b.fill(0)); }
  }
}
export class R {
  at = 0;
  constructor(private frame: Buffer, max: number) { if (!Buffer.isBuffer(frame) || frame.length > max) throw Error('Hinkal frame exceeds limit.'); }
  bytes(n: number) { if (n < 0 || this.at + n > this.frame.length) throw Error('Truncated Hinkal frame.'); const b = this.frame.subarray(this.at, this.at + n); this.at += n; return b; }
  count(max: number) { const n = this.bytes(1)[0]; if (n > max) throw Error('Hinkal count exceeds limit.'); return n; }
  field(max: number) { const n = this.bytes(2).readUInt16BE(); if (n > max) throw Error('Hinkal field exceeds limit.'); return this.bytes(n); }
  text(max: number) { return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(this.field(max)); }
  list(maxCount: number, max = 78) { return Array.from({length: this.count(maxCount)}, () => this.text(max)); }
  matrix(rows: number, columns: number) { return Array.from({length: this.count(rows)}, () => this.list(columns)); }
  magic(value: string) { if (!this.bytes(8).equals(Buffer.from(value))) throw Error('Wrong Hinkal frame purpose/version.'); }
  end() { if (this.at !== this.frame.length) throw Error('Trailing Hinkal frame data.'); }
}
function nullableList(w: W, value: string[] | null, max = 78) { w.count(value === null ? 0 : 1); if (value !== null) w.list(value, max); }
function readNullableList(r: R, count: number, max = 78) { return r.count(1) === 0 ? null : r.list(count, max); }

export function writeHinkalExpectedRequest(w: W, q: HinkalEvmExpectedRequest) {
  w.text(q.chainId, 15); w.text(q.hinkalAddress, 42); w.list(q.erc20Addresses, 42); w.list(q.amountChanges);
  w.text(q.externalAddress, 42); w.text(q.relay, 42);
  w.text(q.feeStructure.feeToken, 42); w.text(q.feeStructure.flatFee, 78); w.text(q.feeStructure.variableRate, 78);
  w.text(q.externalActionId, 8); w.text(q.externalActionMetadata, 16386);
  w.count(q.onChainCreation.length); q.onChainCreation.forEach(b => w.count(b ? 1 : 0));
  nullableList(w, q.recipientAddress, 512);
  w.count(q.recipientAmounts === null ? 0 : 1); if (q.recipientAmounts !== null) w.matrix(q.recipientAmounts);
  nullableList(w, q.selfOutputAmounts); w.list(q.inputCommitments);
  w.text(q.messageSeed, 78); w.list(q.slippageValues);
}

export function readHinkalExpectedRequest(r: R) {
  const chainId = r.text(15), hinkalAddress = r.text(42), erc20Addresses = r.list(5, 42), amountChanges = r.list(5);
  const externalAddress = r.text(42), relay = r.text(42);
  const feeStructure = {feeToken: r.text(42), flatFee: r.text(78), variableRate: r.text(78)};
  const externalActionId = r.text(8), externalActionMetadata = r.text(16386);
  const onChainCreation = Array.from({length: r.count(5)}, () => r.count(1) === 1);
  const recipientAddress = readNullableList(r, 8, 512);
  const recipientAmounts = r.count(1) === 0 ? null : r.matrix(8, 5);
  const selfOutputAmounts = readNullableList(r, 8), inputCommitments = r.list(30);
  const messageSeed = r.text(78), slippageValues = r.list(5);
  return {chainId, hinkalAddress, erc20Addresses, amountChanges, externalAddress, relay, feeStructure,
    externalActionId, externalActionMetadata, onChainCreation, recipientAddress, recipientAmounts, selfOutputAmounts,
    inputCommitments, useBlockedUtxos: false as const, createBlockedUtxos: false as const, messageSeed, skipLock: false as const, slippageValues};
}


