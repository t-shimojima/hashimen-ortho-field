// 現場用（iPad 単体）の起動：サービスワーカーを登録し、それがページを扱うようになってから app.js を読み込む。
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
}
async function start() {
  if (!('serviceWorker' in navigator)) {
    document.body.innerHTML = '<p style="padding:30px;font-size:18px">このブラウザでは使えません（iPad の Safari で開いてください）。</p>';
    return;
  }
  await navigator.serviceWorker.register('sw.js');
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) {
    // 初回：サービスワーカーがこのページを扱い始めるのを待つ（来なければ読み込み直す）
    await new Promise((res) => {
      navigator.serviceWorker.addEventListener('controllerchange', res, { once: true });
      setTimeout(res, 3000);
    });
    if (!navigator.serviceWorker.controller) { location.reload(); return; }
  }
  await loadScript('app/field/fielddb.js');
  window.__field = await import('./fieldui.js');
  await import('../app.js');
}
start();
