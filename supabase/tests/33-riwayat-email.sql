-- Riwayat perubahan (SPEC 7.33.8): audit_log.changed_by_email, the actor's e-mail kept at the time of the change so the
-- history still names a person after he is removed from the organisation. Written by the audit trigger from auth.users;
-- null for operator changes and for accounts without an e-mail; never a reason for the audited change to fail; not
-- writable through the API; older rows of current members are filled in by schema.sql.
\set ON_ERROR_STOP on
select set_config('zz.suite', '33-riwayat-email', false);
select zz.reset_data();

select zz.user('owner', '11111111-3333-0000-0000-000000000001', 'owner@riwayat.test');
select zz.user('staff', '33333333-3333-0000-0000-000000000003', 'staff@riwayat.test');
select zz.user('noemail', '66666666-3333-0000-0000-000000000006', null);
select zz.su('select public.set_setup_code(''RIWAYAT-33'')', true);
select zz.join(zz.id('owner'), 'riwayat33');
insert into zz.ids select 'org', id from public.organizations;
insert into zz.ids values
  ('prop', 'f3300000-0000-0000-0000-000000000001'),
  ('t1', 'f3300000-0000-0000-0000-000000000011'), ('t2', 'f3300000-0000-0000-0000-000000000012');

do $$
declare
  o uuid := zz.id('owner');
  s uuid := zz.id('staff');
  n uuid := zz.id('noemail');
  org uuid := zz.id('org');
  r text;
begin
  perform zz.ok('column', 'audit_log.changed_by_email is a nullable text column', exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'audit_log' and column_name = 'changed_by_email' and data_type = 'text' and is_nullable = 'YES'));

  -- written with every change, for every action
  perform zz.ok('email', 'joining (membership row) is recorded with the e-mail', exists (
    select 1 from public.audit_log where table_name = 'organization_members' and action = 'insert' and changed_by = o and changed_by_email = 'owner@riwayat.test'));
  perform zz.eq('setup', 'staff joins as staff', 'val:' || org, zz.join(s, zz.invite('staff', o, org, 'staff', 'Penjaga')));
  perform zz.eq('seed', 'kos by the owner', 'ok:1', zz.att(o, format('insert into public.properties (id, org_id, name) values (%L, %L, %L)', zz.id('prop'), org, 'Kos Melati'), true));
  perform zz.eq('email', 'insert: the property row names the owner', 'owner@riwayat.test',
    (select changed_by_email from public.audit_log where table_name = 'properties' and row_id = zz.id('prop') and action = 'insert'));
  perform zz.eq('seed', 'tenant by the staff member', 'ok:1', zz.att(s, format('insert into public.tenants (id, org_id, property_id, full_name) values (%L, %L, %L, %L)', zz.id('t1'), org, zz.id('prop'), 'Budi'), true));
  perform zz.eq('email', 'insert: the tenant row names the staff member', 'staff@riwayat.test',
    (select changed_by_email from public.audit_log where table_name = 'tenants' and row_id = zz.id('t1') and action = 'insert'));
  perform zz.eq('seed', 'tenant renamed by the staff member', 'ok:1', zz.att(s, format('update public.tenants set full_name = %L where id = %L', 'Budi S', zz.id('t1')), true));
  perform zz.eq('email', 'update: named too', 'staff@riwayat.test',
    (select changed_by_email from public.audit_log where table_name = 'tenants' and row_id = zz.id('t1') and action = 'update'));
  perform zz.eq('seed', 'tenant deleted by the owner', 'ok:1', zz.att(o, format('delete from public.tenants where id = %L', zz.id('t1')), true));
  perform zz.eq('email', 'delete: named too', 'owner@riwayat.test',
    (select changed_by_email from public.audit_log where table_name = 'tenants' and row_id = zz.id('t1') and action = 'delete'));
  perform zz.ok('email', 'the e-mail always belongs to changed_by', not exists (
    select 1 from public.audit_log a join auth.users u on u.id = a.changed_by where a.changed_by_email is distinct from u.email));

  -- operator (SQL editor, no signed-in user): recorded without a name, and the change itself goes through
  update public.properties set name = 'Kos Melati 2' where id = zz.id('prop');
  perform zz.ok('operator', 'an operator change is recorded without author or e-mail', exists (
    select 1 from public.audit_log where table_name = 'properties' and row_id = zz.id('prop') and action = 'update' and changed_by is null and changed_by_email is null));

  -- an account without an e-mail: the change is not stopped
  perform zz.eq('setup', 'the account without e-mail joins as staff', 'val:' || org, zz.join(n, zz.invite('noemail', o, org, 'staff', 'Tanpa email')));
  perform zz.eq('noemail', 'his insert succeeds', 'ok:1', zz.att(n, format('insert into public.tenants (id, org_id, property_id, full_name) values (%L, %L, %L, %L)', zz.id('t2'), org, zz.id('prop'), 'Sari'), true));
  perform zz.ok('noemail', '... recorded with his id and no e-mail', exists (
    select 1 from public.audit_log where table_name = 'tenants' and row_id = zz.id('t2') and action = 'insert' and changed_by = n and changed_by_email is null));

  -- the point of the column: a removed member is still named
  perform zz.val(o, format('select public.remove_member(%L, %L)', org, s), true);
  perform zz.ok('removed', 'the staff member is no longer a member', not exists (select 1 from public.organization_members where org_id = org and user_id = s));
  perform zz.eq('removed', 'his four changes (membership, accepted invitation, tenant insert and update) still carry his e-mail', '4',
    (select count(*)::text from public.audit_log where changed_by = s and changed_by_email = 'staff@riwayat.test'));

  -- the history cannot be renamed through the API
  r := zz.att(o, 'update public.audit_log set changed_by_email = ''orang.lain@riwayat.test''');
  perform zz.chk('forge', 'the owner cannot rewrite the e-mail', '^err:42501', r);
  r := zz.att(o, format('insert into public.audit_log (org_id, table_name, action, changed_by_email) values (%L, %L, %L, %L)', org, 'payments', 'insert', 'palsu@riwayat.test'));
  perform zz.chk('forge', 'nor insert a row under another name', '^err:42501', r);

  -- rows from before the column: schema.sql names the people who are still members (the statement below is the one in
  -- schema.sql; the 'twice' and 'upgrade' scenarios also run it over real data)
  update public.audit_log set changed_by_email = null;
  update public.audit_log a
  set changed_by_email = m.email
  from public.organization_members m
  where a.changed_by_email is null and a.changed_by is not null and m.org_id = a.org_id and m.user_id = a.changed_by and m.email is not null;
  perform zz.ok('backfill', 'every row of the owner (a member) is named again', not exists (
    select 1 from public.audit_log where changed_by = o and changed_by_email is distinct from 'owner@riwayat.test'));
  perform zz.ok('backfill', 'rows of the removed member, of the account without e-mail and of the operator stay unnamed', not exists (
    select 1 from public.audit_log where (changed_by = s or changed_by = n or changed_by is null) and changed_by_email is not null));
end $$;
