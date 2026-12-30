import { ExpoConfig, ConfigContext } from 'expo/config';

// ============================================================
// 平台级环境变量说明
// ============================================================
// 应用标识固定为票夹管家（site.foxzzz.piaoju，取自官网域名 piaoju.foxzzz.site）
// 不使用环境变量覆盖，确保上架时应用标识稳定
// ============================================================

const appName = '票夹管家';
const slugAppName = 'ticketkeeper';

export default ({ config }: ConfigContext): ExpoConfig => {
  return {
    ...config,
    "name": appName,
    "slug": slugAppName,
    "version": "1.0.17",
    "orientation": "portrait",
    "icon": "./assets/images/icon.png",
    "scheme": "ticketkeeper",
    "userInterfaceStyle": "automatic",
    "newArchEnabled": true,
    "ios": {
      "supportsTablet": true,
      "bundleIdentifier": "site.foxzzz.piaoju"
    },
    "android": {
      "adaptiveIcon": {
        "foregroundImage": "./assets/images/adaptive-icon.png",
        "backgroundColor": "#F7FAFC"
      },
      "package": "site.foxzzz.piaoju",
      "versionCode": 18,
      "blockedPermissions": [
        "android.permission.RECORD_AUDIO",
        "android.permission.SYSTEM_ALERT_WINDOW",
        "android.permission.WRITE_EXTERNAL_STORAGE",
        "android.permission.MODIFY_AUDIO_SETTINGS",
        "com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE"
      ]
    },
    "web": {
      "bundler": "metro",
      "output": "single",
      "favicon": "./assets/images/favicon.png"
    },
    "plugins": [
      "expo-router",
      [
        "expo-splash-screen",
        {
          "image": "./assets/images/splash-icon.png",
          "imageWidth": 200,
          "resizeMode": "contain",
          "backgroundColor": "#F7FAFC"
        }
      ],
      [
        "expo-image-picker",
        {
          "photosPermission": "允许票夹管家App访问您的相册，以便您上传或保存图片。",
          "cameraPermission": "允许票夹管家App使用您的相机，以便您直接拍摄照片上传。"
        }
      ],
      [
        "expo-location",
        {
          "locationWhenInUsePermission": "票夹管家App需要访问您的位置以在票据中记录地点信息。"
        }
      ],
      "./plugins/withAndroidMlKitOcr",
      [
        "expo-local-authentication",
        {
          "faceIDPermission": "允许票夹管家使用 Face ID 解锁隐私箱。"
        }
      ],
      "expo-secure-store"
    ],
    "experiments": {
      "typedRoutes": true
    }
  }
}
