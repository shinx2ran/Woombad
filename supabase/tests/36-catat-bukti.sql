-- Catat stage 2 (SPEC 7.36): the chat history (intake_messages: who reads and adds, nobody changes or deletes, the
-- 60-day purge) and the proof photo of a payment (the insert trigger, the update guard, the restrictive policy that makes
-- an input-only member attach one) plus the restrictive storage policies. Server clock for created_at, the payload size,
-- a result that goes with its amount, and proof photos only owners/admins replace or delete. All data is invented.
\set ON_ERROR_STOP on
select set_config('zz.suite', '36-catat-bukti', false);
select zz.reset_data();

select zz.user('owner', '11111111-3636-0000-0000-000000000001', 'owner@catat.test');
select zz.user('admin', '22222222-3636-0000-0000-000000000002', 'admin@catat.test');
select zz.user('bibi', '33333333-3636-0000-0000-000000000003', 'bibi@catat.test');
select zz.user('staff', '44444444-3636-0000-0000-000000000004', 'staff@catat.test');
select zz.user('o2owner', '55555555-3636-0000-0000-000000000005', 'owner2@catat.test');
select zz.user('stranger', '66666666-3636-0000-0000-000000000006', 'stranger@catat.test');
select zz.su('select public.set_setup_code(''CATAT-BUKTI-36'')', true);
select zz.join(zz.id('owner'), 'CATAT-BUKTI-36');
insert into zz.ids select 'org', id from public.organizations;
insert into zz.ids values
  ('org2', 'aaaa3600-0000-0000-0000-000000000002'),
  ('prop', 'f3600000-0000-0000-0000-000000000001'), ('room', 'f3600000-0000-0000-0000-000000000002'),
  ('tenant', 'f3600000-0000-0000-0000-000000000003'), ('lease', 'f3600000-0000-0000-0000-000000000004'),
  ('invoice', 'f3600000-0000-0000-0000-000000000005'),
  ('prop2', 'f3600000-0000-0000-0000-000000000011'), ('room2', 'f3600000-0000-0000-0000-000000000012'),
  ('tenant2', 'f3600000-0000-0000-0000-000000000013'), ('lease2', 'f3600000-0000-0000-0000-000000000014'),
  ('pay_proof', 'b3600000-0000-0000-0000-000000000001'), ('pay_plain', 'b3600000-0000-0000-0000-000000000002'),
  ('msg', 'c3600000-0000-0000-0000-000000000001');

do $$
declare org uuid := zz.id('org');
begin
  perform zz.eq('setup', 'admin joins', 'val:' || org, zz.join(zz.id('admin'), zz.invite('admin36', zz.id('owner'), org, 'admin', 'Istri')));
  perform zz.eq('setup', 'bibi joins as staff', 'val:' || org, zz.join(zz.id('bibi'), zz.invite('bibi36', zz.id('owner'), org, 'staff', 'Bibi')));
  perform zz.eq('setup', 'staff joins', 'val:' || org, zz.join(zz.id('staff'), zz.invite('staff36', zz.id('owner'), org, 'staff', 'Penjaga')));
end $$;

insert into public.organizations (id, name, created_by) values (zz.id('org2'), 'Org Dua', zz.id('o2owner'));
insert into public.organization_members (org_id, user_id, email, role) values
  (zz.id('org2'), zz.id('o2owner'), 'owner2@catat.test', 'owner'),
  -- bibi is also normal staff of a second organisation: the flag is per organisation
  (zz.id('org2'), zz.id('bibi'), 'bibi@catat.test', 'staff');
do $$
begin
  perform zz.eq('setup', 'bibi is input-only in the first organisation', 'ok:1',
    zz.att(zz.id('owner'), format('select public.set_member_input_only(%L, %L, true)', zz.id('org'), zz.id('bibi')), true));
end $$;
insert into public.properties (id, org_id, name) values (zz.id('prop'), zz.id('org'), 'Kos Contoh'), (zz.id('prop2'), zz.id('org2'), 'Kos Dua');
insert into public.rooms (id, org_id, property_id, name, price_daily) values
  (zz.id('room'), zz.id('org'), zz.id('prop'), 'D1', 100000), (zz.id('room2'), zz.id('org2'), zz.id('prop2'), 'E1', 100000);
insert into public.tenants (id, org_id, property_id, full_name) values
  (zz.id('tenant'), zz.id('org'), zz.id('prop'), 'Tamu Contoh'), (zz.id('tenant2'), zz.id('org2'), zz.id('prop2'), 'Tamu Dua');
insert into public.leases (id, org_id, property_id, room_id, tenant_id, period_type, price_per_period, deposit_amount, start_date, end_date) values
  (zz.id('lease'), zz.id('org'), zz.id('prop'), zz.id('room'), zz.id('tenant'), 'daily', 100000, 200000, current_date - 1, current_date + 3),
  (zz.id('lease2'), zz.id('org2'), zz.id('prop2'), zz.id('room2'), zz.id('tenant2'), 'daily', 100000, 0, current_date - 1, current_date + 3);
insert into public.invoices (id, org_id, property_id, lease_id, invoice_number, period_start, period_end, base_amount, total_amount, due_date)
values (zz.id('invoice'), zz.id('org'), zz.id('prop'), zz.id('lease'), 'INV-36', current_date - 1, current_date + 3, 500000, 500000, current_date);

-- structure
do $$
begin
  perform zz.eq('structure', 'intake_messages columns',
    'id:uuid:true,org_id:uuid:true,user_id:uuid:true,role:text:true,content:text:true,payload:jsonb:false,created_at:timestamp with time zone:true',
    (select string_agg(attname || ':' || format_type(atttypid, atttypmod) || ':' || attnotnull, ',' order by attnum)
       from pg_attribute where attrelid = 'public.intake_messages'::regclass and attnum > 0 and not attisdropped));
  perform zz.chk('structure', 'index on (org_id, created_at)', 'btree \(org_id, created_at\)',
    (select indexdef from pg_indexes where schemaname = 'public' and indexname = 'intake_messages_org_idx'));
  perform zz.eq('structure', 'intake_messages policies: select and insert only', 'intake_messages_insert:INSERT,intake_messages_select:SELECT',
    (select string_agg(policyname || ':' || cmd, ',' order by policyname) from pg_policies where schemaname = 'public' and tablename = 'intake_messages'));
  perform zz.ok('structure', 'authenticated: select and insert, not update or delete',
    has_table_privilege('authenticated', 'public.intake_messages', 'SELECT') and has_table_privilege('authenticated', 'public.intake_messages', 'INSERT')
    and not has_table_privilege('authenticated', 'public.intake_messages', 'UPDATE,DELETE'));
  perform zz.eq('structure', 'the only trigger on intake_messages stamps the time: the chat text is not copied into the history', 'intake_messages_stamp',
    (select string_agg(tgname, ',') from pg_trigger where tgrelid = 'public.intake_messages'::regclass and not tgisinternal));
  perform zz.ok('structure', 'the chat is not part of the database backup',
    position('intake_messages' in pg_get_functiondef('public.export_backup()'::regprocedure)) = 0);
  perform zz.ok('structure', 'purge: security definer, not executable by anon or authenticated',
    (select prosecdef from pg_proc where oid = 'public.purge_old_intake_messages()'::regprocedure)
    and not has_function_privilege('anon', 'public.purge_old_intake_messages()', 'EXECUTE')
    and not has_function_privilege('authenticated', 'public.purge_old_intake_messages()', 'EXECUTE'));
  perform zz.eq('structure', 'payments proof columns', 'proof_checked_at:timestamp with time zone,proof_note:text,proof_path:text,proof_status:text',
    (select string_agg(attname || ':' || format_type(atttypid, atttypmod), ',' order by attname)
       from pg_attribute where attrelid = 'public.payments'::regclass and attname like 'proof%' and not attisdropped and not attnotnull));
  perform zz.eq('structure', 'the restrictive storage policies', 'storage_bukti_delete:DELETE,storage_bukti_update:UPDATE,storage_input_only_delete:DELETE,storage_input_only_update:UPDATE',
    (select string_agg(policyname || ':' || cmd, ',' order by policyname) from pg_policies where schemaname = 'storage' and permissive = 'RESTRICTIVE'));
end $$;

-- intake_messages: who adds
do $$
declare
  org uuid := zz.id('org');
  who text;
  ins text := 'insert into public.intake_messages (org_id, role, content) values (%L, %L, %L)';
begin
  foreach who in array array['owner', 'admin', 'staff', 'bibi'] loop
    perform zz.eq('chat-insert', who || ' adds a message and gets it back under the own user id', 'val:' || zz.id(who),
      zz.val(zz.id(who), format(ins, org, 'user', 'pesan ' || who) || ' returning user_id', true));
  end loop;
  perform zz.eq('chat-insert', 'bibi keeps the assistant reply, with a payload and a client id', 'ok:1', zz.att(zz.id('bibi'), format(
    'insert into public.intake_messages (id, org_id, user_id, role, content, payload) values (%L, %L, %L, ''assistant'', ''jawaban'', ''{"entries":[]}'')',
    zz.id('msg'), org, zz.id('bibi')), true));
  perform zz.chk('chat-insert', 'the same id twice is refused (a retried delivery adds nothing)', '^err:23505', zz.att(zz.id('bibi'), format(
    'insert into public.intake_messages (id, org_id, role, content) values (%L, %L, ''user'', ''lagi'')', zz.id('msg'), org)));
  perform zz.chk('chat-insert', 'not under another member''s name', '^err:42501', zz.att(zz.id('bibi'), format(
    'insert into public.intake_messages (org_id, user_id, role, content) values (%L, %L, ''user'', ''x'')', org, zz.id('staff'))));
  perform zz.chk('chat-insert', 'the owner not under another name either', '^err:42501', zz.att(zz.id('owner'), format(
    'insert into public.intake_messages (org_id, user_id, role, content) values (%L, %L, ''user'', ''x'')', org, zz.id('bibi'))));
  perform zz.chk('chat-insert', 'a member of another organisation cannot', '^err:42501', zz.att(zz.id('o2owner'), format(ins, org, 'user', 'x')));
  perform zz.chk('chat-insert', 'a stranger cannot', '^err:42501', zz.att(zz.id('stranger'), format(ins, org, 'user', 'x')));
  perform zz.chk('chat-insert', 'anon cannot', '^err:42501', zz.att(null, format(ins, org, 'user', 'x')));
  perform zz.chk('chat-insert', 'role: user or assistant only', '^err:23514', zz.att(zz.id('bibi'), format(ins, org, 'system', 'x')));
  perform zz.chk('chat-insert', 'empty content refused', '^err:23514', zz.att(zz.id('bibi'), format(ins, org, 'user', '')));
  perform zz.eq('chat-insert', '4000 characters pass', 'ok:1', zz.att(zz.id('bibi'), format(ins, org, 'user', repeat('a', 4000))));
  perform zz.chk('chat-insert', '4001 characters refused', '^err:23514', zz.att(zz.id('bibi'), format(ins, org, 'user', repeat('a', 4001))));
  -- the other organisation: the owner there, and bibi as its staff
  perform zz.eq('chat-insert', 'the other owner writes in the own organisation', 'ok:1', zz.att(zz.id('o2owner'), format(ins, zz.id('org2'), 'user', 'org dua'), true));
  perform zz.eq('chat-insert', 'bibi writes in the second organisation', 'ok:1', zz.att(zz.id('bibi'), format(ins, zz.id('org2'), 'user', 'bibi di org dua'), true));
end $$;

-- intake_messages: who reads, and nobody changes
do $$
declare
  org uuid := zz.id('org');
  q text := 'select count(*) from public.intake_messages where org_id = %L';
  who text;
begin
  perform zz.eq('chat-select', 'bibi: own rows only', 'val:2', zz.val(zz.id('bibi'), format(q, org)));
  perform zz.eq('chat-select', 'staff: own rows only', 'val:1', zz.val(zz.id('staff'), format(q, org)));
  perform zz.eq('chat-select', 'staff: not another member''s', 'val:0', zz.val(zz.id('staff'), format('select count(*) from public.intake_messages where user_id = %L', zz.id('bibi'))));
  perform zz.eq('chat-select', 'owner: every row of the organisation', 'val:5', zz.val(zz.id('owner'), format(q, org)));
  perform zz.eq('chat-select', 'admin: every row of the organisation', 'val:5', zz.val(zz.id('admin'), format(q, org)));
  perform zz.eq('chat-select', 'the owner does not see the other organisation', 'val:0', zz.val(zz.id('owner'), format(q, zz.id('org2'))));
  perform zz.eq('chat-select', 'the other owner sees none of this organisation', 'val:0', zz.val(zz.id('o2owner'), format(q, org)));
  perform zz.eq('chat-select', 'the other owner sees both rows of the own one', 'val:2', zz.val(zz.id('o2owner'), format(q, zz.id('org2'))));
  perform zz.eq('chat-select', 'bibi in the second organisation: own row only', 'val:1', zz.val(zz.id('bibi'), format(q, zz.id('org2'))));
  perform zz.eq('chat-select', 'a stranger sees nothing', 'val:0', zz.val(zz.id('stranger'), 'select count(*) from public.intake_messages'));
  perform zz.chk('chat-select', 'anon cannot read', '^err:42501', zz.val(null, 'select count(*) from public.intake_messages'));
  foreach who in array array['owner', 'admin', 'staff', 'bibi', 'o2owner'] loop
    perform zz.chk('chat-update', who || ' cannot change a message', '^err:42501', zz.att(zz.id(who), 'update public.intake_messages set content = ''x'''));
    perform zz.chk('chat-delete', who || ' cannot delete a message', '^err:42501', zz.att(zz.id(who), 'delete from public.intake_messages'));
  end loop;
  perform zz.eq('chat', 'nothing of the chat is in audit_log', '0', (select count(*)::text from public.audit_log where table_name = 'intake_messages'));
end $$;

-- intake_messages: the server's clock and the size of the payload
do $$
declare
  org uuid := zz.id('org');
  dated text := 'insert into public.intake_messages (org_id, role, content, created_at) values (%L, ''user'', ''x'', %L) returning (created_at = now())';
  sized text := 'insert into public.intake_messages (org_id, role, content, payload) values (%L, ''assistant'', ''x'', jsonb_build_object(''a'', repeat(''b'', %s)))';
  who text;
begin
  foreach who in array array['owner', 'staff', 'bibi'] loop
    perform zz.eq('chat-time', who || ' cannot date a message ahead, past the purge', 'val:true', zz.val(zz.id(who), format(dated, org, '2126-01-01')));
    perform zz.eq('chat-time', who || ' cannot date a message back into the purge', 'val:true', zz.val(zz.id(who), format(dated, org, '2000-01-01')));
  end loop;
  -- {"a": "…"} is 9 bytes around the text
  perform zz.eq('chat-payload', '20000 bytes pass', 'ok:1', zz.att(zz.id('bibi'), format(sized, org, 19991)));
  perform zz.chk('chat-payload', '20001 bytes are refused', '^err:23514', zz.att(zz.id('bibi'), format(sized, org, 19992)));
  perform zz.chk('chat-payload', 'bytes, not characters', '^err:23514', zz.att(zz.id('bibi'), format(
    'insert into public.intake_messages (org_id, role, content, payload) values (%L, ''assistant'', ''x'', to_jsonb(repeat(''é'', 10000)))', org)));
  perform zz.eq('chat-payload', 'no payload passes', 'ok:1', zz.att(zz.id('bibi'), format(
    'insert into public.intake_messages (org_id, role, content, payload) values (%L, ''user'', ''x'', null)', org)));
end $$;

-- the 60-day purge
do $$
declare org uuid := zz.id('org');
begin
  insert into public.intake_messages (org_id, user_id, role, content, created_at) values
    (org, zz.id('bibi'), 'user', 'lama 61 hari', now() - interval '61 days'),
    (org, zz.id('bibi'), 'assistant', 'lama 200 hari', now() - interval '200 days'),
    (zz.id('org2'), zz.id('o2owner'), 'user', 'lama di org dua', now() - interval '60 days 1 minute'),
    (org, zz.id('bibi'), 'user', 'baru 59 hari', now() - interval '59 days');
  perform zz.chk('purge', 'the owner cannot run it', '^err:42501', zz.val(zz.id('owner'), 'select public.purge_old_intake_messages()'));
  perform zz.chk('purge', 'bibi cannot run it', '^err:42501', zz.val(zz.id('bibi'), 'select public.purge_old_intake_messages()'));
  perform zz.chk('purge', 'anon cannot run it', '^err:42501', zz.val(null, 'select public.purge_old_intake_messages()'));
  perform zz.eq('purge', 'the operator (and the daily job): removes the three old rows of every organisation', 'val:3',
    zz.su('select public.purge_old_intake_messages()', true));
  perform zz.eq('purge', 'rows older than 60 days are gone', '0', (select count(*)::text from public.intake_messages where content like 'lama%'));
  perform zz.eq('purge', 'the 59-day-old row and the recent ones stay', '8', (select count(*)::text from public.intake_messages));
  perform zz.eq('purge', 'running it again removes nothing', 'val:0', zz.su('select public.purge_old_intake_messages()', true));
end $$;

-- payments: the insert trigger and the restrictive insert policy
do $$
declare
  org uuid := zz.id('org');
  b uuid := zz.id('bibi');
  photo text := zz.id('org') || '/bukti/abc-1.jpg';
  -- a deposit payment with a photo path (null = none)
  dep text := 'insert into public.payments (org_id, property_id, lease_id, amount, paid_at, kind, proof_path) values (%L, %L, %L, 1000, current_date, ''deposit'', %L)';
  -- with a claimed result
  forged text := 'insert into public.payments (org_id, property_id, lease_id, amount, paid_at, kind, proof_path, proof_status, proof_note, proof_checked_at) '
    || 'values (%L, %L, %L, 1000, current_date, ''deposit'', %L, ''match'', ''cocok'', now()) returning proof_status || '':'' || coalesce(proof_note, ''-'') || '':'' || (proof_checked_at is null)';
  who text;
begin
  perform zz.chk('proof-input-only', 'without a photo: refused', '^err:42501', zz.att(b, format(dep, org, zz.id('prop'), zz.id('lease'), null)));
  perform zz.chk('proof-input-only', 'rent without a photo: refused', '^err:42501', zz.att(b, format(
    'insert into public.payments (org_id, property_id, lease_id, invoice_id, amount, paid_at) values (%L, %L, %L, %L, 1000, current_date)',
    org, zz.id('prop'), zz.id('lease'), zz.id('invoice'))));
  perform zz.chk('proof-input-only', 'a claimed status without a photo does not help', '^err:42501', zz.att(b, format(
    'insert into public.payments (org_id, property_id, lease_id, amount, paid_at, kind, proof_status) values (%L, %L, %L, 1000, current_date, ''deposit'', ''match'')',
    org, zz.id('prop'), zz.id('lease'))));
  perform zz.chk('proof-input-only', 'several rows, one without a photo: all refused', '^err:42501', zz.att(b, format(
    'insert into public.payments (org_id, property_id, lease_id, amount, paid_at, kind, proof_path) values (%L, %L, %L, 1, current_date, ''deposit'', %L), (%L, %L, %L, 2, current_date, ''deposit'', null)',
    org, zz.id('prop'), zz.id('lease'), photo, org, zz.id('prop'), zz.id('lease'))));
  perform zz.eq('proof-input-only', 'with a photo: accepted, pending, whatever was claimed', 'val:pending:-:true',
    zz.val(b, format(forged, org, zz.id('prop'), zz.id('lease'), photo)));
  perform zz.eq('proof-input-only', 'rent and deposit of one transfer share the photo', 'ok:2', zz.att(b, format(
    'insert into public.payments (org_id, property_id, lease_id, invoice_id, amount, paid_at, kind, proof_path) values (%L, %L, %L, %L, 500000, current_date, ''rent'', %L), (%L, %L, %L, null, 200000, current_date, ''deposit'', %L)',
    org, zz.id('prop'), zz.id('lease'), zz.id('invoice'), photo, org, zz.id('prop'), zz.id('lease'), photo), true));
  perform zz.eq('proof-input-only', 'the rent with its photo settles the invoice', 'paid', (select status from public.invoices where id = zz.id('invoice')));
  perform zz.eq('proof-input-only', 'bibi as normal staff of the second organisation needs none', 'ok:1', zz.att(b, format(dep, zz.id('org2'), zz.id('prop2'), zz.id('lease2'), null)));
  foreach who in array array['staff', 'admin', 'owner'] loop
    perform zz.eq('proof-optional', who || ' records without a photo: no status', 'val:-', zz.val(zz.id(who),
      format(dep, org, zz.id('prop'), zz.id('lease'), null) || ' returning coalesce(proof_status, ''-'')'));
    perform zz.eq('proof-optional', who || ' with a photo: pending, whatever was claimed', 'val:pending:-:true',
      zz.val(zz.id(who), format(forged, org, zz.id('prop'), zz.id('lease'), photo)));
    perform zz.eq('proof-optional', who || ' cannot claim a result without a photo', 'val:-:-:true', zz.val(zz.id(who), replace(
      format(forged, org, zz.id('prop'), zz.id('lease'), null), 'returning proof_status ||', 'returning coalesce(proof_status, ''-'') ||')));
  end loop;
  -- the path: only the bukti folder of the payment's own organisation
  perform zz.chk('proof-path', 'another organisation''s folder is refused', '^err:23514', zz.att(b, format(dep, org, zz.id('prop'), zz.id('lease'), zz.id('org2') || '/bukti/a.jpg')));
  perform zz.chk('proof-path', 'another folder is refused', '^err:23514', zz.att(zz.id('staff'), format(dep, org, zz.id('prop'), zz.id('lease'), org || '/nota/a.jpg')));
  perform zz.chk('proof-path', 'a path that climbs out is refused', '^err:23514', zz.att(zz.id('staff'), format(dep, org, zz.id('prop'), zz.id('lease'), org || '/bukti/../a.jpg')));
  perform zz.chk('proof-path', 'an empty path is no photo', '^err:23514', zz.att(b, format(dep, org, zz.id('prop'), zz.id('lease'), '')));
  -- the operator (SQL editor, check-proof with the secret key) is not limited by the trigger
  perform zz.eq('proof-operator', 'keeps the values it writes', 'val:mismatch:beda', zz.su(format(
    'insert into public.payments (org_id, property_id, lease_id, amount, paid_at, kind, proof_path, proof_status, proof_note) values (%L, %L, %L, 1, current_date, ''deposit'', %L, ''mismatch'', ''beda'') returning proof_status || '':'' || proof_note',
    org, zz.id('prop'), zz.id('lease'), photo)));
  perform zz.chk('proof-operator', 'an unknown status is refused', '^err:23514', zz.su(format(
    'insert into public.payments (org_id, property_id, lease_id, amount, paid_at, kind, proof_status) values (%L, %L, %L, 1, current_date, ''deposit'', ''ok'') returning 1',
    org, zz.id('prop'), zz.id('lease'))));
end $$;

-- payments: the update guard
insert into public.payments (id, org_id, property_id, lease_id, amount, paid_at, kind, proof_path, proof_status) values
  (zz.id('pay_proof'), zz.id('org'), zz.id('prop'), zz.id('lease'), 3000, current_date, 'deposit', zz.id('org') || '/bukti/guard.jpg', 'pending'),
  (zz.id('pay_plain'), zz.id('org'), zz.id('prop'), zz.id('lease'), 4000, current_date, 'deposit', null, null);
do $$
declare
  org uuid := zz.id('org');
  upd text := 'update public.payments set %s where id = %L';
  who text;
  msg text;
begin
  -- what check-proof does
  perform zz.eq('guard', 'the operator writes the result', 'val:mismatch', zz.su(format(
    'update public.payments set proof_status = ''mismatch'', proof_note = ''beda'', proof_checked_at = now() where id = %L returning proof_status', zz.id('pay_proof')), true));
  foreach who in array array['staff', 'bibi'] loop
    perform zz.eq('guard', who || ' cannot mark it (no row to update)', 'ok:0', zz.att(zz.id(who), format(upd, 'proof_status = ''match''', zz.id('pay_proof'))));
  end loop;
  foreach who in array array['owner', 'admin'] loop
    perform zz.eq('guard', who || ' marks it checked', 'ok:1', zz.att(zz.id(who), format(upd, 'proof_status = ''match''', zz.id('pay_proof'))));
    perform zz.chk('guard', who || ' cannot swap the photo', 'tidak dapat diganti', zz.att(zz.id(who), format(upd, format('proof_path = %L', org || '/bukti/lain.jpg'), zz.id('pay_proof'))));
    perform zz.chk('guard', who || ' cannot remove the photo', 'tidak dapat diganti', zz.att(zz.id(who), format(upd, 'proof_path = null', zz.id('pay_proof'))));
  end loop;
  perform zz.eq('guard', 'the owner still edits the rest of such a payment', 'ok:1', zz.att(zz.id('owner'), format(upd, 'notes = ''x'', amount = 3100', zz.id('pay_proof'))));
  perform zz.eq('guard', 'a photo added later is pending, even with a claimed result', 'val:pending:true', zz.val(zz.id('owner'), format(
    'update public.payments set proof_path = %L, proof_status = ''match'', proof_checked_at = now() where id = %L returning proof_status || '':'' || (proof_checked_at is null)',
    org || '/bukti/susulan.jpg', zz.id('pay_plain'))));
  -- row-level security already keeps non-admins from updating payments; the trigger is the second lock, tried here
  -- with a member's identity past the policies
  foreach who in array array['staff', 'bibi'] loop
    perform set_config('request.jwt.claim.sub', zz.id(who)::text, true);
    msg := zz.su(format(upd, 'proof_status = ''match''', zz.id('pay_proof')) || ' returning 1');
    perform zz.chk('guard', 'trigger alone: ' || who || ' cannot change the result', 'Hanya pemilik/admin', msg);
    msg := zz.su(format(upd, 'proof_note = ''x''', zz.id('pay_proof')) || ' returning 1');
    perform zz.chk('guard', 'trigger alone: ' || who || ' cannot change the note', 'Hanya pemilik/admin', msg);
    msg := zz.su(format(upd, 'proof_checked_at = null', zz.id('pay_proof')) || ' returning 1');
    perform zz.chk('guard', 'trigger alone: ' || who || ' cannot change the check time', 'Hanya pemilik/admin', msg);
    perform set_config('request.jwt.claim.sub', '', true);
  end loop;
end $$;

-- payments: created_at is the server's for a member who is not owner/admin
do $$
declare
  org uuid := zz.id('org');
  dated text := 'insert into public.payments (org_id, property_id, lease_id, amount, paid_at, kind, proof_path, created_at) values (%L, %L, %L, 1000, current_date, ''deposit'', %L, %L) returning %s';
  photo text := zz.id('org') || '/bukti/hilang.jpg';
  who text;
begin
  foreach who in array array['staff', 'bibi'] loop
    perform zz.eq('proof-time', who || ' cannot date a payment ahead', 'val:true', zz.val(zz.id(who),
      format(dated, org, zz.id('prop'), zz.id('lease'), photo, '2126-01-01', '(created_at = now())')));
    perform zz.eq('proof-time', who || ' cannot date a payment back', 'val:true', zz.val(zz.id(who),
      format(dated, org, zz.id('prop'), zz.id('lease'), photo, '2000-01-01', '(created_at = now())')));
  end loop;
  foreach who in array array['owner', 'admin'] loop
    perform zz.eq('proof-time', who || ' keeps the date of an imported payment', 'val:2024', zz.val(zz.id(who),
      format(dated, org, zz.id('prop'), zz.id('lease'), photo, '2024-03-10', 'extract(year from created_at)::text')));
  end loop;
  perform zz.eq('proof-time', 'the operator too', 'val:2024', zz.su(
    format(dated, org, zz.id('prop'), zz.id('lease'), photo, '2024-03-10', 'extract(year from created_at)::text')));
end $$;

-- payments: a result belongs to the amount it was compared with
do $$
declare
  org uuid := zz.id('org');
  checked text := 'update public.payments set proof_status = %L, proof_note = ''beda'', proof_checked_at = now() where id = %L returning 1';
  upd text := 'update public.payments set %s where id = %L returning proof_status || '':'' || coalesce(proof_note, ''-'') || '':'' || (proof_checked_at is null)';
  who text;
  state text;
begin
  foreach state in array array['match', 'mismatch', 'unreadable'] loop
    perform zz.su(format(checked, state, zz.id('pay_proof')), true);
    foreach who in array array['owner', 'admin'] loop
      perform zz.eq('proof-amount', who || ' changes the amount of a ' || state || ' payment: pending again', 'val:pending:-:true',
        zz.val(zz.id(who), format(upd, 'amount = amount + 5000', zz.id('pay_proof'))));
    end loop;
    perform zz.eq('proof-amount', 'the operator changes the amount of a ' || state || ' payment: pending again', 'val:pending:-:true',
      zz.su(format(upd, 'amount = amount + 5000', zz.id('pay_proof'))));
    perform zz.eq('proof-amount', 'other edits leave a ' || state || ' result', 'val:' || state || ':beda:false',
      zz.val(zz.id('owner'), format(upd, 'notes = ''y'', amount = amount', zz.id('pay_proof'))));
  end loop;
  perform zz.su(format(checked, 'mismatch', zz.id('pay_proof')), true);
  perform zz.eq('proof-amount', 'the owner corrects the amount and marks it checked in one go', 'val:match:beda:false',
    zz.val(zz.id('owner'), format(upd, 'amount = amount + 5000, proof_status = ''match''', zz.id('pay_proof'))));
  perform zz.su(format('update public.payments set proof_path = null, proof_status = null where id = %L returning 1', zz.id('pay_plain')), true);
  perform zz.eq('proof-amount', 'a payment without a photo gets no status', 'val:-', zz.val(zz.id('owner'), format(
    'update public.payments set amount = amount + 1 where id = %L returning coalesce(proof_status, ''-'')', zz.id('pay_plain'))));
  -- row-level security keeps staff from updating; past it, the change of amount still resets
  perform set_config('request.jwt.claim.sub', zz.id('staff')::text, true);
  perform zz.eq('proof-amount', 'trigger alone: a member''s new amount is pending', 'val:pending:-:true',
    zz.su(format(upd, 'amount = amount + 1', zz.id('pay_proof'))));
  perform set_config('request.jwt.claim.sub', '', true);
end $$;

-- storage: proof photos are replaced or deleted by owners/admins only
do $$
declare
  org uuid := zz.id('org');
  proof text := zz.id('org') || '/bukti/tetap.jpg';
  nota text := zz.id('org') || '/nota.jpg';
  repl text := 'update storage.objects set owner = %L where bucket_id = %L and name = %L';
  del text := 'delete from storage.objects where bucket_id = %L and name = %L';
  mv text := 'update storage.objects set name = %L where bucket_id = ''receipts'' and name = %L';
  who text;
begin
  delete from storage.objects;
  insert into storage.objects (bucket_id, name) values ('receipts', proof), ('receipts', nota), ('ktp', proof);
  perform zz.eq('storage-bukti', 'staff uploads a proof', 'ok:1', zz.att(zz.id('staff'), format(
    'insert into storage.objects (bucket_id, name) values (''receipts'', %L)', org || '/bukti/staff.jpg')));
  perform zz.eq('storage-bukti', 'staff cannot replace one', 'ok:0', zz.att(zz.id('staff'), format(repl, zz.id('staff'), 'receipts', proof)));
  perform zz.eq('storage-bukti', 'staff cannot delete one', 'ok:0', zz.att(zz.id('staff'), format(del, 'receipts', proof)));
  perform zz.eq('storage-bukti', 'staff cannot move one out', 'ok:0', zz.att(zz.id('staff'), format(mv, org || '/pindah.jpg', proof)));
  perform zz.chk('storage-bukti', 'staff cannot move another file in', '^err:42501', zz.att(zz.id('staff'), format(mv, org || '/bukti/palsu.jpg', nota)));
  perform zz.eq('storage-bukti', 'staff still replaces other receipts', 'ok:1', zz.att(zz.id('staff'), format(repl, zz.id('staff'), 'receipts', nota)));
  perform zz.eq('storage-bukti', 'staff still deletes other receipts', 'ok:1', zz.att(zz.id('staff'), format(del, 'receipts', nota)));
  perform zz.eq('storage-bukti', 'another bucket is as before', 'ok:1', zz.att(zz.id('staff'), format(del, 'ktp', proof)));
  foreach who in array array['owner', 'admin'] loop
    perform zz.eq('storage-bukti', who || ' replaces a proof', 'ok:1', zz.att(zz.id(who), format(repl, zz.id(who), 'receipts', proof)));
    perform zz.eq('storage-bukti', who || ' deletes a proof', 'ok:1', zz.att(zz.id(who), format(del, 'receipts', proof)));
  end loop;
  perform zz.eq('storage-bukti', 'the owner of another organisation does not', 'ok:0', zz.att(zz.id('o2owner'), format(del, 'receipts', proof)));
  delete from storage.objects;
end $$;

-- storage: an input-only member uploads, and neither replaces nor deletes
do $$
declare
  org uuid := zz.id('org');
  b uuid := zz.id('bibi');
  ins text := 'insert into storage.objects (bucket_id, name) values (%L, %L)';
  bucket text;
  who text;
begin
  foreach bucket in array array['receipts', 'ktp'] loop
    perform zz.eq('storage', 'bibi uploads into ' || bucket, 'ok:1', zz.att(b, format(ins, bucket, org || '/bukti/bibi.jpg'), true));
    perform zz.eq('storage', 'bibi sees it (' || bucket || ')', 'val:1', zz.val(b, format('select count(*) from storage.objects where bucket_id = %L and name = %L', bucket, org || '/bukti/bibi.jpg')));
    perform zz.eq('storage', 'bibi cannot replace it (' || bucket || ')', 'ok:0', zz.att(b, format('update storage.objects set owner = %L where bucket_id = %L', b, bucket)));
    perform zz.eq('storage', 'bibi cannot delete it (' || bucket || ')', 'ok:0', zz.att(b, format('delete from storage.objects where bucket_id = %L', bucket)));
  end loop;
  insert into storage.objects (bucket_id, name) values ('logos', org || '/logo.png'), ('receipts', zz.id('org2') || '/dua.jpg');
  perform zz.eq('storage', 'bibi cannot delete a logo', 'ok:0', zz.att(b, 'delete from storage.objects where bucket_id = ''logos'''));
  perform zz.eq('storage', 'bibi (normal staff there) still replaces in the second organisation', 'ok:1',
    zz.att(b, format('update storage.objects set owner = %L where name = %L', b, zz.id('org2') || '/dua.jpg')));
  perform zz.chk('storage', 'but cannot move a file from there into this organisation', '^err:42501',
    zz.att(b, format('update storage.objects set name = %L where name = %L', org || '/bukti/pindah.jpg', zz.id('org2') || '/dua.jpg')));
  perform zz.eq('storage', 'bibi deletes in the second organisation', 'ok:1', zz.att(b, format('delete from storage.objects where name = %L', zz.id('org2') || '/dua.jpg')));
  -- proof photos: owners/admins only (above for the others)
  foreach who in array array['admin', 'owner'] loop
    perform zz.eq('storage', who || ' replaces as before', 'ok:1', zz.att(zz.id(who), format('update storage.objects set owner = %L where bucket_id = ''receipts'' and name = %L', zz.id(who), org || '/bukti/bibi.jpg')));
    perform zz.eq('storage', who || ' deletes as before', 'ok:1', zz.att(zz.id(who), format('delete from storage.objects where bucket_id = ''receipts'' and name = %L', org || '/bukti/bibi.jpg')));
  end loop;
end $$;
