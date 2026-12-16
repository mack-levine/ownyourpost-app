import 'server-only';
import type { LinkedInApp } from '@sentstamp/connectors';
import { platformApp } from '@/lib/platform-apps';

// LinkedIn's app credentials, entered once at /setup (migration 0064, set_linkedin_app).
export async function linkedinApp(): Promise<LinkedInApp | null> {
  const app = await platformApp('linkedin');
  return app ? { clientId: app.appId, clientSecret: app.appSecret } : null;
}
