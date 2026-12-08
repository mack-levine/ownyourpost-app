# Slideshow Studio

A module inside SentStamp for photo slideshows. It has its own tables, routes and package (`@sentstamp/slideshow`) and uses SentStamp for sign-in, businesses, the calendar, reminders, storage and the publishing engine.

Open it from a business: **Slideshows**.


## What works without any keys

1. Save a brand brief (name, voice, picture rules, how the product is named).
2. Pick a format, or paste a caption and screenshots to save a new structure.
3. Write the slides. With no text-model key, the format’s own lines are filled from the brief.
4. Edit type, order, shape (9:16 or 4:5) and the caption.
5. Download a zip of JPEGs. The file is drawn on the server from the same layout as the editor.
6. Put it on the calendar as a draft or a reminder. TikTok and Instagram accounts that are “you post” get the reminder SentStamp already uses. Download the slides and post them yourself.

That path does not call TikTok, Unsplash, Pexels, Anthropic or OpenAI.

## Keys

Put these in `apps/web/.env.local`. Placeholders only in `.env.example`. Never commit a real value.

| Name | Used for |
|---|---|
| `ANTHROPIC_API_KEY` | Slide copy, and reading a reference’s screenshots. |
| `ANTHROPIC_MODEL` | Optional. Defaults to `claude-opus-5-5`. |
| `OPENAI_API_KEY` | Generated pictures, only when the brand allows them. |
| `OPENAI_IMAGE_MODEL` | Optional. Defaults to `gpt-image-1`. |
| `UNSPLASH_ACCESS_KEY` | Licensed photos. Tried before Pexels. |
| `PEXELS_API_KEY` | Licensed photos, if Unsplash is unset. |
| `TIKTOK_CLIENT_KEY` | TikTok Login Kit and photo posting. |
| `TIKTOK_CLIENT_SECRET` | Same app. Server only. |
| `SLIDESHOW_FONT` | Optional path to a bold TTF. Otherwise Inter Bold shipped in `fonts/` is used. |
| `APIFY_TOKEN` | Live search of public TikTok photo posts and Pinterest pins. Off until the business opts in. |
| `APIFY_TIKTOK_ACTOR` | Optional actor id. Default `clockworks/tiktok-scraper`. |
| `APIFY_PINTEREST_ACTOR` | Optional actor id. Default `clockworks/pinterest-scraper`. |
| `TIKTOK_RESEARCH_TOKEN` | Official TikTok Research API, only with that separate approval. |
| `GEMINI_API_KEY` | Text model used when no Anthropic key is set. |
| `GEMINI_MODEL` | Optional. Default `gemini-2.5-flash`. |
| `NEXT_PUBLIC_BRAND_NAME` | Name on the public site. Unset, the default in `apps/web/src/lib/brand.ts` is used. The product name is not final. |
| `SUPPORT_EMAIL` | Address on the privacy policy, terms, and footer. Unset, the placeholder is `support@example.com`. |
| `MEDIA_PUBLIC_BASE_URL` | HTTPS origin for TikTok photo pulls, no path. Unset, photos are pulled from `APP_URL` (see below). Verify `https://<that host>/api/media/tiktok` in the TikTok app. |

A business can save its own Anthropic, OpenAI, or Gemini key under Slideshows → Model keys. The key is encrypted and used ahead of the server key. The same page creates an agent token for `POST /api/mcp/studio` (`Authorization: Bearer ssm_...`). Tools: `studio_research`, `studio_generate`, `studio_formats`, `studio_get`, `studio_edit`, `studio_export`, `studio_schedule`. Research still requires the opt-in. An agent never makes a post that goes out by itself and never gives TikTok's consent: `studio_schedule` sets a reminder on a hand-posted account, or saves an undated draft that a person schedules and approves; a TikTok account that posts from SentStamp is scheduled in the app.

Research (keyword, hashtag, or account) stays off until an owner ticks the warning. Results cache for a day and rank by engagement per day. Repeated words in comments show up as asks. Remake writes a draft from a found post and, when the brand allows generated pictures, redraws up to four reference images.

Picture rules on the brand are enforced in code:

- **Real photos only** never calls the picture model.
- **Illustrated** never searches stock photos.
- **Generated pictures allowed** may use either.

A synthetic-content label is never turned on unless the owner ticks it on that post. The word is not written into the caption.

Children are not described unless the brief says pictures may include a child. Pine Hill Pottery should leave that off. A business that requires a recorded yes still asks for it before the post is saved.

## Product addresses

“Read this page” fetches a public http(s) page the owner pasted and reads the title, description and picture. It refuses TikTok, Instagram, Pinterest, X, YouTube, Facebook, LinkedIn and private addresses. It does not log in anywhere.

A reference is a caption plus screenshots the owner uploads. A link to a social post is not opened.

## TikTok developer app

Checked against the photo post reference on 29 Nov 2026: [Photo post](https://developers.tiktok.com/doc/content-posting-api-reference-photo-post) (page updated 25 Nov 2026) and [Get started](https://developers.tiktok.com/doc/content-posting-api-get-started) (page updated 26 Nov 2026). Older notes are in `docs/platforms/tiktok.md`.

1. Create an app at [developers.tiktok.com](https://developers.tiktok.com/). Add the Content Posting API product. Enable Direct Post if you want posts that go straight out, not only inbox drafts.
2. Scopes: `user.info.basic`, `user.info.profile`, `video.publish` (direct), `video.upload` (inbox draft).
3. Redirect URI: `{origin}/api/connect/tiktok/callback`. Origin is `APP_URL`, or `https://$VERCEL_URL` when that is unset, or `http://localhost:3000` when both are unset. The same value is `engine_config.app_url` when that row is set. TikTok must accept the address the sign-in actually starts on.
4. Put the client key and client secret in the env vars above. Add the account on the Accounts page first (handle only, you post it yourself), then **Connect with TikTok** while signed in to TikTok as that handle.
5. Photo posts only accept `PULL_FROM_URL`, and the URL must not redirect. TikTok is given `{media origin}/api/media/tiktok?k=…&e=…&s=…`. The media origin is `MEDIA_PUBLIC_BASE_URL`, or the same origin as step 3 when that is unset. Point that host at this app and verify the prefix in the TikTok app (URL ownership). A storage host’s signed URL is used only when the upload-signing secret is missing. Until the prefix is verified, use **Download slides** or a calendar reminder.
6. Submit the Content Posting API audit before expecting public posts. Until the audit passes, TikTok only allows private posts to a private account, and at most a handful of users. Inbox upload (`MEDIA_UPLOAD`) is the mode the schedule form offers first. Direct post asks for a privacy choice with no default, and for an explicit approval of that post.
7. Each time the schedule form renders, the app asks TikTok for that account’s creator info and builds the screen from the answer: nickname, privacy choices with none selected, comment toggle off (and locked if TikTok disabled comments), commercial disclosure, and the consent sentence TikTok specifies. The connector asks again at the moment of a direct post and refuses a privacy value the account does not offer. The name TikTok shows on the review site is `NEXT_PUBLIC_BRAND_NAME`.
8. Status is polled with `publish_id`. An inbox delivery is treated as done. There is no permalink until TikTok returns a public post id.

Instagram carousels are reminders only. SentStamp’s Meta connector posts to Threads, not Instagram, so an Instagram slideshow is downloaded and posted by hand.

## Tables

Migration `0032_slideshow_studio.sql`: `slideshow_brands`, `slideshow_formats`, `slideshows`, `slideshow_slides`. Migration `0033_slideshow_research.sql`: `research_opt_in` on the brief, `slideshow_research_cache` (members can read), `slideshow_model_keys` and `slideshow_mcp_tokens` (service role only). Writes go through the server after a permission check. `slideshow_schedule_post` creates a normal post, so the calendar and reminders apply even when the person who scheduled it is offline. `connect_tiktok_account` stores the token the same way Threads does.

## Tests

`packages/slideshow/src/studio.test.ts` covers the banned list, the writer, picture rules, the format catalog (300+, unique, shape-checked), URL refusal, layout and a JPEG. `packages/slideshow/src/parity.test.ts` covers ranking, comment asks, Apify row mapping, the Research API query body, redraw refusal, and the agent tool list. `packages/connectors/src/tiktok/photo.test.ts` covers the photo request. `packages/db/src/slideshow.test.ts` covers scheduling, consent, and the label staying off.
