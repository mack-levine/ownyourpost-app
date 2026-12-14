'use client';

import { useState } from 'react';

export function CopyButton({ text, small, label = 'Copy caption' }: { text: string; small?: boolean; label?: string }) {
  const [done, setDone] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <button
      type="button" className={small ? 'secondary sm' : 'secondary'}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone('copied');
        } catch {
          setDone('failed');
        }
      }}
    >
      {done === 'copied' ? 'Copied' : done === 'failed' ? 'Select the caption and copy it' : label}
    </button>
  );
}
