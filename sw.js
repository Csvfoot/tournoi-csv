// Tournoi CSV V7.4 - application shell cache. Never cache Firestore/auth API responses.
const CACHE = 'tournoi-csv-shell-v7.4.32';
const SCREEN_PAGES = ['ecran.html', 'reglages-ecran.html', 'APERCU_ECRAN_LOCAL.html'];
const CORE = ['./','./index.html','./spectateur.html','./organisateur.html','./installer.html','./manifest-spectateur.webmanifest','./manifest-organisateur.webmanifest','./csv-renard-spectateur-180.png','./csv-renard-spectateur-192.png','./csv-renard-spectateur-512.png','./csv-renard-organisateur-180.png','./csv-renard-organisateur-192.png','./csv-renard-organisateur-512.png','./app.js?v=7.4.31','./styles.css?v=7.4.31','./assets/logos-tv/mairie.png','./assets/logos-tv/fff.png','./assets/logos-tv/district.webp','./renard-galop.webp','./apple-touch-icon.png','./icon-192.png','./icon-512.png','./imprimer.html','./affiche-qr.html','./manifest.webmanifest',
  ...SCREEN_PAGES.map(name=>'./'+name),'./ecran.css?v=7.4.31','./ecran.js?v=7.4.31','./ecran-config.js?v=7.4.27','./reglages-ecran.js?v=7.4.27'];
const LIBS = [
  'https://cdnjs.cloudflare.com/ajax/libs/react/18.2.0/umd/react.production.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/react-dom/18.2.0/umd/react-dom.production.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/tone/14.8.49/Tone.min.js',
  'https://www.gstatic.com/firebasejs/10.7.1/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore-compat.js',
  'https://www.gstatic.com/firebasejs/10.7.1/firebase-auth-compat.js'
];
const LIB_HOSTS=new Set(['cdnjs.cloudflare.com','www.gstatic.com']);
self.addEventListener('install',event=>{
  event.waitUntil((async()=>{
    const cache=await caches.open(CACHE);
    // One failed CDN does not block the installation of the offline shell.
    await Promise.allSettled(CORE.map(async name=>{
      try{const response=await fetch(new Request(new URL(name,self.registration.scope),{cache:'reload'}));
        if(response.ok)await cache.put(new URL(name,self.registration.scope),response);
      }catch(e){}
    }));
    await Promise.allSettled(LIBS.map(async url=>{
      try{const request=new Request(url,{mode:'no-cors'});const response=await fetch(request);
        if(response.ok||response.type==='opaque')await cache.put(request,response);
      }catch(e){}
    }));
    await self.skipWaiting();
  })());
});
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  for(const key of await caches.keys())if(key.startsWith('tournoi-csv-shell-')&&key!==CACHE)await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch',event=>{
  const request=event.request;if(request.method!=='GET')return;
  const url=new URL(request.url),base=new URL(self.registration.scope);
  // Same-origin static files, plus explicitly pinned JS libraries. No Firebase API/data caching here.
  const own=url.origin===base.origin&&url.pathname.startsWith(base.pathname);
  const external=LIB_HOSTS.has(url.hostname)&&/\.(?:js)(?:$|\?)/.test(url.pathname);
  if(!own&&!external)return;
  if(request.mode==='navigate'){
    event.respondWith((async()=>{
      const cache=await caches.open(CACHE);
      try{const fresh=await fetch(request);if(fresh.ok)await cache.put(request,fresh.clone());return fresh;}
      catch(e){
        const exactPage=await cache.match(request,{ignoreSearch:true});
        if(exactPage)return exactPage;
        // A TV URL must never show the home page as an offline fallback.
        if(SCREEN_PAGES.includes(url.pathname.slice(base.pathname.length)))return Response.error();
        return (await cache.match(new URL('./index.html',base)))||Response.error();
      }
    })());return;
  }
  event.respondWith((async()=>{
    const cache=await caches.open(CACHE);
    const freshFirst=own&&/\/(?:app\.js|styles\.css)(?:$)/.test(url.pathname);
    const saved=await cache.match(request);
    if(!freshFirst&&saved)return saved;
    try{
      const response=await fetch(request);
      if(response.ok||response.type==='opaque')await cache.put(request,response.clone());
      return response;
    }catch(e){return saved||(await cache.match(request,{ignoreSearch:true}))||Response.error();}
  })());
});
