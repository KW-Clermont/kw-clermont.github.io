// Offline shell: the app opens instantly from the home screen and shows the last calendar it saw
const C='kw-hub-v3';
const SHELL=['./','index.html','logo-dark.png','manifest.webmanifest','icon-192.png'];
// (loaded inside OneSignalSDKWorker.js so push and offline share one worker)
self.addEventListener('install',e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(SHELL)));self.skipWaiting()});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))));self.clients.claim()});
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET')return;
  // network first (fresh calendar), fall back to the saved copy when offline
  const same=new URL(e.request.url).origin===self.location.origin;
  // always check the server for this site's own files so new versions show up right away
  e.respondWith(fetch(e.request,same?{cache:'no-cache'}:undefined).then(r=>{const cp=r.clone();caches.open(C).then(c=>c.put(e.request,cp));return r}).catch(()=>caches.match(e.request)));
});
