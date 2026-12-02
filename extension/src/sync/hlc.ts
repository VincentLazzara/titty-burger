// Hybrid logical clock (docs/dev-plan/02 §6), UUIDv7 ids and time helpers.

export function fmt(ms: number, counter: number, device: string): string {
  return `${String(ms).padStart(15, '0')}:${String(counter).padStart(5, '0')}:${device}`;
}

export function parse(version: string): [number, number, string] {
  const [ms, counter, ...rest] = version.split(':');
  return [Number(ms), Number(counter), rest.join(':')];
}

/** `a` wins against `b`. Versions compare as strings (COLLATE "C"); a missing version loses. */
export function newer(a: string | null | undefined, b: string | null | undefined): boolean {
  if (a == null) return false;
  return b == null || a > b;
}

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export function parseIsoMs(value: string): number {
  return Date.parse(value);
}

/** One device's clock. `tick()` makes a version; `receive()` is the HLC receive rule. */
export class HLC {
  constructor(
    readonly deviceId: string,
    public lastMs = 0,
    public counter = 0,
  ) {}

  tick(nowMs: number): string {
    if (nowMs > this.lastMs) {
      this.lastMs = nowMs;
      this.counter = 0;
    } else {
      this.counter += 1;
      if (this.counter > 99999) {
        this.lastMs += 1;
        this.counter = 0;
      }
    }
    return fmt(this.lastMs, this.counter, this.deviceId);
  }

  receive(ms: number, counter = 0): void {
    if (ms > this.lastMs || (ms === this.lastMs && counter > this.counter)) {
      this.lastMs = ms;
      this.counter = counter;
    }
  }

  receiveVersion(version: string): void {
    const [ms, counter] = parse(version);
    if (Number.isFinite(ms) && Number.isFinite(counter)) this.receive(ms, counter);
  }
}

let lastMs = 0;
let lastSeq = 0;

/** A UUIDv7 (RFC 9562). Ids from one context increase: rand_a holds a counter within one ms. */
export function uuid7(): string {
  let ms = Date.now();
  let seq = 0;
  if (ms <= lastMs) {
    ms = lastMs;
    seq = lastSeq + 1;
    if (seq > 0xfff) {
      ms += 1;
      seq = 0;
    }
  }
  lastMs = ms;
  lastSeq = seq;
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes.subarray(8));
  let t = ms;
  for (let i = 5; i >= 0; i--) {
    bytes[i] = t % 256;
    t = Math.floor(t / 256);
  }
  bytes[6] = 0x70 | (seq >> 8);
  bytes[7] = seq & 0xff;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  return formatUuid(bytes);
}

export function formatUuid(bytes: Uint8Array): string {
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
