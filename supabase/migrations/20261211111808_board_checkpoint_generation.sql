-- A rebuilt board document starts a new generation: its Yjs history is new,
-- so clients must merge their edits instead of applying old operations.
-- Existing rooms are generation 1. The revision keeps growing across generations.
alter table public.board_checkpoints
  add column generation bigint not null default 1 check (generation > 0);
