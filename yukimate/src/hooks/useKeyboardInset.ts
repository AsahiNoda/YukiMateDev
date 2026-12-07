import { useEffect, useRef, useState } from 'react';
import { AppState, Dimensions, Keyboard, LayoutAnimation, Platform, type KeyboardEvent } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * チャットの入力欄をキーボードの真上に置くための「画面の下から何 pt 空けるか」。
 * 画面いっぱいに描くチャット画面（EventChatScreen・ChannelScreen）の一番外側の paddingBottom に入れる。
 *
 * KeyboardAvoidingView をやめた理由：
 * - iOS：キーボードを開いたまま別のアプリへ移って戻ると、戻ったときのキーボードの通知と画面の大きさの測り直しの
 *   順番がずれて、KeyboardAvoidingView が大きすぎる余白を入れ、入力欄が画面の上の方へ飛ばされていた。
 *   ここではキーボードの上端（screenY）と画面の高さだけから毎回計算するので、何度通知が来ても同じ値になる。
 * - Android（edge-to-edge）：画面はキーボードで縮まない。React Native が知らせるキーボードの高さは
 *   ナビゲーションバーの分を引いた値（Android 11 以上）なので、そのぶん入力欄の下が隠れていた。足して戻す。
 */
export function useKeyboardInset() {
  const insets = useSafeAreaInsets();
  const [keyboardInset, setKeyboardInsetState] = useState(0);
  const currentRef = useRef(0);

  useEffect(() => {
    // 値が変わるときだけ入れ替える（iOS はキーボードと同じ速さで動かす）
    const setKeyboardInset = (next: number, e?: KeyboardEvent) => {
      if (currentRef.current === next) return;
      currentRef.current = next;
      if (Platform.OS === 'ios') {
        const duration = e?.duration && e.duration > 10 ? e.duration : 250;
        LayoutAnimation.configureNext({ duration, update: { duration, type: LayoutAnimation.Types.keyboard } });
      }
      setKeyboardInsetState(next);
    };

    if (Platform.OS === 'ios') {
      const update = (e: KeyboardEvent) => {
        const windowHeight = Dimensions.get('window').height;
        // キーボードが画面の外（閉じた・外付けキーボード）なら 0
        setKeyboardInset(Math.max(0, Math.round(windowHeight - e.endCoordinates.screenY)), e);
      };
      const subs = [
        Keyboard.addListener('keyboardWillChangeFrame', update),
        Keyboard.addListener('keyboardWillShow', update),
        Keyboard.addListener('keyboardWillHide', (e) => setKeyboardInset(0, e)),
        // 前面に戻ったとき、キーボードが本当に出ているかを確かめ直す（出ていなければ余白を消す）
        AppState.addEventListener('change', (state) => {
          if (state !== 'active') return;
          const metrics = Keyboard.metrics();
          if (!metrics || !Keyboard.isVisible()) {
            setKeyboardInset(0);
            return;
          }
          const windowHeight = Dimensions.get('window').height;
          setKeyboardInset(Math.max(0, Math.round(windowHeight - metrics.screenY)));
        }),
      ];
      return () => subs.forEach((s) => s.remove());
    }

    const subs = [
      Keyboard.addListener('keyboardDidShow', (e) => setKeyboardInset(e.endCoordinates.height)),
      Keyboard.addListener('keyboardDidHide', () => setKeyboardInset(0)),
    ];
    return () => subs.forEach((s) => s.remove());
  }, []);

  const keyboardVisible = keyboardInset > 0;
  // Android 11 以上はナビゲーションバーの分が引かれているので足す（それより前はバーを含んだ高さが来る）
  const androidBarFix = Platform.OS === 'android' && keyboardVisible && Number(Platform.Version) >= 30 ? insets.bottom : 0;

  return {
    keyboardVisible,
    /** 画面の一番外側の paddingBottom に入れる値 */
    bottom: keyboardInset + androidBarFix,
    /** 入力欄の下に足す余白：キーボードが出ていないときだけホームインジケーター／ナビゲーションバーの分 */
    safeBottom: keyboardVisible ? 0 : insets.bottom,
  };
}
