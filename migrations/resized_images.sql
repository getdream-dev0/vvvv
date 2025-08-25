create table public.resized_images (
  id uuid not null default gen_random_uuid (),
  character_id uuid null,
  default_url text null,
  thumbnail text null,
  high_resolution_thumbnail text null,
  mobile_image text null,
  high_resolution_mobile_image text null,
  desktop_image text null,
  high_resolution_desktop_image text null,
  created_at timestamp with time zone null default now(),
  constraint resized_images_pkey primary key (id),
  constraint resized_images_character_id_fkey foreign KEY (character_id) references characters (id) on delete CASCADE
) TABLESPACE pg_default;