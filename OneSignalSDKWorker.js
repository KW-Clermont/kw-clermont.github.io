// v3 — bump this line whenever sw.js changes so phones pick up the new version
// One service worker for the whole app: OneSignal push notifications + offline copy of the app.
importScripts('https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.sw.js');
importScripts('sw.js');
