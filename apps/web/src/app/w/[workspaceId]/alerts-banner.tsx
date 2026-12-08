import { userClient } from '@/lib/supabase/server';

// The red banner: every open failure for this business stays here until it is resolved.
// "Your turn to post" reminders are not shown here: the to-do list on the calendar and the home page has them,
// with the buttons to finish each one.
// Reads alerts through row-level security, so a member sees only their own business's alerts.
export async function AlertsBanner({ workspaceId }: { workspaceId: string }) {
  const supabase = await userClient();
  const { data, error } = await supabase
    .from('alerts')
    .select('id, severity, code, message, action, target_id')
    .eq('workspace_id', workspaceId)
    .is('resolved_at', null)
    .order('created_at', { ascending: true })
    .limit(50);
  if (error) return <p className="notice warn" role="status">We could not check for failed posts. Refresh to try again.</p>;
  // A failed post is on the to-do list with its own buttons; the banner is for trouble with a whole account.
  const red = (data ?? []).filter((a) => a.severity === 'red' && !a.target_id);
  const info = (data ?? []).filter((a) => a.severity === 'info');
  if (!red.length && !info.length) return null;
  return (
    <>
      {red.length > 0 && (
        <section className="notice bad" role="alert" aria-labelledby="alerts-title">
          <h2 id="alerts-title" className="alerts-title">{red.length === 1 ? 'An account needs you' : `${red.length} accounts need you`}</h2>
          <ul className="alerts-list">
            {red.map((a) => <li key={a.id}>{a.message} <strong>{a.action}</strong></li>)}
          </ul>
        </section>
      )}
      {info.length > 0 && (
        <section className="notice warn" role="status">
          <ul className="alerts-list">
            {info.map((a) => <li key={a.id}>{a.message} {a.action}</li>)}
          </ul>
        </section>
      )}
    </>
  );
}
