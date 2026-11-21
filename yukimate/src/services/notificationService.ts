import { supabase } from '@/lib/supabase';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';

/**
 * プッシュ通知の送り方
 *
 * アプリは他の人のトークン（通知の宛先）を読めない（RLS）。そのため以前は、相手のトークンが見つからず
 * イベント直前のリマインダー（端末の中で予約するもの）以外の通知が届いていなかった。
 * 今は「何が起きたか」だけを Edge Function `send-notification` に送り、宛先・文面・送ってよいかの確認は
 * サーバーが行う。受け取る人の言語と通知設定は、その人の端末がトークンと一緒にサーバーへ保存している。
 */

const NOTIFICATION_SETTINGS_KEY = '@notification_settings';
/** LocaleContext と同じキー */
const LOCALE_STORAGE_KEY = '@app_locale';

// ---------------------------------------------------------------------------
// この端末のトークン（受け取る側）

/** この端末のプッシュ通知トークン（取得できたら useNotifications が入れる） */
let currentDeviceToken: string | null = null;

export function setCurrentDeviceToken(token: string | null) {
  currentDeviceToken = token;
}

async function readLocalPreferences() {
  const [locale, settings] = await Promise.all([
    AsyncStorage.getItem(LOCALE_STORAGE_KEY).catch(() => null),
    AsyncStorage.getItem(NOTIFICATION_SETTINGS_KEY).catch(() => null),
  ]);
  let prefs: Record<string, boolean> = {};
  try {
    if (settings) prefs = JSON.parse(settings);
  } catch {
    // 壊れていたら既定（すべてON）
  }
  return { locale: locale === 'en' ? 'en' : 'ja', prefs };
}

/**
 * トークンを今のユーザーに登録する（言語・通知設定も一緒に）。
 * 同じ端末に残っている別の人の登録はサーバー側で外れる。
 */
export async function saveNotificationToken(_userId: string, token: string, deviceType?: 'ios' | 'android') {
  try {
    const { locale, prefs } = await readLocalPreferences();
    const { error } = await supabase.rpc('register_push_token', {
      p_token: token,
      p_device_type: deviceType ?? null,
      p_locale: locale,
      p_prefs: prefs,
    });
    if (error) {
      console.warn('通知トークンの保存に失敗:', error.message);
      return { success: false, error };
    }
    return { success: true };
  } catch (error) {
    console.warn('通知トークンの保存に失敗:', error);
    return { success: false, error };
  }
}

/**
 * 通知設定・言語を変えたときに呼ぶ。この端末の登録にも反映して、受け取る通知が設定どおりになるようにする。
 */
export async function syncPushPreferences() {
  if (!currentDeviceToken) return;
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.user) return;
    await saveNotificationToken(session.user.id, currentDeviceToken, Platform.OS === 'ios' ? 'ios' : 'android');
  } catch (error) {
    console.warn('通知設定の反映をスキップ:', error);
  }
}

/**
 * ログアウトの直前に、この端末のトークンを今のユーザーから外す
 * （外さないと、ログアウトした端末や次にログインした別の人の端末に通知が届く）。
 * ログイン中でないと消せない（RLS）ので、必ず signOut より前に呼ぶ。失敗してもログアウトは止めない。
 */
export async function removeCurrentDeviceToken() {
  if (!currentDeviceToken) return;
  try {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.user) return;
    await deleteNotificationToken(session.user.id, currentDeviceToken);
  } catch (error) {
    console.warn('通知トークンの削除をスキップ:', error);
  }
}

/**
 * 通知トークンを削除
 */
export async function deleteNotificationToken(userId: string, token: string) {
  const { error } = await supabase.from('notification_tokens').delete().eq('user_id', userId).eq('token', token);
  if (error) {
    console.warn('通知トークンの削除に失敗:', error.message);
    return { success: false, error };
  }
  return { success: true };
}

// ---------------------------------------------------------------------------
// 通知を送る（送る側）

type PushRequest =
  | { type: 'new_chat_message'; eventId: string; preview?: string }
  | { type: 'new_application'; eventId: string }
  | { type: 'event_application_approved' | 'event_application_rejected'; eventId: string; recipientId: string }
  | { type: 'event_member_removed'; eventId: string; recipientId: string }
  | { type: 'event_cancelled'; eventId: string }
  | { type: 'starred_user_event'; eventId: string; subjectUserId: string }
  | { type: 'channel_join_request'; channelId: string }
  | { type: 'channel_join_approved'; channelId: string; recipientId: string };

/**
 * 起きたことをサーバーに知らせる。宛先・文面・送ってよいかはサーバーが決める。
 * 通知が送れなくても元の操作（メッセージ送信・承認など）は成功のままにするため、例外は投げない。
 */
export async function requestPush(request: PushRequest) {
  try {
    const { data, error } = await supabase.functions.invoke('send-notification', { body: request });
    if (error) {
      console.warn(`[push] ${request.type} を送れませんでした:`, error.message);
      return { success: false, error };
    }
    return { success: true, data };
  } catch (error) {
    console.warn(`[push] ${request.type} を送れませんでした:`, error);
    return { success: false, error };
  }
}

/** イベント申請が承認された（申請した人へ） */
export const notifyEventApplicationApproved = (applicantUserId: string, eventId: string) =>
  requestPush({ type: 'event_application_approved', eventId, recipientId: applicantUserId });

/** イベント申請が見送られた（申請した人へ） */
export const notifyEventApplicationRejected = (applicantUserId: string, eventId: string) =>
  requestPush({ type: 'event_application_rejected', eventId, recipientId: applicantUserId });

/** 主催者がメンバーを外した（外された人へ） */
export const notifyEventMemberRemoved = (removedUserId: string, eventId: string) =>
  requestPush({ type: 'event_member_removed', eventId, recipientId: removedUserId });

/** イベントを中止した（参加者全員へ。status を cancelled にしたあとに呼ぶ） */
export const notifyEventCancelled = (eventId: string) => requestPush({ type: 'event_cancelled', eventId });

/** 参加申請を送った（ホストへ） */
export const notifyNewApplication = (eventId: string) => requestPush({ type: 'new_application', eventId });

/** subject を★登録している人へ：subject がホストする／参加する */
export const notifyStarredUserEvent = (eventId: string, subjectUserId: string) =>
  requestPush({ type: 'starred_user_event', eventId, subjectUserId });

/** イベントチャットに送った（ホストと参加者へ。本文の頭を添える） */
export const notifyNewChatMessage = (eventId: string, preview?: string) =>
  requestPush({ type: 'new_chat_message', eventId, preview });

/** チャンネルへの参加をリクエストした（オーナー・モデレーターへ） */
export const notifyChannelJoinRequest = (channelId: string) => requestPush({ type: 'channel_join_request', channelId });

/** チャンネルへの参加を承認した（リクエストした人へ） */
export const notifyChannelJoinApproved = (channelId: string, requesterUserId: string) =>
  requestPush({ type: 'channel_join_approved', channelId, recipientId: requesterUserId });
