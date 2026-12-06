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

  /** Stop and return the take: a WAV (or the compressed fallback) and its extension. */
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
