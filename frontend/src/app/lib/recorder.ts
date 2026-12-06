/* ─── RECORDING FOR MUSIC ───
   Browsers tune the microphone for video calls by default, and every one of those
   filters damages music:
     · noise suppression treats a sustained note as background noise and fades it
       (harmonics and long notes suffer most),
     · automatic gain control rides the level up and down, flattening the
       difference between soft and loud (crescendos disappear) and pumping decays,
     · echo cancellation gates and smears anything that resembles a reflection.
   On top of that, MediaRecorder compresses to Opus at ~32-64 kbps, which smears
   pick attacks and the treble the technique detectors listen to.

   So here the filters are switched off, and the raw samples are captured and sent
   as a lossless WAV at the server's own sample rate (22.05 kHz mono) — nothing the
   transcriber could use is thrown away, and the file is still small (~2.6 MB a
   minute). If the browser can't capture raw samples, it falls back to
   MediaRecorder at the highest bitrate it offers. */

export const UPLOAD_SAMPLE_RATE = 22050;

export interface MicInfo { deviceId: string; label: string }

const MIC_KEY = "tabify.micDeviceId";

export function savedMic(): string | undefined {
  try { return localStorage.getItem(MIC_KEY) ?? undefined; } catch { return undefined; }
}
export function saveMic(deviceId: string) {
  try { localStorage.setItem(MIC_KEY, deviceId); } catch { /* storage blocked: fine */ }
}

/** Audio inputs. Labels are only filled in once the page has had mic permission. */
export async function listMics(): Promise<MicInfo[]> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter(d => d.kind === "audioinput")
      .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `Microphone ${i + 1}` }));
  } catch {
    return [];
  }
}

/** Mic constraints for instruments: every voice-call filter off, full quality. */
export function musicConstraints(deviceId?: string): MediaStreamConstraints {
  return {
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: { ideal: 1 },
      sampleRate: { ideal: 48000 },
      sampleSize: { ideal: 24 },
    },
    video: false,
  };
}

/** Which of the filters the browser actually agreed to switch off. */
export function filtersOff(stream: MediaStream) {
  const s = (stream.getAudioTracks()[0]?.getSettings?.() ?? {}) as MediaTrackSettings;
  return {
    echoCancellation: s.echoCancellation === false,
    noiseSuppression: s.noiseSuppression === false,
    autoGainControl: s.autoGainControl === false,
    all: s.echoCancellation === false && s.noiseSuppression === false && s.autoGainControl === false,
    sampleRate: s.sampleRate,
  };
}

/** Live level, for the meter and the "too quiet / too loud" advice. */
export interface Level { peak: number; rms: number; clipped: boolean }

export type LevelAdvice = "quiet" | "good" | "loud" | "clipping" | null;

/** What to tell the player, from the loudest moment of the last couple of seconds. */
export function adviceFor(recentPeak: number, clippedRecently: boolean): LevelAdvice {
  if (clippedRecently) return "clipping";
  if (recentPeak <= 0.0005) return null;          // silence: nothing played yet
  if (recentPeak < 0.06) return "quiet";           // below about -24 dBFS at its loudest
  if (recentPeak > 0.9) return "loud";
  return "good";
}

const TAP_SOURCE = `
class TabifyTap extends AudioWorkletProcessor {
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) this.port.postMessage({ t: currentTime, d: ch.slice(0) });
    return true;
  }
}
registerProcessor("tabify-tap", TabifyTap);
`;

/** Captures raw samples from a stream and turns them into a WAV at the end. */
export class PcmRecorder {
  private ctx: AudioContext | null = null;
  private chunks: Float32Array[] = [];
  private nodes: AudioNode[] = [];
  private fallback: MediaRecorder | null = null;
  private fallbackChunks: Blob[] = [];
  private sampleRate = 48000;
  private onLevel?: (l: Level) => void;
  private acc = { peak: 0, sum: 0, n: 0, clipped: false };

  /** The live analyser for the waveform display. */
  analyser: AnalyserNode | null = null;
  /** "wav" when raw capture works, otherwise the compressed fallback. */
  mode: "wav" | "compressed" = "wav";
  /** The AudioContext time of the take's first sample: converts the metronome's
      clock to the recording's. */
  firstSampleTime: number | null = null;

  /** The recording's AudioContext, for scheduling clicks on the same clock. */
  get context() { return this.ctx; }

  /** Seconds into the take for a time on the AudioContext clock. */
  toTakeTime(ctxTime: number) {
    return ctxTime - (this.firstSampleTime ?? ctxTime);
  }

  async start(stream: MediaStream, onLevel?: (l: Level) => void) {
    this.onLevel = onLevel;
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.sampleRate = ctx.sampleRate;
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser);
    this.analyser = analyser;
    const silent = ctx.createGain();
    silent.gain.value = 0;
    silent.connect(ctx.destination);
    this.nodes = [source, analyser, silent];

    try {
      if (!ctx.audioWorklet) throw new Error("no worklet");
      const url = URL.createObjectURL(new Blob([TAP_SOURCE], { type: "application/javascript" }));
      await ctx.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const tap = new AudioWorkletNode(ctx, "tabify-tap", { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
      tap.port.onmessage = e => {
        const { t, d } = e.data as { t: number; d: Float32Array };
        if (this.firstSampleTime === null) this.firstSampleTime = t;
        this.push(d);
      };
      source.connect(tap); tap.connect(silent);
      this.nodes.push(tap);
    } catch {
      try {
        // older browsers: the deprecated ScriptProcessor still delivers raw samples
        const proc = ctx.createScriptProcessor(4096, 1, 1);
        proc.onaudioprocess = e => {
          if (this.firstSampleTime === null) this.firstSampleTime = e.playbackTime;
          this.push(new Float32Array(e.inputBuffer.getChannelData(0)));
        };
        source.connect(proc); proc.connect(silent);
        this.nodes.push(proc);
      } catch {
        this.startCompressed(stream);
      }
    }
    if (ctx.state === "suspended") await ctx.resume();
  }

  private startCompressed(stream: MediaStream) {
    this.mode = "compressed";
    const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg", "audio/mp4"].find(t => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(stream, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 256000 });
    this.fallbackChunks = [];
    rec.ondataavailable = e => { if (e.data.size > 0) this.fallbackChunks.push(e.data); };
    rec.start();
    this.firstSampleTime = this.ctx?.currentTime ?? 0;   // close enough: MediaRecorder starts now
    this.fallback = rec;
  }

  private push(block: Float32Array) {
    this.chunks.push(block);
    const a = this.acc;
    for (let i = 0; i < block.length; i++) {
      const v = Math.abs(block[i]);
      if (v > a.peak) a.peak = v;
      if (v >= 0.99) a.clipped = true;
      a.sum += block[i] * block[i];
    }
    a.n += block.length;
    if (a.n >= this.sampleRate * 0.05) {            // report ~20 times a second
      this.onLevel?.({ peak: a.peak, rms: Math.sqrt(a.sum / a.n), clipped: a.clipped });
      this.acc = { peak: 0, sum: 0, n: 0, clipped: false };
    }
  }

  /** Stop and return the take: FLAC (or WAV, or the compressed fallback) and its extension. */
  async stop(): Promise<{ blob: Blob; ext: string; seconds: number }> {
    if (this.fallback) {
      const rec = this.fallback;
      const blob = await new Promise<Blob>(resolve => {
        rec.onstop = () => resolve(new Blob(this.fallbackChunks, { type: rec.mimeType || "audio/webm" }));
        rec.stop();
      });
      this.close();
      const ext = (rec.mimeType || "").includes("mp4") ? "mp4" : (rec.mimeType || "").includes("ogg") ? "ogg" : "webm";
      return { blob, ext, seconds: 0 };
    }
    const total = this.chunks.reduce((n, c) => n + c.length, 0);
    const pcm = new Float32Array(total);
    let o = 0;
    for (const c of this.chunks) { pcm.set(c, o); o += c.length; }
    this.chunks = [];
    const sr = this.sampleRate;
    this.close();
    const { samples, rate } = await resample(pcm, sr, UPLOAD_SAMPLE_RATE);
    // lossless FLAC is usually a quarter to two-thirds the size of WAV; keep
    // WAV in the rare case (pure noise) where it isn't smaller
    const flac = encodeFlac(samples, rate);
    const wavBytes = 44 + samples.length * 2;
    if (flac.size < wavBytes) return { blob: flac, ext: "flac", seconds: total / sr };
    return { blob: encodeWav(samples, rate), ext: "wav", seconds: total / sr };
  }

  close() {
    this.nodes.forEach(n => { try { n.disconnect(); } catch { /* already */ } });
    this.nodes = [];
    this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.analyser = null;
  }
}

/** High-quality sample-rate conversion via the browser's own resampler. */
async function resample(pcm: Float32Array, from: number, to: number): Promise<{ samples: Float32Array; rate: number }> {
  if (from === to || pcm.length === 0) return { samples: pcm, rate: from };
  try {
    const length = Math.max(1, Math.round(pcm.length * to / from));
    const off = new OfflineAudioContext(1, length, to);
    const buf = off.createBuffer(1, pcm.length, from);
    buf.copyToChannel(pcm, 0);
    const src = off.createBufferSource();
    src.buffer = buf; src.connect(off.destination); src.start();
    const out = await off.startRendering();
    return { samples: out.getChannelData(0), rate: to };
  } catch {
    return { samples: pcm, rate: from };           // send it at the original rate instead
  }
}

/** 16-bit PCM mono WAV. */
export function encodeWav(samples: Float32Array, rate: number): Blob {
  const bytes = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(bytes);
  const text = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  text(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVE");
  text(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  text(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([bytes], { type: "audio/wav" });
}

/* ─── FLAC (lossless) ───
   Recordings are uploaded as FLAC rather than WAV: the same 16-bit samples,
   bit for bit, in roughly half the bytes, so uploads finish sooner on slow
   connections. A small encoder: fixed predictors (orders 0-4, the best per
   block) and Rice-coded residuals with up to 16 partitions. Every modern
   browser and the server's decoder read it. */

class BitWriter {
  private buf = new Uint8Array(1 << 16);
  private len = 0;      // whole bytes written
  private acc = 0;      // pending bits, right-aligned (fewer than 8)
  private nacc = 0;
  private grow(n: number) {
    if (this.len + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.len + n) size *= 2;
    const next = new Uint8Array(size); next.set(this.buf.subarray(0, this.len)); this.buf = next;
  }
  /** Write the low `n` bits of `value` (0 ≤ n ≤ 32), most significant first. */
  bits(value: number, n: number) {
    if (n > 24) { this.bits(Math.floor(value / 0x1000000) & 0xff, n - 24); n = 24; value &= 0xffffff; }
    if (n === 0) return;
    this.grow(4);
    let acc = (this.acc << n) | (value & ((1 << n) - 1));   // ≤ 31 bits
    let nacc = this.nacc + n;
    while (nacc >= 8) { nacc -= 8; this.buf[this.len++] = (acc >>> nacc) & 0xff; }
    this.acc = acc & ((1 << nacc) - 1); this.nacc = nacc;
  }
  /** n zero bits then a one (unary). */
  unary(n: number) {
    while (n >= 24) { this.bits(0, 24); n -= 24; }
    this.bits(1, n + 1);
  }
  align() { if (this.nacc) this.bits(0, 8 - this.nacc); }
  get byteLength() { return this.len; }
  bytes(from = 0, to = this.len) { return this.buf.subarray(from, to); }
}

const CRC8 = (() => { const t = new Uint8Array(256); for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 0x80 ? ((c << 1) ^ 0x07) & 0xff : (c << 1) & 0xff; t[i] = c; } return t; })();
const CRC16 = (() => { const t = new Uint16Array(256); for (let i = 0; i < 256; i++) { let c = i << 8; for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x8005) & 0xffff : (c << 1) & 0xffff; t[i] = c; } return t; })();
const crc8 = (b: Uint8Array) => { let c = 0; for (const x of b) c = CRC8[c ^ x]; return c; };
const crc16 = (b: Uint8Array) => { let c = 0; for (const x of b) c = ((c << 8) & 0xffff) ^ CRC16[(c >> 8) ^ x]; return c; };

/** Residuals of the fixed predictor of `order` for samples[from, to). */
function fixedResidual(x: Int32Array, from: number, to: number, order: number, out: Int32Array) {
  for (let i = from + order, k = 0; i < to; i++, k++) {
    switch (order) {
      case 0: out[k] = x[i]; break;
      case 1: out[k] = x[i] - x[i - 1]; break;
      case 2: out[k] = x[i] - 2 * x[i - 1] + x[i - 2]; break;
      case 3: out[k] = x[i] - 3 * x[i - 1] + 3 * x[i - 2] - x[i - 3]; break;
      default: out[k] = x[i] - 4 * x[i - 1] + 6 * x[i - 2] - 4 * x[i - 3] + x[i - 4];
    }
  }
}

const zig = (v: number) => (v >= 0 ? 2 * v : -2 * v - 1);

/** Rice parameter and estimated cost in bits for residual[a, b): the
    parameter from the mean magnitude, cost from the closed form libFLAC uses. */
function riceCost(r: Int32Array, a: number, b: number): [number, number] {
  let sum = 0;
  for (let i = a; i < b; i++) { const v = r[i]; sum += v >= 0 ? 2 * v : -2 * v - 1; }
  const n = Math.max(1, b - a);
  let k = 0;
  while (k < 14 && n * 2 ** (k + 1) < sum) k++;
  return [k, n * (k + 1) + Math.floor(sum / 2 ** k)];
}

/** 16-bit mono FLAC, lossless. */
export function encodeFlac(samples: Float32Array, rate: number): Blob {
  const n = samples.length;
  const pcm = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = s < 0 ? Math.trunc(s * 0x8000) : Math.trunc(s * 0x7fff);   // same values as encodeWav
  }
  const BLOCK = 4096;
  const w = new BitWriter();
  // "fLaC" + STREAMINFO (last metadata block)
  w.bits(0x664c6143, 32);
  w.bits(1, 1); w.bits(0, 7); w.bits(34, 24);
  w.bits(BLOCK, 16); w.bits(BLOCK, 16);           // min / max block size
  w.bits(0, 24); w.bits(0, 24);                    // min / max frame size: unknown
  w.bits(rate, 20); w.bits(0, 3); w.bits(15, 5);   // rate, 1 channel, 16 bits
  w.bits(Math.floor(n / 2 ** 32), 4); w.bits(n >>> 0, 32);
  for (let i = 0; i < 16; i++) w.bits(0, 8);       // MD5: not computed (allowed)

  const res = new Int32Array(BLOCK);
  for (let start = 0, frame = 0; start < n; start += BLOCK, frame++) {
    const end = Math.min(n, start + BLOCK);
    const size = end - start;
    const head = w.byteLength;
    // frame header: sync, fixed blocksize, sizes "from header", mono, 16-bit
    w.bits(0x3ffe, 14); w.bits(0, 1); w.bits(0, 1);
    w.bits(7, 4);                                  // block size: 16-bit (size-1) at end of header
    w.bits(0, 4);                                  // sample rate: from STREAMINFO
    w.bits(0, 4); w.bits(4, 3); w.bits(0, 1);      // mono, 16 bits per sample
    // frame number, UTF-8 style
    if (frame < 0x80) w.bits(frame, 8);
    else if (frame < 0x800) { w.bits(0xc0 | (frame >> 6), 8); w.bits(0x80 | (frame & 0x3f), 8); }
    else if (frame < 0x10000) { w.bits(0xe0 | (frame >> 12), 8); w.bits(0x80 | ((frame >> 6) & 0x3f), 8); w.bits(0x80 | (frame & 0x3f), 8); }
    else { w.bits(0xf0 | (frame >> 18), 8); w.bits(0x80 | ((frame >> 12) & 0x3f), 8); w.bits(0x80 | ((frame >> 6) & 0x3f), 8); w.bits(0x80 | (frame & 0x3f), 8); }
    w.bits(size - 1, 16);
    w.bits(crc8(w.bytes(head)), 8);

    // pick the predictor order and partitioning that cost the fewest bits
    let best = { order: 0, porder: 0, bits: Infinity, params: [] as number[] };
    for (let order = 0; order <= Math.min(4, size - 1); order++) {
      fixedResidual(pcm, start, end, order, res);
      for (let porder = 0; porder <= 4; porder++) {
        const parts = 1 << porder;
        if (size % parts || size / parts <= order) break;
        const per = size / parts;
        let bits = 0; const params: number[] = [];
        for (let p = 0; p < parts; p++) {
          const a = p === 0 ? 0 : p * per - order, b = (p + 1) * per - order;
          const [k, c] = riceCost(res, a, b);
          params.push(k); bits += 4 + c;
        }
        bits += order * 16;
        if (bits < best.bits) best = { order, porder, bits, params };
      }
    }
    // subframe: FIXED, no wasted bits
    w.bits(0, 1); w.bits(8 | best.order, 6); w.bits(0, 1);
    for (let i = 0; i < best.order; i++) w.bits(pcm[start + i] & 0xffff, 16);
    fixedResidual(pcm, start, end, best.order, res);
    w.bits(0, 2); w.bits(best.porder, 4);          // Rice, 4-bit parameters
    const parts = 1 << best.porder, per = size / parts;
    for (let p = 0; p < parts; p++) {
      const k = best.params[p];
      w.bits(k, 4);
      const a = p === 0 ? 0 : p * per - best.order, b = (p + 1) * per - best.order;
      for (let i = a; i < b; i++) {
        const u = zig(res[i]);
        w.unary(Math.floor(u / 2 ** k));
        if (k) w.bits(u % 2 ** k, k);
      }
    }
    w.align();
    w.bits(crc16(w.bytes(head)), 16);
  }
  return new Blob([w.bytes().slice()], { type: "audio/flac" });
}
