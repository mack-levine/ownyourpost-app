Checked: 2026-12-16

Doc URLs read:
1. https://substack.com/api-tos (Substack Developer API Terms of Use)
2. https://support.buffer.com/en-us/articles/using-substack-with-buffer-lDbUYyIq4R (third-party)
3. https://support.substack.com/hc/en-us/articles/14564821756308-Getting-started-on-Substack-Notes

## Posting API
- None. Substack's Developer API returns "Authorized Data", which "consists only of information that creators have chosen to make publicly visible" (name, subscriber count, profile and publication URLs) [1]. It has no call that makes a post or a Note.
- Buffer schedules Notes by having the user log in to Substack and authorize Buffer [2]. That is not an official posting API, and Own Your Post does not use a person's Substack login.
- No email-to-post or share-to-Notes link was found in Substack's help pages.

## What Own Your Post does
- Posted by hand only (owner's decision, 2026-12-16): at the post's time the owner is reminded; one tap copies the words and opens https://substack.com/notes.
- Limits: Substack states none for a Note; capabilities use 10,000 characters only to stop runaway text (unverified).
