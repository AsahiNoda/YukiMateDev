import AsyncStorage from '@react-native-async-storage/async-storage';
import * as ImagePicker from 'expo-image-picker';
import { Alert } from 'react-native';

/**
 * 写真の選択・撮影を開く（失敗してもアプリ側で受け止める）。
 *
 * Android では、画面が作り直されたあと（文字サイズの変更・メモリ不足など）に
 * 「Attempting to launch an unregistered ActivityResultLauncher」で開けなくなることがある（Expo 側の不具合 expo/expo#49634）。
 * そのときは英語のエラーをそのまま見せず、アプリを開き直すよう短く伝え、「キャンセルした」ものとして返す。
 * 呼び出し側は今までどおり `result.canceled` を見るだけでよい。
 */

const CANCELED: ImagePicker.ImagePickerResult = { canceled: true, assets: null };

const MESSAGES = {
  ja: { title: '写真を開けませんでした', body: 'アプリを一度終了して、開き直してからもう一度お試しください。' },
  en: { title: "Couldn't open photos", body: 'Please close the app completely, reopen it, and try again.' },
};

async function showOpenFailed() {
  let locale: keyof typeof MESSAGES = 'ja';
  try {
    const saved = await AsyncStorage.getItem('@app_locale');
    if (saved === 'en') locale = 'en';
  } catch {
    // 既定の日本語のまま
  }
  Alert.alert(MESSAGES[locale].title, MESSAGES[locale].body);
}

async function run(
  launch: () => Promise<ImagePicker.ImagePickerResult>
): Promise<ImagePicker.ImagePickerResult> {
  try {
    return await launch();
  } catch (error) {
    console.warn('[ImagePicker] 開けませんでした:', error instanceof Error ? error.message : error);
    await showOpenFailed();
    return CANCELED;
  }
}

export function launchImageLibrarySafe(options?: ImagePicker.ImagePickerOptions) {
  return run(() => ImagePicker.launchImageLibraryAsync(options));
}

export function launchCameraSafe(options?: ImagePicker.ImagePickerOptions) {
  return run(() => ImagePicker.launchCameraAsync(options));
}
