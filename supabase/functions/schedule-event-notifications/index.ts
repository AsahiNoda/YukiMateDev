// Supabase Edge Function: schedule-event-notifications
//
// イベントが終わって6時間たったら、参加者に「評価をお願いします」を送る。
// pg_cron が毎時呼ぶ。
//   - 終了から6〜30時間のイベントのうち、まだ送っていないものを送る（cron が止まっていた分も拾う）
//   - 送ったら event_notification_log に記録して、二度送らない（何度呼ばれても同じ）
//   - 宛先のトークン・言語・通知設定の確認は send-notification に任せる

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const KIND = 'post_event_action';
const HOUR = 60 * 60 * 1000;

const TEXT = {
  ja: { title: 'イベントの評価をお願いします', body: '「{event}」はいかがでしたか？参加者を評価してください。' },
  en: { title: 'Please Rate the Event', body: 'How was "{event}"? Please rate the participants.' },
};

Deno.serve(async () => {
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const admin = createClient(url, serviceKey, { auth: { persistSession: false } });

    const now = Date.now();
    const { data: events, error } = await admin
      .from('posts_events')
      .select('id, title, end_at, status')
      .gte('end_at', new Date(now - 30 * HOUR).toISOString())
      .lte('end_at', new Date(now - 6 * HOUR).toISOString());
    if (error) throw error;

    const candidates = (events ?? []).filter((e) => e.status !== 'cancelled');
    if (candidates.length === 0) return Response.json({ success: true, events: 0 });

    const { data: done } = await admin
      .from('event_notification_log')
      .select('event_id')
      .eq('kind', KIND)
      .in('event_id', candidates.map((e) => e.id));
    const doneIds = new Set((done ?? []).map((d) => d.event_id));

    let processed = 0;
    for (const event of candidates) {
      if (doneIds.has(event.id)) continue;

      // 先に記録する（同時に2回呼ばれても片方だけが送る）
      const { error: logError } = await admin.from('event_notification_log').insert({ event_id: event.id, kind: KIND });
      if (logError) continue; // すでに記録あり

      const { data: participants } = await admin
        .from('event_participants')
        .select('user_id')
        .eq('event_id', event.id)
        .is('left_at', null);
      const userIds = (participants ?? []).map((p) => p.user_id);
      if (userIds.length === 0) continue;

      // 宛先ごとの言語は send-notification が端末の設定で選ぶ。ここでは日本語と英語を両方渡せないので、
      // 言語ごとに分けて送る
      const { data: tokens } = await admin.from('notification_tokens').select('user_id, locale').in('user_id', userIds);
      const enUsers = new Set((tokens ?? []).filter((t) => t.locale === 'en').map((t) => t.user_id));
      const groups = [
        { ids: userIds.filter((id) => !enUsers.has(id)), text: TEXT.ja },
        { ids: userIds.filter((id) => enUsers.has(id)), text: TEXT.en },
      ];
      for (const g of groups) {
        if (g.ids.length === 0) continue;
        const { error: sendError } = await admin.functions.invoke('send-notification', {
          body: {
            userIds: g.ids,
            type: KIND,
            title: g.text.title,
            body: g.text.body.replace('{event}', event.title),
            data: { type: KIND, eventId: event.id },
          },
        });
        if (sendError) console.error(`❌ send failed for ${event.id}:`, sendError);
      }
      processed++;
    }

    console.log(`✅ post-event notifications: ${processed} events`);
    return Response.json({ success: true, events: processed });
  } catch (error) {
    console.error('❌ schedule-event-notifications failed:', error);
    return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
});
