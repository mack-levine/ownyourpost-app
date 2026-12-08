# Own Your Post for Chrome

Version 0.1.0, started 2026-12-04. Status: tested (unit tests and a preview page with a stand-in API). Not yet loaded in Chrome against the real API, and not on the Chrome Web Store.

## What it does

- **Draft side panel.** Click the toolbar icon to open the side panel next to any page. Write a post, tick the accounts, and press Save as a draft. The draft goes to Own Your Post through the public API (`POST /api/v1/posts`, `docs/api.md`) with no time, so nothing goes out until a person schedules it in Own Your Post.
- **Start a draft from selected words.** Select text anywhere, for example what you typed into X's compose box, right-click, and choose Start a draft with this text.
- **Saved ideas.** Select text, or right-click a link or a page, and choose Save to my ideas. The ideas stay in this browser (`chrome.storage.local`), and Download as Markdown saves them as a file.
- **Several businesses.** Each business connects with its own key, made in Own Your Post under Settings, API and webhooks (read and write).

## What it never does

These follow the project's hard rules ([CONTRIBUTING.md](../../CONTRIBUTING.md)):

- It has no content scripts and does not read, watch or change any platform's pages. The only page data it gets is the selected words and the page's address, which Chrome hands over when the person right-clicks (`contextMenus` OnClickData).
- It never posts, schedules, likes, follows or comments. It saves drafts only.
- It stores no platform passwords. The only secret is the Own Your Post key, kept on this computer by Chrome.

## Try it

1. In Chrome, open `chrome://extensions`, switch on Developer mode, press Load unpacked, and pick this `apps/extension` folder.
2. Pin Own Your Post from the puzzle-piece menu and click it.
3. Under Businesses, paste a key from Own Your Post (Settings, API and webhooks).

To look at the panel without Chrome's extension APIs, serve `apps/extension` on port 3120 with any static file server and open `http://localhost:3120/dev/preview.html`. It uses `dev/fake-chrome.js`, a stand-in for Chrome's storage and for the API (any made-up `sst_` key of the right length works there).

## Icons

`node apps/extension/scripts/make-icons.mjs` remakes `icons/` from the app's icon (`apps/web/src/app/icon.svg`).

## Package for the Chrome Web Store

Publishing needs a Chrome Web Store developer account (a one-time fee) and the owner's approval. When that is in place, zip only what the extension needs:

```powershell
$stage = Join-Path $env:TEMP 'oyp-extension'
Remove-Item -Recurse -Force $stage -ErrorAction SilentlyContinue
New-Item -ItemType Directory "$stage/src" | Out-Null
Copy-Item apps/extension/manifest.json $stage
Copy-Item -Recurse apps/extension/icons $stage
Copy-Item apps/extension/src/*.js, apps/extension/src/*.html, apps/extension/src/*.css "$stage/src"
Compress-Archive -Force -Path "$stage/*" -DestinationPath own-your-post-extension.zip
```

This leaves out `dev/`, `scripts/` and the tests. Not yet run.

## Chrome APIs used

Read on 2026-12-04: [sidePanel](https://developer.chrome.com/docs/extensions/reference/api/sidePanel) (Chrome 114+, `sidePanel.open` 116+, called straight from the right-click so it counts as the person's gesture) and [contextMenus](https://developer.chrome.com/docs/extensions/reference/api/contextMenus) (`selectionText`, `pageUrl`, `linkUrl`). Requests from an extension page to a site in its host permissions are not blocked by CORS, so the API needed no change. Sites other than ownyourpost.io (staging, localhost) ask the person's permission first (`optional_host_permissions`).
