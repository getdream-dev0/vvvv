create table public.body_images (
  id uuid not null default gen_random_uuid (),
  character_id uuid null,
  image_url text null,
  created_at timestamp with time zone null default now(),
  constraint body_images_pkey primary key (id),
  constraint body_images_character_id_fkey foreign KEY (character_id) references characters (id) on delete CASCADE
) TABLESPACE pg_default;
