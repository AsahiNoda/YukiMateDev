import * as ExpoLinking from 'expo-linking';
import { Platform, Share } from 'react-native';

/**
 * プロフィールを開くリンク。
 * ストア版：slopelink://user/<id>（app.config.ts の scheme）。開発ビルドではそのビルドのスキームになる。
 * アプリが入っている端末でだけ開ける（https のリンクにするには Web のドメインとユニバーサルリンクの設定が要る）。
 */
export function profileLink(userId: string): string {
  return ExpoLinking.createURL(`user/${userId}`);
}

/** OS のシェアシートでプロフィールのリンクを送る（LINE・メッセージ・コピーなど） */
export async function shareProfile(userId: string, message: string): Promise<boolean> {
  const url = profileLink(userId);
  const result = await Share.share(
    Platform.OS === 'ios'
      ? // iOS はリンクを url に分けると、受け取る側のアプリで押せる形で渡りやすい
        { message, url }
      : { message: `${message}\n${url}` }
  );
  return result.action === Share.sharedAction;
}
