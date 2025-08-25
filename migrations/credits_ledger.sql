create table public.credits_ledger (
  id uuid not null default gen_random_uuid (),
  user_id uuid not null,
  change numeric not null,
  reason text not null,
  meta jsonb null,
  source text null,
  created_at timestamp with time zone null default now(),
  expires_at timestamp with time zone null,
  constraint credits_ledger_pkey primary key (id),
  constraint credits_ledger_user_id_fkey foreign KEY (user_id) references auth.users (id) on delete CASCADE
) TABLESPACE pg_default;

create index IF not exists idx_credits_ledger_user_id on public.credits_ledger using btree (user_id) TABLESPACE pg_default;

create index IF not exists idx_credits_ledger_created_at on public.credits_ledger using btree (created_at) TABLESPACE pg_default;

create index IF not exists idx_credits_ledger_expires_at on public.credits_ledger using btree (expires_at) TABLESPACE pg_default;