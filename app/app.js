import { Viewer } from '@photo-sphere-viewer/core';
import { MarkersPlugin } from '@photo-sphere-viewer/markers-plugin';
import * as geo from './geo.js';
import { createSketch } from './sketch.js';

const $ = (id) => document.getElementById(id);
const S = { v: null, base: '', osd: null, psv: null, markers: null, cams: [], order: [], cur: -1,
            target: null, back: null, camEls: [], targetEl: null, backEl: null, poll: null };

async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return r.json();
}

// ------------------------------------------------------------------ タブ
function showTab(name) {
  document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $('tab-import').hidden = name !== 'import';
  $('tab-view').hidden = name !== 'view';
  if (name === 'view' && S.osd) setTimeout(() => { S.osd.forceResize?.(); updateScale(); }, 50);
}
document.querySelectorAll('.tab').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

// ------------------------------------------------------------------ 取込・解析
async function pick(inputId) {
  const r = await api('api/pick_folder', { start: $(inputId).value });
  if (r.path) { $(inputId).value = r.path; inspect(); }
  else if (!r.native) alert('ブラウザ表示ではフォルダ選択が使えません。パスを直接入力してください。');
}
$('pick-insp').onclick = () => pick('insp');
$('pick-out').onclick = () => pick('out');
$('out').addEventListener('change', inspect);
$('insp').addEventListener('change', inspect);

async function inspect() {
  const out = $('out').value.trim();
  let info = null;
  if (out) info = await api('api/inspect', { out });
  const running = S.poll !== null;
  $('btn-run').disabled = running || !$('insp').value.trim() || !out;
  $('btn-prepare').disabled = running || !(info && info.has_ortho && !info.viewer);
  $('btn-reortho').disabled = running || !(info && info.has_ortho);
  $('btn-open').disabled = running || !(info && info.viewer);
  let msg = '';
  if (info) {
    if (info.viewer) msg = '解析済みです。「開く」で表示できます（「解析を実行」で最初から計算し直します）。';
    else if (info.has_ortho) msg = 'オルソはありますが、表示用データ（360°画像・タイル）がありません。「表示用データを作成」を押してください。';
    else if (info.exists) msg = '解析結果はありません。insp フォルダを選んで「解析を実行」を押してください。';
    else msg = '新しいフォルダを作って解析します。';
    if (info.insp_dir && !$('insp').value) $('insp').value = info.insp_dir;
    const c = info.config || {};
    if (out !== S.cfgOut) {               // プロジェクトを選び直したら、その設定を入力欄に表示する
      S.cfgOut = out;
      $('opt-sidewalk-width').value = c.sidewalk_width || 0;
      $('opt-sidewalk-step').value = c.sidewalk_step || 0;
      $('opt-curb-y').value = c.curb_y && c.curb_y < 0 ? c.curb_y : '';
      $('opt-remove-people').checked = c.remove_people !== false;
    }
  }
  $('projstate').textContent = msg;
  return info;
}

function options() {
  return { 'dash-len': $('opt-dash-len').value, 'dash-period': $('opt-dash-period').value,
           h0: $('opt-h0').value, res: $('opt-res').value, 'clean-cache': $('opt-clean-cache').checked,
           'sidewalk-width': $('opt-sidewalk-width').value, 'sidewalk-step': $('opt-sidewalk-step').value,
           'curb-y': $('opt-curb-y').value, 'no-remove-people': !$('opt-remove-people').checked };
}

async function startJob(body) {
  const r = await api('api/run', body);
  if (!r.ok) { alert(r.error || '開始できませんでした'); return; }
  $('jobcard').hidden = false;
  S.poll = setInterval(pollJob, 1000);
  inspect();
}
$('btn-run').onclick = () => {
  if (!confirm('解析を実行します（20枚で約4分、570枚では数時間かかる見込みです）。よろしいですか？')) return;
  startJob({ insp: $('insp').value.trim(), out: $('out').value.trim(), options: options() });
};
$('btn-prepare').onclick = () => startJob({ out: $('out').value.trim(), from: 'dzi' });
$('btn-reortho').onclick = () => {
  if (!confirm('歩道・撮影者の設定でオルソと表示用データを作り直します（20枚で約2〜3分）。スケッチはそのまま残ります。よろしいですか？')) return;
  startJob({ out: $('out').value.trim(), from: 'ortho', options: options() });
};
$('btn-open').onclick = () => openProject($('out').value.trim());

async function pollJob() {
  const j = await api('api/job');
  if (!j.stages) return;
  $('stages').innerHTML = j.stages.map((s) => {
    const cls = j.done.includes(s.name) ? 'done' : (s.name === j.current && j.running ? 'cur' : '');
    return `<li class="${cls}">${s.title}</li>`;
  }).join('');
  $('joblog').textContent = (j.log || []).join('\n') + (j.error ? '\n\nエラー:\n' + j.error : '');
  if (!j.running) {
    clearInterval(S.poll); S.poll = null;
    const info = await inspect();
    if (j.returncode === 0 && info && info.viewer) openProject(info.out);
  }
}

// ------------------------------------------------------------------ プロジェクトファイル（.orthoproj）
function busy(msg) { $('busymsg').textContent = msg || ''; $('busy').hidden = !msg; }
async function pickFile(mode, name) {
  const r = await api('api/pick_file', { mode, name });
  if (r.path) return r.path;
  if (!r.native) return prompt(mode === 'save' ? '保存するファイルのパス（.orthoproj）' : '開くファイル（.orthoproj）またはフォルダのパス') || null;
  return null;
}
async function refreshStatus() {
  const st = await api('api/status');
  S.status = st;
  // iPad（LAN）側：PC で開いたプロジェクトを開く。PC・iPad とも、もう一方の変更を取り込む
  if (S.lan && st.project && st.project !== S.projOpened && !S.opening) { S.opening = true; try { await openProject(st.project, true); } finally { S.opening = false; } return; }
  if (S.rev !== undefined && st.rev !== S.rev && S.v && SK.idle()) { S.rev = st.rev; await SK.load(); }
  else if (S.rev === undefined || SK.idle()) S.rev = st.rev;
  $('btn-pkg-save').disabled = !st.project;
  $('btn-pkg-saveas').disabled = !st.project;
  $('btn-export').disabled = !st.project;
  const name = st.package || st.project || '';
  if (S.v) $('projname').innerHTML = `${name.replace(/</g, '&lt;')}（${S.cams.length} 枚、延長 ${S.v.x_length.toFixed(1)} m）`
    + (st.package && st.dirty ? `<span class="dirty">● ${S.field ? 'PC に渡していない（書き出していない）変更があります' : '未保存の変更があります'}</span>` : '');
}
async function openPackage(path) {
  if (S.status && S.status.package && S.status.dirty && !confirm('スケッチに未保存の変更があります。保存せずに別のプロジェクトを開きますか？')) return;
  busy('プロジェクトを開いています（初回は画像の展開に時間がかかります）…');
  try {
    const r = await api('api/open_package', { path });
    if (!r.ok) { alert(r.error || '開けませんでした'); return; }
    await openProject(r.info.out, true);
  } finally { busy(null); }
}
async function savePackage(saveAs) {
  let dest = null;
  if (saveAs || !(S.status && S.status.package)) {
    const base = (S.status && (S.status.package || S.status.project) || 'project').split(/[\\/]/).pop().replace(/\.orthoproj$/i, '');
    dest = await pickFile('save', base + '.orthoproj');
    if (!dest) return;
  }
  busy(dest ? 'プロジェクトを保存しています…' : '上書き保存しています…');
  try {
    const r = await api('api/save_package', dest ? { dest } : {});
    if (!r.ok) { alert(r.error || '保存できませんでした'); return; }
    await refreshStatus();
    SK.toast?.(`保存しました：${r.path}（${(r.bytes / 1024 ** 3).toFixed(2)} GB）`, true);
  } finally { busy(null); }
}
$('btn-pkg-open').onclick = async () => { const p = await pickFile('open'); if (p) openPackage(p); };
$('btn-pkg-save').onclick = () => savePackage(false);
$('btn-pkg-saveas').onclick = () => savePackage(true);
window.addEventListener('keydown', (ev) => {
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 's') { ev.preventDefault(); if (S.status && S.status.project) savePackage(false); }
});
setInterval(() => { if (S.v) refreshStatus(); }, 2000);
refreshStatus();

// ------------------------------------------------------------------ 出力（DXF・JPG・PDF・CSV）
$('btn-export').onclick = () => { $('exportdlg').hidden = false; $('ex-msg').textContent = ''; };
$('ex-close').onclick = () => { $('exportdlg').hidden = true; };
$('ex-pick').onclick = async () => {
  const r = await api('api/pick_folder', { start: $('ex-dir').value });
  if (r.path) $('ex-dir').value = r.path;
  else if (!r.native) alert('ブラウザ表示ではフォルダ選択が使えません。パスを直接入力してください。');
};
$('ex-run').onclick = async () => {
  const formats = ['dxf', 'jpg', 'pdf', 'csv'].filter((f) => $('ex-' + f).checked);
  const dir = $('ex-dir').value.trim();
  if (!formats.length || !dir) { $('ex-msg').textContent = '形式と出力先フォルダを指定してください。'; return; }
  busy('出力しています…');
  try {
    const r = await api('api/export', { dir, formats });
    $('ex-msg').textContent = r.ok ? '出力しました：\n' + r.files.join('\n') : ('エラー：' + (r.error || '出力できませんでした'));
  } finally { busy(null); }
};

// ------------------------------------------------------------------ プロジェクトを開く
async function openProject(out, opened = false) {
  const r = opened ? { ok: true } : await api('api/open', { out });
  if (!r.ok) { $('out').value = out; await inspect(); showTab('import'); return false; }
  const p = await api('api/project');
  S.v = p.viewer; S.base = p.base; S.projOpened = p.info.out;
  S.cams = S.v.cameras;
  S.order = S.cams.map((c, i) => i).sort((a, b) => S.cams[a].x - S.cams[b].x);
  S.cur = -1; S.target = null; S.back = null;
  $('out').value = p.info.out;
  if (p.info.insp_dir) $('insp').value = p.info.insp_dir;
  inspect();
  await refreshStatus();
  showTab('view');
  initOrtho();
  await SK.load();
  return true;
}

// ------------------------------------------------------------------ オルソ（OpenSeadragon）
const imgPt = (x, y) => new OpenSeadragon.Point(x / S.v.res, (S.v.ymax - y) / S.v.res);
const vpPt = (x, y) => S.osd.viewport.imageToViewportCoordinates(imgPt(x, y));

function initOrtho() {
  const url = S.base + S.v.dzi;
  if (!S.osd) {
    S.osd = OpenSeadragon({
      id: 'ortho', prefixUrl: 'app/vendor/openseadragon/images/', tileSources: url,
      showNavigator: true, navigatorPosition: 'TOP_RIGHT', navigatorHeight: 60, navigatorWidth: 400,
      maxZoomPixelRatio: 4, visibilityRatio: 0.3, minZoomImageRatio: 0.5, animationTime: 0.4,
      gestureSettingsMouse: { clickToZoom: false, dblClickToZoom: true },
      crossOriginPolicy: false,
    });
    const toXY = (pos) => {
      const ip = S.osd.viewport.viewerElementToImageCoordinates(pos);
      return { x: ip.x * S.v.res, y: S.v.ymax - ip.y * S.v.res };
    };
    // タッチ端末：ペン（とマウス）で描き、指は画面の移動・拡大。「指でも描く」をオンにすると指でも描く
    const ptype = (e) => e.pointerType || e.originalEvent?.pointerType || 'mouse';   // canvas-click には pointerType がない
    const drawPtr = (t) => t !== 'touch' || SK.state.fingerDraw;
    S.osd.addHandler('canvas-click', (e) => {
      if (!e.quick) return;
      e.preventDefaultAction = true;
      const p = toXY(e.position);
      if (drawPtr(ptype(e))) { if (SK.onOrthoClick(p, e.position)) return; }   // スケッチモードでは描画・選択
      else if (SK.onOrthoTap(e.position)) return;    // 指のタップ：図形の選択だけ
      clickOrtho(p.x, p.y);
    });
    // 自由線・矩形：押して・なぞって・離す（このときは画面の移動をしない）
    let press = null;
    S.osd.addHandler('canvas-press', (e) => {
      press = { t: Date.now(), pos: e.position, type: ptype(e) };
      if (drawPtr(ptype(e))) SK.onOrthoPress(toXY(e.position), { id: e.originalEvent?.pointerId, type: ptype(e) });
    });
    S.osd.addHandler('canvas-drag', (e) => {
      if (press && e.position.distanceTo(press.pos) > 12) press = null;
      if (!SK.state.stroke) return;
      // ペンの細かい動き（coalesced events）も使って、なめらかな線にする
      const oe = e.originalEvent, evs = oe && oe.getCoalescedEvents ? oe.getCoalescedEvents() : [];
      let ps = [toXY(e.position)];
      if (evs.length > 1) {
        const r = S.osd.canvas.getBoundingClientRect();
        ps = evs.map((v) => toXY(new OpenSeadragon.Point(v.clientX - r.left, v.clientY - r.top)));
      }
      if (SK.onOrthoDrag(ps, { id: oe?.pointerId, type: ptype(e) })) e.preventDefaultAction = true;
    });
    S.osd.addHandler('canvas-drag-end', (e) => { if (SK.state.stroke) e.preventDefaultAction = true; });
    S.osd.addHandler('canvas-release', (e) => {
      SK.onOrthoRelease({ id: e.originalEvent?.pointerId, type: ptype(e) });
      // 指の長押し（0.6 秒）：右クリックと同じく、その地点の 360°画像を開く
      if (press && press.type === 'touch' && Date.now() - press.t > 600 && e.position.distanceTo(press.pos) <= 12) {
        const p = toXY(e.position); clickOrtho(p.x, p.y);
      }
      press = null;
    });
    S.osd.addHandler('canvas-double-click', (e) => {
      if (SK.onOrthoDblClick()) e.preventDefaultAction = true;
    });
    S.osd.addHandler('canvas-nonprimary-release', (e) => {   // 右クリック：360°を開く
      if (e.button !== 2) return;
      const p = toXY(e.position);
      clickOrtho(p.x, p.y);
    });
    S.osd.container.addEventListener('contextmenu', (ev) => ev.preventDefault());
    S.osd.addHandler('animation', updateScale);
    S.osd.addHandler('resize', updateScale);
    S.osd.addHandler('update-viewport', () => SK.drawOrtho());
    new OpenSeadragon.MouseTracker({
      element: S.osd.container,
      moveHandler: (e) => {
        if (!S.v) return;
        const p = toXY(e.position);
        $('coord').textContent = `x ${p.x.toFixed(3)} m,  y ${p.y.toFixed(3)} m`;
        SK.onOrthoMove(p);
      },
    });
  } else {
    S.osd.open(url);
  }
  S.osd.addOnceHandler('open', () => { addCameraOverlays(); updateScale(); SK.drawOrtho(); });
}

function addCameraOverlays() {
  S.camEls = S.cams.map((c, i) => {
    const el = document.createElement('div');
    el.className = 'cam';
    el.title = `画像 ${i}（${c.file}）  x=${c.x.toFixed(2)} y=${c.y.toFixed(2)} 高さ ${c.z.toFixed(2)} m`;
    S.osd.addOverlay({ element: el, location: vpPt(c.x, c.y), placement: OpenSeadragon.Placement.CENTER });
    new OpenSeadragon.MouseTracker({ element: el, clickHandler: () => openCamera(i, S.target) });
    return el;
  });
  S.targetEl = document.createElement('div'); S.targetEl.className = 'target'; S.targetEl.hidden = true;
  S.backEl = document.createElement('div'); S.backEl.className = 'target back'; S.backEl.hidden = true;
  S.osd.addOverlay({ element: S.targetEl, location: vpPt(0, 0), placement: OpenSeadragon.Placement.CENTER });
  S.osd.addOverlay({ element: S.backEl, location: vpPt(0, 0), placement: OpenSeadragon.Placement.CENTER });
}

function setOverlay(el, p) {
  el.hidden = !p;
  if (p) S.osd.updateOverlay(el, vpPt(p.x, p.y), OpenSeadragon.Placement.CENTER);
}

function updateScale() {
  if (!S.osd || !S.v || !S.osd.world.getItemCount()) return;
  const zoom = S.osd.viewport.viewportToImageZoom(S.osd.viewport.getZoom(true)); // 画面px / 画像px
  const mpp = S.v.res / zoom;                                                   // m / 画面px
  const raw = mpp * 160;
  const p10 = Math.pow(10, Math.floor(Math.log10(raw)));
  const nice = [5, 2, 1].map((m) => m * p10).find((v) => v <= raw) || p10;
  $('scalebar').querySelector('.bar').style.width = `${nice / mpp}px`;
  $('scalebar').querySelector('span').textContent = nice >= 1 ? `${+nice.toFixed(1)} m` : `${+(nice * 100).toFixed(1)} cm`;
}

function clickOrtho(x, y) {
  S.target = { x, y };
  S.back = null;
  setOverlay(S.targetEl, S.target);
  setOverlay(S.backEl, null);
  return openCamera(geo.nearestCamera(S.cams, x, y), S.target);
}

// ------------------------------------------------------------------ 360°（Photo Sphere Viewer）
async function openCamera(i, target, opt = {}) {
  const cam = S.cams[i];
  const dir = target ? geo.orthoToPano(cam, target.x, target.y, S.v.surface) : { yaw: Math.PI / 2, pitch: -0.6 };
  const pos = { yaw: geo.toPsvYaw(dir.yaw), pitch: dir.pitch };
  const url = S.base + cam.pano;
  if (!S.psv) {
    $('pano').innerHTML = '';
    S.psv = new Viewer({
      container: $('pano'), panorama: url, defaultYaw: pos.yaw, defaultPitch: pos.pitch, defaultZoomLvl: 40,
      plugins: [[MarkersPlugin, {}]], navbar: ['zoom', 'move', 'caption', 'fullscreen'],
      loadingTxt: '読み込み中…', mousewheelCtrlKey: false,
      lang: { zoom: 'ズーム', zoomOut: '縮小', zoomIn: '拡大', moveUp: '上', moveDown: '下', moveLeft: '左', moveRight: '右', fullscreen: '全画面' },
    });
    S.markers = S.psv.getPlugin(MarkersPlugin);
    S.psv.addEventListener('click', ({ data }) => { if (!SK.onPanoClick(data)) onPanoClick(data); });
    S.psv.addEventListener('dblclick', () => SK.onPanoDblClick());
    S.markers.addEventListener('select-marker', ({ marker }) => SK.onPanoMarker(marker));
    SK.attachPano();
    await new Promise((res) => S.psv.addEventListener('ready', res, { once: true }));
  } else {
    await S.psv.setPanorama(url, { position: pos, transition: false, showLoader: true });
  }
  S.cur = i;
  S.markers.clearMarkers();
  if (target && opt.mark !== false) addPanoMarker('target', dir, '', `x=${target.x.toFixed(2)} m, y=${target.y.toFixed(2)} m`);
  if (opt.zoom != null) S.psv.zoom(opt.zoom);
  SK.drawPano();
  S.camEls.forEach((el, k) => el.classList.toggle('cur', k === i));
  const k = S.order.indexOf(i);
  $('prev').disabled = k <= 0; $('next').disabled = k >= S.order.length - 1;
  const dist = target ? Math.hypot(target.x - cam.x, target.y - cam.y) : null;
  $('panoinfo').textContent = `画像 ${k + 1}/${S.order.length}（${cam.file}）  撮影位置 x=${cam.x.toFixed(2)} y=${cam.y.toFixed(2)} 高さ ${cam.z.toFixed(2)} m`
    + (target ? `  ／ 印の地点 x=${target.x.toFixed(2)} y=${target.y.toFixed(2)}（水平距離 ${dist.toFixed(2)} m）` : '');
  S.psv.setOption('caption', cam.file);
}

function addPanoMarker(id, dir, cls, tip) {
  S.markers.addMarker({
    id, position: { yaw: geo.toPsvYaw(dir.yaw), pitch: dir.pitch },
    html: `<div class="psv-pt ${cls}"></div>`, anchor: 'center center', size: { width: 26, height: 26 },
    tooltip: tip,
  });
}

function onPanoClick(data) {
  if (S.cur < 0 || data.rightclick) return;
  const cam = S.cams[S.cur];
  const yaw = geo.fromPsvYaw(data.yaw);
  const p = geo.panoToOrtho(cam, yaw, data.pitch, S.v.surface);
  if (!p) { $('panoinfo').textContent = 'この方向は地平線より上なので、オルソ上の位置はありません'; return; }
  S.back = p;
  setOverlay(S.backEl, p);
  try { S.markers.removeMarker('back'); } catch (e) { /* なし */ }
  addPanoMarker('back', { yaw, pitch: data.pitch }, 'back', `オルソ x=${p.x.toFixed(3)} m, y=${p.y.toFixed(3)} m`);
  $('panoinfo').textContent = `360°画像でクリックした地点 → オルソ x=${p.x.toFixed(3)} m, y=${p.y.toFixed(3)} m（緑の破線の丸）`;
}

function step(delta) {
  const k = S.order.indexOf(S.cur);
  const n = k + delta;
  if (k < 0 || n < 0 || n >= S.order.length) return;
  return openCamera(S.order[n], S.target);
}
$('prev').onclick = () => step(-1);
$('next').onclick = () => step(1);

// ------------------------------------------------------------------ スケッチ
const SK = createSketch({ S, $, api, geo, vpPt, openCamera, clickOrtho, imgPt });

// ------------------------------------------------------------------ iPad 接続（LAN）
async function showLan(st) {
  st = st || await api('api/lan');
  $('lan-on').checked = !!st.enabled;
  if (!st.enabled) { $('lan-info').innerHTML = '<div class="note">現在は受け付けていません（この PC の中だけで使っています）。</div>'; return; }
  const urls = st.urls || [];
  $('lan-info').innerHTML = `<div>アクセスキー <span class="key">${st.key}</span></div><div>iPad の Safari で開くアドレス：</div>`
    + (urls.length ? urls.map((u) => `<div class="url">${u}</div>`).join('') : '<div class="note">ネットワークにつながっていません。ホットスポットをオンにするか、Wi-Fi に接続してから開き直してください。</div>')
    + (urls.length > 1 ? '<div class="note">複数ある場合は、iPad と同じネットワークのもの（ホットスポットは通常 192.168.137.1）を使います。</div>' : '');
}
$('btn-lan').onclick = async () => { $('landlg').hidden = false; await showLan(); };
$('lan-close').onclick = () => { $('landlg').hidden = true; };
$('lan-on').onchange = async (e) => {
  const r = await api('api/lan', { enable: e.target.checked });
  if (!r.ok) { alert(r.error || '切り替えできませんでした'); }
  await showLan(r.ok ? r : null);
};

// ------------------------------------------------------------------ iPad 単体用（現場用データ）
// PC 側：現場用データの書き出し・iPad のスケッチの取り込み
$('btn-fieldpc').onclick = () => { $('fielddlg').hidden = false; $('fd-msg').textContent = ''; };
$('fd-close').onclick = () => { $('fielddlg').hidden = true; };
$('fd-export').onclick = async () => {
  if (!(S.status && S.status.project)) { $('fd-msg').textContent = 'プロジェクトを開いてから書き出してください。'; return; }
  const base = (S.status.package || S.status.project).split(/[\\/]/).pop().replace(/\.orthoproj$/i, '');
  const r0 = await api('api/pick_file', { mode: 'save', name: base + '_現場用.zip', types: ['現場用データ (*.zip)'] });
  const dest = r0.path || (!r0.native && prompt('書き出す ZIP のパス'));
  if (!dest) return;
  busy('現場用データを書き出しています（360°画像を縮小しています）…');
  try {
    const r = await api('api/export_field', { dest });
    $('fd-msg').textContent = r.ok ? `書き出しました：${r.path}\n${(r.bytes / 1024 ** 2).toFixed(0)} MB（タイル ${r.tiles} 枚、360°画像 ${r.panos} 枚、スケッチ ${r.sketches} 件）`
      : 'エラー：' + (r.error || '書き出せませんでした');
  } finally { busy(null); }
};
$('fd-import').onclick = async () => {
  const r0 = await api('api/pick_file', { mode: 'open', types: ['iPad のスケッチ (*.json)', 'すべてのファイル (*.*)'] });
  const path = r0.path || (!r0.native && prompt('取り込む JSON のパス'));
  if (!path) return;
  busy('iPad のスケッチを取り込んでいます…');
  try {
    const r = await api('api/import_field', { path });
    if (!r.ok) { $('fd-msg').textContent = 'エラー：' + (r.error || '取り込めませんでした'); return; }
    const L = [`取り込みました（iPad で ${r.exported_at} に書き出したもの）`,
               `追加 ${r.added.length} 件${r.added.length ? '：' + r.added.join('、') : ''}`,
               `更新 ${r.updated.length} 件${r.updated.length ? '：' + r.updated.join('、') : ''}`,
               `変更なし ${r.unchanged} 件`];
    if (r.renumbered.length) L.push('番号を付け直したもの（PC 側に同じ番号があったため）：' + r.renumbered.map((x) => `${x.old} → ${x.new}`).join('、'));
    if (r.conflicts.length) {
      L.push(`PC と iPad の両方で直していたもの ${r.conflicts.length} 件（あとで直した方を残しました）：`);
      r.conflicts.forEach((x) => L.push(`  ${x.code}：${x.kept} の方を残す（PC ${x.pc_updated}、iPad ${x.ipad_updated}）`));
    }
    $('fd-msg').textContent = L.join('\n');
    await SK.load(); await refreshStatus();
  } finally { busy(null); }
};
// iPad 側：現場用データの取り込み・スケッチの書き出し
$('btn-field-import').onclick = async () => {
  if (S.status && S.status.dirty && !confirm('書き出していないスケッチの変更があります。取り込むと、今の iPad のデータ（スケッチを含む）は置き換わります。続けますか？')) return;
  $('field-file').value = ''; $('field-file').click();
};
$('field-file').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  busy('現場用データを取り込んでいます…');
  try {
    const r = await window.__field.importZip(f, (q, n, N) => busy(`現場用データを取り込んでいます… ${Math.round(q * 100)} %（${n} / ${N} ファイル）`));
    busy(null);
    alert(`取り込みました：${r.project}（ファイル ${r.files} 個、スケッチ ${r.sketches} 件）`);
    location.reload();
  } catch (err) { busy(null); alert('取り込めませんでした：' + (err.message || err)); }
};
$('btn-field-export').onclick = async () => {
  try {
    const r = await window.__field.exportSketches();
    if (r.cancelled) return;
    await refreshStatus();
    SK.toast(`スケッチ ${r.count} 件を書き出しました（${r.name}）。PC の「iPad 単体用…」→「iPad のスケッチを取り込む」で取り込みます。`, true);
  } catch (err) { alert('書き出せませんでした：' + (err.message || err)); }
};

// ------------------------------------------------------------------ 起動
window.__app = { openPackage, savePackage, refreshStatus, clickOrtho, step, showTab, openProject, openCamera, panoToOrtho: geo.panoToOrtho, orthoToPano: geo.orthoToPano, S };   // S は動作確認用
window.__sk = SK;
(async () => {
  const c = await api('api/client');
  S.lan = !!c.lan; S.field = !!c.field;
  if (S.field) document.body.classList.add('field');
  if (S.lan) {                      // iPad（LAN）側：閲覧・スケッチだけ。PC で開いているプロジェクトを開く
    document.body.classList.add('lan');
    showTab('view');
    const st = await api('api/status');
    if (st.project) { S.opening = true; try { await openProject(st.project, true); } finally { S.opening = false; } }
    else $('pano').innerHTML = S.field
      ? '<div class="empty">右上の「データを取り込む…」で、PC で書き出した現場用データ（ZIP）を取り込んでください</div>'
      : '<div class="empty">PC でプロジェクトを開くと、ここに表示されます</div>';
    return;
  }
  const q = new URLSearchParams(location.search).get('project');
  showTab('import');
  inspect();
  if (q && await openProject(q)) return;
  $('pano').innerHTML = '<div class="empty">オルソ上をクリックしてください</div>';
})();
