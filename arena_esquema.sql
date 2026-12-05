-- The Arena: las tablas en Supabase.
-- Pegar entero en Supabase -> SQL Editor -> Run. Se puede correr dos veces.

create table if not exists arena_jugadores (
  token       text primary key,
  nombre      text not null,
  nombre_min  text not null,                 -- los nombres se pueden repetir
  genero      text,
  colores     jsonb,
  partidas    integer not null default 0,
  victorias   integer not null default 0,
  bajas       integer not null default 0,
  muertes     integer not null default 0,
  creado      timestamptz not null default now(),
  visto       timestamptz not null default now()
);

create table if not exists arena_amigos (
  token  text not null references arena_jugadores(token) on delete cascade,
  amigo  text not null,
  primary key (token, amigo)
);

create table if not exists arena_partidas (
  id         bigint generated always as identity primary key,
  sala       text,
  modo       text,
  ganador    text,
  duracion_s integer,
  jugadores  jsonb,
  fecha      timestamptz not null default now()
);

-- Si la tabla se creo con la version anterior, el nombre era unico: se saca.
alter table arena_jugadores drop constraint if exists arena_jugadores_nombre_min_key;

-- Seguridad: RLS prendido y SIN politicas. Con eso la clave publica (anon) no
-- puede leer ni escribir nada; solo el servidor del juego, con la service_role,
-- que no sale nunca de la Mac.
alter table arena_jugadores enable row level security;
alter table arena_amigos    enable row level security;
alter table arena_partidas  enable row level security;
