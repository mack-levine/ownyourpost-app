// The fields for connecting Telegram, Discord or Slack by pasting what the owner made there, with the steps
// to make it. Shared by the platform tiles and each business's Accounts page. What is pasted is checked with
// the platform, sealed, and never shown again.

const secret = { autoComplete: 'off', autoCapitalize: 'none', spellCheck: false } as const;

export function PasteSteps({ platform }: { platform: string }) {
  if (platform === 'telegram') {
    return (
      <ol className="plain">
        <li>In Telegram, message <a href="https://t.me/BotFather" target="_blank" rel="noopener noreferrer">@BotFather</a>, send /newbot and follow its steps.</li>
        <li>Add the new bot to your channel as an administrator allowed to post messages.</li>
        <li>Paste the token BotFather gave you below.</li>
      </ol>
    );
  }
  if (platform === 'discord') {
    return (
      <ol className="plain">
        <li>In Discord, open the channel’s settings, then Integrations, then Webhooks.</li>
        <li>Press New Webhook, then Copy Webhook URL, and paste it below.</li>
      </ol>
    );
  }
  if (platform === 'slack') {
    return (
      <ol className="plain">
        <li>At <a href="https://api.slack.com/apps" target="_blank" rel="noopener noreferrer">api.slack.com/apps</a>, create an app from scratch for your workspace.</li>
        <li>Under OAuth &amp; Permissions, add the bot scopes chat:write and files:write, then install it to your workspace.</li>
        <li>In the channel, type /invite and the app’s name.</li>
        <li>Paste the Bot User OAuth Token (it starts with xoxb-) and the channel ID from the bottom of the channel’s details.</li>
      </ol>
    );
  }
  return null;
}

/** The inputs. `required` when connecting an account already linked; optional on the link form. */
export function PasteFields({ platform, required }: { platform: string; required: boolean }) {
  if (platform === 'telegram') {
    return (
      <label>
        Bot token
        <input name="bot_token" type="password" required={required} maxLength={100} placeholder="123456789:AAH…" {...secret} />
      </label>
    );
  }
  if (platform === 'discord') {
    return (
      <label>
        Webhook address
        <input name="webhook_url" type="password" required={required} maxLength={300} placeholder="https://discord.com/api/webhooks/…" {...secret} />
      </label>
    );
  }
  if (platform === 'slack') {
    return (
      <>
        <label>
          Bot User OAuth Token
          <input name="bot_token" type="password" required={required} maxLength={260} placeholder="xoxb-…" {...secret} />
        </label>
        <label>
          Channel ID
          <input name="channel_id" required={required} maxLength={24} placeholder="C0123456789" {...secret} />
        </label>
      </>
    );
  }
  return null;
}

/** What a person should know before connecting each one. */
export const PASTE_WORDS: Record<string, string> = {
  telegram: 'Own Your Post checks that the bot may post to this channel, keeps the token locked away, and never shows it again. Words, photos (up to 10) and one MP4 video go out. To stop, remove the bot from the channel.',
  discord: 'Own Your Post checks the webhook, keeps its address locked away, and never shows it again. Words, photos (up to 10) and one video of up to 20 MB go out, and nobody is pinged. To stop, delete the webhook in Discord.',
  slack: 'Own Your Post checks the token, keeps it locked away, and never shows it again. Words, photos (up to 10) and one video go out as your app. To stop, remove the app from your workspace.',
};
