export interface CreatorReady {
  ok: true;
  nickname: string;
  username: string;
  privacyOptions: string[];
  commentDisabled: boolean;
  maxVideoPostDurationSec: number | null;
  /** True only in practice mode, so the form can be reviewed without a live TikTok call. */
  sample: boolean;
}

export interface CreatorMissing {
  ok: false;
  message: string;
}

export type CreatorState = CreatorReady | CreatorMissing;
