-- Libera uma conta para criar torneios. Antes, crie a conta em Authentication > Users > Add user.
-- Troque o e-mail abaixo e clique em "Run".
do $$
declare
  e text := 'SEU-EMAIL-AQUI';
  u uuid;
begin
  select id into u from auth.users where lower(email) = lower(trim(e));
  if u is null then raise exception 'Nenhuma conta com o e-mail %. Crie em Authentication > Users.', e; end if;
  insert into domino.organizers values (u) on conflict do nothing;
  update domino.rooms set owner = u where owner is null; -- salas criadas antes do login
end $$;
