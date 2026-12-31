-- Data historis (SPEC 7.34.1): public.history_income, income imported by the operator from the owner's previous app.
-- Every member of the organisation reads; only owners/admins update, and only status and remark (column grant); nobody
-- inserts or deletes through the API; the constraints hold for the operator's own imports; deleting a kos clears
-- property_id; the change log records updates and deletions but not insertions; the table is in export_backup().
-- Fixture rows are inserted as the superuser (that is how the operator imports).
\set ON_ERROR_STOP on
select set_config('zz.suite', '34-data-historis', false);
select zz.reset_data();

select zz.user('owner', '11111111-3434-0000-0000-000000000001', 'owner@historis.test');
select zz.user('admin', '22222222-3434-0000-0000-000000000002', 'admin@historis.test');
select zz.user('staff', '33333333-3434-0000-0000-000000000003', 'staff@historis.test');
select zz.user('o2owner', '44444444-3434-0000-0000-000000000004', 'owner2@historis.test');
select zz.user('stranger', '55555555-3434-0000-0000-000000000005', 'stranger@historis.test');
select zz.su('select public.set_setup_code(''HISTORIS-34'')', true);
select zz.join(zz.id('owner'), 'HISTORIS-34');
insert into zz.ids select 'org', id from public.organizations;
insert into zz.ids values
  ('org2', 'aaaa3400-0000-0000-0000-000000000002'),
  ('prop', 'f3400000-0000-0000-0000-000000000001'), ('prop_gone', 'f3400000-0000-0000-0000-000000000002'),
  ('prop2', 'f3400000-0000-0000-0000-000000000003'),
  ('h1', 'e3400000-0000-0000-0000-000000000001'), ('h2', 'e3400000-0000-0000-0000-000000000002'),
  ('h3', 'e3400000-0000-0000-0000-000000000003'), ('h_gone', 'e3400000-0000-0000-0000-000000000004'),
  ('h_org2', 'e3400000-0000-0000-0000-000000000005');

do $$
declare org uuid := zz.id('org');
begin
  perform zz.eq('setup', 'admin joins', 'val:' || org, zz.join(zz.id('admin'), zz.invite('admin', zz.id('owner'), org, 'admin', 'Istri')));
  perform zz.eq('setup', 'staff joins', 'val:' || org, zz.join(zz.id('staff'), zz.invite('staff', zz.id('owner'), org, 'staff', 'Penjaga')));
end $$;

-- a second organisation (operator-made), a kos in each, and the operator's import
insert into public.organizations (id, name, created_by) values (zz.id('org2'), 'Org Dua', zz.id('o2owner'));
insert into public.organization_members (org_id, user_id, email, role) values (zz.id('org2'), zz.id('o2owner'), 'owner2@historis.test', 'owner');
insert into public.properties (id, org_id, name) values
  (zz.id('prop'), zz.id('org'), 'Kos Melati'), (zz.id('prop_gone'), zz.id('org'), 'Kos Lama'), (zz.id('prop2'), zz.id('org2'), 'Kos Dua');

-- old updated_at, so that "moves forward" is visible inside one transaction
insert into public.history_income (id, org_id, property_id, source, source_ref, paid_at, period_start, period_end, property_label, room_label, tenant_name, note, amount, updated_at) values
  (zz.id('h1'), zz.id('org'), zz.id('prop'), 'kelolapro', '1', '2024-03-05', '2024-03-01', '2024-03-31', 'Melati', 'A1', 'Budi', 'sewa Maret', 1500000, '2020-01-01'),
  (zz.id('h2'), zz.id('org'), zz.id('prop'), 'kelolapro', '2', '2024-03-06', null, null, 'Melati', 'A2', 'Sari', '', 1600000, '2020-01-01'),
  (zz.id('h3'), zz.id('org'), null, 'kelolapro', '3', '2024-04-01', null, null, '', '', '', 'pengembalian', -200000, '2020-01-01'),
  (zz.id('h_gone'), zz.id('org'), zz.id('prop_gone'), 'kelolapro', '4', '2024-05-01', null, null, 'Lama', 'X', 'Tono', '', 900000, '2020-01-01'),
  (zz.id('h_org2'), zz.id('org2'), zz.id('prop2'), 'kelolapro', '1', '2024-03-05', null, null, 'Dua', 'B1', 'Wati', '', 700000, '2020-01-01');

-- structure
do $$
begin
  perform zz.ok('structure', 'RLS enabled', (select relrowsecurity from pg_class where oid = 'public.history_income'::regclass));
  perform zz.eq('structure', 'policies: a member select and an admin update, nothing else',
    'SELECT:is_org_member,UPDATE:is_org_admin',
    (select string_agg(cmd || ':' || case when qual like '%is_org_admin%' then 'is_org_admin' when qual like '%is_org_member%' then 'is_org_member' else qual end, ',' order by cmd)
       from pg_policies where schemaname = 'public' and tablename = 'history_income' and permissive = 'PERMISSIVE'));
  -- the one restrictive policy ("Hanya input", 35-input-only.sql) only takes away
  perform zz.eq('structure', 'restrictive: only the input-only select policy', 'history_income_input_only_select:SELECT',
    (select string_agg(policyname || ':' || cmd, ',') from pg_policies where schemaname = 'public' and tablename = 'history_income' and permissive = 'RESTRICTIVE'));
  perform zz.ok('structure', 'authenticated: SELECT only, no insert, delete or truncate', has_table_privilege('authenticated', 'public.history_income', 'SELECT')
    and not has_table_privilege('authenticated', 'public.history_income', 'INSERT,DELETE,TRUNCATE,REFERENCES,TRIGGER'));
  perform zz.ok('structure', 'authenticated: UPDATE on status and remark only',
    has_column_privilege('authenticated', 'public.history_income', 'status', 'UPDATE')
    and has_column_privilege('authenticated', 'public.history_income', 'remark', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.history_income', 'amount', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.history_income', 'paid_at', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.history_income', 'org_id', 'UPDATE')
    and not has_column_privilege('authenticated', 'public.history_income', 'source_ref', 'UPDATE'));
  perform zz.ok('structure', 'anon has no privilege at all', not has_table_privilege('anon', 'public.history_income', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
    and not has_any_column_privilege('anon', 'public.history_income', 'SELECT,INSERT,UPDATE'));
  perform zz.eq('structure', 'audit trigger on update and delete only (not insert)', 'history_income_audit:UPDATE+DELETE',
    (select string_agg(tgname || ':' || concat_ws('+', case when tgtype & 4 <> 0 then 'INSERT' end, case when tgtype & 16 <> 0 then 'UPDATE' end, case when tgtype & 8 <> 0 then 'DELETE' end), ',')
       from pg_trigger where tgrelid = 'public.history_income'::regclass and tgfoid = 'public.audit_row_change'::regproc and not tgisinternal));
  perform zz.eq('structure', 'the import itself (superuser insert of five rows) wrote no change-log row', '0',
    (select count(*)::text from public.audit_log where table_name = 'history_income'));
end $$;

-- 1. who reads
do $$
declare
  org uuid := zz.id('org');
begin
  perform zz.eq('read', 'owner reads the four rows of the organisation', 'val:4', zz.val(zz.id('owner'), 'select count(*) from public.history_income'));
  perform zz.eq('read', 'admin reads them', 'val:4', zz.val(zz.id('admin'), 'select count(*) from public.history_income'));
  perform zz.eq('read', 'staff reads them (same as payments)', 'val:4', zz.val(zz.id('staff'), 'select count(*) from public.history_income'));
  perform zz.eq('read', 'staff sees the amounts', 'val:3800000', zz.val(zz.id('staff'), 'select sum(amount) from public.history_income'));
  perform zz.eq('read', 'a member of another organisation reads only his own row', 'val:1', zz.val(zz.id('o2owner'), 'select count(*) from public.history_income'));
  perform zz.eq('read', '... and none of the first organisation', 'val:0',
    zz.val(zz.id('o2owner'), format('select count(*) from public.history_income where org_id = %L', org)));
  perform zz.eq('read', 'a signed-in non-member reads none', 'val:0', zz.val(zz.id('stranger'), 'select count(*) from public.history_income'));
  -- 10. anon
  perform zz.chk('read', 'anon cannot read the table', '^err:42501', zz.val(null, 'select count(*) from public.history_income'));
  perform zz.chk('read', 'anon cannot update it', '^err:42501', zz.att(null, 'update public.history_income set remark = ''x'''));
end $$;

-- 3, 5. what nobody may do: columns other than status and remark, insert, delete (all attempts are rolled back)
do $$
declare
  org uuid := zz.id('org');
  o uuid := zz.id('owner');
  h text := zz.id('h1')::text;
begin
  perform zz.chk('columns', 'owner cannot change amount', '^err:42501', zz.att(o, format('update public.history_income set amount = 1 where id = %L', h)));
  perform zz.chk('columns', 'owner cannot change paid_at', '^err:42501', zz.att(o, format('update public.history_income set paid_at = ''2025-01-01'' where id = %L', h)));
  perform zz.chk('columns', 'owner cannot change tenant_name', '^err:42501', zz.att(o, format('update public.history_income set tenant_name = ''Lain'' where id = %L', h)));
  perform zz.chk('columns', 'owner cannot change source_ref', '^err:42501', zz.att(o, format('update public.history_income set source_ref = ''99'' where id = %L', h)));
  perform zz.chk('columns', 'owner cannot move a row to another organisation', '^err:42501',
    zz.att(o, format('update public.history_income set org_id = %L where id = %L', zz.id('org2'), h)));
  perform zz.chk('columns', 'a change of status together with another column is refused as a whole', '^err:42501',
    zz.att(o, format('update public.history_income set status = ''review'', remark = ''cek'', amount = 5 where id = %L', h)));
  perform zz.chk('columns', 'admin cannot change amount either', '^err:42501', zz.att(zz.id('admin'), format('update public.history_income set amount = 1 where id = %L', h)));
  perform zz.chk('insert', 'owner cannot insert a row', '^err:42501', zz.att(o, format(
    'insert into public.history_income (org_id, source, source_ref, paid_at, amount) values (%L, ''kelolapro'', ''500'', ''2024-06-01'', 1000)', org)));
  perform zz.chk('insert', 'admin cannot insert a row', '^err:42501', zz.att(zz.id('admin'), format(
    'insert into public.history_income (org_id, source, source_ref, paid_at, amount) values (%L, ''kelolapro'', ''501'', ''2024-06-01'', 1000)', org)));
  perform zz.chk('delete', 'owner cannot delete a row', '^err:42501', zz.att(o, format('delete from public.history_income where id = %L', h)));
  perform zz.chk('delete', 'owner cannot delete them all', '^err:42501', zz.att(o, 'delete from public.history_income'));
  perform zz.chk('delete', 'owner cannot truncate', '^err:42501', zz.att(o, 'truncate public.history_income'));
  perform zz.eq('delete', 'the four rows are all still there', '4', (select count(*)::text from public.history_income where org_id = org));
  perform zz.eq('delete', 'row h1 is unchanged', '1500000|2024-03-05|Budi|1|counted',
    (select concat_ws('|', amount, paid_at, tenant_name, source_ref, status) from public.history_income where id = zz.id('h1')));
  -- the other organisation's owner and a non-member cannot touch the rows either
  perform zz.eq('columns', 'another organisation owner updates 0 rows of this organisation', 'ok:0',
    zz.att(zz.id('o2owner'), format('update public.history_income set status = ''excluded'', remark = ''x'' where id = %L', h)));
  perform zz.eq('columns', 'a non-member updates 0 rows', 'ok:0',
    zz.att(zz.id('stranger'), format('update public.history_income set status = ''excluded'', remark = ''x'' where id = %L', h)));
end $$;

-- 4. staff
do $$
begin
  perform zz.eq('staff', 'staff update changes 0 rows', 'ok:0',
    zz.att(zz.id('staff'), format('update public.history_income set status = ''excluded'', remark = ''coba'' where id = %L', zz.id('h1')), true));
  perform zz.eq('staff', '... and the row is unchanged', 'counted||2020-01-01',
    (select concat_ws('|', status, remark, updated_at::date) from public.history_income where id = zz.id('h1')));
  perform zz.eq('staff', 'staff update of every row changes 0 rows', 'ok:0', zz.att(zz.id('staff'), 'update public.history_income set remark = ''x''', true));
  perform zz.eq('staff', 'staff changed nothing in the change log', '0', (select count(*)::text from public.audit_log where table_name = 'history_income'));
end $$;

-- 2, 8. owner and admin update status and remark
do $$
declare
  o uuid := zz.id('owner');
  a uuid := zz.id('admin');
  before_ts timestamptz;
begin
  perform zz.eq('update', 'owner marks h1 as review with a remark', 'ok:1',
    zz.att(o, format('update public.history_income set status = ''review'', remark = ''Mungkin sama dengan pembayaran Maret'' where id = %L', zz.id('h1')), true));
  perform zz.eq('update', '... status and remark are the new ones', 'review|Mungkin sama dengan pembayaran Maret',
    (select status || '|' || remark from public.history_income where id = zz.id('h1')));
  perform zz.ok('update', '... updated_at moved forward', (select updated_at > '2020-01-01'::timestamptz from public.history_income where id = zz.id('h1')));
  perform zz.eq('update', '... nothing else changed', '1500000|2024-03-05|Budi|1|Melati',
    (select concat_ws('|', amount, paid_at, tenant_name, source_ref, property_label) from public.history_income where id = zz.id('h1')));
  perform zz.eq('update', 'admin excludes h2 with a remark', 'ok:1',
    zz.att(a, format('update public.history_income set status = ''excluded'', remark = ''Tercatat dua kali'' where id = %L', zz.id('h2')), true));
  perform zz.eq('update', '... stored', 'excluded|Tercatat dua kali',
    (select status || '|' || remark from public.history_income where id = zz.id('h2')));
  perform zz.ok('update', '... updated_at moved forward', (select updated_at > '2020-01-01'::timestamptz from public.history_income where id = zz.id('h2')));
  perform zz.eq('update', 'owner may set a remark on a counted row', 'ok:1',
    zz.att(o, format('update public.history_income set remark = ''Sudah dicek'' where id = %L', zz.id('h3')), true));
  perform zz.eq('update', 'owner may set a row back to counted with a remark', 'ok:1',
    zz.att(o, format('update public.history_income set status = ''counted'' where id = %L', zz.id('h3')), true));
  perform zz.chk('update', 'review with a blank remark is refused through the API too', '^err:23514',
    zz.att(o, format('update public.history_income set status = ''review'', remark = '''' where id = %L', zz.id('h3'))));
  perform zz.chk('update', 'excluded with only spaces as remark is refused', '^err:23514',
    zz.att(o, format('update public.history_income set status = ''excluded'', remark = ''   '' where id = %L', zz.id('h3'))));
  perform zz.chk('update', 'a status outside the three is refused', '^err:23514',
    zz.att(o, format('update public.history_income set status = ''hapus'', remark = ''x'' where id = %L', zz.id('h3'))));

  -- 8. change log
  perform zz.eq('log', 'h1: exactly one change-log row', '1',
    (select count(*)::text from public.audit_log where table_name = 'history_income' and row_id = zz.id('h1')));
  perform zz.ok('log', '... an update by the owner', exists (
    select 1 from public.audit_log where table_name = 'history_income' and row_id = zz.id('h1') and action = 'update' and changed_by = o
      and org_id = zz.id('org')));
  perform zz.eq('log', '... old_data and new_data show the status change', 'counted>review',
    (select (old_data ->> 'status') || '>' || (new_data ->> 'status') from public.audit_log where table_name = 'history_income' and row_id = zz.id('h1')));
  perform zz.eq('log', '... and the remark', '>Mungkin sama dengan pembayaran Maret',
    (select (old_data ->> 'remark') || '>' || (new_data ->> 'remark') from public.audit_log where table_name = 'history_income' and row_id = zz.id('h1')));
  perform zz.ok('log', 'h2: the admin is named', exists (
    select 1 from public.audit_log where table_name = 'history_income' and row_id = zz.id('h2') and action = 'update' and changed_by = a));
  perform zz.eq('log', 'no insert row anywhere for the table', '0',
    (select count(*)::text from public.audit_log where table_name = 'history_income' and action = 'insert'));
  perform zz.eq('log', 'only the three real changes (h1, h2, h3) are logged', '3',
    (select count(*)::text from public.audit_log where table_name = 'history_income'));
end $$;

-- the operator's own writes, as the superuser. Each is rolled back, so the data stays as above.
do $$
declare
  org uuid := zz.id('org');
  o2 uuid := zz.id('org2');
  ins text := 'insert into public.history_income (org_id, source, source_ref, paid_at, amount, status, remark) values (%L, %L, %L, ''2024-06-01'', %s, %L, %L) returning id::text';
begin
  -- 6. constraints
  perform zz.chk('constraint', 'amount 0 is refused', '^err:23514', zz.su(format(ins, org, 'kelolapro', '10', '0', 'counted', '')));
  perform zz.chk('constraint', 'a status outside the three is refused', '^err:23514', zz.su(format(ins, org, 'kelolapro', '10', '100', 'pending', 'x')));
  perform zz.chk('constraint', 'review with a blank remark is refused', '^err:23514', zz.su(format(ins, org, 'kelolapro', '10', '100', 'review', '')));
  perform zz.chk('constraint', 'review with a remark of spaces is refused', '^err:23514', zz.su(format(ins, org, 'kelolapro', '10', '100', 'review', '  ')));
  perform zz.chk('constraint', 'excluded with a blank remark is refused', '^err:23514', zz.su(format(ins, org, 'kelolapro', '10', '100', 'excluded', '')));
  perform zz.chk('constraint', 'a remark of only a line break is refused', '^err:23514', zz.su(format(ins, org, 'kelolapro', '10', '100', 'excluded', E'\n')));
  perform zz.chk('constraint', 'a remark of only a tab is refused', '^err:23514', zz.su(format(ins, org, 'kelolapro', '10', '100', 'review', E'\t')));
  perform zz.chk('constraint', 'a remark of only a non-breaking space is refused', '^err:23514', zz.su(format(ins, org, 'kelolapro', '10', '100', 'review', E'\u00a0')));
  perform zz.chk('constraint', 'a source_ref with a leading space is refused (no second import of row 1)', '^err:23514', zz.su(format(ins, org, 'kelolapro', ' 1', '100', 'counted', '')));
  perform zz.chk('constraint', 'a source in another letter case is refused (no second import of row 1)', '^err:23514', zz.su(format(ins, org, 'KelolaPro', '1', '100', 'counted', '')));
  perform zz.chk('constraint', 'review with a remark is allowed', '^val:', zz.su(format(ins, org, 'kelolapro', '10', '100', 'review', 'cek')));
  perform zz.chk('constraint', 'excluded with a remark is allowed', '^val:', zz.su(format(ins, org, 'kelolapro', '10', '100', 'excluded', 'dobel')));
  perform zz.chk('constraint', 'counted with an empty remark is allowed', '^val:', zz.su(format(ins, org, 'kelolapro', '10', '100', 'counted', '')));
  perform zz.chk('constraint', 'a negative amount is allowed', '^val:', zz.su(format(ins, org, 'kelolapro', '10', '-100', 'counted', '')));
  perform zz.chk('constraint', 'the same (org, source, source_ref) is refused', '^err:23505', zz.su(format(ins, org, 'kelolapro', '1', '100', 'counted', '')));
  perform zz.chk('constraint', 'the same reference in another organisation is allowed', '^val:', zz.su(format(ins, o2, 'kelolapro', '2', '100', 'counted', '')));
  perform zz.chk('constraint', 'the same reference under another source is allowed', '^val:', zz.su(format(ins, org, 'sumber-lain', '1', '100', 'counted', '')));
  perform zz.chk('constraint', 'a blank source is refused', '^err:23514', zz.su(format(ins, org, ' ', '10', '100', 'counted', '')));
  perform zz.chk('constraint', 'a blank source_ref is refused', '^err:23514', zz.su(format(ins, org, 'kelolapro', ' ', '100', 'counted', '')));
  perform zz.chk('constraint', 'a missing paid_at is refused', '^err:23502', zz.su(format(
    'insert into public.history_income (org_id, source, source_ref, amount) values (%L, ''kelolapro'', ''11'', 100)', org)));
  perform zz.chk('constraint', 'a kos of another organisation is refused', '^err:23503', zz.su(format(
    'insert into public.history_income (org_id, property_id, source, source_ref, paid_at, amount) values (%L, %L, ''kelolapro'', ''12'', ''2024-06-01'', 100)', org, zz.id('prop2'))));
  perform zz.eq('constraint', 'defaults: empty texts, counted, empty remark', 'val:||||counted|',
    zz.su(format('insert into public.history_income (org_id, source, source_ref, paid_at, amount) values (%L, ''kelolapro'', ''13'', ''2024-06-01'', 100) returning concat_ws(''|'', property_label, room_label, tenant_name, note, status, remark)', org)));
end $$;

-- 7. deleting a kos leaves the history row, without the kos
do $$
begin
  perform zz.eq('property', 'the row of the kos to be deleted points at it', zz.id('prop_gone')::text,
    (select property_id::text from public.history_income where id = zz.id('h_gone')));
  perform zz.su(format('delete from public.properties where id = %L returning id::text', zz.id('prop_gone')), true);
  perform zz.ok('property', 'the kos is gone', not exists (select 1 from public.properties where id = zz.id('prop_gone')));
  perform zz.ok('property', 'the history row is still there', exists (select 1 from public.history_income where id = zz.id('h_gone')));
  perform zz.ok('property', '... with property_id null', (select property_id is null from public.history_income where id = zz.id('h_gone')));
  perform zz.eq('property', '... and its organisation, amount and label kept', zz.id('org')::text || '|900000|Lama',
    (select org_id::text || '|' || amount || '|' || property_label from public.history_income where id = zz.id('h_gone')));
  perform zz.eq('property', 'the other history rows keep their kos', zz.id('prop')::text,
    (select property_id::text from public.history_income where id = zz.id('h1')));
end $$;

-- 9. backup
do $$
declare
  b jsonb := public.export_backup();
  f jsonb;
  f2 jsonb;
  read_hi text := 'allowed';
begin
  select e into f from jsonb_array_elements(b) e where e ->> 'orgName' = (select name from public.organizations where id = zz.id('org'));
  select e into f2 from jsonb_array_elements(b) e where e ->> 'orgName' = 'Org Dua';
  perform zz.ok('backup', 'export_backup has a history_income key for the organisation', f -> 'tables' ? 'history_income');
  perform zz.eq('backup', '... with its four rows', '4', jsonb_array_length(f -> 'tables' -> 'history_income')::text);
  perform zz.eq('backup', '... in created_at, id order, with the full row', '1500000|kelolapro|review',
    (select concat_ws('|', x ->> 'amount', x ->> 'source', x ->> 'status') from jsonb_array_elements(f -> 'tables' -> 'history_income') x where x ->> 'id' = zz.id('h1')::text));
  perform zz.eq('backup', 'the other organisation has only its own row', '1',
    jsonb_array_length(f2 -> 'tables' -> 'history_income')::text);
  perform zz.ok('backup', '... which is not a row of the first organisation', not exists (
    select 1 from jsonb_array_elements(f -> 'tables' -> 'history_income') x where x ->> 'id' = zz.id('h_org2')::text));
  execute 'set local role woombad_backup';
  begin perform 1 from public.history_income limit 1; exception when insufficient_privilege then read_hi := 'denied'; end;
  execute 'reset role';
  perform zz.eq('backup', 'the backup role cannot read the table directly', 'denied', read_hi);
  perform zz.eq('backup', 'nor can an app user run the export', 'true',
    (zz.att(zz.id('owner'), 'select public.export_backup()') like '%permission denied%')::text);
end $$;

-- an owner's delete of a row is not possible, but the operator's is recorded in the change log
do $$
begin
  perform zz.su(format('delete from public.history_income where id = %L returning id::text', zz.id('h_org2')), true);
  perform zz.eq('log', 'an operator delete is recorded (action delete, no author)', 'delete|true',
    (select action || '|' || (changed_by is null)::text from public.audit_log where table_name = 'history_income' and row_id = zz.id('h_org2')));
end $$;
