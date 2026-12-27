const BOOTING_MS = 3 * 60_000;
const SYNCHING_END_MS = 10 * 60_000;
const JITTER_MIN = 0.75;
const JITTER_MAX = 1.25;

// A Client has one announcement age, beginning at its first successful
// connection. Broker epochs and protocol/wall-clock corrections cannot restart
// it. Call interval only when setting a renewal deadline, never when checking it.
export class AnnouncementTraffic {
  #now;
  #random;
  #startedAt;
  #elapsedMs = 0;

  constructor({ now = () => performance.now(), random = Math.random } = {}) {
    this.#now = now;
    this.#random = random;
  }

  observe(links) {
    if (
      this.#startedAt === undefined &&
      links.some(
        (link) =>
          ["CONNECTED", "RESTORING", "READY"].includes(link.state) &&
          Number.isFinite(link.lastConnection) &&
          link.lastConnection > 0,
      )
    )
      this.#startedAt = this.#now();
    return this.#startedAt !== undefined;
  }

  snapshot() {
    if (this.#startedAt !== undefined)
      this.#elapsedMs = Math.max(this.#elapsedMs, this.#now() - this.#startedAt);
    const elapsedMs = this.#elapsedMs;
    return {
      phase: elapsedMs < BOOTING_MS ? "BOOTING" : elapsedMs < SYNCHING_END_MS ? "SYNCHING" : "NORMAL",
      multiplier: elapsedMs < BOOTING_MS ? 1 : elapsedMs < SYNCHING_END_MS ? 2 : 3,
      elapsedMs,
    };
  }

  interval(baseMs, { maxIntervalMs = Infinity } = {}) {
    if (!Number.isFinite(baseMs) || baseMs <= 0) throw new RangeError("Invalid announcement interval");
    if (!(maxIntervalMs > 0)) throw new RangeError("Invalid announcement interval limit");
    const { multiplier } = this.snapshot();
    if (multiplier === 1) return baseMs;
    // Short wire leases keep their receiver-compatible expiry. Cap the whole
    // randomized range, rather than clipping samples into a burst at the limit.
    const nominal = Math.min(baseMs * multiplier, maxIntervalMs / JITTER_MAX);
    return Math.min(maxIntervalMs, nominal * (JITTER_MIN + this.#random() * (JITTER_MAX - JITTER_MIN)));
  }

  // Silence doubles only the next sampled interval. Never double a prior deadline.
  renewal(baseMs, { heardOthers, maxIntervalMs = Infinity }) {
    const interval = this.interval(baseMs, { maxIntervalMs });
    return Math.min(maxIntervalMs, heardOthers ? interval : interval * 2);
  }
}
