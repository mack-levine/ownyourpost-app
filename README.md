# Own Your Post

Schedule and publish posts for several businesses from one calendar, and see whether each post really went out, with the live link wherever the platform gives one.

**Hosted version: [ownyourpost.io](https://ownyourpost.io).** Nothing to install, no developer apps to register, no platform reviews to pass. This repository is the same app, open source under AGPL-3.0, for anyone who wants to run it themselves.

## What it does

- **Posts by itself** to Bluesky, Mastodon, Telegram, Discord, Slack, Instagram, Threads, YouTube and X once an account is connected. Facebook Pages, LinkedIn and Pinterest post by themselves too, in a copy that has that platform's developer app saved; on ownyourpost.io they are reminders for now. TikTok photo posts go to the creator's TikTok inbox to finish, or post directly when the owner picks Direct Post for that post.
- **Reminds you** for Google Business Profile, Substack and Reddit, then lets you mark the post done.
- **Checks posts after they publish** wherever the platform lets an app read a post back, and keeps the live link. Telegram posts and Slack photo posts have no such read, so they are marked sent, not checked. Reminder-only posts count as done when you mark them.
- **Approvals:** posts from agents and the API wait for a person by default, and an owner can turn on approval for teammates' changes to posts (photo alt text excepted).
- **Works with agents:** a public API, signed webhooks and an MCP server at `/mcp` (see [docs/api.md](docs/api.md)), a guide for agents at [`/llms.txt`](apps/web/public/llms.txt), and an agent skill in [skills/own-your-post](skills/own-your-post/SKILL.md) that drafts posts and waits for a person to approve them. To add the skill and the MCP server to Claude Code in one step: `/plugin install own-your-post --marketplace mack-levine/ownyourpost-app`. For scripts and terminals there is a command-line tool in [packages/cli](packages/cli/README.md).
- **Reads numbers back** for Instagram, Facebook, Threads, Bluesky, Mastodon, YouTube and Pinterest.
- Repeating posts, RSS feeds turned into drafts, a photo and video library, and Slideshow Studio for TikTok photo posts.

## Layout

| Path | What it is |
|---|---|
| `apps/web` | Next.js app: home, calendar, composer, library, results, accounts, team, settings, API and MCP server |
| `apps/extension` | Browser extension that saves a page or picture as a draft |
| `packages/connectors` | One connector per platform, a shared contract and fake platforms for tests |
| `packages/engine` | Publishing engine: state machine, scheduler, retries, quota limits, alerts, time zones |
| `packages/media` | Upload checks and ffmpeg renditions |
| `packages/slideshow` | Slideshow Studio |
| `packages/db` | In-process Postgres (PGlite) harness and row-level security tests |
| `supabase/migrations` | Database schema and app functions |
| `docs` | API, specs and one research file per platform |

## Run it yourself

Needs Node 22 or newer, ffmpeg and ffprobe on PATH (or `FFMPEG_PATH` and `FFPROBE_PATH`), and a Supabase project.

```bash
npm ci
cp .env.example apps/web/.env.local
```

Fill `apps/web/.env.local` with your own values. Apply the migrations to your Supabase project (`supabase db push`), turn on email sign-in, then:

```bash
npm run dev -w @sentstamp/web
```

Sign in once, then tell the database scheduler where your app lives and who runs it. In the Supabase SQL editor:

```sql
insert into engine_config (key, value) values
  ('app_url', 'https://your-app.example'),  -- where the scheduler sends due posts
  ('operators', 'your-user-id')             -- comma-separated user ids allowed to set platform app keys
on conflict (key) do update set value = excluded.value;
```

The migrations create the scheduler's own secret. Without `app_url`, scheduled posts are never sent. Without `operators`, nobody can save the Meta or Threads app keys that sign-in needs.

To post to Instagram, Facebook, Threads, YouTube, X, LinkedIn, Pinterest or TikTok from your own copy you need your own developer app on each platform, and most of them need an app review before anyone outside your team can connect. [docs/platforms](docs/platforms) has what each platform asks for. Bluesky, Mastodon, Telegram, Discord and Slack need no review.

## Practice mode

```bash
npm run practice -w @sentstamp/web
```

Opens the app at http://localhost:3111 with made-up businesses, posts and numbers, and no sign-in. A banner on every app page says the data is made up, and buttons that save change nothing. It switches on only under `next dev` with `SENTSTAMP_FIXTURES=1`, so a production build can never show it.

Own Your Replies is switched on in practice mode, with a made-up Jack's Cookies business. Its data is kept in a local PGlite database that does save; `npm run practice:reset -w @sentstamp/web` wipes it. See [docs/replies.md](docs/replies.md), "Try it on your computer".

## Checks

```bash
npm run ci
```

Runs typecheck, lint and tests, the same as CI. Tests need no network and no accounts: the database tests run the real migrations on PGlite, the media tests render real video with ffmpeg, and a chaos test runs 1,000 posts against a fake platform in a few seconds.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[AGPL-3.0](LICENSE). If you run a changed copy as a service for others, you share your changes under the same license.
