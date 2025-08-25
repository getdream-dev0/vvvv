create table public.messages (
  id uuid not null default gen_random_uuid (),
  user_id uuid not null,
  character_id uuid not null,
  sender_type text not null,
  message_type text not null,
  content text null,
  media_url text null,
  created_at timestamp with time zone not null default now(),
  embedding public.vector null,
  constraint messages_pkey primary key (id),
  constraint messages_character_id_fkey foreign KEY (character_id) references characters (id) on update CASCADE on delete CASCADE,
  constraint messages_user_id_fkey foreign KEY (user_id) references auth.users (id) on update CASCADE on delete CASCADE,
  constraint messages_message_type_check check (
    (
      message_type = any (array['text'::text, 'image'::text, 'video'::text])
    )
  ),
  constraint messages_sender_type_check check (
    (
      sender_type = any (array['user'::text, 'character'::text])
    )
  )
) TABLESPACE pg_default;

create index IF not exists idx_user_character_created_at on public.messages using btree (user_id, character_id, created_at) TABLESPACE pg_default;