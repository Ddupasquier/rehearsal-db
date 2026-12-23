update public.widgets set description = 'Sample description' where description is null;
alter table public.widgets alter column description set not null;
