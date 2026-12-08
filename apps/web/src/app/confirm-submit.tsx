'use client';

import { useState } from 'react';
import { useFormStatus } from 'react-dom';

// A submit button that asks first. Use inside a <form> for actions that can't be undone
// (cancelling a post, removing a member or a photo).
export function ConfirmSubmit({ label, question, confirmLabel, keepLabel = 'Keep it', small, danger, name, value }: {
  label: string; question: string; confirmLabel: string; keepLabel?: string; small?: boolean; danger?: boolean;
  /** Sent with the form when confirmed, for forms with more than one submit button. */
  name?: string; value?: string;
}) {
  const size = small ? ' sm' : '';
  const [asking, setAsking] = useState(false);
  const { pending } = useFormStatus();
  if (!asking) return <button type="button" className={`${danger ? 'danger' : 'secondary'}${size}`} onClick={() => setAsking(true)}>{label}</button>;
  return (
    <span className="confirm">
      <span role="alert">{question}</span>
      <button type="submit" name={name} value={value} className={size.trim() || undefined} disabled={pending} autoFocus>{pending ? 'Working…' : confirmLabel}</button>
      <button type="button" className={`secondary${size}`} onClick={() => setAsking(false)} disabled={pending}>{keepLabel}</button>
    </span>
  );
}
