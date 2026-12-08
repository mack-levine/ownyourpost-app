import { PermissionError, requireWorkspaceAction } from '@/lib/auth';
import { RESULT_LABELS, RESULT_METRICS, csvCell } from '@/lib/results';
import { loadSent, rangeOf } from '@/lib/results-data';
import { PLATFORM_LABELS } from '@/lib/platforms';

export const dynamic = 'force-dynamic';

// The Results page as a spreadsheet: one row per post that went out, for the same range of days.
// Signed-in members of the business only; the proxy has already turned away visitors.
export async function GET(request: Request, ctx: RouteContext<'/w/[workspaceId]/results/export'>) {
  const { workspaceId } = await ctx.params;
  let workspace;
  try {
    ({ workspace } = await requireWorkspaceAction(workspaceId, 'workspace.read'));
  } catch (e) {
    if (e instanceof PermissionError) return new Response('Not allowed', { status: 403 });
    throw e;
  }
  const days = rangeOf(new URL(request.url).searchParams.get('days'));
  const { sent, results } = await loadSent(workspaceId, days);
  const when = (iso: string | null) => (iso ? new Intl.DateTimeFormat('en-CA', {
    timeZone: workspace.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(iso)).replace(',', '') : '');

  const head = ['Posted', 'Scheduled for', 'Platform', 'Account', 'Posted by', 'Label', 'Caption', 'Link', ...RESULT_METRICS.map((m) => RESULT_LABELS[m]), 'Numbers from'];
  const rows = sent.map((s) => {
    const r = results.get(s.id);
    return [
      when(s.published_at), when(s.scheduled_at), PLATFORM_LABELS[s.platform as keyof typeof PLATFORM_LABELS] ?? s.platform, s.handle,
      s.hand ? 'by hand' : 'Own Your Post', s.campaign, s.caption, s.permalink, ...RESULT_METRICS.map((m) => r?.values[m]), r?.source,
    ];
  });
  const csv = [head, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
  const name = `${workspace.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'business'}-results-${days}-days.csv`;
  return new Response(String.fromCharCode(0xfeff) + csv, {
    headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' },
  });
}
