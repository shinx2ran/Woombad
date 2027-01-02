-- "Staf untuk satu kos" (organization_members.property_id, SPEC 7.41): a staff member tied to one kos sees that kos and its
-- rooms, and records there only. Two kos in one organisation, each with a room, a guest, a stay, a bill, a payment, an
-- expense and a waitlist entry. What a tied member reads and writes on either side, rows that lie about their kos, the four
-- RPCs, who may tie a member, codes that carry a kos, deleting a kos, and that nobody else notices anything.
-- All data is invented.
\set ON_ERROR_STOP on
select set_config('zz.suite', '40-satu-kos', false);
select zz.reset_data();

select zz.user('owner', '11111111-4040-0000-0000-000000000001', 'owner@satukos.test');
select zz.user('admin', '22222222-4040-0000-0000-000000000002', 'admin@satukos.test');
select zz.user('staff', '33333333-4040-0000-0000-000000000003', 'staff@satukos.test');
select zz.user('bibi', '44444444-4040-0000-0000-000000000004', 'bibi@satukos.test');
select zz.user('pic2', '55555555-4040-0000-0000-000000000005', 'pic2@satukos.test');
select zz.user('o2owner', '66666666-4040-0000-0000-000000000006', 'owner2@satukos.test');
select zz.user('stranger', '77777777-4040-0000-0000-000000000007', 'stranger@satukos.test');
select zz.user('new1', '88888888-4040-0000-0000-000000000008', 'new1@satukos.test');
select zz.user('new2', '99999999-4040-0000-0000-000000000009', 'new2@satukos.test');
select zz.su('select public.set_setup_code(''SATU-4040'')', true);
select zz.join(zz.id('owner'), 'SATU-4040');
insert into zz.ids select 'org', id from public.organizations;
-- the digit at the end of a key is the kos: k1/k2 the kos, r = room with a guest, f = free room, t tenant, l running stay,
-- e ended stay, i bill of l, j bill of e, p payment, d deposit, x expense, w waitlist, a add-on, c a stay entered by mistake
insert into zz.ids
  select k || n, ('f4000000-0000-0000-000' || n || '-0000000000' || lpad(o::text, 2, '0'))::uuid
    from unnest(array['k', 'r', 'f', 't', 'l', 'e', 'i', 'j', 'p', 'd', 'x', 'w', 'a', 'c', 'g']) with ordinality as u(k, o), generate_series(1, 2) n;
insert into zz.ids values ('org2', 'aaaa4000-0000-0000-0000-000000000002'), ('k9', 'aaaa4000-0000-0000-0000-000000000009'),
  ('k3', 'f4000000-0000-0000-0003-000000000001'), ('t0', 'f4000000-0000-0000-0000-000000000004'),
  ('x0', 'f4000000-0000-0000-0000-000000000011'), ('w0', 'f4000000-0000-0000-0000-000000000012');

-- today (the kos's day, WIB) + n
create or replace function zz.sk_d(n int) returns date language sql stable as $$ select (now() at time zone 'Asia/Jakarta')::date + n $$;

do $$
declare org uuid := zz.id('org'); o uuid := zz.id('owner');
begin
  perform zz.eq('setup', 'admin joins', 'val:' || org, zz.join(zz.id('admin'), zz.invite('admin40', o, org, 'admin')));
  perform zz.eq('setup', 'staff joins', 'val:' || org, zz.join(zz.id('staff'), zz.invite('staff40', o, org, 'staff')));
  perform zz.eq('setup', 'bibi joins', 'val:' || org, zz.join(zz.id('bibi'), zz.invite('bibi40', o, org, 'staff')));
  perform zz.eq('setup', 'pic2 joins', 'val:' || org, zz.join(zz.id('pic2'), zz.invite('pic240', o, org, 'staff')));
  perform zz.eq('setup', 'bibi is input-only', 'ok:1', zz.att(o, format('select public.set_member_input_only(%L, %L, true)', org, zz.id('bibi')), true));
  perform zz.eq('setup', 'bibi may correct', 'ok:1', zz.att(o, format('select public.set_member_can_correct(%L, %L, true)', org, zz.id('bibi')), true));
end $$;

insert into public.organizations (id, name, created_by) values (zz.id('org2'), 'Org Dua', zz.id('o2owner'));
insert into public.organization_members (org_id, user_id, email, role) values
  (zz.id('org2'), zz.id('o2owner'), 'owner2@satukos.test', 'owner'),
  -- the limit is per organisation: bibi is also ordinary staff of a second one
  (zz.id('org2'), zz.id('bibi'), 'bibi@satukos.test', 'staff');
insert into public.properties (id, org_id, name) values
  (zz.id('k1'), zz.id('org'), 'Kos Satu'), (zz.id('k2'), zz.id('org'), 'Kos Dua'), (zz.id('k9'), zz.id('org2'), 'Kos Lain');
do $$
declare org uuid := zz.id('org'); n int;
begin
  insert into public.tenants (id, org_id, property_id, full_name) values (zz.id('t0'), org, null, 'Tamu Tanpa Kos');
  insert into public.expenses (id, org_id, property_id, category, amount, expense_date, description) values (zz.id('x0'), org, null, 'other', 7000, zz.sk_d(0), 'Bersama');
  insert into public.waitlist (id, org_id, property_id, name) values (zz.id('w0'), org, null, 'Kos mana saja');
  for n in 1..2 loop
    insert into public.rooms (id, org_id, property_id, name, price_daily) values
      (zz.id('r' || n), org, zz.id('k' || n), 'A' || n, 100000), (zz.id('f' || n), org, zz.id('k' || n), 'B' || n, 100000);
    insert into public.tenants (id, org_id, property_id, full_name) values (zz.id('t' || n), org, zz.id('k' || n), 'Tamu ' || n);
    insert into public.leases (id, org_id, property_id, room_id, tenant_id, period_type, price_per_period, start_date, end_date, status, checkout_date) values
      (zz.id('l' || n), org, zz.id('k' || n), zz.id('r' || n), zz.id('t' || n), 'daily', 100000, zz.sk_d(-1), zz.sk_d(3), 'active', null),
      (zz.id('e' || n), org, zz.id('k' || n), zz.id('r' || n), zz.id('t' || n), 'daily', 100000, zz.sk_d(-20), zz.sk_d(-16), 'ended', zz.sk_d(-15)),
      (zz.id('c' || n), org, zz.id('k' || n), zz.id('f' || n), zz.id('t' || n), 'daily', 100000, zz.sk_d(20), zz.sk_d(21), 'active', null);
    insert into public.lease_addons (id, org_id, lease_id, name, amount) values (zz.id('a' || n), org, zz.id('l' || n), 'Parkir', 5000);
    insert into public.invoices (id, org_id, property_id, lease_id, invoice_number, period_type, period_start, period_end, quantity, base_amount, total_amount, due_date) values
      (zz.id('i' || n), org, zz.id('k' || n), zz.id('l' || n), 'INV-40-' || n, 'daily', zz.sk_d(-1), zz.sk_d(3), 5, 500000, 500000, zz.sk_d(-1)),
      (zz.id('j' || n), org, zz.id('k' || n), zz.id('e' || n), 'INV-40-E' || n, 'daily', zz.sk_d(-20), zz.sk_d(-16), 5, 500000, 500000, zz.sk_d(-20));
    insert into public.payments (id, org_id, property_id, invoice_id, lease_id, amount, paid_at) values (zz.id('p' || n), org, zz.id('k' || n), zz.id('i' || n), zz.id('l' || n), 200000, zz.sk_d(0));
    insert into public.payments (id, org_id, property_id, lease_id, amount, paid_at, kind) values (zz.id('d' || n), org, zz.id('k' || n), zz.id('l' || n), 50000, zz.sk_d(0), 'deposit');
    insert into public.expenses (id, org_id, property_id, category, amount, expense_date, description) values (zz.id('x' || n), org, zz.id('k' || n), 'other', 9000, zz.sk_d(0), 'Sabun');
    insert into public.waitlist (id, org_id, property_id, name) values (zz.id('w' || n), org, zz.id('k' || n), 'Calon ' || n);
  end loop;
end $$;

-- An insert into tbl with the kos, room, stay and bill given by key (null = none), so that a row can lie about its kos
create or replace function zz.sk_ins(tbl text, kos text, room text default null, stay text default null, bill text default null) returns text language plpgsql stable as $$
declare
  org uuid := zz.id('org');
  k uuid := case when kos is not null then zz.id(kos) end;
  r uuid := case when room is not null then zz.id(room) end;
  l uuid := case when stay is not null then zz.id(stay) end;
  i uuid := case when bill is not null then zz.id(bill) end;
begin
  return case tbl
    when 'rooms' then format('insert into public.rooms (org_id, property_id, name) values (%L, %L, ''Z'')', org, k)
    when 'tenants' then format('insert into public.tenants (org_id, property_id, full_name) values (%L, %L, ''Tamu Baru'')', org, k)
    when 'leases' then format('insert into public.leases (org_id, property_id, room_id, tenant_id, period_type, price_per_period, start_date, end_date) values (%L, %L, %L, %L, ''daily'', 100000, %L, %L)', org, k, r, zz.id('t0'), zz.sk_d(5), zz.sk_d(6))
    when 'lease_addons' then format('insert into public.lease_addons (org_id, lease_id, name, amount) values (%L, %L, ''Laundry'', 1000)', org, l)
    when 'invoices' then format('insert into public.invoices (org_id, property_id, lease_id, invoice_number, period_type, period_start, period_end, base_amount, total_amount, due_date) values (%L, %L, %L, ''INV-40-Z'', ''daily'', %L, %L, 100000, 100000, %L)', org, k, l, zz.sk_d(4), zz.sk_d(4), zz.sk_d(4))
    when 'payments' then format('insert into public.payments (org_id, property_id, invoice_id, lease_id, amount, paid_at, kind, proof_path) values (%L, %L, %L, %L, 1000, %L, %L, %L)', org, k, i, l, zz.sk_d(0), case when i is null then 'deposit' else 'rent' end, org || '/bukti/uji.jpg')
    when 'expenses' then format('insert into public.expenses (org_id, property_id, lease_id, category, amount, expense_date, description) values (%L, %L, %L, %L, 1000, %L, ''uji'')', org, k, l, case when l is null then 'other' else 'deposit_refund' end, zz.sk_d(0))
    when 'waitlist' then format('insert into public.waitlist (org_id, property_id, name) values (%L, %L, ''Calon Baru'')', org, k)
  end;
end $$;
-- the whole business content, to show that a refused call changed nothing
create or replace function zz.sk_state() returns text language plpgsql as $$
declare t text; part text; r text := '';
begin
  foreach t in array array['properties', 'rooms', 'tenants', 'leases', 'lease_addons', 'invoices', 'payments', 'expenses', 'waitlist', 'organization_members'] loop
    execute format('select md5(coalesce(string_agg(x::text, ''|'' order by x.id), '''')) from public.%I x', t) into part;
    r := r || part;
  end loop;
  return md5(r);
end $$;
create or replace function zz.sk_tie(p_user text, p_target text, p_kos uuid, p_keep boolean default false) returns text language sql as $$
  select zz.att(zz.id(p_user), format('select public.set_member_property(%L, %L, %L)', zz.id('org'), zz.id(p_target), p_kos), p_keep);
$$;
create or replace function zz.sk_member(p_user text) returns text language sql stable as $$
  select coalesce((select m.role || '|' || m.input_only || '|' || m.can_correct || '|' || coalesce((select i.k from zz.ids i where i.v = m.property_id), 'semua')
                     from public.organization_members m where m.org_id = zz.id('org') and m.user_id = zz.id(p_user)), 'none');
$$;

-- structure
do $$
begin
  perform zz.eq('structure', 'both columns are nullable uuids without a default', 'invitations:uuid:false:false,organization_members:uuid:false:false',
    (select string_agg(attrelid::regclass || ':' || format_type(atttypid, atttypmod) || ':' || attnotnull || ':' || atthasdef, ',' order by attrelid::regclass::text)
       from pg_attribute where attrelid in ('public.organization_members'::regclass, 'public.invitations'::regclass) and attname = 'property_id'));
  perform zz.eq('structure', 'both foreign keys restrict', '2', (select count(*)::text from pg_constraint
    where conname in ('organization_members_property_fkey', 'invitations_property_fkey') and confrelid = 'public.properties'::regclass and confdeltype = 'r'));
  perform zz.eq('structure', 'every member starts without a kos', '0', (select count(*)::text from public.organization_members where property_id is not null));
  perform zz.chk('structure', 'the check refuses a kos on an admin, even for the operator', '^err:23514:.*organization_members_property_check',
    zz.su(format('update public.organization_members set property_id = %L where user_id = %L returning 1', zz.id('k1'), zz.id('admin'))));
  perform zz.chk('structure', 'the check refuses a kos on an admin code', '^err:23514:.*invitations_property_check',
    zz.su(format('insert into public.invitations (org_id, role, property_id) values (%L, ''admin'', %L) returning 1', zz.id('org'), zz.id('k1'))));
  perform zz.chk('structure', 'the kos must be of the same organisation', '^err:23503',
    zz.su(format('update public.organization_members set property_id = %L where user_id = %L and org_id = %L returning 1', zz.id('k9'), zz.id('staff'), zz.id('org'))));
  perform zz.chk('structure', 'a member cannot write the column directly', '^err:42501',
    zz.att(zz.id('owner'), format('update public.organization_members set property_id = %L where user_id = %L', zz.id('k1'), zz.id('staff'))));
end $$;

-- set_member_property: who may, and for whom
do $$
declare org uuid := zz.id('org'); before text := zz.sk_state();
begin
  perform zz.chk('tie', 'staff may not', 'Hanya pemilik/admin yang dapat mengatur akses', zz.sk_tie('staff', 'bibi', zz.id('k1')));
  perform zz.chk('tie', 'a stranger may not', 'Hanya pemilik/admin', zz.sk_tie('stranger', 'bibi', zz.id('k1')));
  perform zz.chk('tie', 'the owner of another organisation may not', 'Hanya pemilik/admin', zz.sk_tie('o2owner', 'bibi', zz.id('k9')));
  perform zz.chk('tie', 'anon may not call it', '^err:42501', zz.att(null, format('select public.set_member_property(%L, %L, %L)', org, zz.id('bibi'), zz.id('k1'))));
  perform zz.chk('tie', 'not oneself', 'diri sendiri', zz.sk_tie('admin', 'admin', zz.id('k1')));
  perform zz.chk('tie', 'not an admin', 'Hanya staf yang bisa dibatasi ke satu kos', zz.sk_tie('owner', 'admin', zz.id('k1')));
  perform zz.chk('tie', 'not the owner', 'Hanya staf yang bisa dibatasi ke satu kos', zz.sk_tie('admin', 'owner', zz.id('k1')));
  perform zz.chk('tie', 'not someone who is no member', 'Anggota tidak ditemukan', zz.sk_tie('owner', 'stranger', zz.id('k1')));
  perform zz.chk('tie', 'not to a kos of another organisation', 'Kos tidak ditemukan', zz.sk_tie('owner', 'bibi', zz.id('k9')));
  perform zz.chk('tie', 'not to a kos that does not exist', 'Kos tidak ditemukan', zz.sk_tie('owner', 'bibi', gen_random_uuid()));
  perform zz.eq('tie', 'none of these changed anything', before, zz.sk_state());
  perform zz.eq('tie', 'the owner ties bibi to kos 1', 'ok:1', zz.sk_tie('owner', 'bibi', zz.id('k1'), true));
  perform zz.eq('tie', 'an admin ties pic2 to kos 2', 'ok:1', zz.sk_tie('admin', 'pic2', zz.id('k2'), true));
  perform zz.eq('tie', 'bibi keeps her other choices', 'staff|true|true|k1', zz.sk_member('bibi'));
  perform zz.eq('tie', 'pic2', 'staff|false|false|k2', zz.sk_member('pic2'));
  perform zz.ok('tie', 'it is in the history, with who did it', exists (select 1 from public.audit_log where table_name = 'organization_members' and action = 'update'
    and changed_by = zz.id('owner') and new_data ->> 'property_id' = zz.id('k1')::text and old_data ->> 'property_id' is null));
  -- the two helpers
  perform zz.eq('tie', 'member_property: her kos', 'val:' || zz.id('k1'), zz.val(zz.id('bibi'), format('select public.member_property(%L)', org)));
  perform zz.eq('tie', 'member_property: none in her other organisation', 'val:NULL', zz.val(zz.id('bibi'), format('select public.member_property(%L)', zz.id('org2'))));
  perform zz.eq('tie', 'member_property: none for plain staff, admin and owner', 'val:NULL/val:NULL/val:NULL',
    (select string_agg(zz.val(zz.id(u), format('select public.member_property(%L)', org)), '/') from unnest(array['staff', 'admin', 'owner']) u));
  perform zz.eq('tie', 'can_use_property, bibi: own kos, other kos, no kos', 'val:true/val:false/val:false',
    (select string_agg(zz.val(zz.id('bibi'), format('select public.can_use_property(%L, %L)', org, k)), '/' order by o)
       from unnest(array[zz.id('k1'), zz.id('k2'), null]) with ordinality as u(k, o)));
  perform zz.eq('tie', 'can_use_property, plain staff: every kos and none', 'val:true/val:true/val:true',
    (select string_agg(zz.val(zz.id('staff'), format('select public.can_use_property(%L, %L)', org, k)), '/' order by o)
       from unnest(array[zz.id('k1'), zz.id('k2'), null]) with ordinality as u(k, o)));
  perform zz.eq('tie', 'can_use_property, no member: nothing', 'val:false', zz.val(zz.id('stranger'), format('select public.can_use_property(%L, %L)', org, zz.id('k1'))));
end $$;

-- reading
do $$
declare org uuid := zz.id('org'); t text; n text;
begin
  perform zz.eq('read', 'bibi sees kos 1 only', 'val:Kos Satu', zz.val(zz.id('bibi'), format('select string_agg(name, '','' order by name) from public.properties where org_id = %L', org)));
  perform zz.eq('read', 'bibi sees the rooms of kos 1 only', 'val:A1,B1', zz.val(zz.id('bibi'), format('select string_agg(name, '','' order by name) from public.rooms where org_id = %L', org)));
  perform zz.eq('read', 'pic2 sees kos 2 only', 'val:Kos Dua', zz.val(zz.id('pic2'), 'select string_agg(name, '','' order by name) from public.properties'));
  perform zz.eq('read', 'pic2 sees the rooms of kos 2 only', 'val:A2,B2', zz.val(zz.id('pic2'), 'select string_agg(name, '','' order by name) from public.rooms'));
  perform zz.eq('read', 'asking for a room of the other kos by id gives nothing', 'val:0', zz.val(zz.id('bibi'), format('select count(*) from public.rooms where id = %L', zz.id('r2'))));
  perform zz.eq('read', 'her other organisation is not limited', 'val:Kos Lain', zz.val(zz.id('bibi'), format('select string_agg(name, '','') from public.properties where org_id = %L', zz.id('org2'))));
  -- on purpose (SPEC 7.41): the guards and the invoice numbers need every row
  foreach t in array array['leases', 'invoices', 'payments', 'tenants', 'waitlist', 'lease_addons'] loop
    execute format('select count(*)::text from public.%I where org_id = %L', t, org) into n;
    perform zz.eq('read', t || ' stays readable for both kos', 'val:' || n, zz.val(zz.id('bibi'), format('select count(*) from public.%I where org_id = %L', t, org)));
  end loop;
  foreach t in array array['staff', 'admin', 'owner'] loop
    perform zz.eq('read', t || ' sees both kos and all rooms, as before', 'val:2/4',
      zz.val(zz.id(t), 'select (select count(*) from public.properties) || ''/'' || (select count(*) from public.rooms)'));
  end loop;
end $$;

-- writing, from both sides: bibi (kos 1) and pic2 (kos 2); then plain staff, admin and owner on both kos
do $$
declare
  who text; u uuid; a text; b text; t text; n int;
begin
  foreach who in array array['bibi', 'pic2'] loop
    u := zz.id(who);
    a := case who when 'bibi' then '1' else '2' end;  -- the own kos
    b := case who when 'bibi' then '2' else '1' end;  -- the other one
    -- inserts: own kos as before, other kos refused
    perform zz.eq('insert ' || who, 'tenant of the own kos', 'ok:1', zz.att(u, zz.sk_ins('tenants', 'k' || a)));
    perform zz.eq('insert ' || who, 'tenant without a kos', 'ok:1', zz.att(u, zz.sk_ins('tenants', null)));
    perform zz.chk('insert ' || who, 'tenant of the other kos', '^err:42501', zz.att(u, zz.sk_ins('tenants', 'k' || b)));
    perform zz.eq('insert ' || who, 'stay in the own kos', 'ok:1', zz.att(u, zz.sk_ins('leases', 'k' || a, 'f' || a)));
    perform zz.chk('insert ' || who, 'stay in the other kos', '^err:42501', zz.att(u, zz.sk_ins('leases', 'k' || b, 'f' || b)));
    perform zz.chk('insert ' || who, 'stay said to be in the own kos, room of the other', '^err:42501', zz.att(u, zz.sk_ins('leases', 'k' || a, 'f' || b)));
    perform zz.chk('insert ' || who, 'stay said to be in the other kos, own room', '^err:42501', zz.att(u, zz.sk_ins('leases', 'k' || b, 'f' || a)));
    perform zz.eq('insert ' || who, 'add-on on a stay of the own kos', 'ok:1', zz.att(u, zz.sk_ins('lease_addons', null, null, 'l' || a)));
    perform zz.chk('insert ' || who, 'add-on on a stay of the other kos', '^err:42501', zz.att(u, zz.sk_ins('lease_addons', null, null, 'l' || b)));
    perform zz.eq('insert ' || who, 'bill in the own kos', 'ok:1', zz.att(u, zz.sk_ins('invoices', 'k' || a, null, 'l' || a)));
    perform zz.chk('insert ' || who, 'bill in the other kos', '^err:42501', zz.att(u, zz.sk_ins('invoices', 'k' || b, null, 'l' || b)));
    perform zz.chk('insert ' || who, 'bill said to be of the own kos, stay of the other', '^err:42501', zz.att(u, zz.sk_ins('invoices', 'k' || a, null, 'l' || b)));
    perform zz.eq('insert ' || who, 'payment in the own kos', 'ok:1', zz.att(u, zz.sk_ins('payments', 'k' || a, null, 'l' || a, 'i' || a)));
    perform zz.eq('insert ' || who, 'payment in the own kos that names only the bill', 'ok:1', zz.att(u, zz.sk_ins('payments', 'k' || a, null, null, 'i' || a)));
    perform zz.eq('insert ' || who, 'deposit in the own kos', 'ok:1', zz.att(u, zz.sk_ins('payments', 'k' || a, null, 'l' || a)));
    perform zz.chk('insert ' || who, 'payment in the other kos', '^err:42501', zz.att(u, zz.sk_ins('payments', 'k' || b, null, 'l' || b, 'i' || b)));
    perform zz.chk('insert ' || who, 'payment said to be of the own kos, bill and stay of the other', '^err:42501', zz.att(u, zz.sk_ins('payments', 'k' || a, null, 'l' || b, 'i' || b)));
    perform zz.chk('insert ' || who, 'payment said to be of the own kos, bill of the other', '^err:42501', zz.att(u, zz.sk_ins('payments', 'k' || a, null, null, 'i' || b)));
    perform zz.chk('insert ' || who, 'deposit said to be of the own kos, stay of the other', '^err:42501', zz.att(u, zz.sk_ins('payments', 'k' || a, null, 'l' || b)));
    perform zz.eq('insert ' || who, 'expense of the own kos', 'ok:1', zz.att(u, zz.sk_ins('expenses', 'k' || a)));
    perform zz.eq('insert ' || who, 'refund in the own kos', 'ok:1', zz.att(u, zz.sk_ins('expenses', 'k' || a, null, 'l' || a)));
    perform zz.chk('insert ' || who, 'expense of the other kos', '^err:42501', zz.att(u, zz.sk_ins('expenses', 'k' || b)));
    perform zz.chk('insert ' || who, 'expense without a kos (Bersama)', '^err:42501', zz.att(u, zz.sk_ins('expenses', null)));
    perform zz.chk('insert ' || who, 'refund said to be of the own kos, stay of the other', '^err:42501', zz.att(u, zz.sk_ins('expenses', 'k' || a, null, 'l' || b)));
    perform zz.eq('insert ' || who, 'waitlist entry of the own kos', 'ok:1', zz.att(u, zz.sk_ins('waitlist', 'k' || a)));
    perform zz.chk('insert ' || who, 'waitlist entry of the other kos', '^err:42501', zz.att(u, zz.sk_ins('waitlist', 'k' || b)));
    perform zz.chk('insert ' || who, 'waitlist entry without a kos (Kos mana saja)', '^err:42501', zz.att(u, zz.sk_ins('waitlist', null)));
    perform zz.chk('insert ' || who, 'room: staff may not, as before', '^err:42501', zz.att(u, zz.sk_ins('rooms', 'k' || a)));

    -- updates
    foreach t in array array['tenants', 'leases', 'waitlist'] loop
      perform zz.eq('update ' || who, t || ': a row of the own kos', 'ok:1', zz.att(u, format('update public.%I set notes = ''uji'' where id = %L', t, zz.id(left(t, 1) || a))));
      perform zz.eq('update ' || who, t || ': a row of the other kos', 'ok:0', zz.att(u, format('update public.%I set notes = ''uji'' where id = %L', t, zz.id(left(t, 1) || b))));
      perform zz.eq('update ' || who, t || ': pulling a row of the other kos into the own one', 'ok:0', zz.att(u, format('update public.%I set property_id = %L where id = %L', t, zz.id('k' || a), zz.id(left(t, 1) || b))));
      perform zz.chk('update ' || who, t || ': moving an own row to the other kos', '^err:42501', zz.att(u, format('update public.%I set property_id = %L where id = %L', t, zz.id('k' || b), zz.id(left(t, 1) || a))));
    end loop;
    perform zz.chk('update ' || who, 'stay: moved to a room of the other kos', '^err:42501', zz.att(u, format('update public.leases set room_id = %L where id = %L', zz.id('f' || b), zz.id('l' || a))));
    perform zz.chk('update ' || who, 'stay: moved to the other kos, room and all', '^err:42501', zz.att(u, format('update public.leases set room_id = %L, property_id = %L where id = %L', zz.id('f' || b), zz.id('k' || b), zz.id('l' || a))));
    perform zz.eq('update ' || who, 'stay: moved to another room of the own kos', 'ok:1', zz.att(u, format('update public.leases set room_id = %L where id = %L', zz.id('f' || a), zz.id('l' || a))));
    perform zz.eq('update ' || who, 'stay: checked out in the own kos', 'ok:1', zz.att(u, format('update public.leases set status = ''ended'', checkout_date = %L, end_date = %L where id = %L', zz.sk_d(0), zz.sk_d(-1), zz.id('l' || a))));
    perform zz.eq('update ' || who, 'tenant without a kos may be changed', 'ok:1', zz.att(u, format('update public.tenants set notes = ''uji'' where id = %L', zz.id('t0'))));
    perform zz.eq('update ' || who, '... and given the own kos', 'ok:1', zz.att(u, format('update public.tenants set property_id = %L where id = %L', zz.id('k' || a), zz.id('t0'))));
    perform zz.chk('update ' || who, '... not the other', '^err:42501', zz.att(u, format('update public.tenants set property_id = %L where id = %L', zz.id('k' || b), zz.id('t0'))));
    perform zz.eq('update ' || who, 'waitlist entry for any kos: not hers to change', 'ok:0', zz.att(u, format('update public.waitlist set property_id = %L where id = %L', zz.id('k' || a), zz.id('w0'))));
    perform zz.chk('update ' || who, 'waitlist entry of the own kos opened to any kos', '^err:42501', zz.att(u, format('update public.waitlist set property_id = null where id = %L', zz.id('w' || a))));
    perform zz.eq('update ' || who, 'add-on of the own kos', 'ok:1', zz.att(u, format('update public.lease_addons set amount = 1 where id = %L', zz.id('a' || a))));
    perform zz.eq('update ' || who, 'add-on of the other kos', 'ok:0', zz.att(u, format('update public.lease_addons set amount = 1 where id = %L', zz.id('a' || b))));
    perform zz.eq('update ' || who, 'add-on of the other kos pulled over', 'ok:0', zz.att(u, format('update public.lease_addons set lease_id = %L where id = %L', zz.id('l' || a), zz.id('a' || b))));
    perform zz.chk('update ' || who, 'add-on moved to a stay of the other kos', '^err:42501', zz.att(u, format('update public.lease_addons set lease_id = %L where id = %L', zz.id('l' || b), zz.id('a' || a))));
    -- deletes: of these tables staff may delete add-ons and tenants only
    foreach t in array array['rooms', 'leases', 'invoices', 'payments', 'expenses', 'waitlist'] loop
      perform zz.eq('delete ' || who, t || ': nothing, as before', 'ok:0', zz.att(u, format('delete from public.%I where org_id = %L', t, zz.id('org'))));
    end loop;
  end loop;

  -- what only a corrector, or only staff without "Hanya input", may do
  foreach t in array array['invoices', 'payments'] loop
    perform zz.eq('update bibi', t || ': a correction in kos 1', 'ok:1', zz.att(zz.id('bibi'), format('update public.%I set notes = ''uji'' where id = %L', t, zz.id(left(t, 1) || '1'))));
    perform zz.eq('update bibi', t || ': a correction in kos 2', 'ok:0', zz.att(zz.id('bibi'), format('update public.%I set notes = ''uji'' where id = %L', t, zz.id(left(t, 1) || '2'))));
    perform zz.eq('update bibi', t || ': pulled from kos 2', 'ok:0', zz.att(zz.id('bibi'), format('update public.%I set property_id = %L where id = %L', t, zz.id('k1'), zz.id(left(t, 1) || '2'))));
    perform zz.chk('update bibi', t || ': moved to kos 2', '^err:', zz.att(zz.id('bibi'), format('update public.%I set property_id = %L where id = %L', t, zz.id('k2'), zz.id(left(t, 1) || '1'))));
  end loop;
  perform zz.eq('update pic2', 'room of the own kos', 'ok:1', zz.att(zz.id('pic2'), format('update public.rooms set notes = ''uji'' where id = %L', zz.id('r2'))));
  perform zz.eq('update pic2', 'room of the other kos', 'ok:0', zz.att(zz.id('pic2'), format('update public.rooms set notes = ''uji'' where id = %L', zz.id('r1'))));
  perform zz.eq('update pic2', 'room of the other kos pulled over', 'ok:0', zz.att(zz.id('pic2'), format('update public.rooms set property_id = %L where id = %L', zz.id('k2'), zz.id('r1'))));
  perform zz.chk('update pic2', 'room moved to the other kos', '^err:42501', zz.att(zz.id('pic2'), format('update public.rooms set property_id = %L where id = %L', zz.id('k1'), zz.id('r2'))));
  perform zz.eq('delete pic2', 'add-on of the own kos', 'ok:1', zz.att(zz.id('pic2'), format('delete from public.lease_addons where id = %L', zz.id('a2'))));
  perform zz.eq('delete pic2', 'add-on of the other kos', 'ok:0', zz.att(zz.id('pic2'), format('delete from public.lease_addons where id = %L', zz.id('a1'))));
  perform zz.eq('delete pic2', 'add-ons without a filter: only the own kos', 'ok:1', zz.att(zz.id('pic2'), 'delete from public.lease_addons'));
  perform zz.eq('delete bibi', 'input-only still deletes no add-on', 'ok:0', zz.att(zz.id('bibi'), 'delete from public.lease_addons'));

  -- everybody else: both kos, and rows without a kos, exactly as before
  foreach who in array array['staff', 'admin', 'owner'] loop
    u := zz.id(who);
    for n in 1..2 loop
      a := n::text;
      perform zz.eq('unchanged ' || who, 'records everything in kos ' || a, 'ok:1,ok:1,ok:1,ok:1,ok:1,ok:1,ok:1', concat_ws(',',
        zz.att(u, zz.sk_ins('tenants', 'k' || a)), zz.att(u, zz.sk_ins('leases', 'k' || a, 'f' || a)), zz.att(u, zz.sk_ins('lease_addons', null, null, 'l' || a)),
        zz.att(u, zz.sk_ins('invoices', 'k' || a, null, 'l' || a)), zz.att(u, zz.sk_ins('payments', 'k' || a, null, 'l' || a, 'i' || a)),
        zz.att(u, zz.sk_ins('expenses', 'k' || a)), zz.att(u, zz.sk_ins('waitlist', 'k' || a))));
      perform zz.eq('unchanged ' || who, 'changes room, tenant, stay, add-on and waitlist of kos ' || a, 'ok:1,ok:1,ok:1,ok:1,ok:1', concat_ws(',',
        zz.att(u, format('update public.rooms set notes = ''uji'' where id = %L', zz.id('r' || a))), zz.att(u, format('update public.tenants set notes = ''uji'' where id = %L', zz.id('t' || a))),
        zz.att(u, format('update public.leases set notes = ''uji'' where id = %L', zz.id('l' || a))), zz.att(u, format('update public.lease_addons set amount = 1 where id = %L', zz.id('a' || a))),
        zz.att(u, format('update public.waitlist set notes = ''uji'' where id = %L', zz.id('w' || a)))));
    end loop;
    perform zz.eq('unchanged ' || who, 'records without a kos, and moves rows between kos', 'ok:1,ok:1,ok:1,ok:1,ok:1', concat_ws(',',
      zz.att(u, zz.sk_ins('expenses', null)), zz.att(u, zz.sk_ins('waitlist', null)),
      zz.att(u, format('update public.leases set property_id = %L, room_id = %L where id = %L', zz.id('k2'), zz.id('f2'), zz.id('l1'))),
      zz.att(u, format('update public.waitlist set property_id = null where id = %L', zz.id('w1'))),
      zz.att(u, format('update public.tenants set property_id = %L where id = %L', zz.id('k2'), zz.id('t1')))));
    perform zz.eq('unchanged ' || who, 'deletes money rows only as owner/admin', case when who = 'staff' then 'ok:0,ok:0,ok:0' else 'ok:1,ok:1,ok:1' end, concat_ws(',',
      zz.att(u, format('delete from public.payments where id = %L', zz.id('p1'))), zz.att(u, format('delete from public.expenses where id = %L', zz.id('x2'))),
      zz.att(u, format('delete from public.waitlist where id = %L', zz.id('w2')))));
  end loop;
end $$;

-- The policies for what only owners/admins may do today (rooms insert/delete, expenses update, the other deletes) hold on
-- their own: with the ordinary policies opened to every member, a tied member is still kept to the own kos.
do $$
declare t text; c text;
begin
  foreach t in array array['rooms', 'leases', 'invoices', 'payments', 'expenses', 'waitlist'] loop
    execute format('create policy zz_open_i on public.%I for insert with check (true)', t);
    execute format('create policy zz_open_u on public.%I for update using (true) with check (true)', t);
    execute format('create policy zz_open_d on public.%I for delete using (true)', t);
  end loop;
  perform zz.eq('opened', 'room added to the own kos', 'ok:1', zz.att(zz.id('pic2'), zz.sk_ins('rooms', 'k2')));
  perform zz.chk('opened', 'room added to the other kos', '^err:42501', zz.att(zz.id('pic2'), zz.sk_ins('rooms', 'k1')));
  perform zz.eq('opened', 'expense of the own kos changed', 'ok:1', zz.att(zz.id('pic2'), format('update public.expenses set amount = 1 where id = %L', zz.id('x2'))));
  perform zz.eq('opened', 'expense of the other kos', 'ok:0', zz.att(zz.id('pic2'), format('update public.expenses set amount = 1 where id = %L', zz.id('x1'))));
  perform zz.eq('opened', 'expense of no kos', 'ok:0', zz.att(zz.id('pic2'), format('update public.expenses set amount = 1 where id = %L', zz.id('x0'))));
  perform zz.chk('opened', 'expense moved to the other kos', '^err:42501', zz.att(zz.id('pic2'), format('update public.expenses set property_id = %L where id = %L', zz.id('k1'), zz.id('x2'))));
  perform zz.chk('opened', 'expense made Bersama', '^err:42501', zz.att(zz.id('pic2'), format('update public.expenses set property_id = null where id = %L', zz.id('x2'))));
  perform zz.chk('opened', 'expense pointed at a stay of the other kos', '^err:42501', zz.att(zz.id('pic2'), format('update public.expenses set lease_id = %L where id = %L', zz.id('l1'), zz.id('x2'))));
  foreach c in array array['payments:p', 'expenses:x', 'waitlist:w'] loop
    t := split_part(c, ':', 1);
    perform zz.eq('opened', t || ': a row of the own kos deleted', 'ok:1', zz.att(zz.id('pic2'), format('delete from public.%I where id = %L', t, zz.id(split_part(c, ':', 2) || '2'))));
  end loop;
  foreach c in array array['rooms:f', 'leases:c', 'invoices:j', 'payments:p', 'expenses:x', 'waitlist:w'] loop
    t := split_part(c, ':', 1);
    perform zz.eq('opened', t || ': a row of the other kos not deleted', 'ok:0', zz.att(zz.id('pic2'), format('delete from public.%I where id = %L', t, zz.id(split_part(c, ':', 2) || '1'))));
  end loop;
  foreach t in array array['rooms', 'leases', 'invoices', 'payments', 'expenses', 'waitlist'] loop
    execute format('drop policy zz_open_i on public.%I', t);
    execute format('drop policy zz_open_u on public.%I', t);
    execute format('drop policy zz_open_d on public.%I', t);
  end loop;
end $$;

-- the RPCs
do $$
declare
  b uuid := zz.id('bibi'); s0 text := zz.sk_state(); u text;
  redate text := 'select public.redate_lease(%L, %L, %L, %L, jsonb_build_array(jsonb_build_object(''id'', %L, ''period_start'', %L, ''period_end'', %L, ''due_date'', %L)))';
begin
  perform zz.chk('rpc', 'redate_lease in kos 2', '^err:P0001:Sewa tidak ditemukan\.$', zz.att(b, format(redate, zz.id('l2'), zz.sk_d(-1), zz.sk_d(-2), zz.sk_d(2), zz.id('i2'), zz.sk_d(-2), zz.sk_d(2), zz.sk_d(-2)), true));
  perform zz.chk('rpc', 'revise_checkout in kos 2', '^err:P0001:Sewa tidak ditemukan\.$', zz.att(b, format('select public.revise_checkout(%L, %L, %L)', zz.id('e2'), zz.sk_d(-15), zz.sk_d(-16)), true));
  perform zz.chk('rpc', 'cancel_mistaken_checkin in kos 2', '^err:P0001:Sewa tidak ditemukan\.$', zz.att(b, format('select public.cancel_mistaken_checkin(%L, %L)', zz.id('c2'), zz.sk_d(20)), true));
  perform zz.chk('rpc', '... the same answer as for a stay that does not exist', '^err:P0001:Sewa tidak ditemukan\.$', zz.att(b, format('select public.cancel_mistaken_checkin(%L, %L)', gen_random_uuid(), zz.sk_d(20))));
  perform zz.chk('rpc', 'recalc_invoice_status in kos 2', '^err:P0001:Tidak memiliki akses\.$', zz.att(b, format('select public.recalc_invoice_status(%L)', zz.id('i2')), true));
  perform zz.eq('rpc', 'nothing was changed', s0, zz.sk_state());
  perform zz.eq('rpc', 'redate_lease in kos 1', 'ok:1', zz.att(b, format(redate, zz.id('l1'), zz.sk_d(-1), zz.sk_d(-2), zz.sk_d(2), zz.id('i1'), zz.sk_d(-2), zz.sk_d(2), zz.sk_d(-2))));
  perform zz.eq('rpc', 'revise_checkout in kos 1', 'ok:1', zz.att(b, format('select public.revise_checkout(%L, %L, %L)', zz.id('e1'), zz.sk_d(-15), zz.sk_d(-16))));
  perform zz.chk('rpc', 'cancel_mistaken_checkin in kos 1', '^val:.*payments_kept', zz.val(b, format('select public.cancel_mistaken_checkin(%L, %L)', zz.id('c1'), zz.sk_d(20))));
  perform zz.eq('rpc', 'recalc_invoice_status in kos 1', 'ok:1', zz.att(b, format('select public.recalc_invoice_status(%L)', zz.id('i1'))));
  foreach u in array array['staff', 'admin', 'owner'] loop
    perform zz.eq('rpc', u || ' recalculates in both kos', 'ok:1,ok:1', zz.att(zz.id(u), format('select public.recalc_invoice_status(%L)', zz.id('i1'))) || ',' || zz.att(zz.id(u), format('select public.recalc_invoice_status(%L)', zz.id('i2'))));
  end loop;
  perform zz.chk('rpc', 'an admin cancels a mistaken check-in in kos 2', '^val:.*payments_kept', zz.val(zz.id('admin'), format('select public.cancel_mistaken_checkin(%L, %L)', zz.id('c2'), zz.sk_d(20))));
  -- a payment she records still moves the status of the bill (recalc_invoice_status runs inside the trigger, as her)
  perform zz.eq('rpc', 'a payment in kos 1 is recorded', 'ok:1', zz.att(b, format(
    'insert into public.payments (org_id, property_id, invoice_id, lease_id, amount, paid_at, proof_path) values (%L, %L, %L, %L, 300000, %L, %L)',
    zz.id('org'), zz.id('k1'), zz.id('i1'), zz.id('l1'), zz.sk_d(0), zz.id('org') || '/bukti/lunas.jpg'), true));
  perform zz.eq('rpc', '... and its bill is paid', 'paid', (select status from public.invoices where id = zz.id('i1')));
end $$;

-- A stay of kos 1 whose bill is stored under kos 2 (no screen makes one; an import could): a correction moves or voids both
-- or nothing, and the bill of kos 2 is not hers. Who has no limit corrects it as before.
do $$
declare
  b uuid := zz.id('bibi'); s0 text; r text;
  redate text := format('select public.redate_lease(%L, %L, %L, %L, jsonb_build_array(jsonb_build_object(''id'', %L, ''period_start'', %L, ''period_end'', %L, ''due_date'', %L)))',
    zz.id('l1'), zz.sk_d(-1), zz.sk_d(-2), zz.sk_d(2), zz.id('i1'), zz.sk_d(-2), zz.sk_d(2), zz.sk_d(-2));
  cancel text := format('select public.cancel_mistaken_checkin(%L, %L)', zz.id('c1'), zz.sk_d(20));
begin
  update public.invoices set property_id = zz.id('k2') where id = zz.id('i1');
  insert into public.invoices (org_id, property_id, lease_id, invoice_number, period_type, period_start, period_end, base_amount, total_amount, due_date)
    values (zz.id('org'), zz.id('k2'), zz.id('c1'), 'INV-40-LAIN', 'daily', zz.sk_d(20), zz.sk_d(21), 200000, 200000, zz.sk_d(20));
  s0 := zz.sk_state();
  perform zz.chk('bill elsewhere', 'redate_lease does not move the stay without its bill', 'tercatat di kos lain', zz.att(b, redate, true));
  perform zz.chk('bill elsewhere', 'cancel_mistaken_checkin does not void a bill of kos 2', 'tercatat di kos lain', zz.val(b, cancel, true));
  perform zz.eq('bill elsewhere', 'nothing was changed', s0, zz.sk_state());
  perform zz.eq('bill elsewhere', 'an admin moves both', 'ok:1', zz.att(zz.id('admin'), redate));
  perform zz.chk('bill elsewhere', 'an admin cancels, and the bill is void', '"invoices_voided": 1', zz.val(zz.id('admin'), cancel));
  delete from public.invoices where invoice_number = 'INV-40-LAIN';
  update public.invoices set property_id = zz.id('k1') where id = zz.id('i1');

  -- a waitlist entry says which stay it became: that stay is of the own kos too
  r := 'update public.waitlist set status = ''booked'', lease_id = %L where id = %L';
  perform zz.eq('waitlist stay', 'an entry of the own kos that got a room there', 'ok:1', zz.att(b, format(r, zz.id('l1'), zz.id('w1'))));
  perform zz.chk('waitlist stay', 'an entry pointed at a stay of the other kos', '^err:42501', zz.att(b, format(r, zz.id('l2'), zz.id('w1'))));
  perform zz.eq('waitlist stay', 'without a limit, as before', 'ok:1', zz.att(zz.id('staff'), format(r, zz.id('l2'), zz.id('w1'))));
end $$;

-- codes with a kos
create or replace function zz.sk_invite(p_user text, p_role text, p_kos uuid, p_label text default 'uji') returns text language sql as $$
  select zz.val(zz.id(p_user), format('select code from public.create_invitation_for_kos(%L, %L, %L, %L, %L, %L)', zz.id('org'), p_role, p_label, p_role = 'staff', false, p_kos), true);
$$;
do $$
declare r text; org uuid := zz.id('org');
begin
  r := zz.sk_invite('owner', 'staff', zz.id('k2'), 'kos dua');
  perform zz.chk('code', 'the owner makes a code for kos 2', '^val:[A-Z0-9]{8}$', r);
  perform zz.eq('code', 'the row keeps the kos', zz.id('k2')::text, (select property_id::text from public.invitations where label = 'kos dua'));
  perform zz.join(zz.id('pic2'), substr(r, 5));
  perform zz.join(zz.id('staff'), substr(r, 5));
  perform zz.join(zz.id('admin'), substr(r, 5));
  perform zz.join(zz.id('bibi'), substr(r, 5));
  perform zz.eq('code', 'members who enter it stay as they are', 'staff|false|false|semua/admin|false|false|semua/staff|true|true|k1',
    zz.sk_member('staff') || '/' || zz.sk_member('admin') || '/' || zz.sk_member('bibi'));
  perform zz.eq('code', 'the code still waits for whom it was made', 'val:' || org, zz.join(zz.id('new1'), substr(r, 5)));
  perform zz.eq('code', 'who is tied to kos 2 from the first moment', 'staff|true|false|k2', zz.sk_member('new1'));
  perform zz.eq('code', '... and sees it only', 'val:Kos Dua', zz.val(zz.id('new1'), 'select string_agg(name, '','') from public.properties'));
  perform zz.chk('code', 'an admin may make one too', '^val:[A-Z0-9]{8}$', zz.sk_invite('admin', 'staff', zz.id('k1')));
  perform zz.chk('code', 'without a kos it is an ordinary staff code', '^val:[A-Z0-9]{8}$', zz.sk_invite('owner', 'staff', null));
  perform zz.chk('code', 'an admin code with a kos is refused', 'Hanya staf yang bisa dibatasi ke satu kos\.', zz.sk_invite('owner', 'admin', zz.id('k1')));
  perform zz.chk('code', 'an admin code without one is made', '^val:[A-Z0-9]{8}$', zz.sk_invite('owner', 'admin', null));
  perform zz.chk('code', 'a kos of another organisation is refused', 'Kos tidak ditemukan\.', zz.sk_invite('owner', 'staff', zz.id('k9')));
  perform zz.chk('code', 'staff cannot make a code', 'Hanya pemilik/admin', zz.sk_invite('staff', 'staff', zz.id('k1')));
  perform zz.chk('code', 'a tied member cannot make a code', 'Hanya pemilik/admin', zz.sk_invite('bibi', 'staff', zz.id('k1')));
  perform zz.chk('code', 'anon cannot call it', '^err:42501', zz.att(null, format('select code from public.create_invitation_for_kos(%L, ''staff'', null, false, false, null)', org)));
  -- the older calls
  perform zz.join(zz.id('new2'), zz.invite('old3', zz.id('owner'), org, 'staff', 'lama tiga'));
  perform zz.eq('code', 'create_invitation gives every kos', 'staff|false|false|semua', zz.sk_member('new2'));
  r := zz.val(zz.id('owner'), format('select code from public.create_invitation_with_access(%L, ''staff'', ''lama lima'', true, true)', org), true);
  perform zz.join(zz.id('stranger'), substr(r, 5));
  perform zz.eq('code', 'create_invitation_with_access too, with its two choices', 'staff|true|true|semua', zz.sk_member('stranger'));
  perform zz.att(zz.id('owner'), 'update public.invitations set property_id = null', true);
  perform zz.ok('code', 'a waiting code cannot be opened to every kos by an update', exists (select 1 from public.invitations where accepted_at is null and property_id is not null));
end $$;

-- deleting a kos, changing roles, lifting the limit
do $$
declare org uuid := zz.id('org'); o uuid := zz.id('owner'); r text; del text := format('delete from public.properties where id = %L', zz.id('k3'));
begin
  insert into public.properties (id, org_id, name) values (zz.id('k3'), org, 'Kos Kosong');
  perform zz.eq('delete kos', 'an empty kos nobody is tied to can go', 'ok:1', zz.att(o, del));
  r := zz.sk_invite('owner', 'staff', zz.id('k3'), 'kos tiga');
  perform zz.chk('delete kos', 'refused while a code for it waits', '^err:23503:.*invitations_property_fkey', zz.att(o, del));
  update public.invitations set expires_at = now() - interval '5 minutes' where label = 'kos tiga';
  perform zz.chk('delete kos', 'a code that expired a moment ago still holds it', '^err:23503', zz.att(o, del));
  update public.invitations set expires_at = now() - interval '2 hours' where label = 'kos tiga';
  perform zz.eq('delete kos', 'a code long expired does not', 'ok:1', zz.att(o, del));
  update public.invitations set expires_at = now() + interval '1 day' where label = 'kos tiga';
  perform zz.val(o, format('select public.remove_member(%L, %L)', org, zz.id('new1')), true);
  perform zz.eq('delete kos', 'someone joins with that code', 'val:' || org, zz.join(zz.id('new1'), substr(r, 5)));
  perform zz.chk('delete kos', 'refused while a member is tied to it', '^err:23503:.*organization_members_property_fkey', zz.att(o, del));
  perform zz.eq('delete kos', '... who still has the kos', 'staff|true|false|k3', zz.sk_member('new1'));
  perform zz.eq('delete kos', 'the member is given another kos', 'ok:1', zz.sk_tie('owner', 'new1', zz.id('k1'), true));
  perform zz.eq('delete kos', 'then it can go: the used code does not hold it', 'ok:1', zz.att(o, del, true));
  perform zz.eq('delete kos', 'the member is tied as before', 'staff|true|false|k1', zz.sk_member('new1'));
  perform zz.eq('delete kos', 'the other codes keep their kos', 'k1,k2', (select string_agg(distinct k.k, ',') from public.invitations i join zz.ids k on k.v = i.property_id));

  perform zz.val(o, format('select public.set_member_role(%L, %L, ''admin'')', org, zz.id('new1')), true);
  perform zz.eq('role', 'a promotion clears the kos', 'admin|false|false|semua', zz.sk_member('new1'));
  perform zz.val(o, format('select public.set_member_role(%L, %L, ''staff'')', org, zz.id('new1')), true);
  perform zz.eq('role', 'back to staff: every kos until tied again', 'staff|false|false|semua', zz.sk_member('new1'));
  perform zz.val(o, format('select public.set_member_role(%L, %L, ''staff'')', org, zz.id('bibi')), true);
  perform zz.eq('role', 'staff to staff keeps the kos', 'staff|true|true|k1', zz.sk_member('bibi'));

  perform zz.eq('lift', 'the owner opens every kos to pic2 again', 'ok:1', zz.sk_tie('owner', 'pic2', null, true));
  perform zz.eq('lift', 'pic2 has no limit', 'staff|false|false|semua', zz.sk_member('pic2'));
  perform zz.eq('lift', '... sees both kos', 'val:2', zz.val(zz.id('pic2'), 'select count(*) from public.properties'));
  perform zz.eq('lift', '... and records in kos 1', 'ok:1', zz.att(zz.id('pic2'), zz.sk_ins('leases', 'k1', 'f1')));
  perform zz.eq('lift', 'and is tied to kos 2 again', 'ok:1', zz.sk_tie('owner', 'pic2', zz.id('k2'), true));
end $$;

-- Two phones. (1) The owner moves a stay to kos 2 while bibi's cancel_mistaken_checkin waits for it: she gets "not found".
-- (2) An admin demoted while his set_member_property waits for the organisation lock changes nothing.
create or replace function zz.sk_result(p_name text) returns text language plpgsql as $$
declare r text;
begin
  select t.r into r from zz.dblink_get_result(p_name) as t(r text);
  return 'val:' || coalesce(r, 'NULL');
exception when others then return 'err:' || sqlerrm;
end $$;
select zz.dbl_open('s1', zz.id('owner'));
insert into zz.ids select 'pid_s2', ('00000000-0000-0000-0000-' || lpad(zz.dbl_open('s2', zz.id('bibi'))::text, 12, '0'))::uuid;
select zz.dblink_exec('s1', 'begin');
select zz.dblink_exec('s1', format('update public.leases set property_id = %L, room_id = %L where id = %L', zz.id('k2'), zz.id('f2'), zz.id('c1')));
select zz.dblink_send_query('s2', format('select public.cancel_mistaken_checkin(%L, %L)::text', zz.id('c1'), zz.sk_d(20)));
select zz.eq('race', 'her call waits for the move', 'Lock', zz.wait_for_lock((select right(v::text, 12)::int from zz.ids where k = 'pid_s2')));
select zz.dblink_exec('s1', 'commit');
select zz.chk('race', 'the stay that left her kos meanwhile is not found', 'Sewa tidak ditemukan', zz.sk_result('s2'));
select zz.eq('race', 'and still stands', 'active', (select status from public.leases where id = zz.id('c1')));
select zz.dblink_disconnect('s2');
insert into zz.ids select 'pid_s3', ('00000000-0000-0000-0000-' || lpad(zz.dbl_open('s3', zz.id('admin'))::text, 12, '0'))::uuid;
select zz.dblink_exec('s1', 'begin');
select * from zz.dblink('s1', format('select public.set_member_role(%L, %L, ''staff'')::text', zz.id('org'), zz.id('admin'))) as t(r text);
select zz.dblink_send_query('s3', format('select public.set_member_property(%L, %L, null)::text', zz.id('org'), zz.id('bibi')));
select zz.eq('race', 'the admin''s call waits for the role change', 'Lock', zz.wait_for_lock((select right(v::text, 12)::int from zz.ids where k = 'pid_s3')));
select zz.dblink_exec('s1', 'commit');
select zz.chk('race', 'a call that waited for the caller''s demotion is refused', 'Hanya pemilik/admin', zz.sk_result('s3'));
select zz.eq('race', 'bibi stays tied to kos 1', 'staff|true|true|k1', zz.sk_member('bibi'));
select zz.dblink_disconnect('s3');
-- (3) The owner holds a stay of kos 2 while the correction of bibi, without a limit at that moment, waits for it; she is
-- tied to kos 1 meanwhile. She must not be told that it was saved.
create or replace function zz.sk_tied_while_waiting(p_stay uuid, p_sql text) returns text language plpgsql as $$
begin
  perform zz.dblink_exec('s1', 'begin');
  perform zz.dblink_exec('s1', format('update public.leases set notes = ''pemilik'' where id = %L', p_stay));
  perform zz.dblink_send_query('s4', p_sql);
  return zz.wait_for_lock((select right(v::text, 12)::int from zz.ids where k = 'pid_s4'));
end $$;
insert into zz.ids select 'pid_s4', ('00000000-0000-0000-0000-' || lpad(zz.dbl_open('s4', zz.id('bibi'))::text, 12, '0'))::uuid;
select zz.sk_tie('owner', 'bibi', null, true);
select zz.eq('race', 'revise_checkout waits', 'Lock', zz.sk_tied_while_waiting(zz.id('e2'), format('select public.revise_checkout(%L, %L, %L)::text', zz.id('e2'), zz.sk_d(-15), zz.sk_d(-16))));
select zz.sk_tie('owner', 'bibi', zz.id('k1'), true);
select zz.dblink_exec('s1', 'commit');
select zz.chk('race', 'revise_checkout: tied while waiting, refused', 'Sewa tidak ditemukan', zz.sk_result('s4'));
select * from zz.dblink_get_result('s4') as t(r text); -- the connection is free again
select zz.eq('race', '... and the day stands', zz.sk_d(-15)::text, (select checkout_date::text from public.leases where id = zz.id('e2')));
select zz.sk_tie('owner', 'bibi', null, true);
select zz.eq('race', 'redate_lease waits', 'Lock', zz.sk_tied_while_waiting(zz.id('l2'), format(
  'select public.redate_lease(%L, %L, %L, %L, jsonb_build_array(jsonb_build_object(''id'', %L, ''period_start'', %L, ''period_end'', %L, ''due_date'', %L)))::text',
  zz.id('l2'), zz.sk_d(-1), zz.sk_d(-2), zz.sk_d(2), zz.id('i2'), zz.sk_d(-2), zz.sk_d(2), zz.sk_d(-2))));
select zz.sk_tie('owner', 'bibi', zz.id('k1'), true);
select zz.dblink_exec('s1', 'commit');
select zz.chk('race', 'redate_lease: tied while waiting, refused', 'Sewa tidak ditemukan', zz.sk_result('s4'));
select zz.eq('race', '... and stay and bill stand', zz.sk_d(-1) || '/' || zz.sk_d(-1),
  (select l.start_date || '/' || i.period_start from public.leases l join public.invoices i on i.id = zz.id('i2') where l.id = zz.id('l2')));
select zz.dblink_disconnect('s1');
select zz.dblink_disconnect('s4');
-- (4) Somebody joins with a code for a kos that is being deleted. A lock on the organisation holds the join after it took
-- the code; the deletion is refused and the join goes through: neither ends in a deadlock.
insert into public.properties (id, org_id, name) values (zz.id('k3'), zz.id('org'), 'Kos Tiga');
select zz.user('new3', 'aaaaaaaa-4040-0000-0000-00000000000a', 'new3@satukos.test');
insert into zz.ids select 'pid_s5', ('00000000-0000-0000-0000-' || lpad(zz.dbl_open('s5', zz.id('new3'))::text, 12, '0'))::uuid;
insert into zz.ids select 'pid_s6', ('00000000-0000-0000-0000-' || lpad(zz.dbl_open('s6', zz.id('owner'))::text, 12, '0'))::uuid;
select zz.dblink_connect('s7', format('dbname=%s user=%s port=%s', current_database(), current_user, current_setting('port')));
create table zz.sk_code as select substr(zz.sk_invite('owner', 'staff', zz.id('k3'), 'kos tiga lagi'), 5) as c;
select zz.dblink_exec('s7', 'begin');
select * from zz.dblink('s7', format('select id::text from public.organizations where id = %L for update', zz.id('org'))) as t(r text);
select zz.dblink_send_query('s5', format('select public.join_with_code(%L)::text', c)) from zz.sk_code;
select zz.eq('race', 'the join waits, holding the code', 'Lock', zz.wait_for_lock((select right(v::text, 12)::int from zz.ids where k = 'pid_s5')));
select zz.dblink_send_query('s6', format('delete from public.properties where id = %L returning name', zz.id('k3')));
select zz.ok('race', 'the deletion is sent', zz.wait_for_lock((select right(v::text, 12)::int from zz.ids where k = 'pid_s6')) is not null);
select zz.dblink_exec('s7', 'commit');
select zz.eq('race', 'the join goes through', 'val:' || zz.id('org'), zz.sk_result('s5'));
select zz.chk('race', 'the kos is still held', '^err:.*violates foreign key constraint', zz.sk_result('s6'));
select zz.eq('race', 'the new member is tied to it', 'staff|true|false|k3', zz.sk_member('new3'));
select zz.dblink_disconnect(c) from unnest(array['s5', 's6', 's7']) as c;
drop table zz.sk_code;

-- schema.sql once more over tied members and codes: nothing is lost or opened
create table zz.sk_before as select zz.sk_state() as s, (select count(*) from public.invitations where property_id is not null) as codes;
\ir ../schema.sql
do $$
begin
  perform zz.eq('reapply', 'members, codes and data unchanged', (select s || codes from zz.sk_before),
    zz.sk_state() || (select count(*) from public.invitations where property_id is not null));
  perform zz.eq('reapply', 'bibi still sees kos 1 only', 'val:Kos Satu', zz.val(zz.id('bibi'), format('select string_agg(name, '','') from public.properties where org_id = %L', zz.id('org'))));
  perform zz.chk('reapply', 'and still records nothing in kos 2', '^err:42501', zz.att(zz.id('bibi'), zz.sk_ins('leases', 'k2', 'f2')));
end $$;
drop table zz.sk_before;
select zz.check_structure('satu-kos-structure');
