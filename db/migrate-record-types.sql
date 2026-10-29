-- Run this ONCE in the Neon SQL Editor on a database that already exists.
-- It lets customers add NS, SRV and CAA records. Safe to run again.
do $$ declare c text; begin
  for c in select conname from pg_constraint
    where conrelid = 'records'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%CNAME%' loop
    execute format('alter table records drop constraint %I', c);
  end loop;
  alter table records add constraint records_type_check check (type in ('A','AAAA','CNAME','MX','TXT','NS','SRV','CAA'));
end $$;
