import { supabase, getAuthUser } from '@/lib/supabase';
import { saveNotificationToken, setCurrentDeviceToken } from '@/services/notificationService';
import { registerForPushNotificationsAsync } from '@/utils/notifications';
import * as Notifications from 'expo-notifications';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import Constants from 'expo-constants';

/**
 * 通知機能を管理するカスタムフック
 */
export function useNotifications() {
  const [expoPushToken, setExpoPushToken] = useState<string>('');
  const [notification, setNotification] = useState<Notifications.Notification | null>(null);
  const notificationListener = useRef<Notifications.Subscription>();
  const responseListener = useRef<Notifications.Subscription>();

  useEffect(() => {
    // Expo Go では通知機能を無効化 (SDK 53+ では動作しない)
    if (Constants.appOwnership === 'expo') {
      console.log('⚠️  Push notifications disabled in Expo Go. Use a development build instead.');
      return;
    }

    const deviceType = Platform.OS === 'ios' ? 'ios' : 'android';
    let cancelled = false;
    let token: string | null = null;
    let userId: string | null = null;
    // 同じ人・同じトークンを何度も保存しない
    let savedKey: string | null = null;

    // トークンとログイン中のユーザーがそろったら保存する。
    // 起動時にログイン済みの場合だけでなく、起動後のログイン・新規登録、トークンの変更でも呼ぶ。
    const saveIfReady = async () => {
      if (cancelled || !token || !userId) return;
      const key = `${userId}:${token}`;
      if (savedKey === key) return;
      savedKey = key;
      const result = await saveNotificationToken(userId, token, deviceType);
      if (!result.success && savedKey === key) savedKey = null; // 次の機会にもう一度
    };

    // 通知をタップしたとき。ログイン前・起動直後は、ログインと最初の画面の切り替えが済んでから開く
    let pending: Notifications.NotificationResponse | null = null;
    const openPending = () => {
      if (!pending || !userId || cancelled) return;
      const response = pending;
      pending = null;
      // 起動時の画面の振り分け（RootLayout）より後に開く
      setTimeout(() => openNotificationTarget(response), 600);
    };
    // プッシュ通知トークンの取得（権限の確認を含む）
    registerForPushNotificationsAsync().then(async (value) => {
      if (cancelled || !value) return;
      token = value;
      setExpoPushToken(value);
      setCurrentDeviceToken(value);
      if (!userId) {
        const { data: { user } } = await getAuthUser();
        userId = user?.id ?? null;
        openPending();
      }
      await saveIfReady();
    });

    // ログイン・ログアウトに合わせる
    const { data: authSub } = supabase.auth.onAuthStateChange((event, session) => {
      const nextUserId = session?.user?.id ?? null;
      if (event === 'SIGNED_OUT' || !nextUserId) {
        userId = null;
        savedKey = null;
        return;
      }
      userId = nextUserId;
      openPending();
      // コールバックの中で Supabase を待つと固まることがあるので、次の tick で保存する
      setTimeout(() => {
        void saveIfReady();
      }, 0);
    });

    // トークンが変わったとき（再インストール・OS 側の更新）。
    // このリスナーはトークンを「取得するたび」にも呼ばれ、getExpoPushTokenAsync 自身もトークンを取得するので、
    // 端末のトークンが前回と同じなら何もしない（しないと取得→通知→取得…と無限に続き、JS が固まる）
    let lastDeviceToken: string | null = null;
    const tokenSub = Notifications.addPushTokenListener((deviceToken) => {
      const next = typeof deviceToken.data === 'string' ? deviceToken.data : JSON.stringify(deviceToken.data);
      if (next === lastDeviceToken) return;
      const isFirst = lastDeviceToken === null;
      lastDeviceToken = next;
      // 最初の1回は起動時の取得（上の registerForPushNotificationsAsync）によるものなので取り直さない
      if (isFirst) return;
      Notifications.getExpoPushTokenAsync({ projectId: Constants.expoConfig?.extra?.eas?.projectId })
        .then(({ data }) => {
          if (cancelled || !data) return;
          token = data;
          setExpoPushToken(data);
          setCurrentDeviceToken(data);
          void saveIfReady();
        })
        .catch(() => {});
    });

    // 通知を受信したときのリスナー
    notificationListener.current = Notifications.addNotificationReceivedListener((notification) => {
      console.log('📩 通知受信:', notification);
      setNotification(notification);
    });

    // 通知をタップしたとき（openPending は上で定義）
    const queue = (response: Notifications.NotificationResponse) => {
      const id = response.notification.request.identifier;
      if (handledResponses.has(id)) return;
      handledResponses.add(id);
      pending = response;
      openPending();
    };
    responseListener.current = Notifications.addNotificationResponseReceivedListener(queue);
    // アプリが閉じていた状態で通知をタップして起動したとき
    Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        if (response && !cancelled) queue(response);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      authSub.subscription.unsubscribe();
      tokenSub.remove();
      if (notificationListener.current) {
        notificationListener.current.remove();
      }
      if (responseListener.current) {
        responseListener.current.remove();
      }
    };
  }, []);

  return {
    expoPushToken,
    notification,
  };
}

/** 一度開いた通知（同じ通知で何度も画面を開かない） */
const handledResponses = new Set<string>();

/** 通知の種類に合わせて画面を開く */
function openNotificationTarget(response: Notifications.NotificationResponse) {
  const data = (response.notification.request.content.data ?? {}) as {
    type?: string;
    eventId?: string;
    channelId?: string;
  };
  const { type, eventId, channelId } = data;

  switch (type) {
    // イベントチャット
    case 'new_chat_message':
    case 'chat_message':
      if (eventId) router.push(`/event-chat/${eventId}` as any);
      return;

    // 参加申請・チャンネルのリクエスト → チャットの「リクエスト」タブ
    case 'new_application':
    case 'channel_join_request':
      router.push({ pathname: '/(tabs)/chat', params: { tab: 'requests', t: String(Date.now()) } } as any);
      return;

    // 評価のお願い
    case 'post_event_action':
      if (eventId) router.push(`/post-event-action/${eventId}` as any);
      return;

    // チャンネルに参加できた
    case 'channel_join_approved':
      if (channelId) router.push(`/channel/${channelId}` as any);
      return;

    // そのほかイベントに関するもの → イベント詳細
    case 'event_application_approved':
    case 'event_application_rejected':
    case 'event_member_removed':
    case 'event_starting':
    case 'event_cancelled':
    case 'new_participant':
    case 'starred_user_event':
      if (eventId) router.push({ pathname: '/event-detail', params: { eventId } } as any);
      return;

    default:
      // お知らせ（アップデートなど）は開く画面がない
      return;
  }
}
