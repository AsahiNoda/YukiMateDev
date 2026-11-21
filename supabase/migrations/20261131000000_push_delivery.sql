-- プッシュ通知が届くようにする
--
-- 1. 受け取る人の端末ごとの「言語」と「通知設定」をサーバーに置く（prefs）。
--    今まで設定は端末の中だけにあり、送る側の端末の設定・言語で判定していた。
-- 2. 端末のトークンを登録・解除する関数。同じ端末で別の人がログインしたら、前の人の登録を外す
--    （そのままだと前の人あての通知が今の人の端末に届く）。他人の行は RLS で消せないので SECURITY DEFINER にする。
-- 3. イベント終了後の「評価をお願いします」を二重に送らないための記録。
-- 4. その定期実行（cron）が使う pg_net を入れる（入っていなかったため毎時失敗していた）。

-- 1 ------------------------------------------------------------------
alter table public.notification_tokens
  add column if not exists prefs jsonb not null default '{}'::jsonb;

comment on column public.notification_tokens.prefs is
  '端末の通知設定（NotificationSettingsScreen の値。false の種類は送らない。pushEnabled=false なら全部送らない）';

-- 2 ------------------------------------------------------------------
create or replace function public.register_push_token(
  p_token text,
  p_device_type text default null,
  p_locale text default null,
  p_prefs jsonb default null
) returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'not_authenticated';
  end if;
  if p_token is null or p_token !~ '^Expo(nent)?PushToken\[.+\]$' then
    raise exception 'invalid_token';
  end if;

  -- 同じ端末に残っている別の人の登録を外す
  delete from public.notification_tokens where token = p_token and user_id <> v_uid;

  insert into public.notification_tokens (user_id, token, device_type, locale, prefs, updated_at)
  values (
    v_uid,
    p_token,
    p_device_type,
    case when p_locale in ('ja', 'en') then p_locale else 'ja' end,
    coalesce(p_prefs, '{}'::jsonb),
    now()
  )
  on conflict (user_id, token) do update set
    device_type = coalesce(excluded.device_type, notification_tokens.device_type),
    locale = case when p_locale in ('ja', 'en') then p_locale else notification_tokens.locale end,
    prefs = coalesce(p_prefs, notification_tokens.prefs),
    updated_at = now();
end;
$$;

revoke all on function public.register_push_token(text, text, text, jsonb) from public, anon;
grant execute on function public.register_push_token(text, text, text, jsonb) to authenticated;

-- 3 ------------------------------------------------------------------
create table if not exists public.event_notification_log (
  event_id uuid not null references public.posts_events(id) on delete cascade,
  kind text not null,
  sent_at timestamptz not null default now(),
  primary key (event_id, kind)
);

-- サーバー（service role）だけが使う。アプリからは読めない・書けない
alter table public.event_notification_log enable row level security;

-- 4 ------------------------------------------------------------------
create extension if not exists pg_net with schema extensions;
