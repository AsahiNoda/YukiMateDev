import { useAuth } from '@/contexts/AuthContext';
import { supabase } from '@/lib/supabase';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

/** 届いたリクエスト数のキャッシュキー。承認・却下のあとに invalidate する */
export const pendingRequestsKey = (userId?: string) => ['pendingRequests', userId] as const;

/**
 * Realtime の変更通知から件数を取り直す。
 * このフックはタブバーとホームの2か所で使われ、1回の申請・承認で変更通知が何件も届くので、
 * 全部の呼び出しで1つのタイマーを共有し、0.5秒以内の続けての通知は1回の取り直しにまとめる。
 */
let invalidateTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleInvalidate(queryClient: ReturnType<typeof useQueryClient>) {
  if (invalidateTimer) clearTimeout(invalidateTimer);
  invalidateTimer = setTimeout(() => {
    invalidateTimer = null;
    queryClient.invalidateQueries({ queryKey: ['pendingRequests'] });
  }, 500);
}

async function fetchPendingCount(userId: string): Promise<number> {
  const [events, channels] = await Promise.all([fetchEventCount(userId), fetchChannelCount(userId)]);
  return events + channels;
}

/** 自分が管理するチャンネルに届いている参加リクエスト（RLS で自分の分と管理するチャンネルの分だけが見える） */
async function fetchChannelCount(userId: string): Promise<number> {
  const { count, error } = await supabase
    .from('channel_join_requests')
    .select('channel_id, channels!inner(archived_at)', { count: 'exact', head: true })
    .eq('status', 'pending')
    .neq('user_id', userId)
    .is('channels.archived_at', null);
  // チャンネルの migration（20261124000000_private_channels.sql）を当てる前はテーブルがないので 0 件扱い
  if (error) return 0;
  return count ?? 0;
}

async function fetchEventCount(userId: string): Promise<number> {
  const { count, error } = await supabase
    .from('event_applications')
    .select('id, posts_events!event_applications_event_id_fkey!inner(host_user_id, status)', {
      count: 'exact',
      head: true,
    })
    .eq('posts_events.host_user_id', userId)
    // 中止したイベントへの申請は数えない（チャットの「リクエスト」一覧と同じ）
    .neq('posts_events.status', 'cancelled')
    .eq('status', 'pending');
  if (error) throw error;
  return count ?? 0;
}

/**
 * 自分がホストのイベントに届いている、未対応（pending）の参加申請の件数
 * ＋自分が管理するプライベートチャンネルへの参加リクエストの件数。
 * タブバーの「チャット」バッジとホームの「届いたリクエスト」に使う。
 *
 * React Query で共有するので、承認・却下（useEventApplications）や画面に戻ったときの
 * invalidate で両方が同時に更新される。Realtime の購読は補助（届かない環境でも上の更新で直る）。
 *
 * TODO(ui-redesign): チャットの未読数もバッジに含める。今は既読の記録（last_read など）が
 * スキーマにないため、申請数だけを数えている（docs/ui-redesign/README.md「0. 進め方」5）。
 */
export function usePendingRequestCount(): number {
  const { user } = useAuth();
  const userId = user?.id;
  const queryClient = useQueryClient();
  // 同じ名前のチャンネルを2か所（タブバーとホーム）で作ると、片方の解除でもう片方も止まるので、呼び出しごとに名前を変える
  const channelName = useRef(`pending_requests_${Math.random().toString(36).slice(2)}`).current;

  const query = useQuery({
    queryKey: pendingRequestsKey(userId),
    queryFn: () => fetchPendingCount(userId!),
    enabled: !!userId,
    staleTime: 1000 * 30,
  });

  useEffect(() => {
    if (!userId) return;
    const refresh = () => scheduleInvalidate(queryClient);
    const channel = supabase
      .channel(channelName)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'event_applications' }, refresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'channel_join_requests' }, refresh)
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [userId, channelName, queryClient]);

  return query.data ?? 0;
}
