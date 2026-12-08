// Mixes music into a video in the browser, so the file that is saved is the file every platform gets
// (none of their APIs lets an outside app pick music: docs/platforms/music-and-audio.md).
// The picture is copied as it is, packet for packet; only the sound is made again, as AAC at 48 kHz.

import {
  ALL_FORMATS, AudioBufferSink, AudioBufferSource, BlobSource, BufferTarget, EncodedPacketSink, EncodedVideoPacketSource,
  Input, Mp4OutputFormat, Output, canEncodeAudio,
} from 'mediabunny';

export interface MixSettings {
  /** 0 to 1: how loud the video's own sound is. */
  originalVolume: number;
  /** 0 to 1: how loud the music is. */
  musicVolume: number;
  /** Where in the track the music starts, in seconds. */
  musicStartSec: number;
}

export const SAMPLE_RATE = 48_000;
export const FADE_SEC = 1.5;

export class MixError extends Error {
  constructor(message: string) { super(message); this.name = 'MixError'; }
}

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/** Settings made safe: volumes inside 0..1, the start inside the track. */
export function cleanSettings(s: MixSettings, musicSec: number | null): MixSettings {
  const start = Number.isFinite(s.musicStartSec) ? Math.max(0, s.musicStartSec) : 0;
  return {
    originalVolume: clamp01(s.originalVolume),
    musicVolume: clamp01(s.musicVolume),
    musicStartSec: musicSec && musicSec > 0 ? Math.min(start, Math.max(0, musicSec - 0.5)) : 0,
  };
}

/** True when the music runs out before the video ends from the chosen start, so it has to repeat. */
export function needsLoop(videoSec: number, musicSec: number, startSec: number): boolean {
  return musicSec - startSec < videoSec;
}

/** When the fade-out starts: the last FADE_SEC of the video, or halfway through a very short one. */
export function fadeStart(videoSec: number): number {
  return Math.max(videoSec / 2, videoSec - FADE_SEC);
}

/** Reads the length of an audio file the owner picked or uploaded. */
export async function decodeMusic(bytes: ArrayBuffer): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext({ numberOfChannels: 2, length: 1, sampleRate: SAMPLE_RATE });
  try {
    return await ctx.decodeAudioData(bytes.slice(0));
  } catch {
    throw new MixError('This audio file could not be opened. MP3, M4A and WAV work in every browser.');
  }
}

/**
 * Returns a new MP4: the same picture, with the video's own sound and the music mixed at the chosen volumes.
 * The music fades out over the last FADE_SEC and repeats if it is shorter than the video.
 */
export async function mixVideo(video: Blob, music: AudioBuffer | null, settings: MixSettings): Promise<Blob> {
  if (!(await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: SAMPLE_RATE }))) {
    throw new MixError('This browser cannot make the sound platforms need (AAC). Use Chrome, Edge or Safari.');
  }
  const s = cleanSettings(settings, music?.duration ?? null);
  const input = new Input({ source: new BlobSource(video), formats: ALL_FORMATS });
  try {
    const vTrack = await input.getPrimaryVideoTrack();
    const codec = vTrack?.codec ?? null;
    const decoderConfig = vTrack ? await vTrack.getDecoderConfig() : null;
    if (!vTrack || !codec || !decoderConfig) throw new MixError('This video could not be read. MP4 or MOV from a phone works.');
    const aTrack = await input.getPrimaryAudioTrack();
    const t0 = await input.getFirstTimestamp();
    const seconds = (await input.computeDuration()) - t0;
    if (!(seconds > 0)) throw new MixError('This video has no length.');

    const ctx = new OfflineAudioContext({ numberOfChannels: 2, length: Math.ceil(seconds * SAMPLE_RATE), sampleRate: SAMPLE_RATE });
    if (aTrack && s.originalVolume > 0) {
      if (!(await aTrack.canDecode())) {
        throw new MixError('This browser cannot read the video’s own sound. Set “Video’s own sound” to 0% to use only the music, or try Chrome.');
      }
      const gain = ctx.createGain();
      gain.gain.value = s.originalVolume;
      gain.connect(ctx.destination);
      try {
        for await (const { buffer, timestamp } of new AudioBufferSink(aTrack).buffers()) {
          const at = timestamp - t0;
          if (at >= seconds) break;
          const node = ctx.createBufferSource();
          node.buffer = buffer;
          node.connect(gain);
          node.start(Math.max(0, at), at < 0 ? -at : 0);
        }
      } catch {
        // A damaged sound track (seen on staging 2026-12-04 with a corrupted test file) fails here, not in canDecode.
        throw new MixError('The video’s own sound could not be read. Set “Video’s own sound” to 0% to use only the music.');
      }
    }
    if (music && s.musicVolume > 0) {
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(s.musicVolume, 0);
      gain.gain.setValueAtTime(s.musicVolume, fadeStart(seconds));
      gain.gain.linearRampToValueAtTime(0, seconds);
      gain.connect(ctx.destination);
      const node = ctx.createBufferSource();
      node.buffer = music;
      node.loop = needsLoop(seconds, music.duration, s.musicStartSec);
      node.connect(gain);
      node.start(0, s.musicStartSec);
    }
    const mixed = await ctx.startRendering();

    const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
    const videoOut = new EncodedVideoPacketSource(codec);
    output.addVideoTrack(videoOut, { rotation: vTrack.rotation });
    const audioOut = new AudioBufferSource({ codec: 'aac', bitrate: 128_000 }, { startTimestamp: t0 });
    output.addAudioTrack(audioOut);
    await output.start();
    const copyVideo = (async () => {
      let first = true;
      for await (const packet of new EncodedPacketSink(vTrack).packets()) {
        await videoOut.add(packet, first ? { decoderConfig } : undefined);
        first = false;
      }
    })();
    await Promise.all([copyVideo, audioOut.add(mixed)]);
    await output.finalize();
    const bytes = output.target.buffer;
    if (!bytes) throw new MixError('The mixed video came out empty. Try again.');
    return new Blob([bytes], { type: 'video/mp4' });
  } finally {
    input.dispose();
  }
}
