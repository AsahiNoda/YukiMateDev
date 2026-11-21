import { notifyStarredUserEvent } from '@/services/notificationService';

/**
 * イベントを作成したら、ホストを★登録している人に知らせる。
 * ★登録している人はアプリから読めない（stars の RLS）ので、宛先はサーバーが探す。
 */
export async function notifyStarredUsersOfNewEvent(hostUserId: string, _eventTitle: string, eventId: string) {
  await notifyStarredUserEvent(eventId, hostUserId);
}

/**
 * 参加が決まったら、その人を★登録していて同じイベントに参加している人に知らせる（宛先はサーバーが探す）。
 */
export async function notifyStarredUsersOfParticipation(participantUserId: string, _eventTitle: string, eventId: string) {
  await notifyStarredUserEvent(eventId, participantUserId);
}
