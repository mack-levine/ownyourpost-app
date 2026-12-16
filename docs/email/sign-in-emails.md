# Sign-in emails (Supabase Auth templates)

Paste each into Supabase: Authentication → Emails → Templates. `{{ .ConfirmationURL }}` is filled in by Supabase and lands on `/auth/confirm`, which the app already handles. `{{ .Token }}` is the same sign-in as a code, typed on `/login` in the browser that asked for it: use it when the link would open in another browser (an app's connect window, a phone's mail app), because the link then lands on the home page and the page the person was headed to is lost. Links last an hour (Supabase's default, 3,600 seconds), which matches what `/auth/confirm` and `/login` tell people.

Sender (Authentication → Emails → SMTP Settings): name `Own Your Post`, address `signin@mail.ownyourpost.io`.

## Confirm signup (someone new)

Subject: `Finish signing up for Own Your Post`

```html
<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:16px;line-height:1.5;color:#1d1d1f;max-width:480px;margin:0 auto;padding:24px">
  <p style="margin:0 0 16px">Press the button to finish signing up. Your Own Your Post account opens straight away, with no password to set.</p>
  <p style="margin:0 0 24px"><a href="{{ .ConfirmationURL }}" style="display:inline-block;background:#1f4fbf;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:8px">Finish signing up</a></p>
  <p style="margin:0 0 16px">Or type this code on the sign-in page: <strong style="font-size:20px;letter-spacing:2px">{{ .Token }}</strong></p>
  <p style="margin:0 0 16px;color:#55555a;font-size:14px">The link works once and runs out in an hour. If it has, ask for a new one at <a href="https://ownyourpost.io/login" style="color:#1f4fbf">ownyourpost.io/login</a>.</p>
  <p style="margin:0 0 24px;color:#55555a;font-size:14px">Didn't sign up? Ignore this email and no account is made.</p>
  <p style="margin:0;color:#55555a;font-size:14px">Own Your Post<br><a href="https://ownyourpost.io" style="color:#1f4fbf">ownyourpost.io</a></p>
</div>
```

## Magic link (someone coming back)

Subject: `Your Own Your Post sign-in link`

```html
<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;font-size:16px;line-height:1.5;color:#1d1d1f;max-width:480px;margin:0 auto;padding:24px">
  <p style="margin:0 0 16px">Press the button to sign in to Own Your Post.</p>
  <p style="margin:0 0 24px"><a href="{{ .ConfirmationURL }}" style="display:inline-block;background:#1f4fbf;color:#ffffff;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:8px">Sign in</a></p>
  <p style="margin:0 0 16px">Or type this code on the sign-in page: <strong style="font-size:20px;letter-spacing:2px">{{ .Token }}</strong></p>
  <p style="margin:0 0 16px;color:#55555a;font-size:14px">The link works once and runs out in an hour. If it has, ask for a new one at <a href="https://ownyourpost.io/login" style="color:#1f4fbf">ownyourpost.io/login</a>.</p>
  <p style="margin:0 0 24px;color:#55555a;font-size:14px">Didn't ask to sign in? Ignore this email. Without the link, nobody gets in.</p>
  <p style="margin:0;color:#55555a;font-size:14px">Own Your Post<br><a href="https://ownyourpost.io" style="color:#1f4fbf">ownyourpost.io</a></p>
</div>
```
