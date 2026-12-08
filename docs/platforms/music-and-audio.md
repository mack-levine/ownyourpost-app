# Music and audio on video posts

Checked 2026-12-04. Asked for by the owner the same day: owners choose music and audio for their videos, as they can inside the platforms' own apps.

## What the official APIs allow

| Platform | Pick from the platform's own music library? | Audio that gets posted | Parameter that names the audio | Source |
|---|---|---|---|---|
| Instagram Reels (Graph API) | No. Reel limitations: music tagging only for original audio | The audio track in the uploaded file (Reel specs require AAC) | `audio_name`: Reels only, can be renamed once | https://developers.facebook.com/docs/instagram-platform/content-publishing, https://developers.facebook.com/docs/instagram-platform/instagram-graph-api/reference/ig-user/media |
| Facebook Page Reels | No music field on the publish step | The uploaded file (AAC, 48 kHz, 128 kbps or more) | None | https://developers.facebook.com/docs/video-api/guides/reels-publishing |
| Facebook music recommendations | Lists popular or new tracks (title, artist, image) but returns no track ID and no way to attach one to a Reel | n/a | n/a | https://developers.facebook.com/documentation/video-api/guides/music-recommendations |
| TikTok Content Posting API | No sound selection for video. `auto_add_music` exists for photo posts only | The uploaded file | None | https://developers.tiktok.com/doc/content-posting-api-reference-direct-post (updated 2026-11-25), https://developers.tiktok.com/doc/content-posting-api-get-started (updated 2026-11-26) |
| YouTube videos.insert | No | The uploaded file | None | https://developers.google.com/youtube/v3/docs/videos/insert |
| Threads | No | The file at `video_url` | None | https://developers.facebook.com/docs/threads/posts |
| Pinterest video Pins | Unverified (doc page did not load) | Assumed the uploaded file | Unverified | https://developers.pinterest.com/docs/api/v5/pins-create/ |

None of these pages shows a last-updated date unless noted.

So "pick a trending sound" cannot be done by any outside app through these APIs. A platform's licensed library is usable only inside its own app. Own Your Post therefore:

1. Mixes music into the video file before it goes out, from music the owner has the right to use.
2. Sends Instagram an `audio_name` when the owner sets one.
3. For a platform sound, marks that target "finish in the app": the post goes out in assisted mode and the owner adds the sound on their phone.

## Music source: Openverse

- Search: `GET https://api.openverse.org/v1/audio/?q=<words>&license=cc0,by&page_size=<n>`. Fields used: `id`, `title`, `creator`, `license`, `license_version`, `license_url`, `foreign_landing_url`, `url` (a direct audio file), `duration` (milliseconds), `filetype`, `provider`, `attribution`.
- Anonymous limits from the response headers, 2026-12-04: 100 a minute, 1,000 a day.
- Terms (https://docs.openverse.org/terms_of_service.html, effective 2022-05-05): give proper attribution for CC-licensed works; keep to the rate limits.
- Licenses allowed: CC0 and CC BY only. BY-SA is left out because share-alike would bind the owner's whole video. NC and ND are left out by the license filter (no commercial use, no changes).
- CC BY needs credit, so a CC BY track adds a credit line to the end of the caption and of every account's own wording with the title, creator, the track's page, that it was edited, and the license name and address: `Music: "<title>" by <creator> (<freesound page>), edited, CC BY 4.0 https://creativecommons.org/licenses/by/4.0/`. The dialog shows the line before mixing. The owner can still edit the caption. If two videos in one post use the same track, the line stays until both are gone.
- Only Freesound's files are offered. Checked 2026-12-04 with an `Origin` header: `cdn.freesound.org` answers `Access-Control-Allow-Origin: *`, so the browser can read and mix the file. Jamendo's storage sends no such header and its songs run 4 to 8 MB, over what a Vercel function can pass through, so Jamendo is left out for now.
- Freesound mixes music loops with sound effects. Clips under 10 seconds are hidden, and a track shorter than the video repeats.
- Unverified: Jamendo's and Freesound's own terms beyond the CC license (their pages did not load).

Pixabay's API has images and videos only, no music (https://pixabay.com/api/docs/).

## Owner's own audio

An owner may pick their own audio file instead (up to 30 MB). The mix button stays off until they tick that they made it or have a license to use it in posts. The tick is not saved anywhere.

## How the mix is made

In the browser, when the owner presses "Add to the video" (`apps/web/src/lib/audio-mix.ts`, using mediabunny 1.66.5):

- The picture is copied packet for packet, so its quality and rotation are unchanged.
- The video's own sound and the music are mixed at the owner's volumes, at 48 kHz stereo. The music starts where the owner chose and fades out over the last 1.5 seconds.
- The result is a new MP4 with AAC sound, uploaded like any video. The original upload is kept, so the music can be changed or taken off; the next mix always starts from the original.
- Which original a mix came from is kept in the browser (`localStorage`), not the database. A draft reopened in the same browser can still change or take off its music; in another browser the mixed video shows as a plain video, and adding music there would mix over the first song.
- If the mixed file fails to upload, the original goes back on the post with a message, and the credit line comes off.
- Browsers that cannot encode AAC (Firefox at the time of writing, unverified) get a message to use Chrome, Edge or Safari.

Publishing is unchanged: the connector sends the mixed file, so Instagram, Facebook and any later video platform get the same audio.

Not built: Instagram's `audio_name` (needs the per-account options to reach `post_targets.overrides`, which touches `create_post`, `revise_post` and `create_repeating_post`).
