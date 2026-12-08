# Contributing

Bug reports, platform fixes and new connectors are welcome.

## Before you open a pull request

1. Run `npm run ci`. It must pass.
2. Add or update tests for what you changed. Connectors get a fake platform in `packages/connectors/src/<platform>/`.
3. Keep each pull request to one change.

## Rules the code keeps

- **Official APIs for posting and accounts.** OAuth, a sanctioned app-password flow, or a bot token or webhook the platform issues for that purpose. No browser automation against a platform, no scraping behind a login, no stored platform passwords. The one exception is Slideshow Studio's optional research, which reads public TikTok and Pinterest pages through Apify, is off until an owner turns it on, and never signs in anywhere.
- **No fake engagement.** No automatic likes, follows, comments on other accounts or mass messages.
- **Check the platform's current docs** before changing a connector, and record the date, the URL and anything that changed in `docs/platforms/<platform>.md`.
- **Disclosure labels stay with the owner.** Never switch a platform's "made with" or synthetic-content label on automatically.
- **No real secrets** in code, logs, tests or fixtures. `.env.example` holds placeholders only.

## Reporting a security problem

Please don't open a public issue. Use "Report a vulnerability" on this repository's Security tab, which reaches the maintainer privately.
