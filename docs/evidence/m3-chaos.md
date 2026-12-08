# M3 evidence: the chaos test

Run 2026-10-30 on the owner's laptop. Status: **tested** (automated, fake platform only; no real platform, Supabase project or Trigger.dev account).

Brief requirement: a chaos test that schedules 1,000 posts across 50 fake accounts with random failures, process restarts and clock skew, and ends with zero lost posts and zero duplicates.

Test: [packages/engine/src/chaos.test.ts](../../packages/engine/src/chaos.test.ts), simulation in [packages/engine/src/sim/world.ts](../../packages/engine/src/sim/world.ts). It runs in CI on every push, in about 5 seconds.

## What it throws at the engine

- **Volume:** 1,000 posts across 50 accounts in the four v1 businesses, on Instagram, Facebook, Threads, Bluesky, X and LinkedIn. Posts are spread over 72 hours, with 30% on the top of the hour. 10% are time-sensitive, and 20% are scheduled by the agent.
- **Platform failures (fake platform "chaos" mix, per publish call):** rate limits 8%, server errors 10% (half of them may have posted, and half of those did), slow processing 15%, partial carousel failure 3%, token expiry 1% (the account stays broken until reconnected), "posted but the response was lost" 5%, media out of spec 3%, spam holds 3%, forced disclosure 1%, permanent rejection 1%. The fake platform does not honor idempotency keys, the worst case.
- **Quota:** 3 accounts are limited to 5 posts per rolling 24 hours while about 20 posts are scheduled on each.
- **Queue faults:** 3% of jobs dropped, 0.5% held forever while reported live, 5% delivered twice at once. The queue's clock runs 15 seconds ahead of the database.
- **Process crashes:** each crash point dies 1% of the time: after claiming, after posting but before recording, after recording, between a failure and its alert, during alerting, and mid-sweep. On top of that, 8 whole-process restarts each kill the next 1 to 8 steps. Half of crashed runs are retried by the queue; the rest rely on the sweeper.
- **Clock skew:** each platform's clock is off by up to 5 minutes either way, and the sweeper's minute drifts by up to 5 seconds.
- **The owner:** reacts only to alerts, 10 minutes to 4 hours after each one. Reconnects broken accounts, presses Retry on failures, and cancels posts that a platform would only take with a synthetic-media label (never turns the label on). Leaves permanent rejections as they are.

## What it checks

| Check | Result (seed 20261030) |
|---|---|
| Lost posts: anything not published, cancelled by the owner, or failed with an open, delivered alert | 0 |
| Duplicates: more than one live platform post for a target or caption | 0 |
| Ghosts: a live platform post we don't show as published | 0 |
| Missing: shown as published with no live platform post | 0 |
| Claimed before its slot (database clock) | 0 |
| Failures or holds with no delivered alert within 2 minutes | 0 |
| Start delay, scheduled slot to first attempt, p99 (880 posts never held or moved) | 54.6 s (limit 60 s) |
| Unexpected exceptions | 0 |

End state: 968 published, 20 cancelled by the owner after a forced-disclosure block, 12 failed with permanent rejections, each with an open alert. Along the way: 114 dropped jobs, 26 stuck jobs, 205 double deliveries, 136 crashes including 21 right after a post went up, 16 reconnects and 18 owner retries.

The same simulation also runs on real SQL: 120 posts across 12 accounts through the `engine_*` functions on PGlite ([pg-store.test.ts](../../packages/engine/src/pg-store.test.ts)), with the same zero results.

## More seeds, harsher settings

Ten more runs, seeds 1 to 10. Seeds 6 to 10 used harsher settings: 4% crash rate, 20 restarts, 8% dropped jobs, 0.8% stuck jobs, 20% double deliveries, and the queue clock 25 seconds behind.

| Seeds | Lost | Duplicates | Ghosts | Early | Silent failures | p99 start delay |
|---|---|---|---|---|---|---|
| 1 to 5 | 0 | 0 | 0 | 0 | 0 | 48 to 58 s |
| 6 to 10 (harsh) | 0 | 0 | 0 | 0 | 0 | 25 to 54 s |

## Bugs the test found and that are fixed

1. **Posts stuck "at risk" after a reconnect.** A crash halfway through the owner's reconnect left the account healthy and its alert closed, but some posts still held. Fixed twice over: the alert now closes only after the posts are released, and the sweeper releases held posts whose account is healthy again. Before the fix, 4 of 10 seeds lost 5 to 14 posts.
2. Found while writing the engine, before the first run: a crash between marking a post failed and holding its account could have left a broken account marked healthy. Holding the account now happens in the alert step, which the sweeper re-runs.

## Proof the test can fail

Each check was confirmed to catch real faults by breaking the engine on purpose:

| Broken on purpose | What the test reported |
|---|---|
| Never find an existing post before retrying | 120 duplicates, 127 ghosts |
| Sweeper doesn't replace missing jobs | 18 lost posts |

## Limits of this evidence

- **Publish calls take no time in the simulation.** A worker that is slow but alive past its 5-minute lease is not modeled. The design rule that covers it: each connector must time out its requests at 2 minutes, well inside the lease. Unverified until real connectors exist (M4).
- **Fake platform only.** Real platforms may report errors the catalog doesn't know yet; those fail as "unknown" with an alert and count against the zero-unexplained-failures metric.
- **The search for an already-made post relies on unique captions per account within about 40 minutes.** True in the test; in real use two different posts with identical captions on one account inside that window could be confused.
- **The p99 start delay is close to the limit.** The slowest cases are jobs the queue reports as live but never runs: they wait for the 20-second grace plus the next sweep. If real Trigger.dev runs show this, lower the grace or sweep more often.
- **PGlite is one connection,** so the SQL run interleaves calls but never runs two transactions at the same instant. Real concurrent claims rely on Postgres row locks (`select ... for update` and the conditional `update` in `engine_claim`), which this test doesn't exercise.
