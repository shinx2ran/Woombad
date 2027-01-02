-- A staff invitation code that carries "Hanya input" and "Boleh koreksi harga & tanggal" (create_invitation_with_access):
-- the member who joins with it has them from the first moment. Who may make such a code, what a code for an admin may not
-- carry, and that nothing about it can be changed afterwards or reaches someone who is a member already. Invented data.
\set ON_ERROR_STOP on
select set_config('zz.suite', '39-undangan', false);
select zz.reset_data();

select zz.user('owner', '11111111-3939-0000-0000-000000000001', 'owner@undangan.test');
select zz.user('admin', '22222222-3939-0000-0000-000000000002', 'admin@undangan.test');
select zz.user('staff', '33333333-3939-0000-0000-000000000003', 'staff@undangan.test');
select zz.user('bibi', '44444444-3939-0000-0000-000000000004', 'bibi@undangan.test');
select zz.user('input', '55555555-3939-0000-0000-000000000005', 'input@undangan.test');
select zz.user('fixer', '66666666-3939-0000-0000-000000000006', 'fixer@undangan.test');
select zz.user('plain', '77777777-3939-0000-0000-000000000007', 'plain@undangan.test');
select zz.user('stranger', '88888888-3939-0000-0000-000000000008', 'stranger@undangan.test');
select zz.su('select public.set_setup_code(''UNDG-3939'')', true);
select zz.join(zz.id('owner'), 'UNDG-3939');
insert into zz.ids select 'org', id from public.organizations;
select zz.join(zz.id('admin'), zz.invite('c_admin', zz.id('owner'), zz.id('org'), 'admin'));
select zz.join(zz.id('staff'), zz.invite('c_staff', zz.id('owner'), zz.id('org'), 'staff'));

-- the call of the tests below: the plain code, or the error
create or replace function zz.invite_access(p_user uuid, p_role text, p_input text, p_correct text) returns text language sql as $$
  select zz.val(p_user, format('select code from public.create_invitation_with_access(%L, %L, %L, %s, %s)', zz.id('org'), p_role, 'uji', p_input, p_correct), true);
$$;
create or replace function zz.member_flags(p_user uuid) returns text language sql as $$
  select coalesce((select role || '|' || input_only || '|' || can_correct from public.organization_members where org_id = zz.id('org') and user_id = p_user), 'none');
$$;

do $$
declare
  r text;
  n int;
begin
  -- both ticked: she is "Hanya input" and may correct from the moment she joins
  r := zz.invite_access(zz.id('owner'), 'staff', 'true', 'true');
  perform zz.chk('undangan', 'owner makes a staff code with both choices', '^val:[A-Z0-9]{8}$', r);
  perform zz.eq('undangan', 'the invitation row keeps both choices', 'staff|true|true',
    (select role || '|' || input_only || '|' || can_correct from public.invitations where label = 'uji' and accepted_at is null));
  perform zz.eq('undangan', 'joining with it returns the organisation', 'val:' || zz.id('org'), zz.join(zz.id('bibi'), substr(r, 5)));
  perform zz.eq('undangan', 'she is staff, Hanya input, may correct', 'staff|true|true', zz.member_flags(zz.id('bibi')));
  perform zz.eq('undangan', 'is_input_only says so for her', 'val:true', zz.val(zz.id('bibi'), format('select public.is_input_only(%L)', zz.id('org'))));
  perform zz.eq('undangan', 'can_correct_terms says so for her', 'val:true', zz.val(zz.id('bibi'), format('select public.can_correct_terms(%L)', zz.id('org'))));
  perform zz.eq('undangan', 'the code is used up', 'val:NULL', zz.join(zz.id('stranger'), substr(r, 5)));
  perform zz.eq('undangan', 'the stranger did not get in with the used code', 'none', zz.member_flags(zz.id('stranger')));

  -- one choice each
  r := zz.invite_access(zz.id('owner'), 'staff', 'true', 'false');
  perform zz.join(zz.id('input'), substr(r, 5));
  perform zz.eq('undangan', 'only Hanya input ticked', 'staff|true|false', zz.member_flags(zz.id('input')));
  r := zz.invite_access(zz.id('admin'), 'staff', 'false', 'true');
  perform zz.chk('undangan', 'an admin may make such a code too', '^val:[A-Z0-9]{8}$', r);
  perform zz.join(zz.id('fixer'), substr(r, 5));
  perform zz.eq('undangan', 'only Boleh koreksi ticked', 'staff|false|true', zz.member_flags(zz.id('fixer')));

  -- the older call: a staff member without either
  perform zz.join(zz.id('plain'), zz.invite('c_plain', zz.id('owner'), zz.id('org'), 'staff'));
  perform zz.eq('undangan', 'create_invitation (older app) gives plain staff', 'staff|false|false', zz.member_flags(zz.id('plain')));
  r := zz.invite_access(zz.id('owner'), 'staff', 'false', 'false');
  perform zz.chk('undangan', 'neither ticked is an ordinary staff code', '^val:[A-Z0-9]{8}$', r);

  -- an admin code carries neither
  perform zz.chk('undangan', 'admin code with Hanya input refused', 'Hanya staf yang bisa dibatasi', zz.invite_access(zz.id('owner'), 'admin', 'true', 'false'));
  perform zz.chk('undangan', 'admin code with Boleh koreksi refused', 'Hanya staf yang bisa dibatasi', zz.invite_access(zz.id('owner'), 'admin', 'false', 'true'));
  perform zz.chk('undangan', 'admin code without them is made', '^val:[A-Z0-9]{8}$', zz.invite_access(zz.id('owner'), 'admin', 'false', 'false'));
  perform zz.chk('undangan', 'owner role refused as before', 'Peran tidak valid', zz.invite_access(zz.id('owner'), 'owner', 'false', 'false'));
  perform zz.chk('undangan', 'a choice left out refused', 'Pilihan tidak valid', zz.invite_access(zz.id('owner'), 'staff', 'null', 'true'));
  perform zz.chk('undangan', 'the other choice left out refused', 'Pilihan tidak valid', zz.invite_access(zz.id('owner'), 'staff', 'true', 'null'));

  -- who may not make one
  perform zz.chk('undangan', 'staff cannot make a code', 'Hanya pemilik/admin', zz.invite_access(zz.id('staff'), 'staff', 'false', 'true'));
  perform zz.chk('undangan', 'Hanya input member cannot make a code', 'Hanya pemilik/admin', zz.invite_access(zz.id('bibi'), 'staff', 'false', 'true'));
  perform zz.chk('undangan', 'a stranger cannot make a code', 'Hanya pemilik/admin', zz.invite_access(zz.id('stranger'), 'staff', 'false', 'true'));
  perform zz.chk('undangan', 'anon cannot call it', '^err:42501',
    zz.val(null, format('select code from public.create_invitation_with_access(%L, ''staff'', null, true, true)', zz.id('org'))));

  -- nothing about a waiting code can be changed by hand, by anyone signed in
  r := zz.invite_access(zz.id('owner'), 'staff', 'false', 'false');
  perform zz.att(zz.id('owner'), 'update public.invitations set input_only = true, can_correct = true where accepted_at is null', true);
  perform zz.att(zz.id('staff'), 'update public.invitations set can_correct = true where accepted_at is null', true);
  select count(*) into n from public.invitations where accepted_at is null and (input_only or can_correct);
  perform zz.eq('undangan', 'a waiting code cannot be given the choices by an update', '0', n::text);
  perform zz.chk('undangan', 'a member cannot insert an invitation with the choices', '^err:',
    zz.att(zz.id('staff'), format('insert into public.invitations (org_id, role, input_only, can_correct) values (%L, ''staff'', true, true)', zz.id('org'))));
  perform zz.chk('undangan', 'the table refuses an admin invitation with a choice', 'invitations_staff_access_check',
    zz.su(format('insert into public.invitations (org_id, role, input_only) values (%L, ''admin'', true)', zz.id('org'))));

  -- a member already: the code changes nothing about her or him, and stays for whom it was made
  r := zz.invite_access(zz.id('owner'), 'staff', 'true', 'true');
  perform zz.join(zz.id('admin'), substr(r, 5));
  perform zz.eq('undangan', 'an admin entering a staff code stays admin, unrestricted', 'admin|false|false', zz.member_flags(zz.id('admin')));
  perform zz.join(zz.id('plain'), substr(r, 5));
  perform zz.eq('undangan', 'plain staff entering it gets no correction right', 'staff|false|false', zz.member_flags(zz.id('plain')));
  perform zz.join(zz.id('owner'), substr(r, 5));
  perform zz.eq('undangan', 'the owner entering it stays owner', 'owner|false|false', zz.member_flags(zz.id('owner')));
  perform zz.eq('undangan', 'the code is still waiting for a new member', 'val:' || zz.id('org'), zz.join(zz.id('stranger'), substr(r, 5)));
  perform zz.eq('undangan', 'who then gets both choices', 'staff|true|true', zz.member_flags(zz.id('stranger')));

  -- the owner can still change them afterwards, as for any staff member
  perform zz.val(zz.id('owner'), format('select public.set_member_input_only(%L, %L, false)', zz.id('org'), zz.id('bibi')), true);
  perform zz.eq('undangan', 'Hanya input can be switched off later', 'staff|false|true', zz.member_flags(zz.id('bibi')));
  perform zz.val(zz.id('owner'), format('select public.set_member_role(%L, %L, ''admin'')', zz.id('org'), zz.id('fixer')), true);
  perform zz.eq('undangan', 'a promotion clears the choice', 'admin|false|false', zz.member_flags(zz.id('fixer')));
end $$;

select zz.check_structure('undangan-structure');

-- An admin demoted while his call waits for the organisation lock gets no code: the role is asked again behind the lock.
select zz.user('late', '99999999-3939-0000-0000-000000000009', 'late@undangan.test');
select zz.join(zz.id('late'), zz.invite('c_late', zz.id('owner'), zz.id('org'), 'admin'));
select zz.dbl_open('u1', zz.id('owner'));
insert into zz.ids select 'pid_u2', ('00000000-0000-0000-0000-' || lpad(zz.dbl_open('u2', zz.id('late'))::text, 12, '0'))::uuid;
select zz.dblink_exec('u1', 'begin');
select * from zz.dblink('u1', format('select public.set_member_role(%L, %L, ''staff'')::text', zz.id('org'), zz.id('late'))) as t(r text);
select zz.dblink_send_query('u2', format('select code from public.create_invitation_with_access(%L, ''staff'', ''terlambat'', false, true)', zz.id('org')));
select zz.wait_for_lock((select right(v::text, 12)::int from zz.ids where k = 'pid_u2'));
select zz.dblink_exec('u1', 'commit');
do $$
declare r text;
begin
  begin
    select t.r into r from zz.dblink_get_result('u2') as t(r text);
    r := 'val:' || coalesce(r, 'NULL');
  exception when others then
    r := 'err:' || sqlerrm;
  end;
  perform zz.chk('undangan-race', 'a call that waited for the caller''s demotion is refused', 'Hanya pemilik/admin', r);
  perform zz.eq('undangan-race', 'and left no invitation behind', '0', (select count(*)::text from public.invitations where label = 'terlambat'));
end $$;
select zz.dblink_disconnect('u1');
select zz.dblink_disconnect('u2');
