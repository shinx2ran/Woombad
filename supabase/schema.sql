-- =====================================================================================
-- Woombad: Supabase / PostgreSQL schema (v0.3)
-- Run this whole file in Supabase Dashboard -> SQL Editor. It is the complete schema: it works on an
-- empty project, can be run again, and upgrades a v0.2 installation in place (no separate migration).
-- Then the operator sets the owner's one-time setup code (not callable from the app):
--   select public.set_setup_code('ABCD-EFGH');
-- Design notes:
--  * One family = one organisation. Signing up gives no access by itself: the owner enters the setup
--    code (once, only while no organisation exists) and everyone else enters a one-time invitation
--    code made by an owner/admin (join_with_code). Codes are stored only as SHA-256 hashes.
--  * Every business row carries org_id; Row Level Security is is_org_member(org_id) (admin-only for
--    money edits, prices and master data), and composite foreign keys (org_id, id) make
--    cross-organisation references impossible.
--  * Financial rows are never cascaded away: voiding/cancelling is the only path.
--  * Every change is recorded in audit_log by triggers; nobody can change that history via the API.
-- =====================================================================================

begin;

-- ---------- helpers ----------

create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  new.updated_at = now();
  return new;
end $$;

-- ---------- organisations & membership ----------

create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  -- Biaya scan (SPEC 7.17): the owner's monthly Claude API credit in US$ and the day of the month it renews
  claude_credit_monthly_usd numeric(10, 2) not null default 100 check (claude_credit_monthly_usd >= 0),
  claude_credit_renewal_day smallint not null default 1 check (claude_credit_renewal_day between 1 and 31),
  -- Scan KTP (SPEC 7.19): which reader the document scanner uses: 'claude' (the scan-ktp Edge Function) or 'tesseract'
  -- (on the device, the photo never leaves the phone). Owner/admin only, like the credit settings.
  ktp_scan_engine text not null default 'claude' check (ktp_scan_engine in ('claude', 'tesseract'))
);
-- Biaya scan (SPEC 7.17, added after 7.16; the create above is a no-op on an existing installation): the monthly Claude API
-- credit (Claude Max plan: US$100, no rollover) and its renewal day (29-31 = the last day of a shorter month), for the
-- app's estimate of the credit left (Anthropic has no API for the balance). Only owners/admins may change them: org_update
-- (is_org_admin) already limits every update of organizations, and audit_row_change records each change. Added without
-- dropping anything; the inline checks come with the column, so a re-run adds no second copy.
alter table public.organizations add column if not exists claude_credit_monthly_usd numeric(10, 2) not null default 100
  check (claude_credit_monthly_usd >= 0);
alter table public.organizations add column if not exists claude_credit_renewal_day smallint not null default 1
  check (claude_credit_renewal_day between 1 and 31);
alter table public.organizations add column if not exists ktp_scan_engine text not null default 'claude'
  check (ktp_scan_engine in ('claude', 'tesseract'));

create table if not exists public.organization_members (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  email text,
  role text not null check (role in ('owner', 'admin', 'staff')),
  -- Hanya input (input-only): a staff member who may only record (see the restrictive policies below)
  input_only boolean not null default false,
  -- Boleh koreksi harga & tanggal: a staff member who may correct saved prices, dates and money (can_correct_terms)
  can_correct boolean not null default false,
  created_at timestamptz not null default now(),
  unique (org_id, user_id)
);
create index if not exists organization_members_user_idx on public.organization_members (user_id);
-- Hanya input (the create above is a no-op on an existing installation). Only a staff member can carry the flag
-- (set_member_input_only sets it, set_member_role clears it). Added without dropping anything.
alter table public.organization_members add column if not exists input_only boolean not null default false;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.organization_members'::regclass and conname = 'organization_members_input_only_check') then
    alter table public.organization_members add constraint organization_members_input_only_check
      check (not input_only or role = 'staff');
  end if;
end $$;
-- Boleh koreksi harga & tanggal, likewise staff only (owners and admins may correct anyway): set_member_can_correct sets
-- it, set_member_role clears it. Independent of input_only. Added without dropping anything.
alter table public.organization_members add column if not exists can_correct boolean not null default false;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.organization_members'::regclass and conname = 'organization_members_can_correct_check') then
    alter table public.organization_members add constraint organization_members_can_correct_check
      check (not can_correct or role = 'staff');
  end if;
end $$;
-- Staf untuk satu kos (SPEC 7.41), likewise staff only: the one kos this member sees and records; null = every kos.
-- set_member_property sets it, set_member_role clears it. The foreign key to properties follows that table (below).
-- Added without dropping anything.
alter table public.organization_members add column if not exists property_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.organization_members'::regclass and conname = 'organization_members_property_check') then
    alter table public.organization_members add constraint organization_members_property_check
      check (property_id is null or role = 'staff');
  end if;
end $$;

-- One row per invitation code. The code itself lives (hashed) in invitation_codes.
create table if not exists public.invitations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  -- who it is for, free text ("Istri", "Pak Udin")
  label text,
  -- legacy (v0.2 email invitations); null for code invitations
  email text,
  -- 'owner' can never be granted through an invitation
  role text not null check (role in ('admin', 'staff')),
  invited_by uuid references auth.users(id) on delete set null,
  expires_at timestamptz not null default now() + interval '7 days',
  accepted_at timestamptz,
  accepted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.invitations alter column email drop not null;
alter table public.invitations add column if not exists label text;
alter table public.invitations add column if not exists expires_at timestamptz not null default now() + interval '7 days';
alter table public.invitations add column if not exists accepted_by uuid references auth.users(id) on delete set null;
-- what the new member is given on joining, for a staff code: "Hanya input" and "Boleh koreksi harga & tanggal" (the
-- owner ticks them while making the code, so the member never sees the full staff app first). Added without dropping
-- anything.
alter table public.invitations add column if not exists input_only boolean not null default false;
alter table public.invitations add column if not exists can_correct boolean not null default false;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.invitations'::regclass and conname = 'invitations_staff_access_check') then
    alter table public.invitations add constraint invitations_staff_access_check
      check ((not input_only and not can_correct) or role = 'staff');
  end if;
end $$;
-- ... and the one kos the new staff member is tied to (SPEC 7.41); null = every kos. Foreign key: after properties (below).
alter table public.invitations add column if not exists property_id uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.invitations'::regclass and conname = 'invitations_property_check') then
    alter table public.invitations add constraint invitations_property_check
      check (property_id is null or role = 'staff');
  end if;
end $$;
-- v0.2 kept one pending invitation per email; codes have no email
drop index if exists public.invitations_pending_unique;
do $$
declare r record;
begin
  for r in
    select c.conname from pg_constraint c
    where c.conrelid = 'public.invitations'::regclass and c.contype = 'u'
      and exists (select 1 from pg_attribute a where a.attrelid = c.conrelid and a.attnum = any (c.conkey) and a.attname = 'email')
  loop
    execute format('alter table public.invitations drop constraint %I', r.conname);
  end loop;
  for r in
    select i.indexrelid::regclass::text as name from pg_index i
    where i.indrelid = 'public.invitations'::regclass and i.indisunique and not i.indisprimary
      and pg_get_indexdef(i.indexrelid) ilike '%email%'
  loop
    execute format('drop index %s', r.name);
  end loop;
end $$;
create index if not exists invitations_org_idx on public.invitations (org_id, expires_at) where accepted_at is null;

-- Code hashes are kept apart from invitations: no grants, no policies, so they never reach a client
-- (nor a backup made through the API).
create table if not exists public.invitation_codes (
  invitation_id uuid primary key references public.invitations(id) on delete cascade,
  code_hash text not null unique
);

-- v0.2 email invitations have no code and can never be used any more
update public.invitations i set expires_at = now()
where i.accepted_at is null and i.email is not null and i.expires_at > now()
  and not exists (select 1 from public.invitation_codes c where c.invitation_id = i.id);

-- Singleton with the owner's setup code (set by the operator with set_setup_code).
create table if not exists public.app_settings (
  id int primary key default 1 check (id = 1),
  setup_code_hash text,
  setup_code_used_at timestamptz
);
insert into public.app_settings (id) values (1) on conflict (id) do nothing;

-- Failed join_with_code attempts, for rate limiting.
create table if not exists public.join_attempts (
  user_id uuid not null references auth.users(id) on delete cascade,
  attempted_at timestamptz not null default now()
);
create index if not exists join_attempts_user_idx on public.join_attempts (user_id, attempted_at);

-- security definer so RLS policies on organization_members itself do not recurse
create or replace function public.is_org_member(p_org uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.organization_members m
    where m.org_id = p_org and m.user_id = auth.uid()
  );
$$;

create or replace function public.is_org_admin(p_org uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.organization_members m
    where m.org_id = p_org and m.user_id = auth.uid() and m.role in ('owner', 'admin')
  );
$$;

create or replace function public.is_org_owner(p_org uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.organization_members m
    where m.org_id = p_org and m.user_id = auth.uid() and m.role = 'owner'
  );
$$;

-- true only for a staff member flagged "Hanya input"; used by the restrictive policies
create or replace function public.is_input_only(p_org_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.organization_members m
    where m.org_id = p_org_id and m.user_id = auth.uid() and m.role = 'staff' and m.input_only
  );
$$;

-- true for whoever may correct saved lease terms and money: owners/admins, and staff flagged "Boleh koreksi harga & tanggal"
create or replace function public.can_correct_terms(p_org uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.organization_members m
    where m.org_id = p_org and m.user_id = auth.uid()
      and (m.role in ('owner', 'admin') or (m.role = 'staff' and m.can_correct))
  );
$$;

-- Staf untuk satu kos (SPEC 7.41): the one kos the caller is tied to in this organisation; null = no limit (or no member)
create or replace function public.member_property(p_org_id uuid)
returns uuid language sql stable security definer set search_path = public, pg_temp as $$
  select m.property_id from public.organization_members m
   where m.org_id = p_org_id and m.user_id = auth.uid() and m.role = 'staff';
$$;

-- true for a member without such a limit, and for a tied member only for the own kos: never for another one, nor for a
-- row without a kos (null); used by the restrictive policies
create or replace function public.can_use_property(p_org_id uuid, p_property_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.organization_members m
    where m.org_id = p_org_id and m.user_id = auth.uid()
      and (m.role <> 'staff' or m.property_id is null or m.property_id = p_property_id)
  );
$$;

-- Same normalisation as the client (normalizeCode): upper case, letters and digits only.
create or replace function public.normalize_code(p_code text)
returns text language sql immutable set search_path = public, pg_temp as $$
  select regexp_replace(upper(coalesce(p_code, '')), '[^A-Z0-9]', '', 'g');
$$;

create or replace function public.hash_code(p_code text)
returns text language sql stable set search_path = public, pg_temp as $$
  select encode(sha256(convert_to(public.normalize_code(p_code), 'UTF8')), 'hex');
$$;

-- Operator only (SQL editor / service role): store the owner's setup code and make it usable again.
create or replace function public.set_setup_code(p_code text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if char_length(public.normalize_code(p_code)) < 8 then
    raise exception 'Kode pemilik minimal 8 huruf/angka.';
  end if;
  insert into public.app_settings (id, setup_code_hash, setup_code_used_at)
  values (1, public.hash_code(p_code), null)
  on conflict (id) do update set setup_code_hash = excluded.setup_code_hash, setup_code_used_at = null;
  if exists (select 1 from public.organizations) then
    return 'Kode disimpan, tetapi organisasi sudah ada: kode pemilik hanya berlaku selama belum ada organisasi.';
  end if;
  return 'Kode pemilik disimpan. Berlaku sekali, untuk akun pertama yang memasukkannya.';
end $$;

-- Called by the app after login: the existing membership (owner first, then oldest). Never creates
-- anything; SQLSTATE WB001 tells the app to show the "enter a code" screen.
create or replace function public.ensure_membership()
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  org uuid;
  me uuid := auth.uid();
begin
  if me is null then raise exception 'Belum masuk.'; end if;
  select org_id into org from public.organization_members
   where user_id = me order by (role = 'owner') desc, created_at asc limit 1;
  if org is null then
    raise exception using errcode = 'WB001', message = 'Akun ini belum menjadi anggota. Masukkan kode dari pemilik kos.';
  end if;
  return org;
end $$;

-- Join with an invitation code, or (while no organisation exists) the owner setup code.
-- Returns the organisation id, or null for a wrong/expired/used code.
create or replace function public.join_with_code(p_code text)
returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare
  me uuid := auth.uid();
  h text;
  inv record;
  new_org uuid;
  added int;
begin
  if me is null then raise exception 'Belum masuk.'; end if;
  -- one attempt per account at a time, so parallel requests cannot get past the limit
  perform pg_advisory_xact_lock(hashtextextended('join_with_code:' || me::text, 0));
  delete from public.join_attempts where user_id = me and attempted_at < now() - interval '1 day';
  if (select count(*) from public.join_attempts
      where user_id = me and attempted_at > now() - interval '1 hour') >= 10 then
    raise exception 'Terlalu banyak percobaan. Coba lagi dalam 1 jam.';
  end if;

  if char_length(public.normalize_code(p_code)) >= 8 then
    h := public.hash_code(p_code);

    -- the row lock makes a code usable once, even when two people enter it at the same moment. "No key": a kos being
    -- deleted looks at the codes tied to it, and must not wait for this one while the insert below waits for that kos
    select i.id, i.org_id, i.role, i.invited_by, i.input_only, i.can_correct, i.property_id into inv
      from public.invitation_codes c
      join public.invitations i on i.id = c.invitation_id
     where c.code_hash = h and i.accepted_at is null and i.expires_at > now()
       for no key update of i;
    -- a code only works while whoever made it may still invite (checked after the lock, so a
    -- removal or demotion committed meanwhile counts)
    if found and exists (select 1 from public.organization_members m
                          where m.org_id = inv.org_id and m.user_id = inv.invited_by and m.role in ('owner', 'admin')) then
      -- a staff code carries "Hanya input", "Boleh koreksi" and the one kos as its maker chose them (create_invitation_for_kos)
      insert into public.organization_members (org_id, user_id, email, role, input_only, can_correct, property_id)
      values (inv.org_id, me, (select u.email from auth.users u where u.id = me), inv.role,
              inv.role = 'staff' and inv.input_only, inv.role = 'staff' and inv.can_correct,
              case when inv.role = 'staff' then inv.property_id end)
      on conflict (org_id, user_id) do nothing;
      get diagnostics added = row_count;
      -- already a member: leave the code for the person it was made for
      if added > 0 then
        update public.invitations set accepted_at = now(), accepted_by = me where id = inv.id;
      end if;
      return inv.org_id;
    end if;

    -- owner setup code; the lock serialises two people entering it at the same moment
    perform 1 from public.app_settings s
     where s.id = 1 and s.setup_code_hash = h and s.setup_code_used_at is null
       for update;
    if found and not exists (select 1 from public.organizations) then
      insert into public.organizations (name, created_by) values ('Kos Saya', me) returning id into new_org;
      insert into public.organization_members (org_id, user_id, email, role)
      values (new_org, me, (select u.email from auth.users u where u.id = me), 'owner');
      update public.app_settings set setup_code_used_at = now() where id = 1;
      return new_org;
    end if;
  end if;

  -- an exception would roll this record back, so a failure returns null instead
  insert into public.join_attempts (user_id) values (me);
  return null;
end $$;

-- Admin only: a one-time code (8 characters, valid 7 days) for a new admin/staff member. It works
-- only while its maker is still an owner/admin. The plain code is returned once; only its hash is stored.
-- create_invitation_for_kos also says what a staff member is given on joining, and the one kos he is tied to (SPEC 7.41;
-- null = every kos). create_invitation_with_access and create_invitation (the older calls, kept for app versions that do
-- not send those choices) make a code without them.
create or replace function public.create_invitation_for_kos(p_org_id uuid, p_role text, p_label text, p_input_only boolean, p_can_correct boolean, p_property_id uuid)
returns table (code text, expires_at timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  alphabet constant text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  clean_label text := nullif(btrim(p_label, E' \t\r\n'), '');
  new_code text;
  inv_id uuid;
  inv_expires timestamptz;
  rnd bytea;
  b int;
begin
  if not public.is_org_admin(p_org_id) then
    raise exception 'Hanya pemilik/admin yang dapat membuat kode undangan.';
  end if;
  if p_role is null or p_role not in ('admin', 'staff') then
    raise exception 'Peran tidak valid.';
  end if;
  if char_length(clean_label) > 60 then
    raise exception 'Keterangan maksimal 60 karakter.';
  end if;
  if p_input_only is null or p_can_correct is null then
    raise exception 'Pilihan tidak valid.';
  end if;
  if (p_input_only or p_can_correct) and p_role <> 'staff' then
    raise exception 'Hanya staf yang bisa dibatasi "Hanya input" atau diberi izin koreksi.';
  end if;
  if p_property_id is not null and p_role <> 'staff' then
    raise exception 'Hanya staf yang bisa dibatasi ke satu kos.';
  end if;
  -- serialise per organisation so the limit holds under concurrent calls
  perform 1 from public.organizations o where o.id = p_org_id for no key update;
  -- asked again behind the lock: a demotion (set_member_role holds the same lock) may have been committed while waiting
  if not public.is_org_admin(p_org_id) then
    raise exception 'Hanya pemilik/admin yang dapat membuat kode undangan.';
  end if;
  if (select count(*) from public.invitations i
      where i.org_id = p_org_id and i.accepted_at is null and i.expires_at > now()) >= 20 then
    raise exception 'Sudah ada 20 kode undangan aktif. Hapus kode yang tidak dipakai dulu.';
  end if;
  if p_property_id is not null and not exists (select 1 from public.properties k where k.org_id = p_org_id and k.id = p_property_id) then
    raise exception 'Kos tidak ditemukan.';
  end if;

  insert into public.invitations as i (org_id, label, role, invited_by, input_only, can_correct, property_id)
  values (p_org_id, clean_label, p_role, auth.uid(), p_input_only, p_can_correct, p_property_id)
  returning i.id, i.expires_at into inv_id, inv_expires;

  loop
    new_code := '';
    while char_length(new_code) < 8 loop
      rnd := uuid_send(gen_random_uuid());
      for k in 0..15 loop
        b := get_byte(rnd, k);
        -- bytes 6 and 8 hold the UUID version/variant bits; values >= 248 would bias the modulo
        continue when k in (6, 8) or b >= 248;
        new_code := new_code || substr(alphabet, 1 + b % 31, 1);
        exit when char_length(new_code) = 8;
      end loop;
    end loop;
    begin
      insert into public.invitation_codes (invitation_id, code_hash) values (inv_id, public.hash_code(new_code));
      exit;
    exception when unique_violation then
      null; -- that code is already in use: draw another
    end;
  end loop;

  return query select new_code, inv_expires;
end $$;

create or replace function public.create_invitation_with_access(p_org_id uuid, p_role text, p_label text, p_input_only boolean, p_can_correct boolean)
returns table (code text, expires_at timestamptz)
language sql security definer set search_path = public, pg_temp as $$
  select c.code, c.expires_at from public.create_invitation_for_kos(p_org_id, p_role, p_label, p_input_only, p_can_correct, null) c;
$$;

create or replace function public.create_invitation(p_org_id uuid, p_role text, p_label text)
returns table (code text, expires_at timestamptz)
language sql security definer set search_path = public, pg_temp as $$
  select c.code, c.expires_at from public.create_invitation_for_kos(p_org_id, p_role, p_label, false, false, null) c;
$$;

-- Owner only. The organisation always keeps at least one owner.
create or replace function public.set_member_role(p_org_id uuid, p_user_id uuid, p_role text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  target_role text;
begin
  -- serialise membership changes per organisation (two owners demoting each other at once)
  perform 1 from public.organizations where id = p_org_id for no key update;
  if not public.is_org_owner(p_org_id) then
    raise exception 'Hanya pemilik yang dapat mengubah peran anggota.';
  end if;
  if p_role is null or p_role not in ('owner', 'admin', 'staff') then
    raise exception 'Peran tidak valid.';
  end if;
  select role into target_role from public.organization_members where org_id = p_org_id and user_id = p_user_id;
  if target_role is null then
    raise exception 'Anggota tidak ditemukan.';
  end if;
  if target_role = 'owner' and p_role <> 'owner'
     and (select count(*) from public.organization_members where org_id = p_org_id and role = 'owner') <= 1 then
    raise exception 'Tidak dapat mengubah peran pemilik terakhir.';
  end if;
  -- "Hanya input", "Boleh koreksi" and the one kos belong to staff only: any other role clears them (in the same update,
  -- for the check constraints)
  update public.organization_members
     set role = p_role, input_only = input_only and p_role = 'staff', can_correct = can_correct and p_role = 'staff',
         property_id = case when p_role = 'staff' then property_id end
   where org_id = p_org_id and user_id = p_user_id and role <> p_role;
  -- staff cannot invite: codes they made earlier stop working
  if p_role = 'staff' then
    update public.invitations set expires_at = now()
     where org_id = p_org_id and invited_by = p_user_id and accepted_at is null and expires_at > now();
  end if;
end $$;

-- Owner/admin: limit a staff member to recording only ("Hanya input"), or lift that again. Nobody changes their own.
create or replace function public.set_member_input_only(p_org_id uuid, p_user_id uuid, p_input_only boolean)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  target_role text;
begin
  -- serialise with role changes of the same organisation (set_member_role)
  perform 1 from public.organizations where id = p_org_id for no key update;
  if not public.is_org_admin(p_org_id) then
    raise exception 'Hanya pemilik/admin yang dapat mengatur akses anggota.';
  end if;
  if p_input_only is null then
    raise exception 'Pilihan tidak valid.';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'Tidak dapat mengubah akses diri sendiri.';
  end if;
  select role into target_role from public.organization_members where org_id = p_org_id and user_id = p_user_id;
  if target_role is null then
    raise exception 'Anggota tidak ditemukan.';
  end if;
  if target_role <> 'staff' then
    raise exception 'Hanya staf yang dapat dibatasi menjadi hanya input.';
  end if;
  update public.organization_members set input_only = p_input_only
   where org_id = p_org_id and user_id = p_user_id and input_only <> p_input_only;
end $$;

-- Owner/admin: let a staff member correct saved prices, dates and money ("Boleh koreksi harga & tanggal"), or take that
-- back. Nobody changes their own.
create or replace function public.set_member_can_correct(p_org_id uuid, p_user_id uuid, p_can_correct boolean)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  target_role text;
begin
  -- serialise with role changes of the same organisation (set_member_role)
  perform 1 from public.organizations where id = p_org_id for no key update;
  if not public.is_org_admin(p_org_id) then
    raise exception 'Hanya pemilik/admin yang dapat mengatur akses anggota.';
  end if;
  if p_can_correct is null then
    raise exception 'Pilihan tidak valid.';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'Tidak dapat mengubah akses diri sendiri.';
  end if;
  select role into target_role from public.organization_members where org_id = p_org_id and user_id = p_user_id;
  if target_role is null then
    raise exception 'Anggota tidak ditemukan.';
  end if;
  if target_role <> 'staff' then
    raise exception 'Hanya staf yang perlu diberi izin koreksi.';
  end if;
  update public.organization_members set can_correct = p_can_correct
   where org_id = p_org_id and user_id = p_user_id and can_correct <> p_can_correct;
end $$;

-- Owner/admin: tie a staff member to one kos (SPEC 7.41), or open every kos again (null). Nobody changes their own.
create or replace function public.set_member_property(p_org_id uuid, p_user_id uuid, p_property_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  target_role text;
begin
  -- serialise with role changes of the same organisation (set_member_role)
  perform 1 from public.organizations where id = p_org_id for no key update;
  if not public.is_org_admin(p_org_id) then
    raise exception 'Hanya pemilik/admin yang dapat mengatur akses anggota.';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'Tidak dapat mengubah akses diri sendiri.';
  end if;
  select role into target_role from public.organization_members where org_id = p_org_id and user_id = p_user_id;
  if target_role is null then
    raise exception 'Anggota tidak ditemukan.';
  end if;
  if target_role <> 'staff' then
    raise exception 'Hanya staf yang bisa dibatasi ke satu kos.';
  end if;
  if p_property_id is not null and not exists (select 1 from public.properties k where k.org_id = p_org_id and k.id = p_property_id) then
    raise exception 'Kos tidak ditemukan.';
  end if;
  update public.organization_members set property_id = p_property_id
   where org_id = p_org_id and user_id = p_user_id and property_id is distinct from p_property_id;
end $$;

create or replace function public.remove_member(p_org_id uuid, p_user_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  owners int;
  target_role text;
begin
  perform 1 from public.organizations where id = p_org_id for no key update;
  if not public.is_org_admin(p_org_id) then
    raise exception 'Hanya pemilik/admin yang dapat menghapus anggota.';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'Tidak dapat menghapus diri sendiri.';
  end if;
  select role into target_role from public.organization_members where org_id = p_org_id and user_id = p_user_id;
  if target_role is null then return; end if;
  if target_role = 'owner' then
    if not public.is_org_owner(p_org_id) then
      raise exception 'Hanya pemilik yang dapat menghapus pemilik lain.';
    end if;
    select count(*) into owners from public.organization_members where org_id = p_org_id and role = 'owner';
    if owners <= 1 then
      raise exception 'Tidak dapat menghapus pemilik terakhir.';
    end if;
  elsif target_role = 'admin' and not public.is_org_owner(p_org_id) then
    raise exception 'Hanya pemilik yang dapat menghapus admin.';
  end if;
  -- codes the person made stop working too
  update public.invitations set expires_at = now()
   where org_id = p_org_id and invited_by = p_user_id and accepted_at is null and expires_at > now();
  delete from public.organization_members where org_id = p_org_id and user_id = p_user_id;
end $$;

-- v0.2 joined people by email on signup; membership now only comes from codes.
drop trigger if exists on_auth_user_created on auth.users;
drop function if exists public.handle_new_user();
drop function if exists public.accept_invitations_for(uuid, text);
drop function if exists public.add_member_by_email(uuid, text, text);

-- ---------- business tables ----------
-- Every table has unique (org_id, id) so children can reference parents with a composite FK.

create table if not exists public.properties (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  name text not null,
  address text,
  notes text,
  -- bank account / QRIS instructions inserted into WhatsApp reminders
  payment_info text,
  -- storage path of the kos logo (bucket logos), shown on invoices
  logo_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, id)
);
-- storage path of the kos logo (bucket logos), shown on invoices (added after v0.3; the create above is a
-- no-op on an existing installation)
alter table public.properties add column if not exists logo_path text;

-- Staf untuk satu kos (SPEC 7.41): the kos a staff member, or a waiting staff code, is tied to (columns above). On delete
-- RESTRICT, never SET NULL: null means every kos, so deleting the kos would open the others to that member. Added without
-- dropping anything.
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.organization_members'::regclass and conname = 'organization_members_property_fkey') then
    alter table public.organization_members add constraint organization_members_property_fkey
      foreign key (org_id, property_id) references public.properties (org_id, id) on delete restrict;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.invitations'::regclass and conname = 'invitations_property_fkey') then
    alter table public.invitations add constraint invitations_property_fkey
      foreign key (org_id, property_id) references public.properties (org_id, id) on delete restrict;
  end if;
end $$;

-- A code that was used, or that expired, gives nobody anything any more, and no screen lists the used ones: it must not
-- keep its kos from being deleted. Its property_id is cleared when the kos goes (the history keeps the old value); a
-- waiting code and a member still hold the kos. Expired for an hour, so that no join that began while the code was valid
-- can still be running and read the cleared column as "every kos".
create or replace function public.properties_release_dead_codes()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.invitations set property_id = null
   where org_id = old.org_id and property_id = old.id
     and (accepted_at is not null or expires_at < now() - interval '1 hour');
  return old;
end $$;

create or replace trigger properties_release_dead_codes
  before delete on public.properties
  for each row execute function public.properties_release_dead_codes();

create table if not exists public.rooms (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  property_id uuid not null,
  name text not null,
  floor text,
  price_daily bigint check (price_daily is null or price_daily >= 0),
  price_weekly bigint check (price_weekly is null or price_weekly >= 0),
  price_monthly bigint check (price_monthly is null or price_monthly >= 0),
  status text not null default 'active' check (status in ('active', 'maintenance')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, property_id) references public.properties (org_id, id) on delete restrict
);

create table if not exists public.addon_catalog (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  property_id uuid,
  name text not null,
  default_price bigint not null default 0,
  billing text not null default 'per_period' check (billing in ('per_period', 'one_time')),
  created_at timestamptz not null default now(),
  foreign key (org_id, property_id) references public.properties (org_id, id) on delete cascade
);

create table if not exists public.tenants (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  property_id uuid,
  full_name text not null,
  nik text,
  id_type text not null default 'ktp' check (id_type in ('ktp', 'passport', 'other')),
  id_number text,
  nationality text,
  phone text,
  gender text check (gender is null or gender in ('L', 'P')),
  birth_place text,
  birth_date date,
  address text,
  religion text,
  marital_status text,
  occupation text,
  emergency_contact_name text,
  emergency_contact_phone text,
  ktp_image_path text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, property_id) references public.properties (org_id, id) on delete set null (property_id)
);

create table if not exists public.leases (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  property_id uuid not null,
  room_id uuid not null,
  tenant_id uuid not null,
  period_type text not null check (period_type in ('daily', 'weekly', 'monthly')),
  price_per_period bigint not null check (price_per_period >= 0),
  deposit_amount bigint not null default 0 check (deposit_amount >= 0),
  start_date date not null,
  end_date date not null,
  status text not null default 'active' check (status in ('active', 'ended', 'cancelled')),
  checkout_date date,
  -- Rencana keluar (SPEC 7.8): the check-out day the tenant said he will leave; null = no plan
  planned_checkout_date date,
  -- Nomor kendaraan (SPEC 7.11): the tenant's licence plate(s) for this stay, e.g. 'KB 1442 GZ'; null = none
  vehicle_plate text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (end_date >= start_date),
  unique (org_id, id),
  foreign key (org_id, property_id) references public.properties (org_id, id) on delete restrict,
  foreign key (org_id, room_id) references public.rooms (org_id, id) on delete restrict,
  foreign key (org_id, tenant_id) references public.tenants (org_id, id) on delete restrict
);
-- Rencana keluar (SPEC 7.8, added after 7.7; the create above is a no-op on an existing installation): the CHECK-OUT
-- day (SPEC 7.3) a tenant said he will leave, so the planner may offer his room from that day. Not a lease term: every
-- member may set or clear it (leases_terms_guard does not look at it), and a start-date correction (redate_lease) never
-- moves it: the constraint below refuses a start on or after it. Added without dropping anything, so this file stays
-- safe to re-run on the live project.
alter table public.leases add column if not exists planned_checkout_date date;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.leases'::regclass and conname = 'leases_planned_checkout_check') then
    alter table public.leases add constraint leases_planned_checkout_check
      check (planned_checkout_date is null or planned_checkout_date > start_date);
  end if;
end $$;
-- Nomor kendaraan (SPEC 7.11, added after 7.10; the create above is a no-op on an existing installation): the plate(s)
-- of the tenant's vehicle(s) for this stay, written 'KB 1442 GZ' by the app. Front-desk work like the plan above: every
-- member may set or clear it (leases_terms_guard does not look at it). Added without dropping anything.
alter table public.leases add column if not exists vehicle_plate text;

create table if not exists public.lease_addons (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  lease_id uuid not null,
  name text not null,
  amount bigint not null,
  billing text not null default 'per_period' check (billing in ('per_period', 'one_time')),
  created_at timestamptz not null default now(),
  foreign key (org_id, lease_id) references public.leases (org_id, id) on delete cascade
);

create table if not exists public.invoices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  property_id uuid not null,
  lease_id uuid not null,
  invoice_number text not null,
  -- period type this invoice was billed with (null = lease's type at the time; leases may switch type)
  period_type text check (period_type is null or period_type in ('daily', 'weekly', 'monthly')),
  period_start date not null,
  period_end date not null,
  quantity int not null default 1 check (quantity >= 1),
  base_amount bigint not null default 0 check (base_amount >= 0),
  addons_amount bigint not null default 0,
  extra_amount bigint not null default 0 check (extra_amount >= 0),
  discount_amount bigint not null default 0 check (discount_amount >= 0),
  total_amount bigint not null default 0 check (total_amount >= 0),
  due_date date not null,
  status text not null default 'unpaid' check (status in ('unpaid', 'partial', 'paid', 'void')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (period_end >= period_start),
  -- the components always explain the total
  check (total_amount = base_amount + addons_amount + extra_amount - discount_amount),
  unique (org_id, id),
  unique (org_id, invoice_number),
  foreign key (org_id, property_id) references public.properties (org_id, id) on delete restrict,
  foreign key (org_id, lease_id) references public.leases (org_id, id) on delete restrict
);
-- Biaya tambahan (SPEC 7.31, added after 7.30; the create above is a no-op on an existing installation): an invoice is
-- rent for a period ('rent', every row before this) or a one-off charge on the lease ('charge': a late check-out, damage,
-- cleaning, ...). A charge is billed on one day and never counts as rent coverage in the app; it is paid like any invoice
-- (a kind 'rent' payment on it: the payments CHECK (kind = 'rent') = (invoice_id is not null), payments_check), so the status triggers need no change. Every member may
-- add one (invoices insert is open to members, as for rent invoices). Added without dropping anything.
alter table public.invoices add column if not exists invoice_type text not null default 'rent';
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.invoices'::regclass and conname = 'invoices_invoice_type_check') then
    alter table public.invoices add constraint invoices_invoice_type_check check (invoice_type in ('rent', 'charge'));
  end if;
  -- a charge is an amount on a day: no rent, no add-ons, one day, no period type
  if not exists (select 1 from pg_constraint where conrelid = 'public.invoices'::regclass and conname = 'invoices_charge_shape_check') then
    alter table public.invoices add constraint invoices_charge_shape_check check (
      invoice_type = 'rent'
      or (base_amount = 0 and addons_amount = 0 and quantity = 1 and period_type is null and period_end = period_start and extra_amount > 0
          -- never discounted to nothing (it would read as paid without a payment); a part-paid charge closed at checkout
          -- (2b.4: discount = the unpaid rest, total = what was paid) stays above 0
          and total_amount > 0));
  end if;
end $$;

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  property_id uuid not null,
  invoice_id uuid,
  lease_id uuid,
  amount bigint not null check (amount > 0),
  paid_at date not null,
  -- 'deposit' = paid by using the tenant's held deposit (potong jaminan): revenue, not cash in
  method text not null default 'cash' check (method in ('cash', 'transfer', 'qris', 'deposit', 'other')),
  kind text not null default 'rent' check (kind in ('rent', 'deposit', 'other')),
  notes text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  -- rent payments always sit on an invoice; deposit/other never do
  check ((kind = 'rent') = (invoice_id is not null)),
  foreign key (org_id, property_id) references public.properties (org_id, id) on delete restrict,
  foreign key (org_id, invoice_id) references public.invoices (org_id, id) on delete restrict,
  foreign key (org_id, lease_id) references public.leases (org_id, id) on delete restrict
);

-- Bukti bayar (SPEC 7.36 stage 2; the create above is a no-op on an existing installation): the proof photo of a payment in
-- the receipts bucket ('<org_id>/bukti/<uuid>.jpg'; several payments may share one photo) and what reading it found:
-- pending = not checked yet, match, mismatch, unreadable. An input-only member must attach a photo (restrictive policy
-- below); everyone else may. The result never blocks a payment. Added without dropping anything.
alter table public.payments add column if not exists proof_path text;
alter table public.payments add column if not exists proof_status text;
alter table public.payments add column if not exists proof_note text;
alter table public.payments add column if not exists proof_checked_at timestamptz;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.payments'::regclass and conname = 'payments_proof_status_check') then
    alter table public.payments add constraint payments_proof_status_check
      check (proof_status in ('pending', 'match', 'mismatch', 'unreadable'));
  end if;
  -- the photo lies in the bukti folder of the payment's own organisation: check-proof reads it with the secret key, so a
  -- row must never point at another organisation's file
  if not exists (select 1 from pg_constraint where conrelid = 'public.payments'::regclass and conname = 'payments_proof_path_check') then
    alter table public.payments add constraint payments_proof_path_check
      check (proof_path is null or proof_path ~ ('^' || org_id::text || '/bukti/[A-Za-z0-9_-]+[.](jpg|jpeg|png|webp)$'));
  end if;
end $$;

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  property_id uuid,
  -- deposit_refund / rent_refund are money returned to a tenant, not operating cost; they need lease_id
  lease_id uuid,
  category text not null check (category in ('wages', 'maintenance', 'utilities', 'supplies', 'tax', 'marketing', 'deposit_refund', 'rent_refund', 'other')),
  amount bigint not null check (amount >= 0),
  expense_date date not null,
  description text not null,
  vendor text,
  receipt_path text,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (category not in ('deposit_refund', 'rent_refund') or lease_id is not null),
  foreign key (org_id, property_id) references public.properties (org_id, id) on delete set null (property_id),
  foreign key (org_id, lease_id) references public.leases (org_id, id) on delete restrict
);

-- Daftar tunggu (SPEC 7.7): people waiting for a room, with what they want. Front-desk work: every member may add and
-- change entries (staff included); only owners/admins may delete one (cancelling is the normal path). lease_id is the
-- lease booked for the entry; deleting that lease (or the kos) only clears the reference.
create table if not exists public.waitlist (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  -- null = any kos
  property_id uuid,
  name text not null check (btrim(name) <> ''),
  phone text,
  -- first night wanted; null = secepatnya (as soon as possible)
  wanted_from date,
  period_type text not null default 'daily' check (period_type in ('daily', 'weekly', 'monthly')),
  quantity int not null default 1 check (quantity >= 1),
  -- highest price per night / week / month
  max_price bigint check (max_price is null or max_price >= 0),
  -- room preference, e.g. 'lantai bawah, kamar mandi dalam'
  room_note text,
  notes text,
  status text not null default 'waiting' check (status in ('waiting', 'booked', 'cancelled')),
  lease_id uuid,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, id),
  foreign key (org_id, property_id) references public.properties (org_id, id) on delete set null (property_id),
  foreign key (org_id, lease_id) references public.leases (org_id, id) on delete set null (lease_id)
);
-- Calon penyewa's data kept for the check-in (the create above is a no-op on an existing installation): the NIK, exactly
-- 16 digits, and what the KTP scan or the form already holds (tenant_prefill, a JSON object of at most 4000 bytes).
-- Front-desk data like the rest of the row, so the policies stay as they are. Added without dropping anything.
alter table public.waitlist add column if not exists nik text;
alter table public.waitlist add column if not exists tenant_prefill jsonb;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.waitlist'::regclass and conname = 'waitlist_nik_check') then
    alter table public.waitlist add constraint waitlist_nik_check check (nik is null or nik ~ '^[0-9]{16}$');
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.waitlist'::regclass and conname = 'waitlist_tenant_prefill_check') then
    alter table public.waitlist add constraint waitlist_tenant_prefill_check
      check (tenant_prefill is null or (jsonb_typeof(tenant_prefill) = 'object' and octet_length(tenant_prefill::text) <= 4000));
  end if;
end $$;

-- Data historis (SPEC 7.34): income recorded in the owner's previous app, kept row by row as it was (kos, room and tenant
-- are plain text: the old periods overlap and the room names do not always match, so the rows cannot become Woombad
-- leases, invoices and payments without inventing data). The operator imports them with SQL (source_ref = the row number
-- in the source file, unique per organisation and source, so importing again does not duplicate). Every member reads
-- (same as payments); only owners/admins change, and only status and remark (column grant); no insert or delete through
-- the API. status: counted and review are income on paid_at, excluded is not; remark says why for any status but counted.
-- Audited on update and delete only: an import of hundreds of rows must not flood the change log (history_income_audit).
create table if not exists public.history_income (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  -- null = not one of the kos; deleting the kos clears it
  property_id uuid,
  source text not null check (btrim(source) <> ''),
  source_ref text not null check (btrim(source_ref) <> ''),
  paid_at date not null,
  period_start date,
  period_end date,
  property_label text not null default '',
  room_label text not null default '',
  tenant_name text not null default '',
  note text not null default '',
  -- negative = money returned
  amount bigint not null check (amount <> 0),
  status text not null default 'counted' check (status in ('counted', 'review', 'excluded')),
  remark text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (org_id, source, source_ref),
  -- the key is stored trimmed, the source in lower case: the same row cannot come in again under another spelling
  check (source = lower(btrim(source)) and source_ref = btrim(source_ref)),
  -- blank includes tabs, line breaks and non-breaking spaces (what the app's trim() removes)
  check (status = 'counted' or btrim(remark, E' \t\r\n\u00a0') <> ''),
  foreign key (org_id, property_id) references public.properties (org_id, id) on delete set null (property_id)
);
create index if not exists history_income_org_paid_idx on public.history_income (org_id, paid_at);

-- Riwayat chat Catat (SPEC 7.36 stage 2): what a member wrote on the Catat page and what the assistant answered. A member
-- reads the own rows, owners/admins all rows of the organisation; rows are added by their writer only, and nobody can
-- change or delete one through the API. Kept 60 days, then deleted by purge_old_intake_messages() (the owner ordered this
-- automatic deletion, for these messages only). Not in audit_log and not in export_backup: a copy of the chat text there
-- would outlive the 60 days.
create table if not exists public.intake_messages (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null default auth.uid(),
  role text not null check (role in ('user', 'assistant')),
  content text not null check (char_length(content) between 1 and 4000),
  payload jsonb,
  created_at timestamptz not null default now()
);
create index if not exists intake_messages_org_idx on public.intake_messages (org_id, created_at);
do $$
begin
  -- the payload (the assistant's cards) is bounded like the text
  if not exists (select 1 from pg_constraint where conrelid = 'public.intake_messages'::regclass and conname = 'intake_messages_payload_check') then
    alter table public.intake_messages add constraint intake_messages_payload_check check (octet_length(payload::text) <= 20000);
  end if;
end $$;

-- the age of a message is what the purge goes by, so a signed-in member cannot choose it: the server's clock does
create or replace function public.intake_messages_stamp()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null then
    new.created_at := now();
  end if;
  return new;
end $$;
drop trigger if exists intake_messages_stamp on public.intake_messages;
create trigger intake_messages_stamp
  before insert on public.intake_messages
  for each row execute function public.intake_messages_stamp();

-- the daily job (end of this file) and the operator only: no API role may run it
create or replace function public.purge_old_intake_messages()
returns integer language plpgsql security definer set search_path = public, pg_temp as $$
declare
  removed integer;
begin
  delete from public.intake_messages where created_at < now() - interval '60 days';
  get diagnostics removed = row_count;
  return removed;
end $$;
revoke all on function public.purge_old_intake_messages() from public, anon, authenticated;

-- Deleting a property clears only property_id on its tenants and expenses (v0.2 cleared org_id too,
-- which failed). Replace older constraints in place.
do $$
declare
  t text;
  c record;
begin
  foreach t in array array['tenants', 'expenses'] loop
    for c in
      select con.conname from pg_constraint con
       where con.conrelid = ('public.' || t)::regclass and con.contype = 'f'
         and con.confrelid = 'public.properties'::regclass
         and pg_get_constraintdef(con.oid) not like '%ON DELETE SET NULL (property_id)'
    loop
      execute format('alter table public.%I drop constraint %I', t, c.conname);
    end loop;
    if not exists (select 1 from pg_constraint con
                    where con.conrelid = ('public.' || t)::regclass and con.contype = 'f'
                      and con.confrelid = 'public.properties'::regclass) then
      execute format('alter table public.%I add foreign key (org_id, property_id) references public.properties (org_id, id) on delete set null (property_id)', t);
    end if;
  end loop;
end $$;

-- indexes
create index if not exists properties_org_idx on public.properties (org_id);
create index if not exists rooms_org_idx on public.rooms (org_id, property_id);
create index if not exists addon_catalog_org_idx on public.addon_catalog (org_id);
create index if not exists tenants_org_idx on public.tenants (org_id);
create index if not exists leases_org_idx on public.leases (org_id, status);
create index if not exists leases_room_idx on public.leases (room_id);
create index if not exists leases_tenant_idx on public.leases (tenant_id);
create index if not exists lease_addons_lease_idx on public.lease_addons (lease_id);
create index if not exists invoices_org_idx on public.invoices (org_id, due_date);
create index if not exists invoices_lease_idx on public.invoices (lease_id);
create index if not exists invoices_status_idx on public.invoices (org_id, status);
create index if not exists payments_org_idx on public.payments (org_id, paid_at);
create index if not exists payments_invoice_idx on public.payments (invoice_id);
create index if not exists payments_lease_idx on public.payments (lease_id);
create index if not exists expenses_org_idx on public.expenses (org_id, expense_date);
create index if not exists expenses_lease_idx on public.expenses (lease_id);
create index if not exists waitlist_org_idx on public.waitlist (org_id, status);
create index if not exists waitlist_lease_idx on public.waitlist (lease_id);

-- updated_at triggers
do $$
declare t text;
begin
  foreach t in array array['properties', 'rooms', 'tenants', 'leases', 'invoices', 'expenses', 'waitlist', 'history_income'] loop
    execute format('drop trigger if exists set_updated_at on public.%I', t);
    execute format('create trigger set_updated_at before update on public.%I for each row execute function public.set_updated_at()', t);
  end loop;
end $$;

-- ---------- invoice status consistency ----------
-- Status is derived from rent payments. The app computes it too (for demo mode); these triggers
-- make the database the source of truth online, so staff never need UPDATE on invoices to pay.

create or replace function public.invoice_status_for(p_total bigint, p_paid bigint)
returns text language sql immutable set search_path = public, pg_temp as $$
  select case when p_paid >= p_total then 'paid' when p_paid > 0 then 'partial' else 'unpaid' end;
$$;

create or replace function public.recalc_invoice_status(p_invoice uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  inv record;
  paid bigint;
begin
  if p_invoice is null then return; end if;
  -- locked: a total being corrected on another phone is waited for, else this would compare with the old one
  select id, org_id, property_id, total_amount, status into inv from public.invoices where id = p_invoice for no key update;
  if not found then return; end if;
  -- callable through RPC too, so guard it (auth.uid() is null only for the operator); a staff member tied to another kos
  -- (SPEC 7.41) is answered like someone who is no member
  if auth.uid() is not null and not public.can_use_property(inv.org_id, inv.property_id) then
    raise exception 'Tidak memiliki akses.';
  end if;
  if inv.status = 'void' then return; end if;
  select coalesce(sum(amount), 0) into paid from public.payments where invoice_id = p_invoice and kind = 'rent';
  update public.invoices
  set status = public.invoice_status_for(inv.total_amount, paid)
  where id = p_invoice and status is distinct from public.invoice_status_for(inv.total_amount, paid);
end $$;

create or replace function public.payments_recalc_trigger()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    perform public.recalc_invoice_status(old.invoice_id);
    return old;
  end if;
  perform public.recalc_invoice_status(new.invoice_id);
  if tg_op = 'UPDATE' and old.invoice_id is distinct from new.invoice_id then
    perform public.recalc_invoice_status(old.invoice_id);
  end if;
  return new;
end $$;

drop trigger if exists payments_recalc on public.payments;
create trigger payments_recalc
  after insert or update or delete on public.payments
  for each row execute function public.payments_recalc_trigger();

create or replace function public.invoices_recalc_trigger()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare paid bigint;
begin
  -- voiding is an admin edit; an invoice inserted as void by anyone else is treated as a normal one
  if new.status = 'void'
     and (tg_op = 'UPDATE' or auth.uid() is null or public.is_org_admin(new.org_id)) then
    return new;
  end if;
  select coalesce(sum(amount), 0) into paid from public.payments where invoice_id = new.id and kind = 'rent';
  if tg_op = 'UPDATE' and new.total_amount < paid then
    raise exception 'Total tagihan tidak boleh lebih kecil dari jumlah yang sudah dibayar.';
  end if;
  new.status := public.invoice_status_for(new.total_amount, paid);
  return new;
end $$;

drop trigger if exists invoices_recalc on public.invoices;
create trigger invoices_recalc
  before insert or update of total_amount, status on public.invoices
  for each row execute function public.invoices_recalc_trigger();

-- Refuse to void an invoice that still has rent payments (move/delete them first).
create or replace function public.invoices_void_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status = 'void' and old.status <> 'void'
     and exists (select 1 from public.payments where invoice_id = new.id and kind = 'rent') then
    raise exception 'Tagihan yang sudah ada pembayarannya tidak dapat dibatalkan.';
  end if;
  return new;
end $$;

drop trigger if exists invoices_void_guard on public.invoices;
create trigger invoices_void_guard
  before update of status on public.invoices
  for each row execute function public.invoices_void_guard();

-- ---------- staff limits ----------
-- Row-level rules are in the policies below; these triggers guard single columns. auth.uid() is null
-- for the operator (SQL editor, service role), who is not limited.

create or replace function public.rooms_price_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null
     and (new.price_daily is distinct from old.price_daily
       or new.price_weekly is distinct from old.price_weekly
       or new.price_monthly is distinct from old.price_monthly)
     and not public.is_org_admin(old.org_id) then
    raise exception 'Hanya pemilik/admin yang dapat mengubah harga kamar.';
  end if;
  return new;
end $$;

drop trigger if exists rooms_price_guard on public.rooms;
create trigger rooms_price_guard
  before update on public.rooms
  for each row execute function public.rooms_price_guard();

-- Lease terms: owners/admins, and staff with "Boleh koreksi harga & tanggal" (can_correct_terms).
create or replace function public.leases_terms_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
declare
  v_max_ahead constant int := 7;
begin
  if auth.uid() is not null
     and (new.price_per_period is distinct from old.price_per_period
       or new.deposit_amount is distinct from old.deposit_amount
       or new.period_type is distinct from old.period_type)
     and not public.can_correct_terms(old.org_id) then
    raise exception 'Hanya pemilik/admin yang dapat mengubah harga atau jenis sewa.';
  end if;
  -- the start date anchors every billing period (SPEC 7.6): moving it is a correction (redate_lease)
  if auth.uid() is not null
     and new.start_date is distinct from old.start_date
     and not public.can_correct_terms(old.org_id) then
    raise exception 'Hanya pemilik/admin yang dapat mengubah tanggal mulai sewa.';
  end if;
  -- an ended lease stays ended for everyone but owners/admins, also for who may correct: reopening it would be the way
  -- around the rules for a stay that is over (reopen, change its payments or cancel it, end it again:
  -- payments_correction_guard, cancel_mistaken_checkin). No screen does it, and revise_checkout leaves the status alone.
  if auth.uid() is not null and old.status = 'ended' and new.status is distinct from old.status
     and not public.is_org_admin(old.org_id) then
    raise exception 'Hanya pemilik/admin yang dapat membuka kembali atau membatalkan sewa yang sudah selesai.';
  end if;
  -- an ended lease's check-out was a real event: moving it is a correction (revise_checkout). The checkout itself moves
  -- an ACTIVE lease to ended and stays open to every member.
  if auth.uid() is not null and old.status = 'ended'
     and (new.checkout_date is distinct from old.checkout_date
       or new.end_date is distinct from old.end_date)
     and not public.can_correct_terms(old.org_id) then
    raise exception 'Hanya pemilik/admin yang dapat mengubah tanggal check-out.';
  end if;
  -- who may correct but is no owner/admin gets no further with a plain write than with redate_lease and revise_checkout:
  -- the start of an ended lease stays, and its check-out day is between the start and today (an earlier wrong one may move
  -- back towards it). The nights added are checked by leases_overlap_guard.
  if auth.uid() is not null and old.status = 'ended' and not public.is_org_admin(old.org_id) then
    if new.start_date is distinct from old.start_date then
      raise exception 'Sewa yang sudah selesai atau dibatalkan tidak bisa diubah tanggal mulainya.';
    end if;
    if new.checkout_date is distinct from old.checkout_date then
      if new.checkout_date is null then
        raise exception 'Data perubahan tanggal tidak lengkap.';
      end if;
      if new.checkout_date < new.start_date then
        raise exception 'Tanggal check-out tidak boleh sebelum tanggal mulai sewa.';
      end if;
      if new.checkout_date > (now() at time zone 'Asia/Jakarta')::date and (old.checkout_date is null or new.checkout_date > old.checkout_date) then
        raise exception 'Tanggal check-out tidak boleh setelah hari ini: penyewanya sudah keluar.';
      end if;
    end if;
    if new.end_date is distinct from old.end_date
       and new.end_date > greatest(new.start_date, coalesce(new.checkout_date - 1, old.end_date)) then
      raise exception 'Tanggal akhir sewa tidak boleh sesudah tanggal check-out.';
    end if;
  end if;
  -- cancelling takes what the lease still owes out of the figures: that is the owner's/admin's 'Batalkan sewa', or
  -- cancel_mistaken_checkin (below) with its own limits, whose security definer body runs as the owner of the table. A
  -- client always writes as the role authenticated, so it cannot reach that exception itself.
  if auth.uid() is not null and new.status = 'cancelled' and old.status <> 'cancelled'
     and not public.is_org_admin(old.org_id)
     and current_user <> (select pg_get_userbyid(c.relowner) from pg_class c where c.oid = tg_relid) then
    raise exception 'Hanya pemilik/admin yang dapat membatalkan sewa.';
  end if;
  -- a cancelled lease stays cancelled: a phone that still shows it running would check it out (and record a refund) or
  -- bring it back into a room that is booked again (leases_overlap_guard looks at active leases only)
  if auth.uid() is not null and old.status = 'cancelled'
     and (new.status is distinct from old.status
       or new.checkout_date is distinct from old.checkout_date
       or new.end_date is distinct from old.end_date
       or new.start_date is distinct from old.start_date
       or new.price_per_period is distinct from old.price_per_period
       or new.deposit_amount is distinct from old.deposit_amount
       or new.period_type is distinct from old.period_type)
     and not public.is_org_admin(old.org_id) then
    raise exception 'Sewa ini sudah dibatalkan. Hanya pemilik/admin yang dapat mengubahnya lagi.';
  end if;
  -- a "Hanya input" member: a check-out ends the stay at once (and locks its payments), so its day is not far ahead: a
  -- month or year typed wrong (the app's CHECKOUT_MAX_DAYS_AHEAD). The room's next booking is leases_overlap_guard's.
  if auth.uid() is not null and old.status = 'active' and new.status = 'ended'
     and new.checkout_date > (now() at time zone 'Asia/Jakarta')::date + v_max_ahead
     and public.is_input_only(old.org_id) then
    raise exception 'Tanggal check-out paling lama 7 hari dari sekarang. Periksa tanggalnya, atau catat check-out saat penyewa keluar.';
  end if;
  -- ... and for everyone but owners/admins it has a day, not before the check-in: as a correction of an ended stay (above)
  if auth.uid() is not null and old.status = 'active' and new.status = 'ended' and not public.is_org_admin(old.org_id) then
    if new.checkout_date is null then
      raise exception 'Tanggal check-out wajib diisi.';
    end if;
    if new.checkout_date < new.start_date then
      raise exception 'Tanggal check-out tidak boleh sebelum tanggal mulai sewa.';
    end if;
  end if;
  -- the day it was entered limits cancel_mistaken_checkin (below)
  if auth.uid() is not null and new.created_at is distinct from old.created_at and not public.is_org_admin(old.org_id) then
    raise exception 'Hanya pemilik/admin yang dapat mengubah tanggal pencatatan sewa.';
  end if;
  return new;
end $$;

drop trigger if exists leases_terms_guard on public.leases;
create trigger leases_terms_guard
  before update on public.leases
  for each row execute function public.leases_terms_guard();

-- The day a lease was entered is the server's clock for everyone but owners/admins (who import and restore): it limits
-- cancel_mistaken_checkin (below), and a day sent along by the phone would put that limit off.
create or replace function public.leases_entry_time()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null and not public.is_org_admin(new.org_id) then
    new.created_at := now();
  end if;
  return new;
end $$;

drop trigger if exists leases_entry_time on public.leases;
create trigger leases_entry_time
  before insert on public.leases
  for each row execute function public.leases_entry_time();

-- Bukti bayar (SPEC 7.36): the result of checking a proof photo is never the client's to claim. A new row with a photo
-- is 'pending' whatever was sent; afterwards the photo cannot be swapped, and only owners/admins may change the result
-- (they mark it checked with proof_status = 'match'). check-proof writes it with the secret key (auth.uid() is null).
-- A result belongs to what was compared with the photo: a new amount is 'pending' again, and a 'match' also after another day
-- or another way of paying, unless an owner/admin (who does the checking) sets it. 'mismatch' and 'unreadable' stay then: they
-- are what the owner is asked to look at.
-- created_at is the server's clock for everyone but owners/admins (who import and restore): a payment dated far ahead
-- would never turn up among the unchecked proofs.
-- paid_at, far back: a "Hanya input" member cannot enter a day more than v_max_days ago, as payments_correction_guard refuses
-- it in a correction (a year typed wrong; the app's PAYMENT_DATE_MAX_DAYS_BEFORE_ENTRY). Other staff enter old money as before.
-- paid_at, ahead: money dated ahead is missing from the count of the day it was handed over, so the same people cannot enter it
-- (a correction to such a day is refused by payments_correction_guard). One day of margin: a phone in WIT, or with a clock
-- a little ahead, has tomorrow's date already, and a payment it queued offline must not be held for that. A deduction from
-- the deposit moves no money and is dated as its check-out, which may be planned for a later day.
-- method: what a "Hanya input" member receives is cash or a transfer. 'other' is in neither count, and a deduction pays a
-- bill without money, so it goes no further than the deposit still held: received, minus deducted, minus given back (the
-- app's depositBalance). A row with the id being inserted is left out: the same deduction sent again after a lost answer
-- gets the duplicate key error, which the app reads as "already saved". The stay is locked before the sum: another
-- deduction or refund of it being saved on a second phone is waited for (lease first, then invoice, as cancel_mistaken_checkin).
-- lease_id: the stay of the bill being paid, for everyone but owners/admins: another one would take the deduction out of
-- another tenant's deposit.
create or replace function public.payments_proof_insert()
returns trigger language plpgsql set search_path = public, pg_temp as $$
declare
  v_max_days constant int := 180;
  v_billed uuid;
  v_lease uuid;
  v_held bigint;
begin
  if auth.uid() is not null then
    new.proof_status := case when new.proof_path is not null then 'pending' end;
    new.proof_note := null;
    new.proof_checked_at := null;
    if not public.is_org_admin(new.org_id) then
      new.created_at := now();
      select i.lease_id into v_billed from public.invoices i where i.id = new.invoice_id;
      if new.lease_id <> v_billed then
        raise exception 'Pembayaran ini bukan untuk tagihan sewa tersebut. Muat ulang, lalu coba lagi.';
      end if;
      if new.method <> 'deposit' and new.paid_at > (now() at time zone 'Asia/Jakarta')::date + 1 then
        raise exception 'Tanggal bayar tidak boleh setelah hari ini.';
      end if;
      if new.method <> 'deposit' and new.paid_at < (now() at time zone 'Asia/Jakarta')::date - v_max_days
         and public.is_input_only(new.org_id) then
        raise exception 'Tanggal bayar terlalu lama sebelum hari pembayaran ini dicatat. Periksa tahunnya.';
      end if;
      if new.method in ('other', 'deposit') and public.is_input_only(new.org_id) then
        if new.method = 'other' then
          raise exception 'Hanya pemilik/admin yang dapat mencatat pembayaran dengan cara lain. Pilih tunai, transfer, atau QRIS.';
        end if;
        v_lease := coalesce(new.lease_id, v_billed);
        perform 1 from public.leases l where l.id = v_lease for no key update;
        select coalesce(sum(case when p.kind = 'deposit' then p.amount when p.method = 'deposit' then -p.amount else 0 end), 0)
          into v_held
          from public.payments p left join public.invoices i on i.id = p.invoice_id
         where coalesce(p.lease_id, i.lease_id) = v_lease and p.id <> new.id;
        v_held := v_held - (select coalesce(sum(e.amount), 0) from public.expenses e where e.lease_id = v_lease and e.category = 'deposit_refund');
        if new.kind = 'deposit' or new.amount > v_held then
          raise exception 'Potongan jaminan melebihi uang jaminan yang dipegang.';
        end if;
      end if;
    end if;
  end if;
  return new;
end $$;

-- The same for money out: "Cek uang" finds an expense entered today for an earlier day by created_at, so that is the
-- server's clock too. Only owners/admins may update an expense (policies below), so only the insert needs it.
-- expense_date: a "Hanya input" member has the limits of a payment (a year typed wrong would put the money in no month anyone
-- looks at).
-- Money returned to a tenant lowers the cash to hand over, so of her it is no more than what was received for that stay: the
-- deposit still held, or the rent less what was returned before (the app's depositBalance and rentRefundError). It is dated
-- as its check-out, so at most v_max_ahead days ahead (leases_terms_guard); also of an ended stay. The stay is locked and a
-- row with the same id left out, as in payments_proof_insert.
create or replace function public.expenses_entry_time()
returns trigger language plpgsql set search_path = public, pg_temp as $$
declare
  v_max_days constant int := 180;
  v_max_ahead constant int := 7;
  v_left bigint;
begin
  if auth.uid() is not null and not public.is_org_admin(new.org_id) then
    new.created_at := now();
    if new.category not in ('deposit_refund', 'rent_refund') and public.is_input_only(new.org_id) then
      if new.expense_date > (now() at time zone 'Asia/Jakarta')::date + 1 then
        raise exception 'Tanggal pengeluaran tidak boleh setelah hari ini.';
      end if;
      if new.expense_date < (now() at time zone 'Asia/Jakarta')::date - v_max_days then
        raise exception 'Tanggal pengeluaran terlalu lama yang lalu. Periksa bulan dan tahunnya.';
      end if;
    elsif new.category in ('deposit_refund', 'rent_refund') and public.is_input_only(new.org_id) then
      if new.expense_date > (now() at time zone 'Asia/Jakarta')::date + v_max_ahead then
        raise exception 'Tanggal pengembalian paling lama 7 hari dari sekarang. Periksa tanggalnya.';
      end if;
      perform 1 from public.leases l where l.id = new.lease_id for no key update;
      select coalesce(sum(case
               when new.category = 'rent_refund' then case when p.kind = 'rent' then p.amount else 0 end
               when p.kind = 'deposit' then p.amount
               when p.method = 'deposit' then -p.amount
               else 0 end), 0)
        into v_left
        from public.payments p left join public.invoices i on i.id = p.invoice_id
       where coalesce(p.lease_id, i.lease_id) = new.lease_id;
      v_left := v_left - (select coalesce(sum(e.amount), 0) from public.expenses e
                           where e.lease_id = new.lease_id and e.category = new.category and e.id <> new.id);
      if new.amount > v_left then
        raise exception '%', case when new.category = 'rent_refund' then 'Pengembalian sewa melebihi uang sewa yang diterima.'
          else 'Pengembalian jaminan melebihi uang jaminan yang dipegang.' end;
      end if;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists expenses_entry_time on public.expenses;
create trigger expenses_entry_time
  before insert on public.expenses
  for each row execute function public.expenses_entry_time();

create or replace function public.payments_proof_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null then
    if old.proof_path is not null and new.proof_path is distinct from old.proof_path then
      raise exception 'Foto bukti pembayaran tidak dapat diganti atau dihapus.';
    end if;
    if (new.proof_status is distinct from old.proof_status
         or new.proof_note is distinct from old.proof_note
         or new.proof_checked_at is distinct from old.proof_checked_at)
       and not public.is_org_admin(old.org_id) then
      raise exception 'Hanya pemilik/admin yang dapat menandai bukti bayar sudah dicek.';
    end if;
    -- a photo added to an older payment has not been checked yet
    if old.proof_path is null and new.proof_path is not null then
      new.proof_status := 'pending';
      new.proof_note := null;
      new.proof_checked_at := null;
    end if;
  end if;
  -- another amount has not been compared with the photo, whoever changed it; unless the same update sets the result
  -- (only owners/admins and the operator get here with a changed one)
  if (new.amount is distinct from old.amount
       or (auth.uid() is not null and old.proof_status = 'match'
           and (new.method is distinct from old.method or new.paid_at is distinct from old.paid_at)
           and not public.is_org_admin(old.org_id)))
     and new.proof_path is not null and new.proof_status is not distinct from old.proof_status then
    new.proof_status := 'pending';
    new.proof_note := null;
    new.proof_checked_at := null;
  end if;
  return new;
end $$;

drop trigger if exists payments_proof_insert on public.payments;
create trigger payments_proof_insert
  before insert on public.payments
  for each row execute function public.payments_proof_insert();

drop trigger if exists payments_proof_guard on public.payments;
create trigger payments_proof_guard
  before update on public.payments
  for each row execute function public.payments_proof_guard();

-- "Boleh koreksi harga & tanggal": the update policies of payments and invoices let such a staff member in; these guards
-- limit everyone who is not owner/admin to the figures being corrected. Every column not named here is refused, so a
-- column added later is guarded until it is listed. They compare whole rows, so the firing order does not matter: what
-- other triggers set (updated_at, the proof columns, the derived invoice status) is left out of the comparison.
-- Payments: amount, paid_at, method and notes. The proof columns are payments_proof_guard's (above), which also turns a
-- checked proof back to 'pending' when one of them changes. Money may not leave what the owner counts (the cash) and matches
-- (the transfers): the method never moves to or from 'deposit', the amount of a deposit deduction stays, the method never
-- becomes 'other', and paid_at never becomes a day that has not come (WIB), nor moves back to more than v_max_days before the
-- day the payment was entered (a year typed wrong; the app's PAYMENT_DATE_MAX_DAYS_BEFORE_ENTRY). A move forward is never
-- too old.
-- Only while the tenant lives there: once the stay has ended or was cancelled its payments are the owner's to change, in every
-- column. The stay is the payment's own lease, or the lease of the invoice it pays. Recording money is an insert, so a
-- check-out still records its last payment and the deposit deduction; this function runs as the caller, who reads every lease of
-- the organisation. The stay is locked by its id before its status is read: a check-out being saved on another phone is
-- waited for (a lock on "the leases that are not active" would not wait: the row still reads active, so it is not among them).
-- A deposit received is not lowered below what was deducted from it and given back (the app's validatePaymentEdit).
create or replace function public.payments_correction_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
declare
  free constant text[] := array['amount', 'paid_at', 'method', 'notes', 'proof_path', 'proof_status', 'proof_note', 'proof_checked_at'];
  v_max_days constant int := 180;
  v_billed uuid;
  v_held bigint;
begin
  if auth.uid() is not null and not public.is_org_admin(old.org_id) then
    select i.lease_id into v_billed from public.invoices i where i.id = old.invoice_id;
    perform 1 from public.leases l where l.id in (old.lease_id, v_billed) order by l.id for no key update;
    if exists (select 1 from public.leases l where l.id in (old.lease_id, v_billed) and l.status <> 'active') then
      raise exception 'Penyewa ini sudah check-out atau sewanya dibatalkan. Hanya pemilik/admin yang dapat mengubah pembayarannya.';
    end if;
  end if;
  if auth.uid() is not null and not public.is_org_admin(old.org_id)
     and (to_jsonb(new) - free) is distinct from (to_jsonb(old) - free) then
    raise exception 'Hanya jumlah, tanggal, metode, dan catatan pembayaran yang dapat dikoreksi.';
  end if;
  if auth.uid() is not null and not public.is_org_admin(old.org_id)
     and (new.method = 'deposit') is distinct from (old.method = 'deposit') then
    raise exception 'Hanya pemilik/admin yang dapat mengubah metode pembayaran dari atau ke potong jaminan.';
  end if;
  if auth.uid() is not null and not public.is_org_admin(old.org_id) then
    if old.method = 'deposit' and new.amount is distinct from old.amount then
      raise exception 'Hanya pemilik/admin yang dapat mengubah jumlah potong jaminan.';
    end if;
    if old.kind = 'deposit' and new.amount < old.amount then
      select new.amount + coalesce(sum(case when p.kind = 'deposit' then p.amount when p.method = 'deposit' then -p.amount else 0 end), 0)
        into v_held
        from public.payments p left join public.invoices i on i.id = p.invoice_id
       where coalesce(p.lease_id, i.lease_id) = coalesce(old.lease_id, v_billed) and p.id <> old.id;
      v_held := v_held - (select coalesce(sum(e.amount), 0) from public.expenses e
                           where e.lease_id = coalesce(old.lease_id, v_billed) and e.category = 'deposit_refund');
      if v_held < 0 then
        raise exception 'Uang jaminan yang sudah dipakai atau dikembalikan lebih besar dari jumlah ini.';
      end if;
    end if;
    if new.method = 'other' and old.method is distinct from 'other' then
      raise exception 'Hanya pemilik/admin yang dapat mengubah metode pembayaran menjadi cara lain.';
    end if;
    if new.paid_at is distinct from old.paid_at and new.paid_at > (now() at time zone 'Asia/Jakarta')::date then
      raise exception 'Tanggal bayar tidak boleh setelah hari ini.';
    end if;
    if new.paid_at < old.paid_at and new.paid_at < (old.created_at at time zone 'Asia/Jakarta')::date - v_max_days then
      raise exception 'Tanggal bayar terlalu lama sebelum hari pembayaran ini dicatat. Periksa tahunnya.';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists payments_correction_guard on public.payments;
create trigger payments_correction_guard
  before update on public.payments
  for each row execute function public.payments_correction_guard();

-- Invoices: the amounts, the period dates with their quantity (number of periods), due_date and notes. The status follows
-- the payments (invoices_recalc, and recalc_invoice_status when any member records a payment), so a change between
-- unpaid/partial/paid passes: whatever the client sent is recomputed. Voiding an invoice, or bringing a void one back, stays with owners/admins; the one exception
-- is cancel_mistaken_checkin (below), whose security definer body runs as the owner of the table. A client always writes
-- as the role authenticated, so it can never reach that branch itself. Nor may they bring a total down to 0: it reads as
-- paid, so the debt would be gone without a payment and without voiding. Of a cancelled stay only the status (which follows
-- the payments) and the notes still change: its figures are the owner's.
create or replace function public.invoices_correction_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
declare
  free constant text[] := array['base_amount', 'addons_amount', 'extra_amount', 'discount_amount', 'total_amount',
    'period_start', 'period_end', 'quantity', 'due_date', 'notes', 'status', 'updated_at'];
begin
  if auth.uid() is null or public.is_org_admin(old.org_id) then
    return new;
  end if;
  if (new.status = 'void') is distinct from (old.status = 'void')
     and not (new.status = 'void' and current_user = (select pg_get_userbyid(c.relowner) from pg_class c where c.oid = tg_relid)) then
    raise exception 'Hanya pemilik/admin yang dapat membatalkan tagihan.';
  end if;
  if (to_jsonb(new) - free) is distinct from (to_jsonb(old) - free) then
    raise exception 'Hanya jumlah, tanggal, dan catatan tagihan yang dapat dikoreksi.';
  end if;
  if new.total_amount <= 0 and old.total_amount > 0 then
    raise exception 'Hanya pemilik/admin yang dapat membuat total tagihan menjadi Rp 0.';
  end if;
  if (to_jsonb(new) - array['status', 'notes', 'updated_at']) is distinct from (to_jsonb(old) - array['status', 'notes', 'updated_at'])
     and exists (select 1 from public.leases l where l.id = old.lease_id and l.status = 'cancelled') then
    raise exception 'Sewa ini sudah dibatalkan. Hanya pemilik/admin yang dapat mengubahnya lagi.';
  end if;
  return new;
end $$;

drop trigger if exists invoices_correction_guard on public.invoices;
create trigger invoices_correction_guard
  before update on public.invoices
  for each row execute function public.invoices_correction_guard();

-- A cancelled stay is billed by nobody but owners/admins: a charge queued on a phone without internet, or entered on a
-- screen that still shows the stay, would be a debt that no list shows (the app's sender holds it first, sync.ts). An
-- ended stay may still be billed: damage is found after the check-out. Nor does a "Hanya input" member enter a bill of Rp 0 (a
-- discount as high as the price): it reads as paid, so the nights would be paid without money (INVOICE_ZERO_MESSAGE).
create or replace function public.invoices_insert_guard()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null and not public.is_org_admin(new.org_id)
     and exists (select 1 from public.leases l where l.id = new.lease_id and l.status = 'cancelled') then
    raise exception 'Sewa ini sudah dibatalkan. Hanya pemilik/admin yang dapat menambah tagihannya.';
  end if;
  if auth.uid() is not null and new.total_amount <= 0 and public.is_input_only(new.org_id) then
    raise exception 'Hanya pemilik/admin yang dapat membuat total tagihan menjadi Rp 0.';
  end if;
  return new;
end $$;

drop trigger if exists invoices_insert_guard on public.invoices;
create trigger invoices_insert_guard
  before insert on public.invoices
  for each row execute function public.invoices_insert_guard();

-- ---------- lease start correction (SPEC 7.6) ----------
-- The owner typed a wrong start date and noticed months later. The app plans the new dates of the lease and of every
-- one of its invoices (src/features/leases/redate.ts) and saves them here in ONE transaction. Security invoker: the
-- caller's row-level security and every trigger still apply (only can_correct_terms may update invoices); amounts, numbers,
-- statuses and payments are never touched. SQLSTATE WB002 = the lease or its invoices changed since the screen read
-- them (another device): nothing is written and the app reloads. Mode Demo mirrors this in LocalRepo.redateLease.
-- A planned check-out (planned_checkout_date, SPEC 7.8) is never moved: a new start on or after it is refused by
-- leases_planned_checkout_check, which rolls the whole correction back (the app refuses it before calling).
-- A staff member tied to another kos (SPEC 7.41) gets 'Sewa tidak ditemukan.' here and in revise_checkout: the row lock
-- needs the right to update the lease, which leases_one_kos_update takes away. Row-level security hides a row from an
-- update without an error, so both also look at what the update reached: a limit set while the call waited for a lock, or a
-- bill stored under another kos, must not end in "saved" with nothing, or half of it, written.
create or replace function public.redate_lease(
  p_lease_id uuid,
  p_expected_start date,
  p_new_start date,
  p_new_end date,
  p_invoices jsonb,
  p_note text default null)
returns void language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  l public.leases%rowtype;
  v_given int;
  v_distinct int;
  v_own int;
  v_match int;
  v_note text := nullif(btrim(coalesce(p_note, ''), E' \t\r\n'), '');
  v_changed constant text := 'Tagihan atau pembayaran sewa ini baru saja diubah dari perangkat lain. Periksa angka terbaru di layar, lalu coba lagi.';
begin
  -- one correction at a time per lease; an invoice issued meanwhile (it extends end_date) waits for this one
  select * into l from public.leases where id = p_lease_id for update;
  if not found then
    raise exception 'Sewa tidak ditemukan.';
  end if;
  if auth.uid() is not null and not public.can_correct_terms(l.org_id) then
    raise exception 'Hanya pemilik/admin yang dapat mengubah tanggal mulai sewa.';
  end if;
  if p_expected_start is null or p_new_start is null or p_new_end is null or p_invoices is null or jsonb_typeof(p_invoices) <> 'array' then
    raise exception 'Data perubahan tanggal tidak lengkap.';
  end if;
  -- ended/cancelled leases keep their dates: their check-out and refunds were real events
  if l.status <> 'active' then
    raise exception 'Sewa yang sudah selesai atau dibatalkan tidak bisa diubah tanggal mulainya.';
  end if;
  if l.start_date <> p_expected_start then
    raise exception using errcode = 'WB002', message = v_changed;
  end if;
  perform 1 from public.invoices where lease_id = l.id for update;
  if exists (select 1 from jsonb_to_recordset(p_invoices) as g(id uuid, period_start date, period_end date, due_date date)
              where g.id is null or g.period_start is null or g.period_end is null or g.due_date is null) then
    raise exception 'Data perubahan tanggal tidak lengkap.';
  end if;
  -- exactly the lease's invoices (void ones too), each once
  select count(*), count(distinct g.id) into v_given, v_distinct from jsonb_to_recordset(p_invoices) as g(id uuid);
  select count(*) into v_own from public.invoices where lease_id = l.id;
  select count(*) into v_match from public.invoices i
   where i.lease_id = l.id and i.id in (select g.id from jsonb_to_recordset(p_invoices) as g(id uuid));
  if v_given <> v_distinct or v_given <> v_own or v_match <> v_own then
    raise exception using errcode = 'WB002', message = v_changed;
  end if;
  if p_new_start = l.start_date then
    raise exception 'Tanggal mulai sama dengan sebelumnya.';
  end if;
  if p_new_end < p_new_start then
    raise exception 'Tanggal akhir sewa tidak boleh sebelum tanggal mulai.';
  end if;
  if exists (select 1 from jsonb_to_recordset(p_invoices) as g(id uuid, period_start date, period_end date)
              where g.period_end < g.period_start) then
    raise exception 'Periode tagihan tidak valid: tanggal akhir sebelum tanggal mulai.';
  end if;
  -- one booking per room at a time, as leases_overlap_guard (SPEC 7.7): a booking of this room by another phone in the
  -- same moment waits for this correction, or this check waits for it and then sees its row
  perform pg_advisory_xact_lock(hashtextextended('leases_overlap_guard:' || l.room_id::text, 0));
  -- double booking (SPEC 2b.8, same rule as leaseOverlaps): another non-cancelled lease of the room holds a night of
  -- [p_new_start, p_new_end]; an ended lease holds its room until the night before its checkout_date (SPEC 7.3).
  -- Only collisions this correction creates: a lease that already overlaps the stored span [l.start_date, l.end_date]
  -- is room history (the previous tenant of a room this lease moved into, SPEC 2b.9), not a new double booking.
  if exists (
    select 1 from public.leases o
     where o.room_id = l.room_id and o.id <> l.id and o.status <> 'cancelled'
       and o.start_date <= p_new_end
       and (case when o.status = 'ended' and o.checkout_date is not null then o.checkout_date - 1 else o.end_date end) >= p_new_start
       and not (o.start_date <= l.end_date
                and (case when o.status = 'ended' and o.checkout_date is not null then o.checkout_date - 1 else o.end_date end) >= l.start_date)) then
    raise exception 'Jadwal bentrok dengan sewa lain di kamar yang sama.';
  end if;

  update public.invoices i
     set period_start = g.period_start, period_end = g.period_end, due_date = g.due_date
    from jsonb_to_recordset(p_invoices) as g(id uuid, period_start date, period_end date, due_date date)
   where i.id = g.id and i.lease_id = l.id
     and (i.period_start, i.period_end, i.due_date) is distinct from (g.period_start, g.period_end, g.due_date);
  update public.leases
     set start_date = p_new_start,
         end_date = p_new_end,
         notes = case
           when v_note is null then notes
           when nullif(btrim(coalesce(notes, ''), E' \t\r\n'), '') is null then v_note
           else btrim(notes, E' \t\r\n') || E'\n' || v_note
         end
   where id = l.id;
  if not found then
    raise exception 'Sewa tidak ditemukan.';
  end if;
  if exists (select 1 from public.invoices i
               join jsonb_to_recordset(p_invoices) as g(id uuid, period_start date, period_end date, due_date date) on g.id = i.id
              where i.lease_id = l.id and (i.period_start, i.period_end, i.due_date) is distinct from (g.period_start, g.period_end, g.due_date)) then
    raise exception 'Sebagian tagihan sewa ini tidak bisa Anda ubah (mis. tercatat di kos lain). Minta pemilik/admin yang mengoreksinya.';
  end if;
end $$;

-- ---------- check-out date correction ----------
-- A wrong check-out day was saved and noticed after the lease ended. Only the lease changes: checkout_date, end_date and
-- a line in its notes; no invoice and no payment (money is corrected separately). Security invoker, as redate_lease.
-- SQLSTATE WB002 = the check-out day changed since the screen read it (another device): nothing is written.
-- end_date is what the app's checkout would have stored for the new day (cancelledLeaseEndDate): min(the last billed
-- night, checkout_date - 1), never before start_date. The checkout being corrected already cut end_date, so for a later
-- day the last billed night is read back from the rent invoices that still stand.
-- leases_overlap_guard looks at an ended lease only for who is no owner/admin, so a later day is checked here: same lock,
-- same rule and same SQLSTATE (WB003). Every added night counts, past ones too: the next tenant's stay is a fact as well.
-- The guest has left, so the day is never later than today (WIB): a later one would hold the room for nobody.
create or replace function public.revise_checkout(p_lease_id uuid, p_expected_checkout date, p_new_checkout date)
returns void language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  l public.leases%rowtype;
  v_covered date;
  v_note text;
  v_months constant text[] := array['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agt', 'Sep', 'Okt', 'Nov', 'Des'];
  v_today constant date := (now() at time zone 'Asia/Jakarta')::date;
begin
  select * into l from public.leases where id = p_lease_id for update;
  if not found then
    raise exception 'Sewa tidak ditemukan.';
  end if;
  if auth.uid() is not null and not public.can_correct_terms(l.org_id) then
    raise exception 'Hanya pemilik/admin yang dapat mengubah tanggal check-out.';
  end if;
  if p_expected_checkout is null or p_new_checkout is null then
    raise exception 'Data perubahan tanggal tidak lengkap.';
  end if;
  if l.status <> 'ended' then
    raise exception 'Hanya sewa yang sudah check-out yang bisa diubah tanggal check-out-nya.';
  end if;
  if l.checkout_date is distinct from p_expected_checkout then
    raise exception using errcode = 'WB002', message = 'Tanggal check-out sewa ini baru saja diubah dari perangkat lain. Periksa data terbaru di layar, lalu coba lagi.';
  end if;
  if p_new_checkout = l.checkout_date then
    raise exception 'Tanggal check-out sama dengan sebelumnya.';
  end if;
  if p_new_checkout < l.start_date then
    raise exception 'Tanggal check-out tidak boleh sebelum tanggal mulai sewa.';
  end if;
  if p_new_checkout > v_today and p_new_checkout > l.checkout_date then
    raise exception 'Tanggal check-out tidak boleh setelah hari ini: penyewanya sudah keluar.';
  end if;
  if p_new_checkout > l.checkout_date then
    perform pg_advisory_xact_lock(hashtextextended('leases_overlap_guard:' || l.room_id::text, 0));
    -- the added nights: [old checkout_date, p_new_checkout - 1]
    if exists (
      select 1 from (
        select o.start_date as first_night,
               case when o.status = 'ended' and o.checkout_date is not null then o.checkout_date - 1 else o.end_date end as last_night
          from public.leases o
         where o.room_id = l.room_id and o.id <> l.id and o.status <> 'cancelled'
      ) h
       where h.last_night >= h.first_night and h.first_night <= p_new_checkout - 1
         and h.last_night >= greatest(l.checkout_date, l.start_date)) then
      raise exception using errcode = 'WB003', message = 'Kamar sudah terisi atau dipesan pada tanggal itu.';
    end if;
  end if;

  select max(i.period_end) into v_covered from public.invoices i
   where i.lease_id = l.id and i.status <> 'void' and i.invoice_type = 'rent';
  -- e.g. 'Tanggal check-out dikoreksi dari 1 Sep 2026 ke 18 Agt 2026 (23 Okt 2026)', as the app writes for a start date
  select 'Tanggal check-out dikoreksi dari ' || d[1] || ' ke ' || d[2] || ' (' || d[3] || ')' into v_note
    from (select array_agg(extract(day from x) || ' ' || v_months[extract(month from x)::int] || ' ' || extract(year from x) order by n) as d
            from unnest(array[l.checkout_date, p_new_checkout, v_today]) with ordinality as t(x, n)) f;
  update public.leases
     set checkout_date = p_new_checkout,
         end_date = greatest(start_date, least(greatest(end_date, v_covered), p_new_checkout - 1)),
         notes = case
           when nullif(btrim(coalesce(notes, ''), E' \t\r\n'), '') is null then v_note
           else btrim(notes, E' \t\r\n') || E'\n' || v_note
         end
   where id = l.id;
  if not found then
    raise exception 'Sewa tidak ditemukan.';
  end if;
end $$;

-- ---------- check-in entered by mistake ----------
-- Cancels a lease that should never have been saved. The lease row gets what the app's cancelLease writes: status
-- 'cancelled' and end_date = min(end_date, yesterday), never before start_date (today = the day in WIB); checkout_date stays
-- as it is, and a line is added to the notes. Invoices without any payment are voided. An invoice with a payment, and every
-- payment (the deposit too), stays exactly as it is: money is never erased, the owner settles it. Returns
-- { payments_kept, amount_kept, invoices_voided } for the screen; amount_kept is the money received and not given back
-- (a deposit deduction is the same money a second time, refunds are out of the drawer already).
-- "By mistake" means just entered: for anyone but an owner/admin the check-in day and the day it was entered may be at most
-- v_max_days ago (the app's CANCEL_CHECKIN_MAX_DAYS). Cancelling an old tenancy would void what it still owes.
-- Security definer, unlike redate_lease and revise_checkout: a corrector may not void invoices, and this function is the
-- only way through that rule (invoices_correction_guard). Row-level security therefore does not apply here, so the caller is
-- checked against the lease's own organisation before anything is read or locked; someone who is no member is told the
-- same as for a lease that does not exist, and so is a staff member tied to another kos (SPEC 7.41). auth.uid() is still
-- the caller, so the history names him.
-- SQLSTATE WB002 = the start date changed since the screen read it: nothing is written.
create or replace function public.cancel_mistaken_checkin(p_lease_id uuid, p_expected_start date)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  l public.leases%rowtype;
  v_org uuid;
  v_property uuid;
  v_payments int;
  v_amount bigint;
  v_voided int;
  v_refunded bigint;
  v_max_days constant int := 7;
  v_note text;
  v_months constant text[] := array['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agt', 'Sep', 'Okt', 'Nov', 'Des'];
  v_today constant date := (now() at time zone 'Asia/Jakarta')::date;
begin
  select org_id, property_id into v_org, v_property from public.leases where id = p_lease_id;
  if v_org is null or (auth.uid() is not null and not public.can_use_property(v_org, v_property)) then
    raise exception 'Sewa tidak ditemukan.';
  end if;
  if auth.uid() is not null and not public.can_correct_terms(v_org) then
    raise exception 'Hanya pemilik/admin yang dapat membatalkan check-in.';
  end if;
  if p_expected_start is null then
    raise exception 'Data pembatalan check-in tidak lengkap.';
  end if;
  select * into l from public.leases where id = p_lease_id for update;
  -- the kos is asked again behind the lock: the lease may have been moved while waiting
  if not found or (auth.uid() is not null and not public.can_use_property(l.org_id, l.property_id)) then
    raise exception 'Sewa tidak ditemukan.';
  end if;
  if l.status <> 'active' then
    raise exception 'Sewa ini sudah selesai atau sudah dibatalkan.';
  end if;
  if l.start_date <> p_expected_start then
    raise exception using errcode = 'WB002', message = 'Tanggal masuk sewa ini baru saja diubah dari perangkat lain. Periksa data terbaru di layar, lalu coba lagi.';
  end if;
  if auth.uid() is not null and not public.is_org_admin(v_org)
     and least(l.start_date, (l.created_at at time zone 'Asia/Jakarta')::date) < v_today - v_max_days then
    raise exception 'Check-in ini sudah lebih dari % hari yang lalu. Minta pemilik/admin yang membatalkannya.', v_max_days;
  end if;
  -- a payment being saved on another phone holds its invoice: wait for it, so the statements below see it
  perform 1 from public.invoices where lease_id = l.id for update;
  -- a bill stored under another kos than the stay's is not this member's to void, as in redate_lease (also a limit that
  -- was set during that wait)
  if auth.uid() is not null
     and exists (select 1 from public.invoices i where i.lease_id = l.id and not public.can_use_property(i.org_id, i.property_id)) then
    raise exception 'Sebagian tagihan sewa ini tidak bisa Anda ubah (mis. tercatat di kos lain). Minta pemilik/admin yang mengoreksinya.';
  end if;

  update public.invoices i set status = 'void'
   where i.lease_id = l.id and i.status <> 'void'
     and not exists (select 1 from public.payments p where p.invoice_id = i.id);
  get diagnostics v_voided = row_count;
  select count(*), coalesce(sum(p.amount) filter (where p.method <> 'deposit'), 0) into v_payments, v_amount from public.payments p
   where p.lease_id = l.id or p.invoice_id in (select i.id from public.invoices i where i.lease_id = l.id);
  select coalesce(sum(e.amount), 0) into v_refunded from public.expenses e
   where e.lease_id = l.id and e.category in ('deposit_refund', 'rent_refund');

  -- e.g. 'Check-in dibatalkan karena salah input (1 Jan 2027)'
  v_note := 'Check-in dibatalkan karena salah input (' || extract(day from v_today) || ' ' || v_months[extract(month from v_today)::int]
    || ' ' || extract(year from v_today) || ')';
  update public.leases
     set status = 'cancelled',
         end_date = greatest(start_date, least(end_date, v_today - 1)),
         notes = case
           when nullif(btrim(coalesce(notes, ''), E' \t\r\n'), '') is null then v_note
           else btrim(notes, E' \t\r\n') || E'\n' || v_note
         end
   where id = l.id;
  return jsonb_build_object('payments_kept', v_payments, 'amount_kept', greatest(0, v_amount - v_refunded), 'invoices_voided', v_voided);
end $$;

-- ---------- double booking (SPEC 2b.8, 7.7) ----------
-- The app checks a room before it books it, but two phones can book the same room at the same moment. This trigger
-- serialises bookings per room (a transaction advisory lock on the room id: the second phone waits until the first
-- commits, then sees its row) and refuses a write that would create a NEW double booking: another lease of the room,
-- not cancelled, holding a night the write adds (same rule as leaseOverlaps: an ended lease holds its room until
-- checkout_date - 1, an active one until end_date; a lease without a night holds none). Only future nights (from today)
-- are checked, so history and the existing flows keep working:
--  * INSERT of an active lease: [greatest(start_date, today), end_date]; ended/cancelled rows (history, imports) pass;
--  * UPDATE keeping room, start_date and status active while end_date grows (Perpanjang / Tagih):
--    [greatest(old end_date + 1, today), new end_date];
--  * UPDATE by who is no owner/admin that makes a lease active again: as an INSERT;
--  * UPDATE by who is no owner/admin that moves the start of an active lease: the whole new span, without the leases that
--    already overlapped the old one (room history). That is exactly the rule of redate_lease, which passes through here;
--  * UPDATE by who is no owner/admin that moves the check-out day of an ended lease later: the added nights, past ones
--    too. That is the rule of revise_checkout, which passes through here. Without a recorded check-out day the lease
--    held its room until end_date, so the nights after that are the added ones;
--  * UPDATE by who is no owner/admin that checks an active lease out: the nights from today that its check-out day adds
--    after end_date. Today's check-out, also of a guest who stayed too long, adds none;
--  * not checked: room moves (the app checks them, SPEC 2b.9), what an owner/admin does to the start, the status or the
--    check-out day of a lease (imports, repairs; redate_lease and revise_checkout check themselves), shorter ends and
--    cancels.
-- "Today" is the kos's day in WIB (the server runs in UTC): the app and Mode Demo use the phone's date, and WIB is the
-- westernmost Indonesian zone, so the guard never starts later than the app's own check. A caller who may not write the
-- row (not a member of its organisation, or a room of another organisation) is left to row-level security and the
-- foreign key, which refuse as before: checking first would tell them whether that room is booked.
-- SQLSTATE WB003; the app shows the message as is (LEASE_OVERLAP_MESSAGE).
create or replace function public.leases_overlap_guard()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_from date;
  -- the span a moved start date leaves: who already overlapped it stays as he is; null otherwise
  v_old_start date;
  v_old_end date;
  -- the last night checked
  v_to date := new.end_date;
  v_today constant date := (now() at time zone 'Asia/Jakarta')::date;
begin
  if tg_op = 'INSERT' then
    if new.status <> 'active' then return new; end if;
    v_from := greatest(new.start_date, v_today);
  elsif old.status = 'ended' and new.status = 'ended' and new.checkout_date > coalesce(old.checkout_date, old.end_date + 1)
        and auth.uid() is not null and not public.is_org_admin(new.org_id) then
    v_from := greatest(coalesce(old.checkout_date, old.end_date + 1), new.start_date);
    v_to := new.checkout_date - 1;
  elsif old.status = 'active' and new.status = 'ended'
        and auth.uid() is not null and not public.is_org_admin(new.org_id) then
    v_from := greatest(old.end_date + 1, v_today);
    -- without a check-out day the lease holds its room until end_date
    v_to := coalesce(new.checkout_date - 1, new.end_date);
  elsif new.status = 'active' and (old.status <> 'active' or new.start_date is distinct from old.start_date)
        and auth.uid() is not null and not public.is_org_admin(new.org_id) then
    if old.status <> 'active' then
      v_from := greatest(new.start_date, v_today);
    else
      v_from := new.start_date;
      if new.room_id = old.room_id then
        v_old_start := old.start_date;
        v_old_end := old.end_date;
      end if;
    end if;
  else
    if new.room_id is distinct from old.room_id or new.start_date is distinct from old.start_date
       or old.status <> 'active' or new.status <> 'active' or new.end_date <= old.end_date then
      return new;
    end if;
    v_from := greatest(old.end_date + 1, v_today);
  end if;
  if v_from > v_to then return new; end if;
  if auth.uid() is not null and not public.is_org_member(new.org_id) then return new; end if;
  if not exists (select 1 from public.rooms r where r.id = new.room_id and r.org_id = new.org_id) then return new; end if;
  -- one booking per room at a time; the check below runs after the lock, so it sees what the other phone committed
  perform pg_advisory_xact_lock(hashtextextended('leases_overlap_guard:' || new.room_id::text, 0));
  if exists (
    select 1 from (
      select o.start_date as first_night,
             case when o.status = 'ended' and o.checkout_date is not null then o.checkout_date - 1 else o.end_date end as last_night
        from public.leases o
       where o.room_id = new.room_id and o.id <> new.id and o.status <> 'cancelled'
    ) h
     where h.last_night >= h.first_night and h.first_night <= v_to and h.last_night >= v_from
       and (v_old_start is null or h.first_night > v_old_end or h.last_night < v_old_start)) then
    raise exception using errcode = 'WB003', message = 'Kamar sudah terisi atau dipesan pada tanggal itu.';
  end if;
  return new;
end $$;

drop trigger if exists leases_overlap_guard on public.leases;
create trigger leases_overlap_guard
  before insert or update on public.leases
  for each row execute function public.leases_overlap_guard();

-- created_by is always the signed-in user who inserted the row, and never changes afterwards.
create or replace function public.set_created_by()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null then
    if tg_op = 'INSERT' then
      new.created_by := auth.uid();
    else
      new.created_by := old.created_by;
    end if;
  end if;
  return new;
end $$;

-- A row never moves to another organisation (someone in two organisations could otherwise carry
-- tenants' data across).
create or replace function public.keep_org_id()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null and new.org_id is distinct from old.org_id then
    raise exception 'Data tidak dapat dipindah ke organisasi lain.';
  end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['organizations', 'payments', 'expenses', 'waitlist'] loop
    execute format('drop trigger if exists set_created_by on public.%I', t);
    execute format('create trigger set_created_by before insert or update of created_by on public.%I for each row execute function public.set_created_by()', t);
  end loop;
  foreach t in array array['properties', 'rooms', 'addon_catalog', 'tenants', 'leases', 'lease_addons', 'invoices', 'payments', 'expenses', 'waitlist', 'history_income'] loop
    execute format('drop trigger if exists keep_org_id on public.%I', t);
    execute format('create trigger keep_org_id before update of org_id on public.%I for each row execute function public.keep_org_id()', t);
  end loop;
end $$;

-- ---------- audit log ----------
-- Append-only history written by triggers. Owners/admins can read it; nobody can change it via the API.

create table if not exists public.audit_log (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  table_name text not null,
  row_id uuid,
  action text not null check (action in ('insert', 'update', 'delete')),
  changed_by uuid default auth.uid(),
  changed_at timestamptz not null default now(),
  old_data jsonb,
  new_data jsonb
);
create index if not exists audit_log_org_changed_idx on public.audit_log (org_id, changed_at desc);
-- Who did it, kept (SPEC 7.33.8; the create above is a no-op on an existing installation): the actor's e-mail at the time
-- of the change. organization_members holds a member's e-mail only while he is a member, so once he was removed the
-- history could no longer name him. Null for operator changes (no signed-in user) and for older rows of people who are
-- no longer members. Added without dropping anything.
alter table public.audit_log add column if not exists changed_by_email text;

create or replace function public.audit_row_change()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare
  old_row jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  new_row jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  any_row jsonb := coalesce(new_row, old_row);
  org uuid := (case when tg_table_name = 'organizations' then any_row ->> 'id' else any_row ->> 'org_id' end)::uuid;
  actor uuid := auth.uid();
  actor_email text;
begin
  if tg_op = 'UPDATE' and old_row = new_row then return null; end if;
  -- rows removed while an organisation is being deleted (operator only): its history goes with it
  if not exists (select 1 from public.organizations where id = org) then return null; end if;
  -- the e-mail only names the actor in the history: looking it up must never stop the change it describes
  if actor is not null then
    begin
      select u.email into actor_email from auth.users u where u.id = actor;
    exception when others then
      actor_email := null;
    end;
  end if;
  -- clock_timestamp keeps several changes made in one request in order
  insert into public.audit_log (org_id, table_name, row_id, action, changed_by, changed_by_email, changed_at, old_data, new_data)
  values (org, tg_table_name, (any_row ->> 'id')::uuid, lower(tg_op), actor, actor_email, clock_timestamp(), old_row, new_row);
  return null;
end $$;

-- Rows written before changed_by_email existed: name the people who are still members (later runs find nothing to do).
update public.audit_log a
set changed_by_email = m.email
from public.organization_members m
where a.changed_by_email is null and a.changed_by is not null and m.org_id = a.org_id and m.user_id = a.changed_by and m.email is not null;

do $$
declare t text;
begin
  foreach t in array array['organizations', 'organization_members', 'invitations', 'properties', 'rooms', 'addon_catalog',
                           'tenants', 'leases', 'lease_addons', 'invoices', 'payments', 'expenses', 'waitlist'] loop
    execute format('drop trigger if exists audit_row_change on public.%I', t);
    execute format('create trigger audit_row_change after insert or update or delete on public.%I for each row execute function public.audit_row_change()', t);
  end loop;
end $$;

-- history_income (SPEC 7.34): changes and deletions are recorded, insertions are not (operator imports of hundreds of rows)
drop trigger if exists history_income_audit on public.history_income;
create trigger history_income_audit after update or delete on public.history_income
  for each row execute function public.audit_row_change();

-- ---------- scan cost (SPEC 7.17) ----------
-- One row per Claude reply the scan-nota Edge Function was billed for (read, refused, cut off at max_tokens, or output not
-- usable), written by the function with the project's secret key (service_role) after the call. Tokens are summed over
-- every attempt (server-side fallback re-runs a refused request on another model: usage.iterations), and cost_usd prices
-- each attempt at its own model's price at the time of the scan; attempts keeps the per-attempt figures. Never the photo
-- or what was read. Owners/admins read it; no member can insert, change or delete a row through the API, so the cost
-- history can be neither forged nor hidden. Not in audit_log: the table is itself an append-only log.
create table if not exists public.scan_usage (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  -- who scanned (the function sets it: auth.uid() is null for the secret key); kept as null when the account is deleted
  user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  -- the model that produced the reply (response.model)
  model text not null check (btrim(model) <> ''),
  -- summed over every attempt; output tokens include thinking
  input_tokens int not null check (input_tokens >= 0),
  output_tokens int not null check (output_tokens >= 0),
  cost_usd numeric(12, 6) not null check (cost_usd >= 0),
  -- ok = read (kind/lines say what); refused; max_tokens = cut off; invalid = output not usable
  outcome text not null check (outcome in ('ok', 'refused', 'max_tokens', 'invalid')),
  -- what was read: an expense record (Scan nota), an identity document (Scan KTP, 7.19), or a question answered
  -- (Tanya AI, 7.29: 'chat', lines = the number of the question in its conversation)
  kind text constraint scan_usage_kind_check check (kind is null or kind in ('expense_list', 'receipt', 'unreadable', 'ktp', 'passport', 'unknown', 'chat')),
  lines int check (lines is null or lines >= 0),
  -- [{ "model", "input_tokens", "output_tokens", "cost_usd" }, ...] in order; one element without a fallback
  attempts jsonb not null default '[]'::jsonb check (jsonb_typeof(attempts) = 'array'),
  -- what was read is known only for a scan that was read
  check (case when outcome = 'ok' then kind is not null and lines is not null else kind is null and lines is null end)
);
create index if not exists scan_usage_org_idx on public.scan_usage (org_id, created_at desc);
-- Scan KTP (SPEC 7.19) and Tanya AI (SPEC 7.29), added after 7.17: identity documents and 'chat' join the kinds. On an
-- installation that already has the table, the check carries an older list under the same name (or Postgres's
-- generated one), so it is replaced in place.
do $$
declare c record;
begin
  for c in
    select con.conname from pg_constraint con
     where con.conrelid = 'public.scan_usage'::regclass and con.contype = 'c'
       and pg_get_constraintdef(con.oid) like '%expense_list%' and pg_get_constraintdef(con.oid) not like '%chat%'
  loop
    execute format('alter table public.scan_usage drop constraint %I', c.conname);
  end loop;
  if not exists (select 1 from pg_constraint where conrelid = 'public.scan_usage'::regclass and conname = 'scan_usage_kind_check') then
    alter table public.scan_usage add constraint scan_usage_kind_check
      check (kind is null or kind in ('expense_list', 'receipt', 'unreadable', 'ktp', 'passport', 'unknown', 'chat'));
  end if;
end $$;

-- ---------- storage cleanup ----------
-- Supabase refuses direct deletes from storage.objects; the app deletes the row first, then the file
-- through the Storage API.
drop trigger if exists tenants_delete_ktp on public.tenants;
drop trigger if exists expenses_delete_receipt on public.expenses;
drop function if exists public.delete_tenant_ktp();
drop function if exists public.delete_expense_receipt();

-- ---------- Row Level Security ----------

alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
alter table public.invitations enable row level security;
alter table public.invitation_codes enable row level security;
alter table public.app_settings enable row level security;
alter table public.join_attempts enable row level security;
alter table public.properties enable row level security;
alter table public.rooms enable row level security;
alter table public.addon_catalog enable row level security;
alter table public.tenants enable row level security;
alter table public.leases enable row level security;
alter table public.lease_addons enable row level security;
alter table public.invoices enable row level security;
alter table public.payments enable row level security;
alter table public.expenses enable row level security;
alter table public.audit_log enable row level security;
alter table public.waitlist enable row level security;
alter table public.scan_usage enable row level security;
alter table public.history_income enable row level security;
alter table public.intake_messages enable row level security;
-- invitation_codes, app_settings, join_attempts: no policies (and no grants) on purpose

-- organizations: created only by join_with_code() (security definer)
drop policy if exists org_select on public.organizations;
create policy org_select on public.organizations for select using (public.is_org_member(id));
drop policy if exists org_insert on public.organizations;
drop policy if exists org_update on public.organizations;
create policy org_update on public.organizations for update using (public.is_org_admin(id)) with check (public.is_org_admin(id));
drop policy if exists org_delete on public.organizations;

-- organization_members: read-only; changes go through join_with_code / set_member_role / remove_member
drop policy if exists members_select on public.organization_members;
create policy members_select on public.organization_members for select using (public.is_org_member(org_id));
drop policy if exists members_insert on public.organization_members;
drop policy if exists members_update on public.organization_members;
drop policy if exists members_delete on public.organization_members;

-- invitations: admins see and delete them; they are created by create_invitation_for_kos()
drop policy if exists invitations_all on public.invitations;
drop policy if exists invitations_select on public.invitations;
create policy invitations_select on public.invitations for select using (public.is_org_admin(org_id));
drop policy if exists invitations_delete on public.invitations;
create policy invitations_delete on public.invitations for delete using (public.is_org_admin(org_id));

-- audit_log: owners/admins read; no insert/update/delete policy for anyone
drop policy if exists audit_log_select on public.audit_log;
create policy audit_log_select on public.audit_log for select using (public.is_org_admin(org_id));

-- scan_usage (SPEC 7.17): owners/admins read; rows come only from the scan-nota Edge Function (secret key, bypasses RLS)
drop policy if exists scan_usage_select on public.scan_usage;
create policy scan_usage_select on public.scan_usage for select using (public.is_org_admin(org_id));

-- history_income (SPEC 7.34): every member reads; owners/admins update (the column grant limits it to status and remark);
-- no insert and no delete policy
drop policy if exists history_income_select on public.history_income;
create policy history_income_select on public.history_income for select using (public.is_org_member(org_id));
drop policy if exists history_income_update on public.history_income;
create policy history_income_update on public.history_income for update using (public.is_org_admin(org_id)) with check (public.is_org_admin(org_id));

-- intake_messages (SPEC 7.36): own rows, or every row of the organisation for owners/admins; each member adds only rows
-- in the own name; no update and no delete policy
drop policy if exists intake_messages_select on public.intake_messages;
create policy intake_messages_select on public.intake_messages for select
  using (public.is_org_member(org_id) and (user_id = auth.uid() or public.is_org_admin(org_id)));
drop policy if exists intake_messages_insert on public.intake_messages;
create policy intake_messages_insert on public.intake_messages for insert
  with check (public.is_org_member(org_id) and user_id = auth.uid());

-- business tables
do $$
declare
  t text;
  op text;
begin
  foreach t in array array['properties', 'rooms', 'addon_catalog', 'tenants', 'leases', 'lease_addons', 'invoices', 'payments', 'expenses'] loop
    foreach op in array array['select', 'insert', 'update', 'delete'] loop
      execute format('drop policy if exists %I on public.%I', t || '_' || op, t);
    end loop;
    execute format('create policy %I on public.%I for select using (public.is_org_member(org_id))', t || '_select', t);
  end loop;

  -- insert: every member, except master data that carries prices or the bank account
  foreach t in array array['tenants', 'leases', 'lease_addons', 'invoices', 'payments', 'expenses'] loop
    execute format('create policy %I on public.%I for insert with check (public.is_org_member(org_id))', t || '_insert', t);
  end loop;
  foreach t in array array['properties', 'rooms', 'addon_catalog'] loop
    execute format('create policy %I on public.%I for insert with check (public.is_org_admin(org_id))', t || '_insert', t);
  end loop;

  -- update: staff may edit rooms and leases (price columns guarded by triggers), tenants and add-ons
  foreach t in array array['rooms', 'tenants', 'leases', 'lease_addons'] loop
    execute format('create policy %I on public.%I for update using (public.is_org_member(org_id)) with check (public.is_org_member(org_id))', t || '_update', t);
  end loop;
  foreach t in array array['properties', 'addon_catalog', 'expenses'] loop
    execute format('create policy %I on public.%I for update using (public.is_org_admin(org_id)) with check (public.is_org_admin(org_id))', t || '_update', t);
  end loop;
  -- owners/admins, and staff with "Boleh koreksi harga & tanggal" within what the *_correction_guard triggers allow
  foreach t in array array['invoices', 'payments'] loop
    execute format('create policy %I on public.%I for update using (public.can_correct_terms(org_id)) with check (public.can_correct_terms(org_id))', t || '_update', t);
  end loop;

  -- delete: staff may delete tenants and lease add-ons (the DB restricts rows still referenced)
  foreach t in array array['tenants', 'lease_addons'] loop
    execute format('create policy %I on public.%I for delete using (public.is_org_member(org_id))', t || '_delete', t);
  end loop;
  foreach t in array array['properties', 'rooms', 'addon_catalog', 'leases', 'invoices', 'payments', 'expenses'] loop
    execute format('create policy %I on public.%I for delete using (public.is_org_admin(org_id))', t || '_delete', t);
  end loop;
end $$;

-- waitlist (SPEC 7.7): front-desk work, so every member reads, adds and changes entries; deleting is owner/admin only
drop policy if exists waitlist_select on public.waitlist;
create policy waitlist_select on public.waitlist for select using (public.is_org_member(org_id));
drop policy if exists waitlist_insert on public.waitlist;
create policy waitlist_insert on public.waitlist for insert with check (public.is_org_member(org_id));
drop policy if exists waitlist_update on public.waitlist;
create policy waitlist_update on public.waitlist for update using (public.is_org_member(org_id)) with check (public.is_org_member(org_id));
drop policy if exists waitlist_delete on public.waitlist;
create policy waitlist_delete on public.waitlist for delete using (public.is_org_admin(org_id));

-- "Hanya input" (organization_members.input_only): RESTRICTIVE policies, so they only take away from what the
-- policies above allow and change nothing for anyone else. Such a member cannot read history_income, cannot delete
-- tenants or lease add-ons, and cannot update rooms or organisations. Of the expenses it reads only the rows it
-- recorded itself (the app's insert asks for the row back, which needs a select) and the money returned to tenants
-- (deposit_refund, rent_refund): without those the check-out screens would compute a deposit that was already
-- returned as still held, and a rent refund could be recorded twice. A payment it records must carry a proof photo
-- (SPEC 7.36 stage 2). Created once; nothing is dropped.
do $$
declare p record;
begin
  for p in
    select * from (values
      ('history_income', 'history_income_input_only_select',
       'for select using (not public.is_input_only(org_id))'),
      ('expenses', 'expenses_input_only_select',
       'for select using (not public.is_input_only(org_id) or created_by = auth.uid() or category in (''deposit_refund'', ''rent_refund''))'),
      ('tenants', 'tenants_input_only_delete',
       'for delete using (not public.is_input_only(org_id))'),
      ('lease_addons', 'lease_addons_input_only_delete',
       'for delete using (not public.is_input_only(org_id))'),
      ('rooms', 'rooms_input_only_update',
       'for update using (not public.is_input_only(org_id)) with check (not public.is_input_only(org_id))'),
      ('organizations', 'organizations_input_only_update',
       'for update using (not public.is_input_only(id)) with check (not public.is_input_only(id))'),
      ('payments', 'payments_input_only_insert',
       'for insert with check (not public.is_input_only(org_id) or proof_path is not null)')
    ) as v(tbl, name, rule)
  loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = p.tbl and policyname = p.name) then
      execute format('create policy %I on public.%I as restrictive %s', p.name, p.tbl, p.rule);
    end if;
  end loop;
end $$;

-- "Staf untuk satu kos" (organization_members.property_id, SPEC 7.41): RESTRICTIVE policies again, so nothing changes for
-- anyone without such a limit. A tied member sees the own kos and its rooms only, and adds, changes or deletes rows of the
-- own kos only, on both sides of an update: a row cannot be moved out of the kos, nor one of another kos into it.
-- What the row says must be true: property_id on leases, invoices and payments is a copy that nothing else compares with
-- the room, the lease or the invoice it points at, so row_in_my_kos() asks for the kos of those too.
--  * expenses and waitlist without a kos ("Bersama", "Kos mana saja") concern every kos: not hers to add or change;
--  * tenants are shared by all kos (a guest may come back in another one): hers are those of the own kos and those
--    without a kos; deleting stays as it was;
--  * a statement that was already waiting for a row when the limit was set is judged by what it saw at its start, as with
--    remove_member; the next one is limited;
--  * reading leases, invoices, payments, expenses, tenants and waitlist stays open on purpose: the guards above (deposit
--    held, ended stay, cancelled stay) run as the caller and count on seeing every row, and the app numbers invoices, which
--    are unique per organisation, from all of them. The app shows her the own kos only.
-- Created once; nothing is dropped.

-- For a member tied to one kos: do the room, lease and invoice a row points at (null = it points at none) belong to that
-- kos? True at once for everyone else: this only ever takes away, so who may write at all is the other policies' answer.
create or replace function public.row_in_my_kos(p_org_id uuid, p_room_id uuid, p_lease_id uuid, p_invoice_id uuid)
returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_kos uuid := public.member_property(p_org_id);
begin
  if v_kos is null then return true; end if;
  return (p_room_id is null or exists (select 1 from public.rooms r where r.id = p_room_id and r.org_id = p_org_id and r.property_id = v_kos))
    and (p_lease_id is null or exists (select 1 from public.leases l where l.id = p_lease_id and l.org_id = p_org_id and l.property_id = v_kos))
    and (p_invoice_id is null or exists (select 1 from public.invoices i where i.id = p_invoice_id and i.org_id = p_org_id and i.property_id = v_kos));
end $$;

do $$
declare
  p record;
  v_own constant text := 'public.can_use_property(org_id, property_id)';
  v_name text;
begin
  for p in
    -- seen = the row as it is (select, update, delete); written = the row as it will be (insert, update)
    select v.tbl, c.cmd, v.seen, v.written from (values
      ('properties', array['select'], 'public.can_use_property(org_id, id)', null),
      ('rooms', array['select', 'insert', 'update', 'delete'], v_own, v_own),
      ('leases', array['insert', 'update', 'delete'], v_own, v_own || ' and public.row_in_my_kos(org_id, room_id, null, null)'),
      ('lease_addons', array['insert', 'update', 'delete'], 'public.row_in_my_kos(org_id, null, lease_id, null)', 'public.row_in_my_kos(org_id, null, lease_id, null)'),
      ('invoices', array['insert', 'update', 'delete'], v_own, v_own || ' and public.row_in_my_kos(org_id, null, lease_id, null)'),
      ('payments', array['insert', 'update', 'delete'], v_own, v_own || ' and public.row_in_my_kos(org_id, null, lease_id, invoice_id)'),
      ('expenses', array['insert', 'update', 'delete'], v_own, v_own || ' and public.row_in_my_kos(org_id, null, lease_id, null)'),
      ('waitlist', array['insert', 'update', 'delete'], v_own, v_own || ' and public.row_in_my_kos(org_id, null, lease_id, null)'),
      ('tenants', array['insert', 'update'], 'property_id is null or ' || v_own, 'property_id is null or ' || v_own)
    ) as v(tbl, cmds, seen, written), unnest(v.cmds) as c(cmd)
  loop
    v_name := p.tbl || '_one_kos_' || p.cmd;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = p.tbl and policyname = v_name) then
      execute format('create policy %I on public.%I as restrictive for %s', v_name, p.tbl, p.cmd)
        || case when p.cmd <> 'insert' then ' using (' || p.seen || ')' else '' end
        || case when p.cmd in ('insert', 'update') then ' with check (' || p.written || ')' else '' end;
    end if;
  end loop;
end $$;

-- ---------- Storage (KTP photos, receipts & kos logos) ----------
-- Object paths are "<org_id>/<file>"; access is granted to members of that org. The logos bucket holds the
-- kos logo shown on digital invoices (properties.logo_path); small images only (1 MB).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values
  ('ktp', 'ktp', false, 5242880, array['image/jpeg', 'image/png', 'image/webp']),
  ('receipts', 'receipts', false, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
  ('logos', 'logos', false, 1048576, array['image/png', 'image/jpeg', 'image/webp'])
on conflict (id) do nothing;

create or replace function public.path_org_id(p_name text)
returns uuid language plpgsql immutable set search_path = public, pg_temp as $$
begin
  return (storage.foldername(p_name))[1]::uuid;
exception when others then
  return null;
end $$;

drop policy if exists storage_org_select on storage.objects;
create policy storage_org_select on storage.objects for select
  using (bucket_id in ('ktp', 'receipts', 'logos') and public.is_org_member(public.path_org_id(name)));
-- Writing a logo follows the kos itself (admin only, SPEC 6.2); every member may read it for the invoice image.
drop policy if exists storage_org_insert on storage.objects;
create policy storage_org_insert on storage.objects for insert
  with check (
    (bucket_id in ('ktp', 'receipts') and public.is_org_member(public.path_org_id(name)))
    or (bucket_id = 'logos' and public.is_org_admin(public.path_org_id(name)))
  );
drop policy if exists storage_org_update on storage.objects;
create policy storage_org_update on storage.objects for update
  using (
    (bucket_id in ('ktp', 'receipts') and public.is_org_member(public.path_org_id(name)))
    or (bucket_id = 'logos' and public.is_org_admin(public.path_org_id(name)))
  );
drop policy if exists storage_org_delete on storage.objects;
create policy storage_org_delete on storage.objects for delete
  using (
    (bucket_id in ('ktp', 'receipts') and public.is_org_member(public.path_org_id(name)))
    or (bucket_id = 'logos' and public.is_org_admin(public.path_org_id(name)))
  );

-- "Hanya input": such a member only uploads new files. It can neither replace nor delete one in any bucket, so a proof
-- photo cannot be swapped after the payment was recorded. RESTRICTIVE, created once.
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'storage_input_only_update') then
    create policy storage_input_only_update on storage.objects as restrictive for update to authenticated
      using (not public.is_input_only(public.path_org_id(name)))
      with check (not public.is_input_only(public.path_org_id(name)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'storage_input_only_delete') then
    create policy storage_input_only_delete on storage.objects as restrictive for delete to authenticated
      using (not public.is_input_only(public.path_org_id(name)));
  end if;
end $$;

-- A proof photo ('<org_id>/bukti/…' in receipts) is evidence of a payment: only owners/admins replace, move or delete
-- one, whatever a staff member may do with other receipts. RESTRICTIVE, created once.
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'storage_bukti_update') then
    create policy storage_bukti_update on storage.objects as restrictive for update to authenticated
      using (bucket_id <> 'receipts' or (storage.foldername(name))[2] is distinct from 'bukti' or public.is_org_admin(public.path_org_id(name)))
      with check (bucket_id <> 'receipts' or (storage.foldername(name))[2] is distinct from 'bukti' or public.is_org_admin(public.path_org_id(name)));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'storage_bukti_delete') then
    create policy storage_bukti_delete on storage.objects as restrictive for delete to authenticated
      using (bucket_id <> 'receipts' or (storage.foldername(name))[2] is distinct from 'bukti' or public.is_org_admin(public.path_org_id(name)));
  end if;
end $$;

-- ---------- keep-alive ----------
-- Free Supabase projects are paused after about a week with too little database activity. A scheduled GitHub
-- Action (.github/workflows/keepalive.yml) calls keepalive() a few times a day. Since 2026 read-only pings are
-- reported not to count any more, so it updates one heartbeat row (at most once a minute, so calling it in a loop
-- changes nothing). The row is not readable through the API and not part of the change history.
create table if not exists public.keepalive_heartbeat (
  id int primary key default 1 check (id = 1),
  pinged_at timestamptz not null default now(),
  pings bigint not null default 0
);
alter table public.keepalive_heartbeat enable row level security;

create or replace function public.keepalive()
returns timestamptz language plpgsql volatile security definer set search_path = public, pg_temp as $$
begin
  insert into public.keepalive_heartbeat as h (id, pinged_at, pings) values (1, now(), 1)
  on conflict (id) do update set pinged_at = now(), pings = h.pings + 1
  where h.pinged_at < now() - interval '1 minute';
  return now();
end $$;

-- ---------- scheduled backups ----------
-- A weekly GitHub Action (.github/workflows/backup.yml) signs in as woombad_backup, a login role that can do one
-- thing: run export_backup(). It cannot read or change any table directly. Its password is set by the operator
-- only, never in this file:  alter role woombad_backup password '...';
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'woombad_backup') then
    create role woombad_backup login noinherit connection limit 2;
  end if;
end $$;
alter role woombad_backup set statement_timeout = '60s';

-- Every organisation as one backup file in the app's format ({ version, exportedAt, orgName, tables }, the same as
-- Pengaturan -> Data -> Unduh cadangan lengkap). Code hashes, the setup code and join attempts are left out.
create or replace function public.export_backup()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  o record;
  t text;
  tables jsonb;
  rows jsonb;
  result jsonb := '[]'::jsonb;
begin
  for o in select * from public.organizations order by created_at, id loop
    tables := jsonb_build_object('organizations', jsonb_build_array(to_jsonb(o)));
    foreach t in array array['organization_members', 'invitations', 'properties', 'rooms', 'addon_catalog', 'tenants',
                             'leases', 'lease_addons', 'invoices', 'payments', 'expenses', 'waitlist', 'scan_usage', 'history_income'] loop
      execute format('select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at, x.id), ''[]'') from public.%I x where x.org_id = $1', t)
        into rows using o.id;
      tables := tables || jsonb_build_object(t, rows);
    end loop;
    select coalesce(jsonb_agg(to_jsonb(a) order by a.changed_at, a.id), '[]') into rows from public.audit_log a where a.org_id = o.id;
    tables := tables || jsonb_build_object('audit_log', rows);
    result := result || jsonb_build_array(jsonb_build_object(
      'version', 1,
      'exportedAt', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'orgName', o.name,
      'tables', tables));
  end loop;
  return result;
end $$;

-- ---------- grants: least privilege ----------
-- Supabase grants ALL (including TRUNCATE, which ignores RLS) on new tables and EXECUTE on new
-- functions to anon and authenticated. Take everything back, then grant exactly what the app uses:
-- anon gets only keepalive(); authenticated gets the table rights its policies need and the RPCs.
-- Trigger functions need no grant (EXECUTE is not checked when a trigger fires).

revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;
grant usage on schema public to authenticated;
grant select, update on public.organizations to authenticated;
grant select on public.organization_members to authenticated;
grant select, delete on public.invitations to authenticated;
grant select, insert, update, delete on public.properties, public.rooms, public.addon_catalog, public.tenants,
  public.leases, public.lease_addons, public.invoices, public.payments, public.expenses to authenticated;
grant select, insert, update, delete on public.waitlist to authenticated;
grant select on public.audit_log to authenticated;
grant select on public.scan_usage to authenticated;
-- chat history (SPEC 7.36): read and add; never change or delete
grant select, insert on public.intake_messages to authenticated;
-- history_income (SPEC 7.34): read, and update of status and remark only; no insert or delete
grant select on public.history_income to authenticated;
grant update (status, remark) on public.history_income to authenticated;
-- the scan-nota Edge Function appends scan costs with the secret key (service_role); nothing else, even for that key
revoke all on public.scan_usage from service_role;
grant select, insert on public.scan_usage to service_role;
-- RPCs
grant execute on function public.ensure_membership() to authenticated;
grant execute on function public.join_with_code(text) to authenticated;
grant execute on function public.create_invitation(uuid, text, text) to authenticated;
grant execute on function public.create_invitation_with_access(uuid, text, text, boolean, boolean) to authenticated;
grant execute on function public.create_invitation_for_kos(uuid, text, text, boolean, boolean, uuid) to authenticated;
grant execute on function public.set_member_role(uuid, uuid, text) to authenticated;
grant execute on function public.set_member_input_only(uuid, uuid, boolean) to authenticated;
grant execute on function public.set_member_can_correct(uuid, uuid, boolean) to authenticated;
grant execute on function public.set_member_property(uuid, uuid, uuid) to authenticated;
grant execute on function public.remove_member(uuid, uuid) to authenticated;
grant execute on function public.recalc_invoice_status(uuid) to authenticated;
grant execute on function public.redate_lease(uuid, date, date, date, jsonb, text) to authenticated;
grant execute on function public.revise_checkout(uuid, date, date) to authenticated;
grant execute on function public.cancel_mistaken_checkin(uuid, date) to authenticated;
-- policy and trigger helpers are evaluated as the calling role and must stay executable
grant execute on function public.is_org_member(uuid) to authenticated;
grant execute on function public.is_org_admin(uuid) to authenticated;
grant execute on function public.is_org_owner(uuid) to authenticated;
grant execute on function public.is_input_only(uuid) to authenticated;
grant execute on function public.can_correct_terms(uuid) to authenticated;
grant execute on function public.member_property(uuid) to authenticated;
grant execute on function public.can_use_property(uuid, uuid) to authenticated;
grant execute on function public.row_in_my_kos(uuid, uuid, uuid, uuid) to authenticated;
grant execute on function public.path_org_id(text) to authenticated;
grant execute on function public.invoice_status_for(bigint, bigint) to authenticated;
-- the scheduled keep-alive ping uses the public key, i.e. the anon role
grant execute on function public.keepalive() to anon;
-- the weekly backup job
grant usage on schema public to woombad_backup;
grant execute on function public.export_backup() to woombad_backup;
-- operator only
grant execute on function public.set_setup_code(text) to service_role;
-- objects added to public later get no access until granted explicitly
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
alter default privileges in schema public revoke execute on functions from public, anon, authenticated;

commit;

-- ---------- chat history retention (SPEC 7.36) ----------
-- Every day at 19:17 UTC (02:17 WIB) pg_cron deletes chat messages older than 60 days. Outside the transaction above, so
-- nothing here can undo the schema. Where pg_cron does not exist (local tests) nothing happens; where it exists but
-- cannot be set up, a warning says why. A job of that name is created once.
do $$
begin
  if not exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    return;
  end if;
  create extension if not exists pg_cron;
  if not exists (select 1 from cron.job where jobname = 'purge-intake-messages') then
    perform cron.schedule('purge-intake-messages', '17 19 * * *', 'select public.purge_old_intake_messages()');
  end if;
exception when others then
  raise warning 'Jadwal hapus riwayat chat (pg_cron) belum terpasang: %', sqlerrm;
end $$;
