const { withAndroidManifest } = require('expo/config-plugins');

/**
 * Android のハードウェア機能を「必須ではない」と宣言する（Play Console の警告への対応）。
 *
 * 次の2つは、何もしないと Android が「必須」と見なし、持っていない端末ではインストールできなくなる。
 *   - android.hardware.screen.portrait … 縦向き固定（orientation: 'portrait'）から自動で付く
 *   - android.hardware.wifi            … @react-native-community/netinfo の ACCESS_WIFI_STATE から自動で付く
 * どちらもアプリの動作には必須ではないので required="false" にして、
 * Chromebook・デスクトップ・Android XR・回転できないタブレットにも配信できるようにする。
 * 縦向き固定や通信状態の確認はこれまでどおり動く。
 */
const OPTIONAL_FEATURES = ['android.hardware.screen.portrait', 'android.hardware.wifi'];

module.exports = function withOptionalHardwareFeatures(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    manifest['uses-feature'] = manifest['uses-feature'] ?? [];
    for (const name of OPTIONAL_FEATURES) {
      const existing = manifest['uses-feature'].find((f) => f.$?.['android:name'] === name);
      if (existing) {
        existing.$['android:required'] = 'false';
      } else {
        manifest['uses-feature'].push({ $: { 'android:name': name, 'android:required': 'false' } });
      }
    }
    return cfg;
  });
};
