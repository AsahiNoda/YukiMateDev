// Supabase Edge Function: send-notification
//
// プッシュ通知を送る。宛先のトークンはサーバーで探す（アプリは他人のトークンを読めないため）。
//
// ■ アプリ（ログイン中のユーザー）から：何が起きたか（type と eventId など）だけを送る。
//   - 宛先と文面はサーバーが決める（任意の相手に任意の文を送れないようにする）
//   - 送り主に送る権利があるか（ホスト・参加者など）をデータベースで確かめる
//   - 受け取る人の端末ごとの言語・通知設定（notification_tokens.locale / prefs）に合わせる
//   - ブロックし合っている相手には送らない
// ■ サーバー（service role の鍵）から：{ userIds | token, title, body, data } をそのまま送る
//   （schedule-event-notifications などの定期処理用）
//
// どちらも、使えなくなったトークン（DeviceNotRegistered）は消す。

import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send';
const BATCH_SIZE = 100;

type Locale = 'ja' | 'en';

type NotifyType =
  | 'new_chat_message'
  | 'new_application'
  | 'event_application_approved'
  | 'event_application_rejected'
  | 'event_member_removed'
  | 'event_cancelled'
  | 'starred_user_event'
  | 'channel_join_request'
  | 'channel_join_approved';

/** 種類 → 端末の通知設定のどの項目で止められるか */
const PREF_KEY: Record<string, string> = {
  new_chat_message: 'chatMessages',
  new_application: 'newApplications',
  event_application_approved: 'eventApplications',
  event_application_rejected: 'eventApplications',
  event_member_removed: 'eventApplications',
  event_cancelled: 'eventCancellations',
  starred_user_event: 'starredUserEvents',
  post_event_action: 'postEventReminders',
  channel_join_request: 'newApplications',
  channel_join_approved: 'eventApplications',
};

/** 文面（アプリの translations.ts の notifications と同じ） */
const TEXT: Record<Locale, Record<string, { title: string; body: string }>> = {
  ja: {
    new_chat_message: { title: 'イベントチャットに新着メッセージ', body: '{sender}さん：{preview}' },
    new_chat_message_nopreview: { title: 'イベントチャットに新着メッセージ', body: '{sender}さんが「{event}」のチャットにメッセージを送信しました。' },
    new_application: { title: '新しい参加申請', body: '{sender}さんから「{event}」への参加申請が届きました。' },
    event_application_approved: { title: 'イベント申請が承認されました', body: '「{event}」への参加が承認されました。' },
    event_application_rejected: { title: 'イベント申請が却下されました', body: '「{event}」への参加申請が却下されました。' },
    event_member_removed: { title: 'イベントの参加が取り消されました', body: '主催者により「{event}」の参加メンバーから外されました。' },
    event_cancelled: { title: 'イベントがキャンセルされました', body: '「{event}」がホストによってキャンセルされました。' },
    starred_user_event_host: { title: '★登録ユーザーのイベント', body: '{subject}さんが「{event}」をホストします。' },
    starred_user_event_join: { title: '★登録ユーザーのイベント', body: '{subject}さんが「{event}」に参加します。' },
    channel_join_request: { title: 'チャンネルへの参加リクエスト', body: '{sender}さんが「{channel}」への参加をリクエストしました。' },
    channel_join_approved: { title: 'チャンネルに参加しました', body: '「{channel}」への参加が承認されました。' },
  },
  en: {
    new_chat_message: { title: 'New Chat Message', body: '{sender}: {preview}' },
    new_chat_message_nopreview: { title: 'New Chat Message', body: '{sender} sent a message in "{event}" chat.' },
    new_application: { title: 'New Application', body: '{sender} applied to join "{event}".' },
    event_application_approved: { title: 'Event Application Approved', body: 'Your application to "{event}" has been approved.' },
    event_application_rejected: { title: 'Event Application Rejected', body: 'Your application to "{event}" has been rejected.' },
    event_member_removed: { title: 'Removed from an event', body: 'The host removed you from "{event}".' },
    event_cancelled: { title: 'Event Cancelled', body: '"{event}" has been cancelled by the host.' },
    starred_user_event_host: { title: 'Starred User Event', body: '{subject} is hosting "{event}".' },
    starred_user_event_join: { title: 'Starred User Event', body: '{subject} is joining "{event}".' },
    channel_join_request: { title: 'Channel Join Request', body: '{sender} asked to join "{channel}".' },
    channel_join_approved: { title: 'Joined a Channel', body: 'Your request to join "{channel}" was approved.' },
  },
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
const deny = (message = 'forbidden') => {
  throw new HttpError(403, message);
};

const fill = (template: string, vars: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? '');

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

interface TokenRow {
  token: string;
  user_id: string;
  locale: string | null;
  prefs: Record<string, unknown> | null;
}

interface ExpoMessage {
  to: string;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  sound: 'default';
  priority: 'high';
  channelId: 'default';
}

/** Expo に送る。使えなくなったトークンは消す */
async function deliver(admin: SupabaseClient, messages: ExpoMessage[]) {
  let ok = 0;
  let failed = 0;
  const dead: string[] = [];
  for (let i = 0; i < messages.length; i += BATCH_SIZE) {
    const batch = messages.slice(i, i + BATCH_SIZE);
    const res = await fetch(EXPO_PUSH_URL, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(batch),
    });
    const payload = await res.json().catch(() => null);
    const tickets: any[] = Array.isArray(payload?.data) ? payload.data : [];
    if (!res.ok || tickets.length !== batch.length) {
      console.error('❌ Expo push request failed:', res.status, JSON.stringify(payload));
      failed += batch.length;
      continue;
    }
    tickets.forEach((ticket, idx) => {
      if (ticket?.status === 'ok') {
        ok++;
        return;
      }
      failed++;
      const error = ticket?.details?.error;
      console.error('❌ Expo push error:', error, ticket?.message);
      if (error === 'DeviceNotRegistered') dead.push(batch[idx].to);
    });
  }
  if (dead.length > 0) {
    await admin.from('notification_tokens').delete().in('token', dead);
    console.log(`🧹 Removed ${dead.length} unregistered tokens`);
  }
  return { ok, failed, removed: dead.length };
}

/** 受け取る人たちの端末に、端末の言語で文面を作って送る（通知設定で止めている端末は除く） */
async function sendToUsers(
  admin: SupabaseClient,
  userIds: string[],
  type: string,
  compose: (locale: Locale) => { title: string; body: string },
  data: Record<string, unknown>
) {
  const ids = [...new Set(userIds)].filter(Boolean);
  if (ids.length === 0) return { recipients: 0, ok: 0, failed: 0, removed: 0, skipped: 0 };

  const { data: rows, error } = await admin
    .from('notification_tokens')
    .select('token, user_id, locale, prefs')
    .in('user_id', ids);
  if (error) throw error;

  const prefKey = PREF_KEY[type];
  let skipped = 0;
  const seen = new Set<string>();
  const messages: ExpoMessage[] = [];
  for (const row of (rows ?? []) as TokenRow[]) {
    if (seen.has(row.token)) continue;
    seen.add(row.token);
    const prefs = row.prefs ?? {};
    if (prefs.pushEnabled === false || (prefKey && prefs[prefKey] === false)) {
      skipped++;
      continue;
    }
    const locale: Locale = row.locale === 'en' ? 'en' : 'ja';
    const { title, body } = compose(locale);
    messages.push({ to: row.token, title, body, data: { ...data, type }, sound: 'default', priority: 'high', channelId: 'default' });
  }

  const result = await deliver(admin, messages);
  console.log(`📤 ${type}: ${ids.length} users, ${messages.length} devices, ${skipped} muted →`, result);
  return { recipients: ids.length, skipped, ...result };
}

// ---------------------------------------------------------------------------
// データベースの確認

async function getEvent(admin: SupabaseClient, eventId: unknown) {
  if (typeof eventId !== 'string' || !eventId) throw new HttpError(400, 'eventId required');
  const { data, error } = await admin.from('posts_events').select('id, title, host_user_id, status').eq('id', eventId).maybeSingle();
  if (error) throw error;
  if (!data) throw new HttpError(404, 'event not found');
  return data as { id: string; title: string; host_user_id: string; status: string | null };
}

async function activeParticipantIds(admin: SupabaseClient, eventId: string) {
  const { data, error } = await admin.from('event_participants').select('user_id').eq('event_id', eventId).is('left_at', null);
  if (error) throw error;
  return (data ?? []).map((r: { user_id: string }) => r.user_id);
}

async function displayName(admin: SupabaseClient, userId: string) {
  const { data } = await admin.from('profiles').select('display_name').eq('user_id', userId).maybeSingle();
  return (data?.display_name as string | undefined)?.trim() || 'Someone';
}

/** caller とブロックし合っている人を除く */
async function withoutBlocked(admin: SupabaseClient, caller: string, userIds: string[]) {
  if (userIds.length === 0) return userIds;
  const { data, error } = await admin
    .from('blocks')
    .select('user_id, blocked_user_id')
    .or(`user_id.eq.${caller},blocked_user_id.eq.${caller}`);
  if (error) throw error;
  const blocked = new Set<string>();
  for (const b of data ?? []) blocked.add(b.user_id === caller ? b.blocked_user_id : b.user_id);
  return userIds.filter((id) => id !== caller && !blocked.has(id));
}

const requireString = (v: unknown, name: string) => {
  if (typeof v !== 'string' || !v) throw new HttpError(400, `${name} required`);
  return v;
};

// ---------------------------------------------------------------------------
// アプリからの通知：種類ごとに「送ってよいか」「誰に」「何と」を決める

async function handleUserRequest(admin: SupabaseClient, caller: string, input: Record<string, unknown>) {
  const type = input.type as NotifyType;

  switch (type) {
    case 'new_chat_message': {
      const event = await getEvent(admin, input.eventId);
      const participants = await activeParticipantIds(admin, event.id);
      const members = [...new Set([event.host_user_id, ...participants])];
      if (!members.includes(caller)) deny();
      const sender = await displayName(admin, caller);
      const preview = typeof input.preview === 'string' ? truncate(input.preview.trim(), 80) : '';
      const recipients = await withoutBlocked(admin, caller, members);
      return sendToUsers(admin, recipients, type, (l) => {
        const vars = { sender, event: event.title, preview };
        const t = preview ? TEXT[l].new_chat_message : TEXT[l].new_chat_message_nopreview;
        // タイトルはイベント名にして、どのチャットか分かるようにする
        return { title: preview ? event.title : t.title, body: fill(t.body, vars) };
      }, { eventId: event.id });
    }

    case 'new_application': {
      const event = await getEvent(admin, input.eventId);
      const { data: app } = await admin
        .from('event_applications')
        .select('id')
        .eq('event_id', event.id)
        .eq('applicant_user_id', caller)
        .eq('status', 'pending')
        .maybeSingle();
      if (!app) deny();
      const sender = await displayName(admin, caller);
      const recipients = await withoutBlocked(admin, caller, [event.host_user_id]);
      return sendToUsers(admin, recipients, type, (l) => ({
        title: TEXT[l].new_application.title,
        body: fill(TEXT[l].new_application.body, { sender, event: event.title }),
      }), { eventId: event.id });
    }

    case 'event_application_approved':
    case 'event_application_rejected': {
      const event = await getEvent(admin, input.eventId);
      if (event.host_user_id !== caller) deny();
      const recipient = requireString(input.recipientId, 'recipientId');
      const status = type === 'event_application_approved' ? 'approved' : 'rejected';
      const { data: app } = await admin
        .from('event_applications')
        .select('id')
        .eq('event_id', event.id)
        .eq('applicant_user_id', recipient)
        .eq('status', status)
        .limit(1)
        .maybeSingle();
      if (!app) deny('application not found');
      return sendToUsers(admin, [recipient], type, (l) => ({
        title: TEXT[l][type].title,
        body: fill(TEXT[l][type].body, { event: event.title }),
      }), { eventId: event.id });
    }

    case 'event_member_removed': {
      const event = await getEvent(admin, input.eventId);
      if (event.host_user_id !== caller) deny();
      const recipient = requireString(input.recipientId, 'recipientId');
      const { data: row } = await admin
        .from('event_participants')
        .select('id')
        .eq('event_id', event.id)
        .eq('user_id', recipient)
        .limit(1)
        .maybeSingle();
      if (!row) deny('participant not found');
      return sendToUsers(admin, [recipient], type, (l) => ({
        title: TEXT[l].event_member_removed.title,
        body: fill(TEXT[l].event_member_removed.body, { event: event.title }),
      }), { eventId: event.id });
    }

    case 'event_cancelled': {
      const event = await getEvent(admin, input.eventId);
      if (event.host_user_id !== caller) deny();
      if (event.status !== 'cancelled') deny('event is not cancelled');
      const recipients = (await activeParticipantIds(admin, event.id)).filter((id) => id !== caller);
      return sendToUsers(admin, recipients, type, (l) => ({
        title: TEXT[l].event_cancelled.title,
        body: fill(TEXT[l].event_cancelled.body, { event: event.title }),
      }), { eventId: event.id });
    }

    case 'starred_user_event': {
      // subject（★を付けられている人）がホストする／参加する、を subject を★登録している人に知らせる
      const event = await getEvent(admin, input.eventId);
      const subject = requireString(input.subjectUserId, 'subjectUserId');
      if (event.host_user_id !== caller) deny(); // 作成も承認もホストの操作
      const isHost = subject === event.host_user_id;
      const participants = await activeParticipantIds(admin, event.id);
      if (!isHost && !participants.includes(subject)) deny('subject is not a participant');

      const { data: stars, error } = await admin.from('stars').select('user_id').eq('target_user_id', subject);
      if (error) throw error;
      let recipients = (stars ?? []).map((s: { user_id: string }) => s.user_id);
      // 参加の知らせは、同じイベントの参加者だけに送る（今までと同じ）
      if (!isHost) recipients = recipients.filter((id) => participants.includes(id));
      // subject とブロックし合っている人・操作したホスト本人には送らない
      recipients = (await withoutBlocked(admin, subject, recipients)).filter((id) => id !== caller);
      const subjectName = await displayName(admin, subject);
      const key = isHost ? 'starred_user_event_host' : 'starred_user_event_join';
      return sendToUsers(admin, recipients, type, (l) => ({
        title: TEXT[l][key].title,
        body: fill(TEXT[l][key].body, { subject: subjectName, event: event.title }),
      }), { eventId: event.id });
    }

    case 'channel_join_request': {
      const channelId = requireString(input.channelId, 'channelId');
      const { data: req } = await admin
        .from('channel_join_requests')
        .select('channel_id')
        .eq('channel_id', channelId)
        .eq('user_id', caller)
        .eq('status', 'pending')
        .maybeSingle();
      if (!req) deny();
      const { data: channel } = await admin.from('channels').select('name, owner_user_id').eq('id', channelId).maybeSingle();
      if (!channel) throw new HttpError(404, 'channel not found');
      const { data: mods } = await admin
        .from('channel_members')
        .select('user_id')
        .eq('channel_id', channelId)
        .in('role', ['owner', 'moderator']);
      const recipients = await withoutBlocked(admin, caller, [
        channel.owner_user_id,
        ...(mods ?? []).map((m: { user_id: string }) => m.user_id),
      ]);
      const sender = await displayName(admin, caller);
      return sendToUsers(admin, recipients, type, (l) => ({
        title: TEXT[l].channel_join_request.title,
        body: fill(TEXT[l].channel_join_request.body, { sender, channel: channel.name }),
      }), { channelId });
    }

    case 'channel_join_approved': {
      const channelId = requireString(input.channelId, 'channelId');
      const recipient = requireString(input.recipientId, 'recipientId');
      const { data: channel } = await admin.from('channels').select('name, owner_user_id').eq('id', channelId).maybeSingle();
      if (!channel) throw new HttpError(404, 'channel not found');
      const { data: me } = await admin
        .from('channel_members')
        .select('role')
        .eq('channel_id', channelId)
        .eq('user_id', caller)
        .maybeSingle();
      if (channel.owner_user_id !== caller && !['owner', 'moderator'].includes(me?.role as string)) deny();
      const { data: member } = await admin
        .from('channel_members')
        .select('user_id')
        .eq('channel_id', channelId)
        .eq('user_id', recipient)
        .maybeSingle();
      if (!member) deny('not a member');
      return sendToUsers(admin, [recipient], type, (l) => ({
        title: TEXT[l].channel_join_approved.title,
        body: fill(TEXT[l].channel_join_approved.body, { channel: channel.name }),
      }), { channelId });
    }

    default:
      throw new HttpError(400, `unknown type: ${String(type)}`);
  }
}

// ---------------------------------------------------------------------------

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok');
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const admin = createClient(url, serviceKey, { auth: { persistSession: false } });

    const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
    const input = (await req.json().catch(() => ({}))) as Record<string, unknown>;

    // サーバーからの送信（定期処理など）
    if (jwt && jwt === serviceKey) {
      const { userIds, token, title, body, data, type } = input as {
        userIds?: string[];
        token?: string;
        title?: string;
        body?: string;
        data?: Record<string, unknown>;
        type?: string;
      };
      if (!title || !body) return json(400, { error: 'title and body required' });
      const kind = type ?? (data?.type as string | undefined) ?? 'system';
      if (Array.isArray(userIds)) {
        return json(200, { success: true, ...(await sendToUsers(admin, userIds, kind, () => ({ title, body }), data ?? {})) });
      }
      if (token) {
        const result = await deliver(admin, [{ to: token, title, body, data: data ?? {}, sound: 'default', priority: 'high', channelId: 'default' }]);
        return json(200, { success: result.failed === 0, ...result });
      }
      return json(400, { error: 'userIds or token required' });
    }

    // アプリからの送信：ログイン中のユーザーであること
    const { data: auth, error: authError } = await admin.auth.getUser(jwt);
    if (authError || !auth?.user) return json(401, { error: 'not authenticated' });

    const result = await handleUserRequest(admin, auth.user.id, input);
    return json(200, { success: true, ...result });
  } catch (error) {
    if (error instanceof HttpError) {
      console.warn(`⚠️ ${error.status}: ${error.message}`);
      return json(error.status, { error: error.message });
    }
    console.error('❌ send-notification failed:', error);
    return json(500, { error: error instanceof Error ? error.message : String(error) });
  }
});
