-- "Boleh koreksi harga & tanggal" (organization_members.can_correct): a staff member who may correct saved lease terms,
-- dates and money. Who may switch it on; what the flag opens (leases_terms_guard, redate_lease, revise_checkout, the
-- update policies of invoices and payments) and what stays closed (the two *_correction_guard triggers, deletes, other
-- organisations); staff without the flag keep every refusal. All data is invented.
\set ON_ERROR_STOP on
select set_config('zz.suite', '37-koreksi', false);
select zz.reset_data();

select zz.user('owner', '11111111-3737-0000-0000-000000000001', 'owner@koreksi.test');
select zz.user('admin', '22222222-3737-0000-0000-000000000002', 'admin@koreksi.test');
select zz.user('fixer', '33333333-3737-0000-0000-000000000003', 'fixer@koreksi.test');
select zz.user('staff', '44444444-3737-0000-0000-000000000004', 'staff@koreksi.test');
select zz.user('o2owner', '55555555-3737-0000-0000-000000000005', 'owner2@koreksi.test');
select zz.user('stranger', '66666666-3737-0000-0000-000000000006', 'stranger@koreksi.test');
select zz.su('select public.set_setup_code(''KOREKSI-37'')', true);
select zz.join(zz.id('owner'), 'KOREKSI-37');
insert into zz.ids select 'org', id from public.organizations;
insert into zz.ids values
  ('org2', 'aaaa3700-0000-0000-0000-000000000002'),
  ('prop', 'f3700000-0000-0000-0000-000000000001'), ('prop_b', 'f3700000-0000-0000-0000-000000000002'),
  ('tenant', 'f3700000-0000-0000-0000-000000000003'), ('tenant_b', 'f3700000-0000-0000-0000-000000000004'),
  ('r1', 'f3700000-0000-0000-0000-000000000011'), ('r2', 'f3700000-0000-0000-0000-000000000012'),
  ('r3', 'f3700000-0000-0000-0000-000000000013'),
  ('la', 'f3700000-0000-0000-0000-000000000021'), ('le', 'f3700000-0000-0000-0000-000000000022'),
  ('ln', 'f3700000-0000-0000-0000-000000000023'), ('lo', 'f3700000-0000-0000-0000-000000000024'),
  ('lc', 'f3700000-0000-0000-0000-000000000025'), ('lf', 'f3700000-0000-0000-0000-000000000026'),
  ('ia1', 'f3700000-0000-0000-0000-000000000031'), ('ia2', 'f3700000-0000-0000-0000-000000000032'),
  ('iav', 'f3700000-0000-0000-0000-000000000033'), ('ie', 'f3700000-0000-0000-0000-000000000034'),
  ('iev', 'f3700000-0000-0000-0000-000000000035'), ('iec', 'f3700000-0000-0000-0000-000000000036'),
  ('io', 'f3700000-0000-0000-0000-000000000037'),
  ('pay', 'f3700000-0000-0000-0000-000000000041'), ('pay_dep', 'f3700000-0000-0000-0000-000000000042'),
  ('pay_new', 'f3700000-0000-0000-0000-000000000043'),
  ('exp', 'f3700000-0000-0000-0000-000000000051'),
  ('prop2', 'f3700000-0000-0000-0000-000000000091'), ('room2', 'f3700000-0000-0000-0000-000000000092'),
  ('tenant2', 'f3700000-0000-0000-0000-000000000093'), ('lease2', 'f3700000-0000-0000-0000-000000000094'),
  ('inv2', 'f3700000-0000-0000-0000-000000000095'), ('pay2', 'f3700000-0000-0000-0000-000000000096');

do $$
declare org uuid := zz.id('org');
begin
  perform zz.eq('setup', 'admin joins', 'val:' || org, zz.join(zz.id('admin'), zz.invite('admin37', zz.id('owner'), org, 'admin', 'Admin')));
  perform zz.eq('setup', 'the corrector joins as staff', 'val:' || org, zz.join(zz.id('fixer'), zz.invite('fixer37', zz.id('owner'), org, 'staff', 'Korektor')));
  perform zz.eq('setup', 'staff joins', 'val:' || org, zz.join(zz.id('staff'), zz.invite('staff37', zz.id('owner'), org, 'staff', 'Penjaga')));
end $$;

insert into public.organizations (id, name, created_by) values (zz.id('org2'), 'Org Dua', zz.id('o2owner'));
insert into public.organization_members (org_id, user_id, email, role) values
  (zz.id('org2'), zz.id('o2owner'), 'owner2@koreksi.test', 'owner'),
  -- the flag is per organisation: the corrector is also normal staff of a second one
  (zz.id('org2'), zz.id('fixer'), 'fixer@koreksi.test', 'staff');
insert into public.properties (id, org_id, name) values
  (zz.id('prop'), zz.id('org'), 'Kos Contoh'), (zz.id('prop_b'), zz.id('org'), 'Kos Kedua'), (zz.id('prop2'), zz.id('org2'), 'Kos Lain');
insert into public.rooms (id, org_id, property_id, name, price_monthly) values
  (zz.id('r1'), zz.id('org'), zz.id('prop'), 'K1', 1500000), (zz.id('r2'), zz.id('org'), zz.id('prop'), 'K2', 1500000),
  (zz.id('r3'), zz.id('org'), zz.id('prop'), 'K3', 1500000), (zz.id('room2'), zz.id('org2'), zz.id('prop2'), 'X1', 1500000);
insert into public.tenants (id, org_id, property_id, full_name) values
  (zz.id('tenant'), zz.id('org'), zz.id('prop'), 'Tamu Contoh'), (zz.id('tenant_b'), zz.id('org'), zz.id('prop'), 'Tamu Kedua'),
  (zz.id('tenant2'), zz.id('org2'), zz.id('prop2'), 'Tamu Lain');
insert into public.leases (id, org_id, property_id, room_id, tenant_id, period_type, price_per_period, deposit_amount, start_date, end_date, status, checkout_date, notes) values
  -- la: the running lease; its second month is open
  (zz.id('la'), zz.id('org'), zz.id('prop'), zz.id('r1'), zz.id('tenant'), 'monthly', 1500000, 500000, '2026-09-01', '2026-10-31', 'active', null, null),
  -- le: billed to 31 Jan, checked out on 20 Jan; ln moved into the same room on 5 Feb
  (zz.id('le'), zz.id('org'), zz.id('prop'), zz.id('r2'), zz.id('tenant'), 'monthly', 1500000, 0, '2026-01-01', '2026-01-19', 'ended', '2026-01-20', 'Kamar pojok'),
  (zz.id('ln'), zz.id('org'), zz.id('prop'), zz.id('r2'), zz.id('tenant_b'), 'daily', 100000, 0, '2026-02-05', '2026-02-09', 'ended', '2026-02-10', null),
  -- lo: paid to 9 Jan only, left on 15 Jan (the nights in between were never billed); lc was cancelled, lf is a booking
  (zz.id('lo'), zz.id('org'), zz.id('prop'), zz.id('r3'), zz.id('tenant'), 'daily', 100000, 0, '2026-01-01', '2026-01-09', 'ended', '2026-01-15', null),
  (zz.id('lc'), zz.id('org'), zz.id('prop'), zz.id('r3'), zz.id('tenant_b'), 'daily', 100000, 0, '2026-01-16', '2026-01-18', 'cancelled', null, null),
  (zz.id('lf'), zz.id('org'), zz.id('prop'), zz.id('r3'), zz.id('tenant_b'), 'daily', 100000, 0, current_date + 10, current_date + 20, 'active', null, null),
  (zz.id('lease2'), zz.id('org2'), zz.id('prop2'), zz.id('room2'), zz.id('tenant2'), 'monthly', 1500000, 0, '2026-09-01', '2026-09-30', 'ended', '2026-09-20', null);
insert into public.invoices (id, org_id, property_id, lease_id, invoice_number, invoice_type, period_type, period_start, period_end, base_amount, extra_amount, total_amount, due_date, status) values
  (zz.id('ia1'), zz.id('org'), zz.id('prop'), zz.id('la'), 'INV-37-1', 'rent', 'monthly', '2026-09-01', '2026-09-30', 1500000, 0, 1500000, '2026-09-01', 'unpaid'),
  (zz.id('ia2'), zz.id('org'), zz.id('prop'), zz.id('la'), 'INV-37-2', 'rent', 'monthly', '2026-10-01', '2026-10-31', 1500000, 0, 1500000, '2026-10-01', 'unpaid'),
  (zz.id('iav'), zz.id('org'), zz.id('prop'), zz.id('la'), 'INV-37-3', 'rent', 'monthly', '2026-10-01', '2026-10-31', 1500000, 0, 1500000, '2026-10-01', 'void'),
  (zz.id('ie'), zz.id('org'), zz.id('prop'), zz.id('le'), 'INV-37-4', 'rent', 'monthly', '2026-01-01', '2026-01-31', 1500000, 0, 1500000, '2026-01-01', 'unpaid'),
  -- neither a void invoice nor a charge says how long he was billed
  (zz.id('iev'), zz.id('org'), zz.id('prop'), zz.id('le'), 'INV-37-5', 'rent', 'monthly', '2026-02-01', '2026-02-28', 1500000, 0, 1500000, '2026-02-01', 'void'),
  (zz.id('iec'), zz.id('org'), zz.id('prop'), zz.id('le'), 'INV-37-6', 'charge', null, '2026-02-03', '2026-02-03', 0, 50000, 50000, '2026-02-03', 'unpaid'),
  (zz.id('io'), zz.id('org'), zz.id('prop'), zz.id('lo'), 'INV-37-7', 'rent', 'daily', '2026-01-01', '2026-01-09', 900000, 0, 900000, '2026-01-01', 'unpaid'),
  (zz.id('inv2'), zz.id('org2'), zz.id('prop2'), zz.id('lease2'), 'INV-37-1', 'rent', 'monthly', '2026-09-01', '2026-09-30', 1500000, 0, 1500000, '2026-09-01', 'unpaid');
insert into public.payments (id, org_id, property_id, invoice_id, lease_id, amount, paid_at, method, kind, proof_path, proof_status, proof_note, proof_checked_at, created_by) values
  (zz.id('pay'), zz.id('org'), zz.id('prop'), zz.id('ia1'), zz.id('la'), 1500000, '2026-09-02', 'transfer', 'rent', zz.id('org') || '/bukti/a.jpg', 'match', 'cocok', now(), zz.id('owner')),
  (zz.id('pay_dep'), zz.id('org'), zz.id('prop'), null, zz.id('la'), 500000, '2026-09-02', 'cash', 'deposit', null, null, null, null, zz.id('staff')),
  (zz.id('pay2'), zz.id('org2'), zz.id('prop2'), zz.id('inv2'), zz.id('lease2'), 1000000, '2026-09-02', 'cash', 'rent', null, null, null, null, zz.id('o2owner'));
insert into public.expenses (id, org_id, property_id, category, amount, expense_date, description, created_by)
values (zz.id('exp'), zz.id('org'), zz.id('prop'), 'supplies', 30000, '2026-09-03', 'Sabun', zz.id('fixer'));

-- the app's calls
create or replace function zz.kr_redate(p_user text, p_lease text default 'la') returns text language sql as $$
  select zz.val(zz.id(p_user), format('select public.redate_lease(%L, %L, %L, %L, %L::jsonb, %L)', zz.id(p_lease), '2026-09-01', '2026-08-18', '2026-10-17',
    jsonb_build_array(
      jsonb_build_object('id', zz.id('ia1'), 'period_start', '2026-08-18', 'period_end', '2026-09-17', 'due_date', '2026-08-18'),
      jsonb_build_object('id', zz.id('ia2'), 'period_start', '2026-09-18', 'period_end', '2026-10-17', 'due_date', '2026-09-18'),
      jsonb_build_object('id', zz.id('iav'), 'period_start', '2026-09-18', 'period_end', '2026-10-17', 'due_date', '2026-09-18')), 'koreksi'));
$$;
create or replace function zz.kr_out(p_user text, p_lease text, p_expected date, p_new date, p_keep boolean default false) returns text language sql as $$
  select zz.val(case when p_user is null then null else zz.id(p_user) end,
    format('select public.revise_checkout(%L, %L, %L)', zz.id(p_lease), p_expected, p_new), p_keep);
$$;
create or replace function zz.kr_lease(p_lease text) returns text language sql as $$
  select concat_ws('|', start_date, end_date, checkout_date, status, price_per_period, coalesce(notes, '-')) from public.leases where id = zz.id(p_lease);
$$;
create or replace function zz.kr_money() returns text language sql as $$
  select md5((select string_agg(to_jsonb(i)::text, ',' order by id) from public.invoices i) || (select string_agg(to_jsonb(p)::text, ',' order by id) from public.payments p));
$$;
create or replace function zz.kr_up(p_user text, p_table text, p_key text, p_set text, p_keep boolean default false) returns text language sql as $$
  select zz.att(zz.id(p_user), format('update public.%I set %s where id = %L', p_table, p_set, zz.id(p_key)), p_keep);
$$;

-- structure
do $$
begin
  perform zz.eq('structure', 'can_correct is boolean, not null, default false', 'boolean:true:false',
    (select format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull || ':' || pg_get_expr(d.adbin, d.adrelid)
       from pg_attribute a join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
      where a.attrelid = 'public.organization_members'::regclass and a.attname = 'can_correct'));
  perform zz.eq('structure', 'every member starts without the flag', '0', (select count(*)::text from public.organization_members where can_correct));
  perform zz.chk('structure', 'the check refuses the flag on an admin, even for the operator', '^err:23514.*can_correct_check',
    zz.su(format('update public.organization_members set can_correct = true where user_id = %L returning 1', zz.id('admin'))));
  perform zz.chk('structure', 'the check refuses the flag on an owner', '^err:23514.*can_correct_check',
    zz.su(format('update public.organization_members set can_correct = true where user_id = %L returning 1', zz.id('owner'))));
  perform zz.ok('structure', 'can_correct_terms and set_member_can_correct: security definer', (
    select bool_and(prosecdef) from pg_proc where oid in ('public.can_correct_terms(uuid)'::regprocedure, 'public.set_member_can_correct(uuid,uuid,boolean)'::regprocedure)));
  perform zz.ok('structure', 'revise_checkout, redate_lease and the two guards: security invoker, pinned search_path', (
    select count(*) = 4 and not bool_or(prosecdef) and bool_and('search_path=public, pg_temp' = any (proconfig)) from pg_proc
     where oid in ('public.revise_checkout(uuid,date,date)'::regprocedure, 'public.redate_lease(uuid,date,date,date,jsonb,text)'::regprocedure,
                   'public.payments_correction_guard()'::regprocedure, 'public.invoices_correction_guard()'::regprocedure)));
  perform zz.eq('structure', 'both guards are BEFORE UPDATE row triggers', 'invoices:19,payments:19',
    (select string_agg(tgrelid::regclass::text || ':' || tgtype, ',' order by tgrelid::regclass::text) from pg_trigger where tgname in ('invoices_correction_guard', 'payments_correction_guard')));
  perform zz.eq('structure', 'update policies: who', 'expenses:is_org_admin,invoices:can_correct_terms,payments:can_correct_terms',
    (select string_agg(tablename || ':' || substring(qual from '(is_org_admin|can_correct_terms)'), ',' order by tablename) from pg_policies
      where schemaname = 'public' and cmd = 'UPDATE' and tablename in ('expenses', 'invoices', 'payments') and permissive = 'PERMISSIVE' and qual = with_check));
  perform zz.eq('structure', 'delete policies: owner/admin only', 'invoices:(is_org_admin(org_id)),payments:(is_org_admin(org_id))',
    (select string_agg(tablename || ':(' || replace(qual, 'public.', '') || ')', ',' order by tablename) from pg_policies
      where schemaname = 'public' and cmd = 'DELETE' and tablename in ('invoices', 'payments') and permissive = 'PERMISSIVE'));
end $$;

-- who may set the flag
do $$
declare
  org uuid := zz.id('org');
  f uuid := zz.id('fixer');
  q text := 'select public.set_member_can_correct(%L, %L, %L)';
  who text;
begin
  perform zz.chk('rpc', 'anon cannot call it', '^err:42501', zz.att(null, format(q, org, f, true)));
  perform zz.chk('rpc', 'staff cannot give it to another staff member', 'Hanya pemilik/admin', zz.att(zz.id('staff'), format(q, org, f, true)));
  perform zz.chk('rpc', 'staff cannot give it to himself', 'Hanya pemilik/admin', zz.att(f, format(q, org, f, true)));
  perform zz.chk('rpc', 'a stranger cannot', 'Hanya pemilik/admin', zz.att(zz.id('stranger'), format(q, org, f, true)));
  perform zz.chk('rpc', 'an owner of another organisation cannot', 'Hanya pemilik/admin', zz.att(zz.id('o2owner'), format(q, org, f, true)));
  perform zz.chk('rpc', 'not on an admin', 'Hanya staf', zz.att(zz.id('owner'), format(q, org, zz.id('admin'), true)));
  perform zz.chk('rpc', 'not on an owner', 'Hanya staf', zz.att(zz.id('admin'), format(q, org, zz.id('owner'), true)));
  perform zz.chk('rpc', 'the owner not on himself', 'diri sendiri', zz.att(zz.id('owner'), format(q, org, zz.id('owner'), true)));
  perform zz.chk('rpc', 'the admin not on herself', 'diri sendiri', zz.att(zz.id('admin'), format(q, org, zz.id('admin'), true)));
  perform zz.chk('rpc', 'not on someone who is no member', 'Anggota tidak ditemukan', zz.att(zz.id('owner'), format(q, org, zz.id('stranger'), true)));
  perform zz.chk('rpc', 'null is refused', 'Pilihan tidak valid', zz.att(zz.id('owner'), format(q, org, f, null)));
  perform zz.chk('rpc', 'no direct update of the column through the API', '^err:42501',
    zz.att(f, format('update public.organization_members set can_correct = true where user_id = %L', f)));
  perform zz.eq('rpc', 'owner sets it (rolled back)', 'ok:1', zz.att(zz.id('owner'), format(q, org, f, true)));
  perform zz.eq('rpc', 'admin sets it', 'ok:1', zz.att(zz.id('admin'), format(q, org, f, true), true));
  perform zz.eq('rpc', 'setting it twice is fine', 'ok:1', zz.att(zz.id('admin'), format(q, org, f, true), true));
  perform zz.eq('rpc', 'only this member carries it, only in this organisation', 'val:' || org || ':' || f,
    zz.su('select string_agg(org_id || '':'' || user_id, '','') from public.organization_members where can_correct'));
  perform zz.chk('rpc', 'the flag does not let him give it to others', 'Hanya pemilik/admin', zz.att(f, format(q, org, zz.id('staff'), true)));
  foreach who in array array['owner', 'admin', 'fixer', 'staff', 'stranger', 'o2owner'] loop
    perform zz.eq('helper', 'can_correct_terms: ' || who, 'val:' || (who in ('owner', 'admin', 'fixer')),
      zz.val(zz.id(who), format('select public.can_correct_terms(%L)', org)));
  end loop;
  perform zz.eq('helper', 'can_correct_terms: the corrector in the other organisation', 'val:false', zz.val(f, format('select public.can_correct_terms(%L)', zz.id('org2'))));
  perform zz.eq('helper', 'the flag makes nobody an admin', 'val:false', zz.val(f, format('select public.is_org_admin(%L)', org)));
  perform zz.eq('audit', 'switched on once, with the admin as actor', '1', (
    select count(*)::text from public.audit_log where table_name = 'organization_members' and action = 'update'
       and changed_by = zz.id('admin') and new_data ->> 'can_correct' = 'true' and old_data ->> 'can_correct' = 'false'));
end $$;

-- what the flag opens; owner and admin the same, as before
do $$
declare who text;
begin
  foreach who in array array['fixer', 'owner', 'admin'] loop
    perform zz.eq('allowed: ' || who, 'lease price', 'ok:1', zz.kr_up(who, 'leases', 'la', 'price_per_period = 1400000'));
    perform zz.eq('allowed: ' || who, 'lease deposit', 'ok:1', zz.kr_up(who, 'leases', 'la', 'deposit_amount = 400000'));
    perform zz.eq('allowed: ' || who, 'lease period type', 'ok:1', zz.kr_up(who, 'leases', 'la', 'period_type = ''weekly'''));
    perform zz.eq('allowed: ' || who, 'lease start date', 'ok:1', zz.kr_up(who, 'leases', 'la', 'start_date = ''2026-09-02'''));
    perform zz.eq('allowed: ' || who, 'redate_lease', 'val:', zz.kr_redate(who));
    perform zz.eq('allowed: ' || who, 'invoice amounts, dates and note', 'ok:1', zz.kr_up(who, 'invoices', 'ia2',
      'base_amount = 1400000, addons_amount = 100000, extra_amount = 50000, discount_amount = 25000, total_amount = 1525000, period_start = ''2026-10-02'', period_end = ''2026-10-30'', due_date = ''2026-10-03'', notes = ''x'''));
    -- what useLeaseActions.updateInvoice sends: the derived status goes along
    perform zz.eq('allowed: ' || who, 'invoice amount with the status the app derives', 'ok:1', zz.kr_up(who, 'invoices', 'ia2',
      'base_amount = 1400000, extra_amount = 0, discount_amount = 0, total_amount = 1400000, notes = null, status = ''unpaid'''));
    perform zz.eq('allowed: ' || who, 'payment amount, date, method and note', 'ok:1', zz.kr_up(who, 'payments', 'pay',
      'amount = 1000000, paid_at = ''2026-09-03'', method = ''cash'', notes = ''x'''));
    perform zz.eq('allowed: ' || who, 'deposit payment amount', 'ok:1', zz.kr_up(who, 'payments', 'pay_dep', 'amount = 400000'));
    perform zz.eq('allowed: ' || who, 'check-out date', 'val:', zz.kr_out(who, 'le', '2026-01-20', '2026-01-18'));
  end loop;
end $$;

-- what stays closed for the corrector
do $$
declare
  f uuid := zz.id('fixer');
  fields constant text := 'Hanya jumlah, tanggal, metode, dan catatan pembayaran yang dapat dikoreksi\.$';
  ifields constant text := 'Hanya jumlah, tanggal, dan catatan tagihan yang dapat dikoreksi\.$';
  void_msg constant text := 'Hanya pemilik/admin yang dapat membatalkan tagihan\.$';
begin
  perform zz.eq('closed', 'delete a payment', 'ok:0', zz.att(f, format('delete from public.payments where id = %L', zz.id('pay'))));
  perform zz.eq('closed', 'delete an invoice', 'ok:0', zz.att(f, format('delete from public.invoices where id = %L', zz.id('ia2'))));
  perform zz.eq('closed', 'delete a lease', 'ok:0', zz.att(f, format('delete from public.leases where id = %L', zz.id('lc'))));
  perform zz.eq('closed', 'update an expense, even his own', 'ok:0', zz.kr_up('fixer', 'expenses', 'exp', 'amount = 1'));
  perform zz.chk('closed', 'room prices', 'harga kamar', zz.kr_up('fixer', 'rooms', 'r1', 'price_monthly = 1'));
  perform zz.eq('closed', 'read the history', 'val:0', zz.val(f, 'select count(*) from public.audit_log'));
  -- payments
  perform zz.chk('closed', 'payment to another invoice', fields, zz.kr_up('fixer', 'payments', 'pay', format('invoice_id = %L', zz.id('ia2'))));
  perform zz.chk('closed', 'payment to another lease', fields, zz.kr_up('fixer', 'payments', 'pay', format('lease_id = %L', zz.id('le'))));
  perform zz.chk('closed', 'payment off its lease', fields, zz.kr_up('fixer', 'payments', 'pay', 'lease_id = null'));
  perform zz.chk('closed', 'payment to another kos', fields, zz.kr_up('fixer', 'payments', 'pay', format('property_id = %L', zz.id('prop_b'))));
  perform zz.chk('closed', 'payment kind', fields, zz.kr_up('fixer', 'payments', 'pay_dep', 'kind = ''other'''));
  perform zz.chk('closed', 'payment author', fields, zz.kr_up('fixer', 'payments', 'pay_dep', format('created_by = %L', f)));
  perform zz.chk('closed', 'payment created_at', fields, zz.kr_up('fixer', 'payments', 'pay', 'created_at = now() + interval ''1 day'''));
  perform zz.chk('closed', 'payment id', fields, zz.kr_up('fixer', 'payments', 'pay', 'id = gen_random_uuid()'));
  perform zz.chk('closed', 'an allowed change does not carry a refused one', fields, zz.kr_up('fixer', 'payments', 'pay', format('amount = 1, invoice_id = %L', zz.id('ia2'))));
  perform zz.chk('closed', 'proof verdict', 'menandai bukti bayar', zz.kr_up('fixer', 'payments', 'pay', 'proof_status = ''mismatch'''));
  perform zz.chk('closed', 'amount together with a verdict of his own', 'menandai bukti bayar', zz.kr_up('fixer', 'payments', 'pay', 'amount = 1000000, proof_note = ''cocok kok'''));
  perform zz.chk('closed', 'proof photo', 'tidak dapat diganti', zz.kr_up('fixer', 'payments', 'pay', format('proof_path = %L', zz.id('org') || '/bukti/b.jpg')));
  perform zz.chk('closed', 'payment to another organisation', '^err:', zz.kr_up('fixer', 'payments', 'pay', format('org_id = %L', zz.id('org2'))));
  -- invoices
  perform zz.chk('closed', 'void an unpaid invoice', void_msg, zz.kr_up('fixer', 'invoices', 'ia2', 'status = ''void'''));
  perform zz.chk('closed', 'bring a void invoice back', void_msg, zz.kr_up('fixer', 'invoices', 'iav', 'status = ''unpaid'''));
  perform zz.chk('closed', 'invoice to another lease', ifields, zz.kr_up('fixer', 'invoices', 'ia2', format('lease_id = %L', zz.id('le'))));
  perform zz.chk('closed', 'invoice to another kos', ifields, zz.kr_up('fixer', 'invoices', 'ia2', format('property_id = %L', zz.id('prop_b'))));
  perform zz.chk('closed', 'rent into a charge', ifields, zz.kr_up('fixer', 'invoices', 'ia2',
    'invoice_type = ''charge'', period_type = null, base_amount = 0, extra_amount = 1500000, period_end = period_start'));
  perform zz.chk('closed', 'invoice period type', ifields, zz.kr_up('fixer', 'invoices', 'ia2', 'period_type = ''daily'''));
  perform zz.chk('closed', 'invoice number', ifields, zz.kr_up('fixer', 'invoices', 'ia2', 'invoice_number = ''INV-X'''));
  perform zz.chk('closed', 'invoice total below what was paid', 'lebih kecil dari jumlah yang sudah dibayar', zz.kr_up('fixer', 'invoices', 'ia1', 'base_amount = 1000000, total_amount = 1000000'));
  perform zz.eq('closed', 'a claimed status is recomputed', 'val:unpaid', zz.val(f, format('update public.invoices set status = ''paid'' where id = %L returning status', zz.id('ia2'))));
  -- the other organisation, where he is staff without the flag
  perform zz.eq('closed', 'other organisation: payment', 'ok:0', zz.kr_up('fixer', 'payments', 'pay2', 'amount = 1'));
  perform zz.eq('closed', 'other organisation: invoice', 'ok:0', zz.kr_up('fixer', 'invoices', 'inv2', 'notes = ''x'''));
  perform zz.chk('closed', 'other organisation: lease price', 'mengubah harga', zz.kr_up('fixer', 'leases', 'lease2', 'price_per_period = 1'));
  perform zz.chk('closed', 'other organisation: check-out', 'Hanya pemilik/admin', zz.kr_out('fixer', 'lease2', '2026-09-20', '2026-09-18'));
  -- owners and admins are not held by the two guards
  perform zz.eq('owner unchanged', 'moves a payment to another invoice', 'ok:1', zz.kr_up('owner', 'payments', 'pay', format('invoice_id = %L', zz.id('ia2'))));
  perform zz.eq('owner unchanged', 'marks a proof', 'ok:1', zz.kr_up('admin', 'payments', 'pay', 'proof_status = ''mismatch'''));
  perform zz.eq('owner unchanged', 'voids an invoice', 'ok:1', zz.kr_up('owner', 'invoices', 'ia2', 'status = ''void'''));
  perform zz.eq('owner unchanged', 'pins an invoice period type', 'ok:1', zz.kr_up('admin', 'invoices', 'ia2', 'period_type = ''daily'''));
end $$;

-- staff without the flag: every refusal as before
do $$
declare s uuid := zz.id('staff');
begin
  perform zz.chk('unflagged', 'lease price', 'Hanya pemilik/admin yang dapat mengubah harga atau jenis sewa\.$', zz.kr_up('staff', 'leases', 'la', 'price_per_period = 1'));
  perform zz.chk('unflagged', 'lease deposit', 'mengubah harga atau jenis sewa', zz.kr_up('staff', 'leases', 'la', 'deposit_amount = 1'));
  perform zz.chk('unflagged', 'lease period type', 'mengubah harga atau jenis sewa', zz.kr_up('staff', 'leases', 'la', 'period_type = ''daily'''));
  perform zz.chk('unflagged', 'lease start date', 'Hanya pemilik/admin yang dapat mengubah tanggal mulai sewa\.$', zz.kr_up('staff', 'leases', 'la', 'start_date = ''2026-09-02'''));
  perform zz.chk('unflagged', 'redate_lease', 'Hanya pemilik/admin yang dapat mengubah tanggal mulai sewa', zz.kr_redate('staff'));
  perform zz.chk('unflagged', 'revise_checkout', 'Hanya pemilik/admin yang dapat mengubah tanggal check-out\.$', zz.kr_out('staff', 'le', '2026-01-20', '2026-01-18'));
  perform zz.eq('unflagged', 'payment amount', 'ok:0', zz.kr_up('staff', 'payments', 'pay', 'amount = 1'));
  perform zz.eq('unflagged', 'his own payment', 'ok:0', zz.kr_up('staff', 'payments', 'pay_dep', 'amount = 1'));
  perform zz.eq('unflagged', 'invoice amount', 'ok:0', zz.kr_up('staff', 'invoices', 'ia2', 'base_amount = 1, total_amount = 1'));
  perform zz.eq('unflagged', 'delete a payment', 'ok:0', zz.att(s, format('delete from public.payments where id = %L', zz.id('pay'))));
  perform zz.eq('unflagged', 'delete an invoice', 'ok:0', zz.att(s, format('delete from public.invoices where id = %L', zz.id('ia2'))));
  -- recording a payment recomputes the invoice status as this member: the new guard lets that through
  perform zz.eq('unflagged', 'records a payment', 'ok:1', zz.att(s, format(
    'insert into public.payments (id, org_id, property_id, invoice_id, lease_id, amount, paid_at, method, kind) values (%L, %L, %L, %L, %L, 500000, ''2026-10-02'', ''cash'', ''rent'')',
    zz.id('pay_new'), zz.id('org'), zz.id('prop'), zz.id('ia2'), zz.id('la')), true));
  perform zz.eq('unflagged', '... and the invoice is partly paid', 'partial', (select status from public.invoices where id = zz.id('ia2')));
  perform zz.eq('unflagged', 'notes of a lease, as before', 'ok:1', zz.kr_up('staff', 'leases', 'la', 'notes = ''x'''));
end $$;

-- money corrections, kept: status, proof verdict, history
do $$
declare f uuid := zz.id('fixer');
begin
  perform zz.eq('money', 'the corrector lowers the payment (1.500.000 was 1.000.000)', 'ok:1', zz.kr_up('fixer', 'payments', 'pay', 'amount = 1000000', true));
  perform zz.eq('money', 'the proof has to be checked again', 'pending:-:-',
    (select concat_ws(':', proof_status, coalesce(proof_note, '-'), coalesce(proof_checked_at::text, '-')) from public.payments where id = zz.id('pay')));
  perform zz.eq('money', 'the invoice is partly paid', 'partial', (select status from public.invoices where id = zz.id('ia1')));
  perform zz.eq('money', 'the corrector lowers the invoice to what was paid', 'ok:1', zz.kr_up('fixer', 'invoices', 'ia1', 'base_amount = 1000000, total_amount = 1000000', true));
  perform zz.eq('money', 'the invoice is paid', 'paid', (select status from public.invoices where id = zz.id('ia1')));
  perform zz.eq('money', 'lease price and deposit', 'ok:1', zz.kr_up('fixer', 'leases', 'la', 'price_per_period = 1000000, deposit_amount = 300000', true));
  perform zz.eq('audit', 'the payment correction names him, with both amounts', f || ':fixer@koreksi.test:1500000:1000000', (
    select concat_ws(':', changed_by, changed_by_email, old_data ->> 'amount', new_data ->> 'amount') from public.audit_log
     where table_name = 'payments' and row_id = zz.id('pay') and action = 'update' order by changed_at desc limit 1));
  perform zz.eq('audit', 'the invoice correction too', f || ':1500000:1000000', (
    select concat_ws(':', changed_by, old_data ->> 'total_amount', new_data ->> 'total_amount') from public.audit_log
     where table_name = 'invoices' and row_id = zz.id('ia1') and action = 'update' order by changed_at desc limit 1));
  perform zz.eq('audit', 'the lease correction too', f || ':1500000:1000000:500000:300000', (
    select concat_ws(':', changed_by, old_data ->> 'price_per_period', new_data ->> 'price_per_period', old_data ->> 'deposit_amount', new_data ->> 'deposit_amount') from public.audit_log
     where table_name = 'leases' and row_id = zz.id('la') and action = 'update' order by changed_at desc limit 1));
end $$;

-- the payment guard after payments_proof_guard instead of before it: the same results
alter trigger payments_correction_guard on public.payments rename to zz_payments_correction_guard;
update public.payments set proof_status = 'match' where id = zz.id('pay');
select zz.eq('order', 'an amount change still resets the verdict', 'val:pending',
  zz.val(zz.id('fixer'), format('update public.payments set amount = 900000 where id = %L returning proof_status', zz.id('pay'))));
select zz.chk('order', 'a verdict is still refused', 'menandai bukti bayar', zz.kr_up('fixer', 'payments', 'pay', 'proof_status = ''mismatch'''));
select zz.chk('order', 'another invoice is still refused', 'yang dapat dikoreksi', zz.kr_up('fixer', 'payments', 'pay', format('invoice_id = %L', zz.id('ia2'))));
alter trigger zz_payments_correction_guard on public.payments rename to payments_correction_guard;

-- revise_checkout: refusals
do $$
declare
  money text := zz.kr_money();
  le text := zz.kr_lease('le');
begin
  perform zz.chk('checkout', 'anon cannot call it', '^err:42501', zz.kr_out(null, 'le', '2026-01-20', '2026-01-25'));
  perform zz.chk('checkout', 'a stranger sees no lease', 'Sewa tidak ditemukan', zz.kr_out('stranger', 'le', '2026-01-20', '2026-01-25'));
  perform zz.chk('checkout', 'an owner of another organisation neither', 'Sewa tidak ditemukan', zz.kr_out('o2owner', 'le', '2026-01-20', '2026-01-25'));
  perform zz.chk('checkout', 'stale expected day', '^err:WB002:.*perangkat lain', zz.kr_out('fixer', 'le', '2026-01-21', '2026-01-25'));
  perform zz.chk('checkout', 'no expected day', 'tidak lengkap', zz.kr_out('fixer', 'le', null, '2026-01-25'));
  perform zz.chk('checkout', 'no new day', 'tidak lengkap', zz.kr_out('fixer', 'le', '2026-01-20', null));
  perform zz.chk('checkout', 'the same day', 'sama dengan sebelumnya', zz.kr_out('fixer', 'le', '2026-01-20', '2026-01-20'));
  perform zz.chk('checkout', 'before the start', 'sebelum tanggal mulai', zz.kr_out('fixer', 'le', '2026-01-20', '2025-12-31'));
  perform zz.chk('checkout', 'an active lease', 'sudah check-out', zz.kr_out('fixer', 'la', '2026-01-20', '2026-01-25'));
  perform zz.chk('checkout', 'a cancelled lease', 'sudah check-out', zz.kr_out('owner', 'lc', '2026-01-18', '2026-01-17'));
  perform zz.chk('checkout', 'one night into the next tenant''s stay', '^err:WB003:Kamar sudah terisi', zz.kr_out('fixer', 'le', '2026-01-20', '2026-02-06'));
  perform zz.chk('checkout', 'past the whole of the next tenant''s stay', '^err:WB003', zz.kr_out('owner', 'le', '2026-01-20', '2026-03-01'));
  -- a guest who has left did not leave on a day that has not come (38-bibi: the day itself)
  perform zz.chk('checkout', 'into a future booking', 'tidak boleh setelah hari ini', zz.kr_out('fixer', 'lo', '2026-01-15', current_date + 11));
  perform zz.eq('checkout', 'up to today (the cancelled lease holds nothing)', 'val:', zz.kr_out('fixer', 'lo', '2026-01-15', (now() at time zone 'Asia/Jakarta')::date));
  perform zz.eq('checkout', 'nothing was written', le, zz.kr_lease('le'));
  perform zz.eq('checkout', 'no money moved', money, zz.kr_money());
end $$;

-- revise_checkout: what it writes. end_date = min(last billed night, checkout_date - 1), never before start_date
do $$
declare
  f uuid := zz.id('fixer');
  money text := zz.kr_money();
  today constant date := (now() at time zone 'Asia/Jakarta')::date;
  stamp text := ' (' || extract(day from today) || ' ' || (array['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agt', 'Sep', 'Okt', 'Nov', 'Des'])[extract(month from today)::int]
    || ' ' || extract(year from today) || ')';
  n1 text := 'Tanggal check-out dikoreksi dari 20 Jan 2026 ke 18 Jan 2026' || stamp;
  n2 text := 'Tanggal check-out dikoreksi dari 18 Jan 2026 ke 25 Jan 2026' || stamp;
  n3 text := 'Tanggal check-out dikoreksi dari 25 Jan 2026 ke 5 Feb 2026' || stamp;
begin
  perform zz.eq('checkout', 'earlier', 'val:', zz.kr_out('fixer', 'le', '2026-01-20', '2026-01-18', true));
  perform zz.eq('checkout', '... end_date is the night before, one note line', '2026-01-01|2026-01-17|2026-01-18|ended|1500000|Kamar pojok' || E'\n' || n1, zz.kr_lease('le'));
  perform zz.chk('checkout', 'the first screen is stale now', '^err:WB002', zz.kr_out('owner', 'le', '2026-01-20', '2026-01-19'));
  perform zz.eq('checkout', 'later, within the billed month', 'val:', zz.kr_out('fixer', 'le', '2026-01-18', '2026-01-25', true));
  perform zz.eq('checkout', '... end_date follows', '2026-01-01|2026-01-24|2026-01-25|ended|1500000|Kamar pojok' || E'\n' || n1 || E'\n' || n2, zz.kr_lease('le'));
  perform zz.eq('checkout', 'the day the next tenant moved in (same-day turnover)', 'val:', zz.kr_out('fixer', 'le', '2026-01-25', '2026-02-05', true));
  perform zz.eq('checkout', '... end_date stops at the last billed night (not the void invoice, not the charge)',
    '2026-01-01|2026-01-31|2026-02-05|ended|1500000|Kamar pojok' || E'\n' || n1 || E'\n' || n2 || E'\n' || n3, zz.kr_lease('le'));
  -- lo stayed past what was billed: the checkout had kept end_date, and so does the correction
  perform zz.eq('checkout', 'unbilled nights: later', 'val:', zz.kr_out('fixer', 'lo', '2026-01-15', '2026-01-20', true));
  perform zz.eq('checkout', '... end_date stays', '2026-01-01|2026-01-09|2026-01-20', substring(zz.kr_lease('lo') for 32));
  perform zz.eq('checkout', 'to the start day', 'val:', zz.kr_out('fixer', 'lo', '2026-01-20', '2026-01-01', true));
  perform zz.eq('checkout', '... end_date is never before the start, notes start without an empty line',
    '2026-01-01|2026-01-01|2026-01-01|ended|100000|Tanggal check-out dikoreksi dari 15 Jan 2026 ke 20 Jan 2026' || stamp || E'\n' || 'Tanggal check-out dikoreksi dari 20 Jan 2026 ke 1 Jan 2026' || stamp, zz.kr_lease('lo'));
  perform zz.eq('checkout', '... and back out again', 'val:', zz.kr_out('fixer', 'lo', '2026-01-01', '2026-01-05', true));
  perform zz.eq('checkout', '... end_date follows', '2026-01-01|2026-01-04|2026-01-05', substring(zz.kr_lease('lo') for 32));
  perform zz.eq('checkout', 'no invoice and no payment changed', money, zz.kr_money());
  perform zz.eq('audit', 'the corrections name him, with both days', f || ':2026-01-20:2026-01-18,' || f || ':2026-01-18:2026-01-25,' || f || ':2026-01-25:2026-02-05', (
    select string_agg(concat_ws(':', changed_by, old_data ->> 'checkout_date', new_data ->> 'checkout_date'), ',' order by changed_at) from public.audit_log
     where table_name = 'leases' and row_id = zz.id('le') and action = 'update'));
end $$;

-- a booking of the room at the same moment (not committed yet), then a later check-out day onto its nights
select zz.dbl_open('p1', zz.id('owner'));
select set_config('zz.pid', zz.dbl_open('p2', zz.id('fixer'))::text, false);
select zz.dblink_exec('p1', 'begin');
select zz.dblink_exec('p1', format('insert into public.leases (org_id, property_id, room_id, tenant_id, period_type, price_per_period, start_date, end_date) values (%L, %L, %L, %L, ''daily'', 100000, %L, %L)',
  zz.id('org'), zz.id('prop'), zz.id('r2'), zz.id('tenant_b'), (now() at time zone 'Asia/Jakarta')::date - 2, current_date + 5));
select zz.dblink_send_query('p2', format('select count(*)::text from public.revise_checkout(%L, %L, %L)', zz.id('ln'), '2026-02-10', (now() at time zone 'Asia/Jakarta')::date));
select zz.eq('race', 'the correction waits on the room lock', 'Lock', zz.wait_for_lock(current_setting('zz.pid')::int));
select zz.dblink_exec('p1', 'commit');
select count(*) from zz.dblink_get_result('p2', false) as t(r text);
select zz.chk('race', '... and is refused once the booking committed', 'Kamar sudah terisi atau dipesan pada tanggal itu', zz.dblink_error_message('p2'));
select * from zz.dblink_get_result('p2', false) as t(r text);
select zz.dblink_disconnect('p1'), zz.dblink_disconnect('p2');

-- together with "Hanya input": the corrections work, the other limits stay
do $$
declare
  f uuid := zz.id('fixer');
  org uuid := zz.id('org');
begin
  perform zz.eq('input-only', 'the owner limits him to input as well', 'ok:1', zz.att(zz.id('owner'), format('select public.set_member_input_only(%L, %L, true)', org, f), true));
  perform zz.eq('input-only', 'both flags', 'true:true', (select input_only || ':' || can_correct from public.organization_members where org_id = org and user_id = f));
  perform zz.eq('input-only', 'lease price, deposit, type', 'ok:1', zz.kr_up('fixer', 'leases', 'la', 'price_per_period = 1, deposit_amount = 1, period_type = ''daily'''));
  perform zz.eq('input-only', 'redate_lease', 'val:', zz.kr_redate('fixer'));
  perform zz.eq('input-only', 'check-out date', 'val:', zz.kr_out('fixer', 'le', '2026-02-05', '2026-02-01'));
  perform zz.eq('input-only', 'invoice amount', 'ok:1', zz.kr_up('fixer', 'invoices', 'ia2', 'base_amount = 1400000, total_amount = 1400000'));
  perform zz.eq('input-only', 'payment amount', 'ok:1', zz.kr_up('fixer', 'payments', 'pay', 'amount = 900000'));
  perform zz.eq('input-only', 'a payment without a photo too (the photo rule is for new payments)', 'ok:1', zz.kr_up('fixer', 'payments', 'pay_dep', 'amount = 450000'));
  perform zz.chk('input-only', 'still no new payment without a photo', '^err:42501', zz.att(f, format(
    'insert into public.payments (org_id, property_id, lease_id, amount, paid_at, kind) values (%L, %L, %L, 1000, current_date, ''deposit'')', org, zz.id('prop'), zz.id('la'))));
  perform zz.eq('input-only', 'still no room update', 'ok:0', zz.kr_up('fixer', 'rooms', 'r1', 'notes = ''x'''));
  perform zz.eq('input-only', 'still no payment delete', 'ok:0', zz.att(f, format('delete from public.payments where id = %L', zz.id('pay'))));
end $$;

-- a role change clears the flag; taking it back closes everything again
do $$
declare
  org uuid := zz.id('org');
  f uuid := zz.id('fixer');
  o uuid := zz.id('owner');
  role_q text := 'select public.set_member_role(%L, %L, %L)';
  flag_q text := 'select public.set_member_can_correct(%L, %L, %L)';
  state_q text := 'select role || '':'' || input_only || '':'' || can_correct from public.organization_members where org_id = %L and user_id = %L';
begin
  perform zz.eq('role', 'same role again keeps the flag', 'ok:1', zz.att(o, format(role_q, org, f, 'staff'), true));
  perform zz.eq('role', 'still a corrector', 'val:staff:true:true', zz.su(format(state_q, org, f)));
  perform zz.eq('role', 'promote to admin', 'ok:1', zz.att(o, format(role_q, org, f, 'admin'), true));
  perform zz.eq('role', 'an admin carries neither flag', 'val:admin:false:false', zz.su(format(state_q, org, f)));
  perform zz.eq('role', 'back to staff', 'ok:1', zz.att(o, format(role_q, org, f, 'staff'), true));
  perform zz.eq('role', 'the flag does not come back', 'val:staff:false:false', zz.su(format(state_q, org, f)));
  perform zz.chk('role', 'so he may not change a price', 'mengubah harga', zz.kr_up('fixer', 'leases', 'la', 'price_per_period = 1'));
  perform zz.att(o, format(flag_q, org, f, true), true);
  perform zz.eq('role', 'promote to owner clears it too', 'ok:1', zz.att(o, format(role_q, org, f, 'owner'), true));
  perform zz.eq('role', 'owner, no flag', 'val:owner:false:false', zz.su(format(state_q, org, f)));
  perform zz.att(o, format(role_q, org, f, 'staff'), true);
  perform zz.att(o, format(flag_q, org, f, true), true);
  perform zz.eq('lift', 'with the flag he corrects a payment', 'ok:1', zz.kr_up('fixer', 'payments', 'pay', 'amount = 900000'));
  perform zz.eq('lift', 'the admin takes it back', 'ok:1', zz.att(zz.id('admin'), format(flag_q, org, f, false), true));
  perform zz.eq('lift', 'payment: refused again', 'ok:0', zz.kr_up('fixer', 'payments', 'pay', 'amount = 900000'));
  perform zz.eq('lift', 'invoice: refused again', 'ok:0', zz.kr_up('fixer', 'invoices', 'ia2', 'notes = ''x'''));
  perform zz.chk('lift', 'lease price: refused again', 'mengubah harga', zz.kr_up('fixer', 'leases', 'la', 'price_per_period = 1'));
  perform zz.chk('lift', 'check-out: refused again', 'Hanya pemilik/admin', zz.kr_out('fixer', 'le', '2026-02-05', '2026-02-01'));
end $$;
