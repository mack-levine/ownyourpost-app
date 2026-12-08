import { spawn } from 'node:child_process';

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError?: Error;
}

const STDERR_TAIL = 8_000;

/** Runs a binary with an args array. Never goes through a shell. */
export function execFile(bin: string, args: string[], opts: { timeoutMs?: number } = {}): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let err = '';
    let timedOut = false;
    let settled = false;
    const done = (r: Omit<ExecResult, 'stdout' | 'stderr' | 'timedOut'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...r, stdout: Buffer.concat(out).toString('utf8'), stderr: err, timedOut });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, opts.timeoutMs ?? 30 * 60_000);
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => {
      err = (err + d.toString('utf8')).slice(-STDERR_TAIL);
    });
    child.on('error', (e) => done({ code: null, spawnError: e }));
    child.on('close', (code) => done({ code }));
  });
}

export const ffmpegBin = () => process.env.FFMPEG_PATH || 'ffmpeg';
export const ffprobeBin = () => process.env.FFPROBE_PATH || 'ffprobe';

export type MediaErrorCode =
  | 'spawn_failed' | 'ffmpeg_failed' | 'ffprobe_failed' | 'timeout' | 'bad_probe'
  | 'unknown_spec' | 'source_mismatch' | 'source_too_long' | 'source_too_short'
  | 'too_large' | 'not_faststart' | 'storage_failed';

export interface MediaError {
  code: MediaErrorCode;
  message: string;
  stderrTail?: string;
}

export type Result<T> = ({ ok: true } & T) | { ok: false; error: MediaError };

export function execError(r: ExecResult, tool: 'ffmpeg' | 'ffprobe'): MediaError {
  if (r.spawnError) return { code: 'spawn_failed', message: `${tool} could not start: ${r.spawnError.message}` };
  if (r.timedOut) return { code: 'timeout', message: `${tool} timed out`, stderrTail: r.stderr };
  return { code: tool === 'ffmpeg' ? 'ffmpeg_failed' : 'ffprobe_failed', message: `${tool} exited with ${r.code}`, stderrTail: r.stderr };
}
