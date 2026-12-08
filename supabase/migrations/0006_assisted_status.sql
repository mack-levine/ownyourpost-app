-- Assisted posting (2026-10-31): an account the owner posts to by hand, such as X without paid API access.
-- At post time the target waits for the owner instead of calling a connector. A new enum value can't be
-- used in the transaction that adds it, so the functions that use it are in 0007.
alter type target_status add value 'awaiting_owner' after 'scheduled';
