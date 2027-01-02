-- "Hanya input" (organization_members.input_only): a staff member who may only record. The RPC set_member_input_only
-- and who may call it; set_member_role clearing the flag; the RESTRICTIVE policies for an input-only member; and that a
-- normal staff member, admins and owners keep exactly what they had. All data is invented.
\set ON_ERROR_STOP on
select set_config('zz.suite', '35-input-only', false);
select zz.reset_data();

select zz.user('owner', '11111111-3535-0000-0000-000000000001', 'owner@input.test');
select zz.user('admin', '22222222-3535-0000-0000-000000000002', 'admin@input.test');
select zz.user('bibi', '33333333-3535-0000-0000-000000000003', 'bibi@input.test');
select zz.user('staff', '44444444-3535-0000-0000-000000000004', 'staff@input.test');
select zz.user('o2owner', '55555555-3535-0000-0000-000000000005', 'owner2@input.test');
select zz.user('stranger', '66666666-3535-0000-0000-000000000006', 'stranger@input.test');
select zz.su('select public.set_setup_code(''INPUT-ONLY-35'')', true);
select zz.join(zz.id('owner'), 'INPUT-ONLY-35');
insert into zz.ids select 'org', id from public.organizations;
insert into zz.ids values
  ('org2', 'aaaa3500-0000-0000-0000-000000000002'),
  ('prop', 'f3500000-0000-0000-0000-000000000001'), ('room', 'f3500000-0000-0000-0000-000000000002'),
  ('tenant', 'f3500000-0000-0000-0000-000000000003'), ('tenant_free', 'f3500000-0000-0000-0000-000000000004'),
  ('lease', 'f3500000-0000-0000-0000-000000000005'), ('addon', 'f3500000-0000-0000-0000-000000000006'),
  ('e_owner', 'e3500000-0000-0000-0000-000000000001'), ('e_deposit', 'e3500000-0000-0000-0000-000000000002'),
  ('e_rent', 'e3500000-0000-0000-0000-000000000003'), ('e_staff', 'e3500000-0000-0000-0000-000000000004');

do $$
declare org uuid := zz.id('org');
begin
  perform zz.eq('setup', 'admin joins', 'val:' || org, zz.join(zz.id('admin'), zz.invite('admin35', zz.id('owner'), org, 'admin', 'Istri')));
  perform zz.eq('setup', 'bibi joins as staff', 'val:' || org, zz.join(zz.id('bibi'), zz.invite('bibi35', zz.id('owner'), org, 'staff', 'Bibi')));
  perform zz.eq('setup', 'staff joins', 'val:' || org, zz.join(zz.id('staff'), zz.invite('staff35', zz.id('owner'), org, 'staff', 'Penjaga')));
end $$;

insert into public.organizations (id, name, created_by) values (zz.id('org2'), 'Org Dua', zz.id('o2owner'));
insert into public.organization_members (org_id, user_id, email, role) values
  (zz.id('org2'), zz.id('o2owner'), 'owner2@input.test', 'owner'),
  -- the flag is per organisation: bibi is also normal staff of a second one
  (zz.id('org2'), zz.id('bibi'), 'bibi@input.test', 'staff');
insert into public.properties (id, org_id, name) values (zz.id('prop'), zz.id('org'), 'Kos Contoh');
insert into public.rooms (id, org_id, property_id, name, price_daily) values (zz.id('room'), zz.id('org'), zz.id('prop'), 'D1', 100000);
insert into public.tenants (id, org_id, property_id, full_name) values
  (zz.id('tenant'), zz.id('org'), zz.id('prop'), 'Tamu Contoh'), (zz.id('tenant_free'), zz.id('org'), zz.id('prop'), 'Tamu Tanpa Sewa');
insert into public.leases (id, org_id, property_id, room_id, tenant_id, period_type, price_per_period, deposit_amount, start_date, end_date)
values (zz.id('lease'), zz.id('org'), zz.id('prop'), zz.id('room'), zz.id('tenant'), 'daily', 100000, 200000, current_date - 3, current_date + 3);
insert into public.lease_addons (id, org_id, lease_id, name, amount) values (zz.id('addon'), zz.id('org'), zz.id('lease'), 'Extra bed', 100000);
insert into public.history_income (org_id, property_id, source, source_ref, paid_at, amount)
values (zz.id('org'), zz.id('prop'), 'kelolapro', '35-1', '2024-03-05', 1500000);
-- the deposit received: what she gives back is no more than that (38-bibi, section 11)
insert into public.payments (org_id, property_id, lease_id, amount, paid_at, method, kind) values (zz.id('org'), zz.id('prop'), zz.id('lease'), 200000, current_date - 3, 'cash', 'deposit');
insert into public.expenses (id, org_id, property_id, lease_id, category, amount, expense_date, description, created_by) values
  (zz.id('e_owner'), zz.id('org'), zz.id('prop'), null, 'wages', 900000, current_date, 'Gaji', zz.id('owner')),
  (zz.id('e_deposit'), zz.id('org'), zz.id('prop'), zz.id('lease'), 'deposit_refund', 50000, current_date, 'Pengembalian jaminan', zz.id('owner')),
  (zz.id('e_rent'), zz.id('org'), zz.id('prop'), zz.id('lease'), 'rent_refund', 25000, current_date, 'Pengembalian sewa', zz.id('owner')),
  (zz.id('e_staff'), zz.id('org'), zz.id('prop'), null, 'supplies', 30000, current_date, 'Sabun', zz.id('staff'));

-- structure
do $$
begin
  perform zz.eq('structure', 'input_only is boolean, not null, default false', 'boolean:true:false',
    (select format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull || ':' || pg_get_expr(d.adbin, d.adrelid)
       from pg_attribute a join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = 'public.organization_members'::regclass and a.attname = 'input_only'));
  perform zz.eq('structure', 'every member starts without the flag', '0',
    (select count(*)::text from public.organization_members where input_only));
  perform zz.eq('structure', 'the restrictive policies of Hanya input', 'expenses:SELECT,history_income:SELECT,lease_addons:DELETE,organizations:UPDATE,payments:INSERT,rooms:UPDATE,tenants:DELETE',
    (select string_agg(tablename || ':' || cmd, ',' order by tablename) from pg_policies where schemaname = 'public' and permissive = 'RESTRICTIVE' and policyname like '%\_input\_only\_%'));
  perform zz.chk('structure', 'the check refuses the flag on an admin, even for the operator', '^err:23514',
    zz.su(format('update public.organization_members set input_only = true where user_id = %L returning 1', zz.id('admin'))));
  perform zz.chk('structure', 'the check refuses the flag on an owner', '^err:23514',
    zz.su(format('update public.organization_members set input_only = true where user_id = %L returning 1', zz.id('owner'))));
  perform zz.ok('structure', 'is_input_only and set_member_input_only: security definer', (
    select bool_and(prosecdef) from pg_proc where oid in ('public.is_input_only(uuid)'::regprocedure, 'public.set_member_input_only(uuid,uuid,boolean)'::regprocedure)));
end $$;

-- who may set the flag
do $$
declare
  org uuid := zz.id('org');
  q text := 'select public.set_member_input_only(%L, %L, %L)';
begin
  perform zz.chk('rpc', 'anon cannot call it', '^err:42501', zz.att(null, format(q, org, zz.id('bibi'), true)));
  perform zz.chk('rpc', 'staff cannot restrict another staff member', 'Hanya pemilik/admin', zz.att(zz.id('staff'), format(q, org, zz.id('bibi'), true)));
  perform zz.chk('rpc', 'staff cannot change the own flag', 'Hanya pemilik/admin', zz.att(zz.id('bibi'), format(q, org, zz.id('bibi'), false)));
  perform zz.chk('rpc', 'a stranger cannot', 'Hanya pemilik/admin', zz.att(zz.id('stranger'), format(q, org, zz.id('bibi'), true)));
  perform zz.chk('rpc', 'an owner of another organisation cannot', 'Hanya pemilik/admin', zz.att(zz.id('o2owner'), format(q, org, zz.id('bibi'), true)));
  perform zz.chk('rpc', 'not on an admin', 'Hanya staf', zz.att(zz.id('owner'), format(q, org, zz.id('admin'), true)));
  perform zz.chk('rpc', 'not on an owner', 'Hanya staf', zz.att(zz.id('admin'), format(q, org, zz.id('owner'), true)));
  perform zz.chk('rpc', 'the owner not on himself', 'diri sendiri', zz.att(zz.id('owner'), format(q, org, zz.id('owner'), false)));
  perform zz.chk('rpc', 'the admin not on herself', 'diri sendiri', zz.att(zz.id('admin'), format(q, org, zz.id('admin'), true)));
  perform zz.chk('rpc', 'not on someone who is no member', 'Anggota tidak ditemukan', zz.att(zz.id('owner'), format(q, org, zz.id('stranger'), true)));
  perform zz.chk('rpc', 'null is refused', 'Pilihan tidak valid', zz.att(zz.id('owner'), format(q, org, zz.id('bibi'), null)));
  perform zz.chk('rpc', 'no direct update of the column through the API', '^err:42501',
    zz.att(zz.id('owner'), format('update public.organization_members set input_only = true where user_id = %L', zz.id('bibi'))));
  perform zz.chk('rpc', 'owner sets it (rolled back)', '^ok:1$', zz.att(zz.id('owner'), format(q, org, zz.id('staff'), true)));
  perform zz.chk('rpc', 'admin sets it for bibi', '^ok:1$', zz.att(zz.id('admin'), format(q, org, zz.id('bibi'), true), true));
  perform zz.chk('rpc', 'setting it twice is fine', '^ok:1$', zz.att(zz.id('admin'), format(q, org, zz.id('bibi'), true), true));
  perform zz.eq('rpc', 'only bibi carries it, only in this organisation', 'val:' || org || ':' || zz.id('bibi'),
    zz.su('select string_agg(org_id || '':'' || user_id, '','') from public.organization_members where input_only'));
  perform zz.eq('helper', 'is_input_only: bibi', 'val:true', zz.val(zz.id('bibi'), format('select public.is_input_only(%L)', org)));
  perform zz.eq('helper', 'is_input_only: bibi in the other organisation', 'val:false', zz.val(zz.id('bibi'), format('select public.is_input_only(%L)', zz.id('org2'))));
  perform zz.eq('helper', 'is_input_only: normal staff', 'val:false', zz.val(zz.id('staff'), format('select public.is_input_only(%L)', org)));
  perform zz.eq('helper', 'is_input_only: owner', 'val:false', zz.val(zz.id('owner'), format('select public.is_input_only(%L)', org)));
  perform zz.eq('helper', 'is_input_only: stranger', 'val:false', zz.val(zz.id('stranger'), format('select public.is_input_only(%L)', org)));
  perform zz.ok('audit', 'the change is in the history, with the admin as actor', exists (
    select 1 from public.audit_log where table_name = 'organization_members' and action = 'update'
       and changed_by = zz.id('admin') and new_data ->> 'input_only' = 'true' and old_data ->> 'input_only' = 'false'));
end $$;

-- the input-only member: what is taken away
do $$
declare
  org uuid := zz.id('org');
  b uuid := zz.id('bibi');
begin
  perform zz.eq('input-only', 'no history_income', 'val:0', zz.val(b, 'select count(*) from public.history_income'));
  perform zz.eq('input-only', 'expenses: only the money returned to tenants (nothing recorded yet)', 'val:deposit_refund,rent_refund',
    zz.val(b, 'select string_agg(category, '','' order by category) from public.expenses'));
  perform zz.eq('input-only', 'not the wages', 'val:0', zz.val(b, format('select count(*) from public.expenses where id = %L', zz.id('e_owner'))));
  perform zz.eq('input-only', 'not another staff member''s expense', 'val:0', zz.val(b, format('select count(*) from public.expenses where id = %L', zz.id('e_staff'))));
  perform zz.eq('input-only', 'cannot delete a tenant', 'ok:0', zz.att(b, format('delete from public.tenants where id = %L', zz.id('tenant_free'))));
  perform zz.eq('input-only', 'cannot delete a lease add-on', 'ok:0', zz.att(b, format('delete from public.lease_addons where id = %L', zz.id('addon'))));
  perform zz.eq('input-only', 'cannot update a room', 'ok:0', zz.att(b, format('update public.rooms set notes = ''x'' where id = %L', zz.id('room'))));
  perform zz.eq('input-only', 'cannot update the organisation', 'ok:0', zz.att(b, format('update public.organizations set name = ''x'' where id = %L', org)));
  perform zz.eq('input-only', 'cannot update an expense (as staff before)', 'ok:0', zz.att(b, 'update public.expenses set amount = 1'));
  perform zz.eq('input-only', 'cannot delete an expense (as staff before)', 'ok:0', zz.att(b, 'delete from public.expenses'));
end $$;

-- the input-only member: what still works
do $$
declare
  org uuid := zz.id('org');
  b uuid := zz.id('bibi');
  ins text := 'insert into public.expenses (org_id, property_id, category, amount, expense_date, description) values (%L, %L, ''supplies'', 15000, current_date, %L)';
  n text;
begin
  -- what the app does: insert and ask for the row back
  n := zz.val(b, format(ins, org, zz.id('prop'), 'Galon') || ' returning created_by');
  perform zz.eq('input-only', 'records an expense and gets the row back', 'val:' || b, n);
  perform zz.eq('input-only', 'split expense: several rows back', 'val:2', zz.val(b, format(
    'with r as (insert into public.expenses (org_id, category, amount, expense_date, description) values (%L, ''utilities'', 1, current_date, ''a''), (%L, ''utilities'', 2, current_date, ''b'') returning *) select count(*) from r', org, org)));
  perform zz.eq('input-only', 'a forged created_by does not show someone else as the writer', 'val:' || b, zz.val(b, format(
    'insert into public.expenses (org_id, category, amount, expense_date, description, created_by) values (%L, ''other'', 1, current_date, ''x'', %L) returning created_by', org, zz.id('owner'))));
  perform zz.eq('input-only', 'keeps one own expense', 'ok:1', zz.att(b, format(ins, org, zz.id('prop'), 'Galon'), true));
  perform zz.eq('input-only', 'sees the own expense plus the refunds', 'val:3', zz.val(b, 'select count(*) from public.expenses'));
  perform zz.eq('input-only', 'returns a deposit (check-out) and gets the row back', 'val:deposit_refund', zz.val(b, format(
    'insert into public.expenses (org_id, property_id, lease_id, category, amount, expense_date, description) values (%L, %L, %L, ''deposit_refund'', 1000, current_date, ''x'') returning category', org, zz.id('prop'), zz.id('lease'))));
  perform zz.eq('input-only', 'adds a tenant and gets the row back', 'val:Tamu Baru', zz.val(b, format(
    'insert into public.tenants (org_id, full_name) values (%L, ''Tamu Baru'') returning full_name', org)));
  perform zz.eq('input-only', 'edits a tenant', 'ok:1', zz.att(b, format('update public.tenants set phone = ''0800'' where id = %L', zz.id('tenant'))));
  perform zz.eq('input-only', 'adds a lease add-on', 'ok:1', zz.att(b, format('insert into public.lease_addons (org_id, lease_id, name, amount) values (%L, %L, ''x'', 1)', org, zz.id('lease'))));
  -- with a proof photo (SPEC 7.36 stage 2; without one it is refused, see 36-catat-bukti)
  perform zz.eq('input-only', 'records a payment', 'ok:1', zz.att(b, format(
    'insert into public.payments (org_id, property_id, lease_id, amount, paid_at, kind, proof_path) values (%L, %L, %L, 1000, current_date, ''deposit'', %L) returning id', org, zz.id('prop'), zz.id('lease'), org || '/bukti/a.jpg')));
  perform zz.eq('input-only', 'checks a tenant out', 'ok:1', zz.att(b, format(
    'update public.leases set status = ''ended'', checkout_date = current_date, end_date = current_date - 1 where id = %L', zz.id('lease'))));
  perform zz.eq('input-only', 'reads the leases', 'val:1', zz.val(b, 'select count(*) from public.leases'));
  perform zz.eq('input-only', 'reads the rooms', 'val:1', zz.val(b, 'select count(*) from public.rooms'));
end $$;

-- everyone else: unchanged
do $$
declare
  org uuid := zz.id('org');
  s uuid := zz.id('staff');
  who text;
begin
  perform zz.eq('normal staff', 'reads history_income', 'val:1', zz.val(s, 'select count(*) from public.history_income'));
  perform zz.eq('normal staff', 'reads every expense', 'val:5', zz.val(s, 'select count(*) from public.expenses'));
  perform zz.eq('normal staff', 'deletes a tenant without a lease', 'ok:1', zz.att(s, format('delete from public.tenants where id = %L', zz.id('tenant_free'))));
  perform zz.eq('normal staff', 'deletes a lease add-on', 'ok:1', zz.att(s, format('delete from public.lease_addons where id = %L', zz.id('addon'))));
  perform zz.eq('normal staff', 'updates a room', 'ok:1', zz.att(s, format('update public.rooms set notes = ''x'' where id = %L', zz.id('room'))));
  perform zz.eq('normal staff', 'still cannot update the organisation', 'ok:0', zz.att(s, format('update public.organizations set name = ''x'' where id = %L', org)));
  foreach who in array array['owner', 'admin'] loop
    perform zz.eq(who, 'reads history_income', 'val:1', zz.val(zz.id(who), 'select count(*) from public.history_income'));
    perform zz.eq(who, 'reads every expense', 'val:5', zz.val(zz.id(who), 'select count(*) from public.expenses'));
    perform zz.eq(who, 'updates a room', 'ok:1', zz.att(zz.id(who), format('update public.rooms set notes = ''x'' where id = %L', zz.id('room'))));
    perform zz.eq(who, 'updates the organisation', 'ok:1', zz.att(zz.id(who), format('update public.organizations set name = ''x'' where id = %L', org)));
    perform zz.eq(who, 'deletes a tenant without a lease', 'ok:1', zz.att(zz.id(who), format('delete from public.tenants where id = %L', zz.id('tenant_free'))));
  end loop;
end $$;

-- set_member_role and lifting the flag
do $$
declare
  org uuid := zz.id('org');
  b uuid := zz.id('bibi');
  o uuid := zz.id('owner');
  role_q text := 'select public.set_member_role(%L, %L, %L)';
  flag_q text := 'select string_agg(role || '':'' || input_only, '','') from public.organization_members where org_id = %L and user_id = %L';
begin
  perform zz.eq('role', 'same role again keeps the flag', 'ok:1', zz.att(o, format(role_q, org, b, 'staff'), true));
  perform zz.eq('role', 'still input-only', 'val:staff:true', zz.su(format(flag_q, org, b)));
  perform zz.eq('role', 'promote to admin', 'ok:1', zz.att(o, format(role_q, org, b, 'admin'), true));
  perform zz.eq('role', 'an admin is never input-only', 'val:admin:false', zz.su(format(flag_q, org, b)));
  perform zz.eq('role', 'the promoted member reads everything', 'val:1', zz.val(b, 'select count(*) from public.history_income'));
  perform zz.eq('role', 'back to staff', 'ok:1', zz.att(o, format(role_q, org, b, 'staff'), true));
  perform zz.eq('role', 'the flag does not come back', 'val:staff:false', zz.su(format(flag_q, org, b)));
  perform zz.att(o, format('select public.set_member_input_only(%L, %L, true)', org, b), true);
  perform zz.eq('role', 'promote to owner clears it too', 'ok:1', zz.att(o, format(role_q, org, b, 'owner'), true));
  perform zz.eq('role', 'owner, not input-only', 'val:owner:false', zz.su(format(flag_q, org, b)));
  perform zz.att(o, format(role_q, org, b, 'staff'), true);
  perform zz.att(o, format('select public.set_member_input_only(%L, %L, true)', org, b), true);
  perform zz.eq('lift', 'the owner lifts it', 'ok:1', zz.att(o, format('select public.set_member_input_only(%L, %L, false)', org, b), true));
  perform zz.eq('lift', 'history_income is readable again', 'val:1', zz.val(b, 'select count(*) from public.history_income'));
  perform zz.eq('lift', 'every expense is readable again', 'val:5', zz.val(b, 'select count(*) from public.expenses'));
  perform zz.eq('lift', 'a room can be updated again', 'ok:1', zz.att(b, format('update public.rooms set notes = ''x'' where id = %L', zz.id('room'))));
end $$;
