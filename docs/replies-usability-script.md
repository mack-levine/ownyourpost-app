# Own Your Replies: five-person usability script

Script only. Nobody has been recruited or contacted. Run it only after Mack approves.

## Who

Five independent operators who ran at least two Instagram keyword offers in the last month. At least two pay for a DM
automation tool and at least two use a free one. None of Mack's own brands. 30 minutes each, on their own phone.

## Setup before each session (local practice copies, made-up data)

- Fresh data: `node tools/replies-practice.js --reset` (Own Your Email) and `npm run practice:reset -w @sentstamp/web`
  then `npm run practice -w @sentstamp/web` (Own Your Post). Jack's Cookies already connected.
- Before they start, the moderator makes last week's offer on Jack's Cookies and, on its offer page, signs up: one
  address twice (duplicate), `ava.alder@example.com` (already subscribed) and confirms both from the Outbox, plus one
  address left unconfirmed. Expected: New confirmed 1, Already subscribed 1, Waiting 1.
- The participant's phone reaches the moderator's computer only through screen share; no public tunnel.

## Part 1: what they do today (10 min)

1. "Show me the last keyword offer you ran." Note: tool, what was sent, how long setup took.
2. "What does that tool cost you a month? Can you show me the bill?" Record unknown if they can't.
3. "How do you know how many people joined your email list from it?" Record their number and where it comes from.
4. "If something did this for you, which subscription could you cancel?"

## Part 2: one task on their phone (10 min, timed, no help)

Read once: "Jack's Cookies is posting this week's menu on Instagram. People who comment MENU should get the menu, and
can choose to join the pickup list. Set that up on the post, check what happens when someone comments 'menu please',
then tell me how many new people joined the list from last week's offer."

Watch for, without prompting:

- Finds the Replies card in the composer (or the post page).
- Fills the offer, adds the caption line, uses "Try a comment" and explains why "menu please" doesn't match.
- Copies the link and says where they'd paste it.
- Names the right number: New confirmed (not Waiting, not Already subscribed), and says the duplicate counted once.

Pass: three of five finish without help in under five minutes and name the right number.

## Part 3: report versus sending (5 min)

1. "Which of your offers would you repeat, and why?"
2. "Would you want Own Your Post to send the reply itself instead of your DM tool? What would that need to be worth?"
3. Native pilot interest: ask for a written $9 per month pilot commitment at their full combined bill. Two of five is a
   reason to keep testing; require two real paid renewals before building further. If people only want the free
   link, keep it bundled and pause native work. (Price is a test, not a decision.)

## Part 4: wrap (5 min)

- "What was confusing?" "What did you expect to see that wasn't there?"
- Record: time to finish, help needed (yes/no and where), number named, cancel-able tool, pilot answer.

## Notes template

| # | Tool today | Bill | Setup time today | Finished? | Time | Right number? | Would cancel | Pilot $9? | Biggest confusion |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
