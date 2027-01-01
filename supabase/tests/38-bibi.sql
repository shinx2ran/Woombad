-- One helper with an input-only account who mistypes and mis-taps: what she (or a flagged colleague) may put right, and
-- what stays closed. Invoice quantity and payment method in a correction, the check-out day of an ended lease, a check-in
-- entered by mistake (cancel_mistaken_checkin), and the NIK / prefill columns of the waitlist. All data is invented.
\set ON_ERROR_STOP on
select set_config('zz.suite', '38-bibi', false);
select zz.reset_data();

select zz.user('owner', '11111111-3838-0000-0000-000000000001', 'owner@bibi.test');
select zz.user('admin', '22222222-3838-0000-0000-000000000002', 'admin@bibi.test');
select zz.user('fixer', '33333333-3838-0000-0000-000000000003', 'fixer@bibi.test');
select zz.user('staff', '44444444-3838-0000-0000-000000000004', 'staff@bibi.test');
select zz.user('bibi', '55555555-3838-0000-0000-000000000005', 'bibi@bibi.test');
select zz.user('o2owner', '66666666-3838-0000-0000-000000000006', 'owner2@bibi.test');
select zz.user('stranger', '77777777-3838-0000-0000-000000000007', 'stranger@bibi.test');
select zz.su('select public.set_setup_code(''BIBI-3838'')', true);
select zz.join(zz.id('owner'), 'BIBI-3838');
insert into zz.ids select 'org', id from public.organizations;
insert into zz.ids values
  ('org2', 'aaaa3800-0000-0000-0000-000000000002'),
  ('prop', 'f3800000-0000-0000-0000-000000000001'), ('prop2', 'f3800000-0000-0000-0000-000000000002'),
  ('tenant', 'f3800000-0000-0000-0000-000000000003'), ('tenant2', 'f3800000-0000-0000-0000-000000000004'),
  ('r1', 'f3800000-0000-0000-0000-000000000011'), ('r2', 'f3800000-0000-0000-0000-000000000012'),
  ('r3', 'f3800000-0000-0000-0000-000000000013'), ('r4', 'f3800000-0000-0000-0000-000000000014'),
  ('r5', 'f3800000-0000-0000-0000-000000000015'), ('room2', 'f3800000-0000-0000-0000-000000000019'),
  ('lm', 'f3800000-0000-0000-0000-000000000021'), ('lp', 'f3800000-0000-0000-0000-000000000022'),
  ('le', 'f3800000-0000-0000-0000-000000000023'), ('lf', 'f3800000-0000-0000-0000-000000000024'),
  ('lr', 'f3800000-0000-0000-0000-000000000025'), ('lc', 'f3800000-0000-0000-0000-000000000026'),
  ('lease2', 'f3800000-0000-0000-0000-000000000029'),
  ('im1', 'f3800000-0000-0000-0000-000000000031'), ('im2', 'f3800000-0000-0000-0000-000000000032'),
  ('imv', 'f3800000-0000-0000-0000-000000000033'), ('imc', 'f3800000-0000-0000-0000-000000000034'),
  ('ip1', 'f3800000-0000-0000-0000-000000000035'), ('ip2', 'f3800000-0000-0000-0000-000000000036'),
  ('ip3', 'f3800000-0000-0000-0000-000000000037'), ('ie', 'f3800000-0000-0000-0000-000000000038'),
  ('if1', 'f3800000-0000-0000-0000-000000000039'), ('ir', 'f3800000-0000-0000-0000-00000000003a'),
  ('inv2', 'f3800000-0000-0000-0000-00000000003b'), ('ich', 'f3800000-0000-0000-0000-00000000003c'),
  ('pay1', 'f3800000-0000-0000-0000-000000000041'), ('pay2', 'f3800000-0000-0000-0000-000000000042'),
  ('paydep', 'f3800000-0000-0000-0000-000000000043'), ('paycut', 'f3800000-0000-0000-0000-000000000044'),
  ('w1', 'f3800000-0000-0000-0000-000000000051'), ('w9', 'f3800000-0000-0000-0000-000000000052');

do $$
declare org uuid := zz.id('org'); o uuid := zz.id('owner');
begin
  perform zz.eq('setup', 'admin joins', 'val:' || org, zz.join(zz.id('admin'), zz.invite('admin38', o, org, 'admin', 'Admin')));
  perform zz.eq('setup', 'the corrector joins', 'val:' || org, zz.join(zz.id('fixer'), zz.invite('fixer38', o, org, 'staff', 'Korektor')));
  perform zz.eq('setup', 'staff joins', 'val:' || org, zz.join(zz.id('staff'), zz.invite('staff38', o, org, 'staff', 'Penjaga')));
  perform zz.eq('setup', 'the helper joins', 'val:' || org, zz.join(zz.id('bibi'), zz.invite('bibi38', o, org, 'staff', 'Bibi')));
  perform zz.eq('setup', 'the corrector is flagged', 'ok:1', zz.att(o, format('select public.set_member_can_correct(%L, %L, true)', org, zz.id('fixer')), true));
  perform zz.eq('setup', 'the helper is input-only', 'ok:1', zz.att(o, format('select public.set_member_input_only(%L, %L, true)', org, zz.id('bibi')), true));
end $$;

-- today (the kos's day, WIB) + n
create or replace function zz.bb_d(n int) returns date language sql stable as $$ select (now() at time zone 'Asia/Jakarta')::date + n $$;

insert into public.organizations (id, name, created_by) values (zz.id('org2'), 'Org Dua', zz.id('o2owner'));
insert into public.organization_members (org_id, user_id, email, role) values
  (zz.id('org2'), zz.id('o2owner'), 'owner2@bibi.test', 'owner'),
  -- the corrector is plain staff of the second organisation
  (zz.id('org2'), zz.id('fixer'), 'fixer@bibi.test', 'staff');
insert into public.properties (id, org_id, name) values (zz.id('prop'), zz.id('org'), 'Kos Contoh'), (zz.id('prop2'), zz.id('org2'), 'Kos Lain');
insert into public.rooms (id, org_id, property_id, name, price_daily)
select zz.id(r), zz.id('org'), zz.id('prop'), upper(r), 100000 from unnest(array['r1', 'r2', 'r3', 'r4', 'r5']) r;
insert into public.rooms (id, org_id, property_id, name, price_daily) values (zz.id('room2'), zz.id('org2'), zz.id('prop2'), 'X1', 100000);
insert into public.tenants (id, org_id, property_id, full_name) values
  (zz.id('tenant'), zz.id('org'), zz.id('prop'), 'Tamu Contoh'), (zz.id('tenant2'), zz.id('org2'), zz.id('prop2'), 'Tamu Lain');
insert into public.leases (id, org_id, property_id, room_id, tenant_id, period_type, price_per_period, start_date, end_date, status, checkout_date, notes) values
  -- lm: entered by mistake, nothing paid; lp: entered by mistake, with money on it; lf: a booking that starts later
  (zz.id('lm'), zz.id('org'), zz.id('prop'), zz.id('r1'), zz.id('tenant'), 'daily', 100000, zz.bb_d(-3), zz.bb_d(6), 'active', null, null),
  (zz.id('lp'), zz.id('org'), zz.id('prop'), zz.id('r2'), zz.id('tenant'), 'daily', 100000, zz.bb_d(0), zz.bb_d(8), 'active', null, 'Kamar depan  '),
  (zz.id('le'), zz.id('org'), zz.id('prop'), zz.id('r3'), zz.id('tenant'), 'daily', 100000, zz.bb_d(-20), zz.bb_d(-11), 'ended', zz.bb_d(-10), null),
  (zz.id('lf'), zz.id('org'), zz.id('prop'), zz.id('r4'), zz.id('tenant'), 'daily', 100000, zz.bb_d(5), zz.bb_d(7), 'active', null, null),
  (zz.id('lr'), zz.id('org'), zz.id('prop'), zz.id('r5'), zz.id('tenant'), 'daily', 100000, zz.bb_d(0), zz.bb_d(1), 'active', null, null),
  (zz.id('lc'), zz.id('org'), zz.id('prop'), zz.id('r3'), zz.id('tenant'), 'daily', 100000, zz.bb_d(-30), zz.bb_d(-29), 'cancelled', null, null),
  (zz.id('lease2'), zz.id('org2'), zz.id('prop2'), zz.id('room2'), zz.id('tenant2'), 'daily', 100000, zz.bb_d(0), zz.bb_d(1), 'active', null, null);
insert into public.invoices (id, org_id, property_id, lease_id, invoice_number, invoice_type, period_type, period_start, period_end, quantity, base_amount, extra_amount, total_amount, due_date, status) values
  (zz.id('im1'), zz.id('org'), zz.id('prop'), zz.id('lm'), 'INV-38-1', 'rent', 'daily', zz.bb_d(-3), zz.bb_d(1), 5, 500000, 0, 500000, zz.bb_d(-3), 'unpaid'),
  (zz.id('im2'), zz.id('org'), zz.id('prop'), zz.id('lm'), 'INV-38-2', 'rent', 'daily', zz.bb_d(2), zz.bb_d(6), 5, 500000, 0, 500000, zz.bb_d(2), 'unpaid'),
  (zz.id('imv'), zz.id('org'), zz.id('prop'), zz.id('lm'), 'INV-38-3', 'rent', 'daily', zz.bb_d(2), zz.bb_d(6), 5, 500000, 0, 500000, zz.bb_d(2), 'void'),
  (zz.id('imc'), zz.id('org'), zz.id('prop'), zz.id('lm'), 'INV-38-4', 'charge', null, zz.bb_d(0), zz.bb_d(0), 1, 0, 50000, 50000, zz.bb_d(0), 'unpaid'),
  (zz.id('ip1'), zz.id('org'), zz.id('prop'), zz.id('lp'), 'INV-38-5', 'rent', 'daily', zz.bb_d(0), zz.bb_d(2), 3, 300000, 0, 300000, zz.bb_d(0), 'unpaid'),
  (zz.id('ip2'), zz.id('org'), zz.id('prop'), zz.id('lp'), 'INV-38-6', 'rent', 'daily', zz.bb_d(3), zz.bb_d(5), 3, 300000, 0, 300000, zz.bb_d(3), 'unpaid'),
  (zz.id('ip3'), zz.id('org'), zz.id('prop'), zz.id('lp'), 'INV-38-7', 'rent', 'daily', zz.bb_d(6), zz.bb_d(8), 3, 300000, 0, 300000, zz.bb_d(6), 'unpaid'),
  (zz.id('ie'), zz.id('org'), zz.id('prop'), zz.id('le'), 'INV-38-8', 'rent', 'daily', zz.bb_d(-20), zz.bb_d(-11), 10, 1000000, 0, 1000000, zz.bb_d(-20), 'unpaid'),
  (zz.id('if1'), zz.id('org'), zz.id('prop'), zz.id('lf'), 'INV-38-9', 'rent', 'daily', zz.bb_d(5), zz.bb_d(7), 3, 300000, 0, 300000, zz.bb_d(5), 'unpaid'),
  (zz.id('ir'), zz.id('org'), zz.id('prop'), zz.id('lr'), 'INV-38-10', 'rent', 'daily', zz.bb_d(0), zz.bb_d(1), 2, 200000, 0, 200000, zz.bb_d(0), 'unpaid'),
  (zz.id('ich'), zz.id('org'), zz.id('prop'), zz.id('le'), 'INV-38-11', 'charge', null, zz.bb_d(-10), zz.bb_d(-10), 1, 0, 50000, 50000, zz.bb_d(-10), 'unpaid'),
  (zz.id('inv2'), zz.id('org2'), zz.id('prop2'), zz.id('lease2'), 'INV-38-1', 'rent', 'daily', zz.bb_d(0), zz.bb_d(1), 2, 200000, 0, 200000, zz.bb_d(0), 'unpaid');
insert into public.payments (id, org_id, property_id, invoice_id, lease_id, amount, paid_at, method, kind, created_by) values
  -- ip1 is paid in full, ip2 in part; the second payment does not name the lease, only the invoice
  (zz.id('pay1'), zz.id('org'), zz.id('prop'), zz.id('ip1'), zz.id('lp'), 300000, zz.bb_d(0), 'cash', 'rent', zz.id('bibi')),
  (zz.id('pay2'), zz.id('org'), zz.id('prop'), zz.id('ip2'), null, 100000, zz.bb_d(0), 'transfer', 'rent', zz.id('bibi')),
  (zz.id('paydep'), zz.id('org'), zz.id('prop'), null, zz.id('lp'), 250000, zz.bb_d(0), 'cash', 'deposit', zz.id('bibi')),
  (zz.id('paycut'), zz.id('org'), zz.id('prop'), zz.id('ie'), zz.id('le'), 200000, zz.bb_d(-10), 'deposit', 'rent', zz.id('owner'));

create or replace function zz.bb_up(p_user text, p_table text, p_key text, p_set text, p_keep boolean default false) returns text language sql as $$
  select zz.att(zz.id(p_user), format('update public.%I set %s where id = %L', p_table, p_set, zz.id(p_key)), p_keep);
$$;
create or replace function zz.bb_cancel(p_user text, p_lease text, p_start date, p_keep boolean default false) returns text language sql as $$
  select zz.val(case when p_user is null then null else zz.id(p_user) end,
    format('select public.cancel_mistaken_checkin(%L, %L)', zz.id(p_lease), p_start), p_keep);
$$;
-- start, end, check-out (days from today), status, notes
create or replace function zz.bb_lease(p_lease text) returns text language sql as $$
  select concat_ws('|', start_date - zz.bb_d(0), end_date - zz.bb_d(0), coalesce((checkout_date - zz.bb_d(0))::text, '-'), status, coalesce(notes, '-'))
    from public.leases where id = zz.id(p_lease);
$$;
create or replace function zz.bb_inv(p_lease text) returns text language sql as $$
  select string_agg(invoice_number || ':' || status, ',' order by period_start, invoice_number) from public.invoices where lease_id = zz.id(p_lease);
$$;
create or replace function zz.bb_all() returns text language sql as $$
  select md5(concat((select string_agg(to_jsonb(l)::text, ',' order by id) from public.leases l),
    (select string_agg(to_jsonb(i)::text, ',' order by id) from public.invoices i), (select string_agg(to_jsonb(p)::text, ',' order by id) from public.payments p)));
$$;

-- structure
do $$ begin
  perform zz.ok('structure', 'cancel_mistaken_checkin: security definer, pinned search_path', (
    select prosecdef and 'search_path=public, pg_temp' = any (proconfig) from pg_proc where oid = 'public.cancel_mistaken_checkin(uuid,date)'::regprocedure));
  -- invoices_correction_guard lets the function void invoices because it runs as the owner of the table
  perform zz.ok('structure', '... owned by the owner of invoices', (
    select p.proowner = c.relowner from pg_proc p, pg_class c where p.oid = 'public.cancel_mistaken_checkin(uuid,date)'::regprocedure and c.oid = 'public.invoices'::regclass));
  perform zz.ok('structure', 'the three guards stay security invoker', (
    select count(*) = 3 and not bool_or(prosecdef) from pg_proc where oid in ('public.leases_terms_guard()'::regprocedure,
      'public.invoices_correction_guard()'::regprocedure, 'public.payments_correction_guard()'::regprocedure)));
  perform zz.eq('structure', 'waitlist: nik and tenant_prefill, nullable, no default', 'nik:text:false:false,tenant_prefill:jsonb:false:false',
    (select string_agg(attname || ':' || format_type(atttypid, atttypmod) || ':' || attnotnull || ':' || atthasdef, ',' order by attname)
       from pg_attribute where attrelid = 'public.waitlist'::regclass and attname in ('nik', 'tenant_prefill') and not attisdropped));
  perform zz.eq('structure', 'waitlist: both checks, once each, validated', 'waitlist_nik_check:true,waitlist_tenant_prefill_check:true',
    (select string_agg(conname || ':' || convalidated, ',' order by conname) from pg_constraint
      where conrelid = 'public.waitlist'::regclass and conname in ('waitlist_nik_check', 'waitlist_tenant_prefill_check')));
end $$;

-- 1. invoice quantity
do $$
declare who text;
begin
  foreach who in array array['fixer', 'owner', 'admin'] loop
    perform zz.eq('quantity', who || ' brings the number of periods in step with the dates', 'ok:1',
      zz.bb_up(who, 'invoices', 'im2', format('quantity = 4, period_end = %L, base_amount = 400000, total_amount = 400000', zz.bb_d(5))));
  end loop;
  perform zz.eq('quantity', 'staff without the flag', 'ok:0', zz.bb_up('staff', 'invoices', 'im2', 'quantity = 4'));
  perform zz.eq('quantity', 'the input-only helper', 'ok:0', zz.bb_up('bibi', 'invoices', 'im2', 'quantity = 4'));
  perform zz.eq('quantity', 'the corrector in the other organisation', 'ok:0', zz.bb_up('fixer', 'invoices', 'inv2', 'quantity = 1'));
  perform zz.chk('quantity', 'never below 1', '^err:23514', zz.bb_up('fixer', 'invoices', 'im2', 'quantity = 0'));
  perform zz.chk('quantity', 'a charge keeps its quantity of 1', '^err:23514.*charge_shape', zz.bb_up('fixer', 'invoices', 'imc', 'quantity = 2'));
  perform zz.chk('quantity', 'nothing else came along: period type', 'yang dapat dikoreksi', zz.bb_up('fixer', 'invoices', 'im2', 'quantity = 4, period_type = ''weekly'''));
  perform zz.chk('quantity', '... invoice number', 'yang dapat dikoreksi', zz.bb_up('fixer', 'invoices', 'im2', 'quantity = 4, invoice_number = ''X'''));
  perform zz.chk('quantity', '... voiding', 'membatalkan tagihan', zz.bb_up('fixer', 'invoices', 'im2', 'quantity = 4, status = ''void'''));
  perform zz.chk('quantity', '... bringing a void invoice back', 'membatalkan tagihan', zz.bb_up('fixer', 'invoices', 'imv', 'status = ''unpaid'''));
end $$;

-- 2. payment method: never to or from 'deposit'
do $$
declare
  msg constant text := 'dari atau ke potong jaminan\.$';
  who text;
begin
  perform zz.chk('method', 'the corrector: cash into a deposit deduction', msg, zz.bb_up('fixer', 'payments', 'pay1', 'method = ''deposit'''));
  perform zz.chk('method', 'the corrector: transfer into a deposit deduction', msg, zz.bb_up('fixer', 'payments', 'pay2', 'method = ''deposit'''));
  perform zz.chk('method', 'the corrector: a deposit deduction into cash', msg, zz.bb_up('fixer', 'payments', 'paycut', 'method = ''cash'''));
  perform zz.chk('method', '... hidden in another correction', msg, zz.bb_up('fixer', 'payments', 'pay1', 'amount = 200000, method = ''deposit'', notes = ''x'''));
  perform zz.eq('method', 'the corrector: cash to transfer', 'ok:1', zz.bb_up('fixer', 'payments', 'pay1', 'method = ''transfer'''));
  perform zz.eq('method', 'the corrector: the amount of a deposit deduction, method unchanged', 'ok:1', zz.bb_up('fixer', 'payments', 'paycut', 'amount = 150000, method = ''deposit'''));
  perform zz.eq('method', 'staff without the flag: no update at all', 'ok:0', zz.bb_up('staff', 'payments', 'pay1', 'method = ''deposit'''));
  perform zz.eq('method', 'the input-only helper: no update at all', 'ok:0', zz.bb_up('bibi', 'payments', 'pay1', 'method = ''deposit'''));
  foreach who in array array['owner', 'admin'] loop
    perform zz.eq('method', who || ': to deposit', 'ok:1', zz.bb_up(who, 'payments', 'pay1', 'method = ''deposit'''));
    perform zz.eq('method', who || ': from deposit', 'ok:1', zz.bb_up(who, 'payments', 'paycut', 'method = ''cash'''));
  end loop;
end $$;

-- 3. the check-out day of an ended lease
do $$
declare
  who text;
  msg constant text := 'Hanya pemilik/admin yang dapat mengubah tanggal check-out\.$';
  reopen constant text := 'membuka kembali atau membatalkan sewa yang sudah selesai\.$';
begin
  foreach who in array array['staff', 'bibi'] loop
    perform zz.chk('ended', who || ': checkout_date', msg, zz.bb_up(who, 'leases', 'le', format('checkout_date = %L', zz.bb_d(-12))));
    perform zz.chk('ended', who || ': clears checkout_date', msg, zz.bb_up(who, 'leases', 'le', 'checkout_date = null'));
    perform zz.chk('ended', who || ': end_date', msg, zz.bb_up(who, 'leases', 'le', format('end_date = %L', zz.bb_d(-13))));
    perform zz.chk('ended', who || ': both', msg, zz.bb_up(who, 'leases', 'le', format('checkout_date = %L, end_date = %L', zz.bb_d(-12), zz.bb_d(-13))));
    perform zz.chk('ended', who || ': reopening, the way around it', reopen, zz.bb_up(who, 'leases', 'le', 'status = ''active'''));
    perform zz.chk('ended', who || ': reopening with other dates', reopen, zz.bb_up(who, 'leases', 'le', format('status = ''active'', end_date = %L', zz.bb_d(3))));
    perform zz.chk('ended', who || ': ended into cancelled', reopen, zz.bb_up(who, 'leases', 'le', 'status = ''cancelled'''));
    perform zz.chk('ended', who || ': revise_checkout', msg, zz.val(zz.id(who), format('select public.revise_checkout(%L, %L, %L)', zz.id('le'), zz.bb_d(-10), zz.bb_d(-12))));
    perform zz.eq('ended', who || ': notes and plate of an ended lease, as before', 'ok:1', zz.bb_up(who, 'leases', 'le', 'notes = ''x'', vehicle_plate = ''KB 1 X'''));
    -- the same checkout sent twice (a double tap, a retry)
    perform zz.eq('ended', who || ': the stored values again', 'ok:1',
      zz.bb_up(who, 'leases', 'le', format('status = ''ended'', checkout_date = %L, end_date = %L', zz.bb_d(-10), zz.bb_d(-11))));
    -- what useLeaseActions writes on an active lease
    perform zz.eq('normal flow', who || ': checkout', 'ok:1',
      zz.bb_up(who, 'leases', 'lm', format('status = ''ended'', checkout_date = %L, end_date = %L', zz.bb_d(1), zz.bb_d(0))));
    perform zz.eq('normal flow', who || ': extension', 'ok:1', zz.bb_up(who, 'leases', 'lm', format('end_date = %L', zz.bb_d(10))));
    perform zz.eq('normal flow', who || ': planned check-out', 'ok:1', zz.bb_up(who, 'leases', 'lm', format('planned_checkout_date = %L', zz.bb_d(4))));
    perform zz.eq('normal flow', who || ': room move with its note', 'ok:1', zz.bb_up(who, 'leases', 'lm', format('room_id = %L, notes = ''Pindah''', zz.id('r3'))));
  end loop;
  foreach who in array array['fixer', 'owner', 'admin'] loop
    perform zz.eq('ended', who || ': direct update', 'ok:1', zz.bb_up(who, 'leases', 'le', format('checkout_date = %L, end_date = %L', zz.bb_d(-12), zz.bb_d(-13))));
    perform zz.eq('ended', who || ': revise_checkout', 'val:', zz.val(zz.id(who), format('select public.revise_checkout(%L, %L, %L)', zz.id('le'), zz.bb_d(-10), zz.bb_d(-12))));
  end loop;
  perform zz.eq('ended', 'the operator', 'val:1', zz.su(format('update public.leases set checkout_date = %L where id = %L returning 1', zz.bb_d(-12), zz.id('le'))));
end $$;

-- 4. cancel_mistaken_checkin: refusals
do $$
declare before text := zz.bb_all();
begin
  perform zz.chk('cancel: refused', 'anon', '^err:42501', zz.bb_cancel(null, 'lm', zz.bb_d(-3)));
  perform zz.chk('cancel: refused', 'staff without the flag', 'Hanya pemilik/admin yang dapat membatalkan check-in\.$', zz.bb_cancel('staff', 'lm', zz.bb_d(-3)));
  perform zz.chk('cancel: refused', 'the input-only helper without the flag', 'Hanya pemilik/admin yang dapat membatalkan check-in\.$', zz.bb_cancel('bibi', 'lm', zz.bb_d(-3)));
  perform zz.chk('cancel: refused', 'a stranger: as if the lease did not exist', 'Sewa tidak ditemukan\.$', zz.bb_cancel('stranger', 'lm', zz.bb_d(-3)));
  perform zz.chk('cancel: refused', 'the owner of another organisation: the same', 'Sewa tidak ditemukan\.$', zz.bb_cancel('o2owner', 'lm', zz.bb_d(-3)));
  perform zz.chk('cancel: refused', 'the corrector in an organisation where he has no flag', 'Hanya pemilik/admin', zz.bb_cancel('fixer', 'lease2', zz.bb_d(0)));
  perform zz.chk('cancel: refused', 'the owner on a lease of another organisation', 'Sewa tidak ditemukan\.$', zz.bb_cancel('owner', 'lease2', zz.bb_d(0)));
  perform zz.chk('cancel: refused', 'no such lease', 'Sewa tidak ditemukan\.$', zz.bb_cancel('owner', 'pay1', zz.bb_d(0)));
  perform zz.chk('cancel: refused', 'stale start date', '^err:WB002:.*perangkat lain', zz.bb_cancel('fixer', 'lm', zz.bb_d(-2)));
  perform zz.chk('cancel: refused', 'no start date', 'tidak lengkap', zz.bb_cancel('fixer', 'lm', null));
  perform zz.chk('cancel: refused', 'an ended lease', 'sudah selesai atau sudah dibatalkan', zz.bb_cancel('fixer', 'le', zz.bb_d(-20)));
  perform zz.chk('cancel: refused', 'a cancelled lease', 'sudah selesai atau sudah dibatalkan', zz.bb_cancel('owner', 'lc', zz.bb_d(-30)));
  perform zz.eq('cancel: refused', 'nothing was written', before, zz.bb_all());
end $$;

-- 4. ... without payments: kept, by the corrector
do $$
declare
  f uuid := zz.id('fixer');
  stamp text := ' (' || extract(day from zz.bb_d(0)) || ' ' || (array['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agt', 'Sep', 'Okt', 'Nov', 'Des'])[extract(month from zz.bb_d(0))::int]
    || ' ' || extract(year from zz.bb_d(0)) || ')';
  book text := format('insert into public.leases (org_id, property_id, room_id, tenant_id, period_type, price_per_period, start_date, end_date) values (%L, %L, %L, %L, ''daily'', 100000, %L, %L)',
    zz.id('org'), zz.id('prop'), zz.id('r1'), zz.id('tenant'), zz.bb_d(0), zz.bb_d(3));
  others text;
  money text := (select md5(string_agg(to_jsonb(p)::text, ',' order by id)) from public.payments p);
begin
  select md5(string_agg(to_jsonb(i)::text, ',' order by id)) into others from public.invoices i where lease_id <> zz.id('lm');
  perform zz.chk('cancel: unpaid', 'the room is taken before', '^err:WB003', zz.att(zz.id('bibi'), book));
  perform zz.eq('cancel: unpaid', 'the corrector cancels', 'val:{"amount_kept": 0, "payments_kept": 0, "invoices_voided": 3}', zz.bb_cancel('fixer', 'lm', zz.bb_d(-3), true));
  perform zz.eq('cancel: unpaid', 'the lease: cancelled, end_date = yesterday, no check-out day, one note line',
    '-3|-1|-|cancelled|Check-in dibatalkan karena salah input' || stamp, zz.bb_lease('lm'));
  perform zz.eq('cancel: unpaid', 'every invoice is void, the charge too', 'INV-38-1:void,INV-38-4:void,INV-38-2:void,INV-38-3:void', zz.bb_inv('lm'));
  perform zz.eq('cancel: unpaid', 'invoices of other leases untouched', others,
    (select md5(string_agg(to_jsonb(i)::text, ',' order by id)) from public.invoices i where lease_id <> zz.id('lm')));
  perform zz.eq('cancel: unpaid', 'payments untouched', money, (select md5(string_agg(to_jsonb(p)::text, ',' order by id)) from public.payments p));
  perform zz.eq('cancel: unpaid', 'the room is free: the helper checks the right tenant in', 'ok:1', zz.att(zz.id('bibi'), book));
  perform zz.chk('cancel: unpaid', 'a second tap', 'sudah selesai atau sudah dibatalkan', zz.bb_cancel('fixer', 'lm', zz.bb_d(-3)));
  perform zz.eq('audit', 'the lease: once, by the corrector, active to cancelled', f || ':fixer@bibi.test:active:cancelled',
    (select string_agg(concat_ws(':', changed_by, changed_by_email, old_data ->> 'status', new_data ->> 'status'), ',') from public.audit_log
      where table_name = 'leases' and row_id = zz.id('lm') and action = 'update'));
  perform zz.eq('audit', 'the three voided invoices: by the corrector', '3:' || f || ':unpaid:void',
    (select count(*) || ':' || string_agg(distinct concat_ws(':', changed_by, old_data ->> 'status', new_data ->> 'status'), ',') from public.audit_log
      where table_name = 'invoices' and row_id in (zz.id('im1'), zz.id('im2'), zz.id('imc'), zz.id('imv')) and action = 'update'));
  perform zz.chk('cancel: unpaid', 'the corrector still cannot void an invoice himself', 'membatalkan tagihan', zz.bb_up('fixer', 'invoices', 'ip3', 'status = ''void'''));
end $$;

-- 4. ... with payments; by an input-only corrector, an admin and the owner
do $$
declare
  org uuid := zz.id('org');
  b uuid := zz.id('bibi');
  paid text := (select string_agg(to_jsonb(i)::text, ',' order by id) from public.invoices i where id in (zz.id('ip1'), zz.id('ip2')));
  money text := (select string_agg(to_jsonb(p)::text, ',' order by id) from public.payments p);
  result constant text := 'val:{"amount_kept": 650000, "payments_kept": 3, "invoices_voided": 1}';
begin
  perform zz.eq('cancel: paid', 'before', 'INV-38-5:paid,INV-38-6:partial,INV-38-7:unpaid', zz.bb_inv('lp'));
  perform zz.eq('cancel: paid', 'owner (rolled back)', result, zz.bb_cancel('owner', 'lp', zz.bb_d(0)));
  perform zz.eq('cancel: paid', 'admin (rolled back)', result, zz.bb_cancel('admin', 'lp', zz.bb_d(0)));
  perform zz.eq('cancel: paid', 'the helper gets the flag', 'ok:1', zz.att(zz.id('owner'), format('select public.set_member_can_correct(%L, %L, true)', org, b), true));
  perform zz.eq('cancel: paid', 'the input-only corrector: what is kept is reported (rent, a payment without lease_id, the deposit)', result, zz.bb_cancel('bibi', 'lp', zz.bb_d(0), true));
  perform zz.eq('cancel: paid', 'only the invoice without a payment is void', 'INV-38-5:paid,INV-38-6:partial,INV-38-7:void', zz.bb_inv('lp'));
  perform zz.eq('cancel: paid', 'the paid and the part-paid invoice are exactly as they were', paid,
    (select string_agg(to_jsonb(i)::text, ',' order by id) from public.invoices i where id in (zz.id('ip1'), zz.id('ip2'))));
  perform zz.eq('cancel: paid', 'every payment is exactly as it was', money, (select string_agg(to_jsonb(p)::text, ',' order by id) from public.payments p));
  perform zz.chk('cancel: paid', 'the lease: end_date never before the start, the old note kept above the new line',
    '^0\|0\|-\|cancelled\|Kamar depan\nCheck-in dibatalkan karena salah input \([0-9]+ [A-Z][a-z]{2} [0-9]{4}\)$', zz.bb_lease('lp'));
  perform zz.eq('audit', 'the lease and the invoice: by the helper', 'invoices:' || b || ',leases:' || b,
    (select string_agg(table_name || ':' || changed_by, ',' order by table_name) from public.audit_log
      where action = 'update' and (row_id in (zz.id('lp'), zz.id('ip1'), zz.id('ip2'), zz.id('ip3')) and changed_by = b)));
  perform zz.eq('audit', 'no history row of a payment', '0', (select count(*)::text from public.audit_log where table_name = 'payments' and action <> 'insert'));
  -- a booking that has not started yet
  perform zz.eq('cancel: booking', 'cancelled by the admin', 'val:{"amount_kept": 0, "payments_kept": 0, "invoices_voided": 1}', zz.bb_cancel('admin', 'lf', zz.bb_d(5), true));
  perform zz.chk('cancel: booking', 'end_date = start_date', '^5\|5\|-\|cancelled\|', zz.bb_lease('lf'));
  perform zz.att(zz.id('owner'), format('select public.set_member_can_correct(%L, %L, false)', org, b), true);
  perform zz.chk('cancel: paid', 'without the flag she is refused again', 'Hanya pemilik/admin', zz.bb_cancel('bibi', 'lr', zz.bb_d(0)));
end $$;

-- 4. ... a payment of the lease is being saved on another phone (not committed yet): it counts, and its invoice stays
select zz.dbl_open('b1', zz.id('staff'));
select set_config('zz.pid', zz.dbl_open('b2', zz.id('fixer'))::text, false);
select zz.dblink_exec('b1', 'begin');
select zz.dblink_exec('b1', format('insert into public.payments (org_id, property_id, invoice_id, amount, paid_at, method, kind) values (%L, %L, %L, 200000, %L, ''cash'', ''rent'')',
  zz.id('org'), zz.id('prop'), zz.id('ir'), zz.bb_d(0)));
select zz.dblink_send_query('b2', format('select public.cancel_mistaken_checkin(%L, %L)::text', zz.id('lr'), zz.bb_d(0)));
select zz.eq('race', 'the cancellation waits for the payment', 'Lock', zz.wait_for_lock(current_setting('zz.pid')::int));
select zz.dblink_exec('b1', 'commit');
select zz.eq('race', '... and then sees it', '{"amount_kept": 200000, "payments_kept": 1, "invoices_voided": 0}', (select r from zz.dblink_get_result('b2') as t(r text)));
select * from zz.dblink_get_result('b2') as t(r text);
select zz.dblink_disconnect('b1'), zz.dblink_disconnect('b2');
select zz.eq('race', 'the paid invoice stands, the lease is cancelled', 'INV-38-10:paid:cancelled',
  (select zz.bb_inv('lr') || ':' || status from public.leases where id = zz.id('lr')));

-- 5. waitlist: nik and tenant_prefill, and who may do what
insert into public.waitlist (id, org_id, name) values (zz.id('w9'), zz.id('org2'), 'Tamu org dua');
do $$
declare
  b uuid := zz.id('bibi');
  ins text := 'insert into public.waitlist (id, org_id, name, nik, tenant_prefill) values (%L, %L, ''Calon Tamu'', %L, %L)';
  big text := jsonb_build_object('alamat', repeat('x', 3986))::text;
begin
  perform zz.eq('waitlist', 'the prefill of the size test is 4000 bytes', '4000', octet_length(big::jsonb::text)::text);
  perform zz.eq('waitlist', 'the input-only helper adds an entry', 'ok:1',
    zz.att(b, format(ins, zz.id('w1'), zz.id('org'), '6171000000000001', '{"full_name": "Calon Tamu", "gender": "P"}'), true));
  perform zz.eq('waitlist', '... reads it back', 'val:6171000000000001:P:' || b,
    zz.val(b, format('select nik || '':'' || (tenant_prefill ->> ''gender'') || '':'' || created_by from public.waitlist where id = %L', zz.id('w1'))));
  perform zz.eq('waitlist', '... sees only her organisation', 'val:1', zz.val(b, 'select count(*) from public.waitlist'));
  perform zz.eq('waitlist', '... changes it', 'ok:1', zz.bb_up('bibi', 'waitlist', 'w1', 'nik = ''6171000000000002'', status = ''booked''', true));
  perform zz.eq('waitlist', '... clears both', 'ok:1', zz.bb_up('bibi', 'waitlist', 'w1', 'nik = null, tenant_prefill = null'));
  perform zz.eq('waitlist', '... cannot delete it', 'ok:0', zz.att(b, format('delete from public.waitlist where id = %L', zz.id('w1'))));
  perform zz.eq('waitlist', '... nor change one of another organisation', 'ok:0', zz.bb_up('bibi', 'waitlist', 'w9', 'nik = null'));
  perform zz.chk('waitlist', '... nor add one there', '^err:42501', zz.att(b, format(ins, gen_random_uuid(), zz.id('org2'), null, null)));
  perform zz.eq('waitlist', 'the corrector cannot delete it either', 'ok:0', zz.att(zz.id('fixer'), format('delete from public.waitlist where id = %L', zz.id('w1'))));
  perform zz.eq('waitlist', 'the owner can', 'ok:1', zz.att(zz.id('owner'), format('delete from public.waitlist where id = %L', zz.id('w1'))));
  perform zz.chk('waitlist', 'nik: 15 digits', '^err:23514.*waitlist_nik_check', zz.bb_up('bibi', 'waitlist', 'w1', 'nik = ''617100000000000'''));
  perform zz.chk('waitlist', 'nik: 17 digits', '^err:23514.*waitlist_nik_check', zz.bb_up('bibi', 'waitlist', 'w1', 'nik = ''61710000000000012'''));
  perform zz.chk('waitlist', 'nik: a letter', '^err:23514.*waitlist_nik_check', zz.bb_up('bibi', 'waitlist', 'w1', 'nik = ''617100000000000O'''));
  perform zz.chk('waitlist', 'nik: empty', '^err:23514.*waitlist_nik_check', zz.bb_up('bibi', 'waitlist', 'w1', 'nik = '''''));
  perform zz.chk('waitlist', 'nik: a line break after the 16 digits', '^err:23514.*waitlist_nik_check', zz.bb_up('bibi', 'waitlist', 'w1', 'nik = E''6171000000000001\n'''));
  perform zz.eq('waitlist', 'prefill: 4000 bytes', 'ok:1', zz.bb_up('bibi', 'waitlist', 'w1', format('tenant_prefill = %L', big)));
  perform zz.chk('waitlist', 'prefill: 4001 bytes', '^err:23514.*waitlist_tenant_prefill_check',
    zz.bb_up('bibi', 'waitlist', 'w1', format('tenant_prefill = %L', jsonb_build_object('alamat', repeat('x', 3987)))));
  perform zz.chk('waitlist', 'prefill: bytes count, not characters', '^err:23514.*waitlist_tenant_prefill_check',
    zz.bb_up('bibi', 'waitlist', 'w1', format('tenant_prefill = %L', jsonb_build_object('alamat', repeat('é', 2100)))));
  perform zz.chk('waitlist', 'prefill: a list', '^err:23514.*waitlist_tenant_prefill_check', zz.bb_up('bibi', 'waitlist', 'w1', 'tenant_prefill = ''[]'''));
  perform zz.chk('waitlist', 'prefill: a text', '^err:23514.*waitlist_tenant_prefill_check', zz.bb_up('bibi', 'waitlist', 'w1', 'tenant_prefill = ''"x"'''));
  perform zz.chk('waitlist', 'prefill: JSON null (SQL null is the way to clear it)', '^err:23514.*waitlist_tenant_prefill_check', zz.bb_up('bibi', 'waitlist', 'w1', 'tenant_prefill = ''null'''));
end $$;
