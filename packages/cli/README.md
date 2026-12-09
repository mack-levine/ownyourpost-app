# ownyourpost

Own Your Post from a terminal. It lists a business's accounts and posts, saves drafts and uploads photos through the [public API](../../docs/api.md). Nothing is published until a person approves it in Own Your Post.

Needs Node 22 or newer. From the root of this repository:

```bash
npm install --global ./packages/cli
ownyourpost --help
```

Make a read and write key in Own Your Post under Settings, API and webhooks, then:

```bash
export OWNYOURPOST_KEY=sst_...
ownyourpost accounts
ownyourpost upload kiln.jpg --alt "Twelve glazed mugs cooling on a shelf"
ownyourpost draft "Kiln opens Saturday at 10." --account ACCOUNT_ID --photo MEDIA_ID
ownyourpost draft "Kiln opens Saturday at 10." --account ACCOUNT_ID --at 2027-01-15T09:00:00-05:00
ownyourpost posts
ownyourpost cancel POST_ID
```

A draft has no time; you give it one in Own Your Post. A post with `--at` waits for a person to approve it. Add `--json` to any command for the API's raw answer. Running your own copy? Set `OWNYOURPOST_URL` to its address.
