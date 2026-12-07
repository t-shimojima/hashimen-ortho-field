// 現場用（iPad 単体）のサービスワーカー：アプリ本体をオフラインで使えるように保存し、
// api/…（スケッチなど）と proj/…（オルソのタイル・360°画像）に、iPad の中のデータで答える。
// build_field_app.py がサイトの最上位に置き、VERSION と PRECACHE を書き込む。
importScripts('app/field/fielddb.js', 'app/field/fieldapi.js');
const VERSION = '1.3.0-d40667dcd31a';
const PRECACHE = ["app/app.js", "app/field/boot.js", "app/field/fieldapi.js", "app/field/fielddb.js", "app/field/fieldui.js", "app/geo.js", "app/index.html", "app/sketch.js", "app/style.css", "app/vendor/VERSIONS.txt", "app/vendor/openseadragon/LICENSE.txt", "app/vendor/openseadragon/images/button_grouphover.png", "app/vendor/openseadragon/images/button_hover.png", "app/vendor/openseadragon/images/button_pressed.png", "app/vendor/openseadragon/images/button_rest.png", "app/vendor/openseadragon/images/flip_grouphover.png", "app/vendor/openseadragon/images/flip_hover.png", "app/vendor/openseadragon/images/flip_pressed.png", "app/vendor/openseadragon/images/flip_rest.png", "app/vendor/openseadragon/images/fullpage_grouphover.png", "app/vendor/openseadragon/images/fullpage_hover.png", "app/vendor/openseadragon/images/fullpage_pressed.png", "app/vendor/openseadragon/images/fullpage_rest.png", "app/vendor/openseadragon/images/home_grouphover.png", "app/vendor/openseadragon/images/home_hover.png", "app/vendor/openseadragon/images/home_pressed.png", "app/vendor/openseadragon/images/home_rest.png", "app/vendor/openseadragon/images/next_grouphover.png", "app/vendor/openseadragon/images/next_hover.png", "app/vendor/openseadragon/images/next_pressed.png", "app/vendor/openseadragon/images/next_rest.png", "app/vendor/openseadragon/images/previous_grouphover.png", "app/vendor/openseadragon/images/previous_hover.png", "app/vendor/openseadragon/images/previous_pressed.png", "app/vendor/openseadragon/images/previous_rest.png", "app/vendor/openseadragon/images/rotateleft_grouphover.png", "app/vendor/openseadragon/images/rotateleft_hover.png", "app/vendor/openseadragon/images/rotateleft_pressed.png", "app/vendor/openseadragon/images/rotateleft_rest.png", "app/vendor/openseadragon/images/rotateright_grouphover.png", "app/vendor/openseadragon/images/rotateright_hover.png", "app/vendor/openseadragon/images/rotateright_pressed.png", "app/vendor/openseadragon/images/rotateright_rest.png", "app/vendor/openseadragon/images/zoomin_grouphover.png", "app/vendor/openseadragon/images/zoomin_hover.png", "app/vendor/openseadragon/images/zoomin_pressed.png", "app/vendor/openseadragon/images/zoomin_rest.png", "app/vendor/openseadragon/images/zoomout_grouphover.png", "app/vendor/openseadragon/images/zoomout_hover.png", "app/vendor/openseadragon/images/zoomout_pressed.png", "app/vendor/openseadragon/images/zoomout_rest.png", "app/vendor/openseadragon/openseadragon.min.js", "app/vendor/photo-sphere-viewer/core/LICENSE", "app/vendor/photo-sphere-viewer/core/index.css", "app/vendor/photo-sphere-viewer/core/index.module.js", "app/vendor/photo-sphere-viewer/markers-plugin/LICENSE", "app/vendor/photo-sphere-viewer/markers-plugin/index.css", "app/vendor/photo-sphere-viewer/markers-plugin/index.module.js", "app/vendor/three/LICENSE", "app/vendor/three/three.core.min.js", "app/vendor/three/three.module.min.js", "icon-180.png", "icon-192.png", "icon-512.png", "index.html", "manifest.webmanifest"];
const CACHE = 'ortho-field-' + VERSION;
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', dzi: 'application/xml', json: 'application/json' };

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('ortho-field-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function projFile(rel) {
  // proj/<任意>/<パス>
  const path = decodeURIComponent(rel.split('/').slice(2).join('/'));
  const b = await FieldDB.getFile(path);
  if (!b) return new Response('not found', { status: 404 });
  const ext = path.split('.').pop().toLowerCase();
  return new Response(b, { headers: { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' } });
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  const scope = new URL(self.registration.scope).pathname;
  if (!url.pathname.startsWith(scope)) return;
  const rel = url.pathname.slice(scope.length);
  if (rel.startsWith('api/')) { e.respondWith(FieldAPI.handle(rel, e.request)); return; }
  if (rel.startsWith('proj/')) { e.respondWith(projFile(rel)); return; }
  // アプリ本体：ネットにつながっていれば最新を取り（3 秒で諦める）、つながらなければ保存したものを使う
  e.respondWith(caches.open(CACHE).then(async (c) => {
    const key = rel === '' ? 'index.html' : rel;
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 3000);
      const r = await fetch(url.href, { signal: ctl.signal, cache: 'no-cache' });
      clearTimeout(t);
      if (r.ok && PRECACHE.includes(key)) c.put(key, r.clone());
      return r;
    } catch (err) {
      const hit = await c.match(key, { ignoreSearch: true });
      return hit || new Response('offline', { status: 503 });
    }
  }));
});
