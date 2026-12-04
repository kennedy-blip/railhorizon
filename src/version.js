/**
 * Single source of truth for the release version: shown in the menu, used for the APK
 * (versionName / versionCode) and for the download link of the Android build.
 */
export const VERSION = '1.1.0';
export const VERSION_CODE = 2;
export const APK_NAME = 'rail-horizon.apk';
/** GitHub repository that hosts the releases (owner / name). */
export const RELEASE_REPO = 'kennedy-blip/railhorizon';
/**
 * One-tap download of the Android build. The signed APK is published next to the web app
 * (public/rail-horizon.apk → /rail-horizon.apk), so the button works on the deployed site and
 * on any self-hosted copy.
 */
export const APK_URL = typeof document === 'undefined' ? APK_NAME : new URL(APK_NAME, document.baseURI).href;
export const RELEASES_URL = `https://github.com/${RELEASE_REPO}/releases`;

/** True when the game runs inside the installed Android app (the APK's WebView shell). */
export const isAndroidApp = () => typeof navigator !== 'undefined' && /\bRailHorizonApp\//.test(navigator.userAgent);
