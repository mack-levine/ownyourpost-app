/** The support address as a link, or a plain note while none is set (SUPPORT_EMAIL). */
export function SupportContact({ email }: { email: string }) {
  if (!email) return <span>the support address, which is not set up yet</span>;
  return <a href={`mailto:${email}`}>{email}</a>;
}
