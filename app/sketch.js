// スケッチ（変状の記入）：オルソと 360°画像の両方で描画・表示する。
// 座標はすべて路面座標 (x, y) [m] で、サーバーの sketch.sqlite に保存する。

const COLORS = { crack: '#ef4444', pothole: '#22c55e', other: '#3b82f6', span: '#d946ef' };
const NAMES = { crack: 'ひび割れ', pothole: 'ポットホール', other: 'その他', span: '径間区分' };
const GEOM = { crack: 'line', pothole: 'polygon', other: 'polygon', span: 'line' };
const CLS_COLORS = { 大: '#dc2626', 中: '#f97316', 小: '#eab308' };   // ひび割れの大小区分
const SRC_NAMES = { ortho: 'オルソ', pano: '360°', auto: '自動検出' };
const STEP = 0.015;       // 360°に投影するときの細分間隔 [m]
const PANO_MAX = 15;      // 360°に描く最大距離 [m]（遠い部分は描かない）
const WARN_DIST = 7;      // 360°で記入するとき、これより遠いと警告 [m]
const SNAP_PX = 8;        // 既存の線にスナップする距離（画面上の画素）
const SIMP_TOL = 0.0015;  // 自由線を保存するときの簡略化（Douglas–Peucker）の許容誤差 [m]
const CLOSE_DIST = 0.005; // 自由線で囲んだ終点が始点からこれより近ければ、同じ点として閉じる [m]
const METHODS = { click: '頂点', free: '自由線', rect: '矩形' };

export function createSketch(A) {
  const { S, $, api, geo } = A;
  const K = { mode: 'view', tool: 'select', method: 'click', list: [], sel: null, draft: null, mouse: null, undo: [], redo: [], drag: null,
              stroke: null, snap: null, panoSnap: null, vsel: null, pdrag: null, colorByClass: false,
              cands: [], candSel: null, detRange: null, detInfo: null, settings: { show_span_numbers: true },
              fingerDraw: false, lastPtr: 'mouse' };
  // 径間区分線の表示名：名前（A1・P3 など）があればそれ、なければ番号
  const spanLabel = (s) => ((s.span_name || '').trim() || s.code);
  const isPolyTool = () => GEOM[K.tool] === 'polygon';
  // 描き方（頂点・自由線・矩形）を選べる種類。ひび割れは頂点・自由線、ポットホール・その他は 3 つとも
  const hasMethods = () => ['crack', 'pothole', 'other'].includes(K.tool);
  const method = () => (K.tool === 'crack' && K.method === 'rect' ? 'free' : K.method);
  // 自由線・矩形（ドラッグで描く）を使う状態か。自動検出の範囲指定もドラッグ
  const dragMethod = () => K.mode === 'sketch' && ((hasMethods() && method() !== 'click') || K.tool === 'detect');
  // クリックで頂点を置く状態か
  const clickDrawing = () => K.mode === 'sketch' && K.tool !== 'select' && K.tool !== 'detect' && !dragMethod();
  const svg = $('ortho-svg');

  // ---------------------------------------------------------------- 共通
  const byId = (id) => K.list.find((s) => s.id === id);
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const fmtVal = (s) => (GEOM[s.kind] === 'line' ? `${s.length_m.toFixed(2)} m` : `${s.area_m2.toFixed(3)} m²`);
  // 表示色：「大小で色分け」のときは、ひび割れを区分の色にする
  const colorOf = (s) => (s.kind === 'crack' && K.colorByClass && s.crack_class ? CLS_COLORS[s.crack_class] : COLORS[s.kind]);
  // 径間：径間区分線（x の小さい順）より右にある本数 + 1。線がなければ null
  function spanLines() {
    return K.list.filter((s) => s.kind === 'span').sort((a, b) => (a.geom[0][0] + a.geom[1][0]) - (b.geom[0][0] + b.geom[1][0]));
  }
  function lineXAt(g, y) {
    const [a, b] = g;
    return Math.abs(b[1] - a[1]) < 1e-9 ? (a[0] + b[0]) / 2 : a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]);
  }
  function spanOf(x, y, lines = spanLines()) {
    if (!lines.length) return null;
    return 1 + lines.filter((l) => lineXAt(l.geom, y) < x).length;
  }
  const spanText = (s) => { if (s.kind === 'span') return ''; const c = centroid(s.geom); const k = spanOf(c.x, c.y); return k ? `第${k}径間` : ''; };
  function toast(msg, ok = false) {
    const t = $('toast');
    t.textContent = msg; t.className = 'toast' + (ok ? ' ok' : ''); t.hidden = false;
    clearTimeout(K.toastTimer); K.toastTimer = setTimeout(() => { t.hidden = true; }, 6000);
  }
  function toEl(x, y) {
    const p = S.osd.viewport.imageToViewerElementCoordinates(A.imgPt(x, y));
    return [p.x, p.y];
  }
  function fromClient(ev) {
    const r = S.osd.container.getBoundingClientRect();
    const ip = S.osd.viewport.viewerElementToImageCoordinates(new OpenSeadragon.Point(ev.clientX - r.left, ev.clientY - r.top));
    return { x: ip.x * S.v.res, y: S.v.ymax - ip.y * S.v.res };
  }
  const centroid = (g) => ({ x: g.reduce((a, p) => a + p[0], 0) / g.length, y: g.reduce((a, p) => a + p[1], 0) / g.length });

  async function reload() {
    K.list = await api('api/sketches');
    K.settings = { show_span_numbers: true, ...(await api('api/settings')) };
    if ($('spannum')) $('spannum').checked = K.settings.show_span_numbers !== false;
    if (K.sel && !byId(K.sel)) K.sel = null;
    render();
  }
  function render() { drawOrtho(); drawPano(); renderList(); renderSel(); }

  // ---------------------------------------------------------------- 保存（取り消し・やり直しつき）
  async function send(body) {
    const r = await api('api/sketch', body);
    if (!r.ok) { toast(r.error || '保存できませんでした'); throw new Error(r.error); }
    return r.sketch;
  }
  async function doOp(op, push = true) {
    if (op.t === 'create') await send({ op: 'update', id: op.id, deleted: false });
    else if (op.t === 'group') { for (const id of op.ids) await send({ op: 'update', id, deleted: false }); }
    else if (op.t === 'delete') await send({ op: 'update', id: op.id, deleted: true });
    else if (op.t === 'update') await send({ op: 'update', id: op.id, geom: op.after.geom, memo: op.after.memo, span_name: op.after.span_name });
    if (push) { K.undo.push(op); K.redo = []; }
  }
  async function undoOp(op) {
    if (op.t === 'create') await send({ op: 'update', id: op.id, deleted: true });
    else if (op.t === 'group') { for (const id of op.ids) await send({ op: 'update', id, deleted: true }); }
    else if (op.t === 'delete') await send({ op: 'update', id: op.id, deleted: false });
    else if (op.t === 'update') await send({ op: 'update', id: op.id, geom: op.before.geom, memo: op.before.memo, span_name: op.before.span_name });
  }
  // 保存を伴う操作は 1 つずつ順に実行する（キーを素早く続けて押しても順序が入れ替わらないように）
  let queue = Promise.resolve();
  const serial = (fn) => (...a) => (queue = queue.then(() => fn(...a)).catch((e) => console.error(e)));
  const undo = serial(async () => {
    const op = K.undo.pop(); if (!op) return;
    await undoOp(op); K.redo.push(op); await reload(); toast('元に戻しました', true);
  });
  const redo = serial(async () => {
    const op = K.redo.pop(); if (!op) return;
    await doOp(op, false); K.undo.push(op); await reload(); toast('やり直しました', true);
  });
  const updateSketch = serial(_updateSketch);
  async function _updateSketch(id, after) {
    const s = byId(id);
    const before = { geom: s.geom.map((p) => [...p]), memo: s.memo, span_name: s.span_name || '' };
    const op = { t: 'update', id, before, after: { geom: after.geom || before.geom, memo: after.memo ?? before.memo,
                                                   span_name: after.span_name ?? before.span_name } };
    await doOp(op);
    await reload();
  }
  const deleteSelected = serial(_deleteSelected);
  async function _deleteSelected() {
    if (!K.sel) return;
    const s = byId(K.sel);
    if (K.vsel && K.vsel.id === K.sel) {          // 頂点を選んでいるときは、その頂点だけを削除
      const need = GEOM[s.kind] === 'line' ? 2 : 3;
      if (s.kind === 'span' || s.geom.length <= need) { toast(`${s.code} の頂点はこれ以上削除できません（${need} 点必要）。図形ごと削除するときは、Esc で頂点の選択を外してから Delete。`); return; }
      const g = s.geom.filter((_, i) => i !== K.vsel.i);
      K.vsel = null;
      await _updateSketch(s.id, { geom: g });
      toast(`${s.code} の頂点を削除しました（Ctrl+Z で戻せます）`, true);
      return;
    }
    await doOp({ t: 'delete', id: K.sel });
    K.sel = null; await reload(); toast(`${s.code} を削除しました（Ctrl+Z で戻せます）`, true);
  }

  // ---------------------------------------------------------------- 描画中の図形
  function addVertex(p, source, sourceIndex) {
    const kind = K.tool;
    if (!K.draft || K.draft.source !== source || K.draft.sourceIndex !== sourceIndex || K.draft.kind !== kind) {
      K.draft = { kind, pts: [], source, sourceIndex };
    }
    const last = K.draft.pts[K.draft.pts.length - 1];
    if (last && Math.hypot(last[0] - p.x, last[1] - p.y) < (source === 'ortho' ? pxToM(3) : 0.01)) return; // ダブルクリックの重複
    K.draft.pts.push([p.x, p.y]);
    drawOrtho(); drawPano(); renderHint();
    if (kind === 'span' && K.draft.pts.length === 2) finish();   // 径間区分線は左右 2 点で確定
  }
  function pxToM(px) {
    const zoom = S.osd.viewport.viewportToImageZoom(S.osd.viewport.getZoom(true));
    return px * S.v.res / zoom;
  }
  const finish = serial(_finish);
  async function _finish() {
    const d = K.draft; if (!d) return;
    const need = GEOM[d.kind] === 'line' ? 2 : 3;
    if (d.pts.length < need) { toast(`${NAMES[d.kind]}は ${need} 点以上クリックしてください`); return; }
    K.draft = null;
    await createGeom(d.kind, d.pts, d.source, d.sourceIndex);
  }
  async function createGeom(kind, pts, source, sourceIndex) {
    const s = await send({ op: 'create', kind, geom: pts, source, source_index: source === 'pano' ? sourceIndex : null });
    K.undo.push({ t: 'create', id: s.id }); K.redo = [];
    K.sel = s.id;
    await reload();
    toast(s.kind === 'span' ? `${s.code} を保存しました（番号は x の小さい順に付け直します）` : `${s.code}（${NAMES[s.kind]}、${fmtVal(s)}）を保存しました`, true);
    renderHint();
  }
  function cancel() {
    if (K.vsel) { K.vsel = null; drawOrtho(); drawPano(); return; }
    if (K.stroke) { K.stroke = null; drawOrtho(); drawPano(); }
    else if (K.draft) { K.draft = null; drawOrtho(); drawPano(); renderHint(); }
    else if (K.sel) { K.sel = null; render(); }
  }

  // ---------------------------------------------------------------- 自由線・矩形（ドラッグで描く多角形）
  function polyArea(g) {
    let a = 0;
    for (let i = 0; i < g.length; i++) { const p = g[i], q = g[(i + 1) % g.length]; a += p[0] * q[1] - q[0] * p[1]; }
    return Math.abs(a) / 2;
  }
  function strokeGeom(st) {
    if (st.method === 'rect') {     // 道路の座標軸に平行な長方形
      const [a, b] = [st.pts[0], st.pts[st.pts.length - 1]];
      return [[a[0], a[1]], [b[0], a[1]], [b[0], b[1]], [a[0], b[1]]];
    }
    return st.pts;
  }
  function simplify(pts, tol) {   // 自由線の点を減らす（Douglas–Peucker：形の誤差が tol 以内になるように）
    if (pts.length < 3) return pts.slice();
    const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
    const stack = [[0, pts.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      let md = 0, mi = -1;
      for (let i = a + 1; i < b; i++) {
        const d = segDist(pts[i][0], pts[i][1], pts[a][0], pts[a][1], pts[b][0], pts[b][1]);
        if (d > md) { md = d; mi = i; }
      }
      if (md > tol) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
    }
    return pts.filter((_, i) => keep[i]);
  }
  const lineLen = (g) => g.reduce((a, p, i) => (i ? a + Math.hypot(p[0] - g[i - 1][0], p[1] - g[i - 1][1]) : 0), 0);
  // ptr：描き始めたポインター（種類・番号）。手のひら・指など別のポインターの動き・離しでは、線を伸ばしたり終えたりしない
  // ペンが一瞬離れても（JOIN_MS 以内に、離した所の近くから描き続ければ）同じ線として続ける
  const JOIN_MS = 450, JOIN_PX = 30, JOIN_M = 0.06;
  let joinTimer = 0;
  function joinable(st, p, source, sourceIndex) {
    if (!st || !st.up || st.method === 'rect' || st.source !== source || st.sourceIndex !== sourceIndex) return false;
    const q = st.pts[st.pts.length - 1];
    if (source === 'ortho') { const [ax, ay] = toEl(q[0], q[1]), [bx, by] = toEl(p.x, p.y); return Math.hypot(ax - bx, ay - by) <= JOIN_PX; }
    return Math.hypot(p.x - q[0], p.y - q[1]) <= JOIN_M;
  }
  function startStroke(p, source, sourceIndex, ptr) {
    const st = K.stroke;
    if (joinable(st, p, source, sourceIndex)) {            // 続きの線
      clearTimeout(joinTimer); st.up = false; st.ptr = ptr || {}; addStrokePt(p); return;
    }
    if (st && st.up) { clearTimeout(joinTimer); commitStroke(st); }   // 離した線を先に保存
    K.stroke = { kind: K.tool, method: K.tool === 'detect' ? 'rect' : method(), source, sourceIndex, ptr: ptr || {}, pts: [[p.x, p.y]] };
  }
  // ps：1 点、または点の配列（ペンの細かい動き＝coalesced events をまとめて渡す）
  function addStrokePt(ps) {
    const st = K.stroke;
    for (const p of (Array.isArray(ps) ? ps : [ps])) {
      if (st.method === 'rect') st.pts = [st.pts[0], [p.x, p.y]];
      else { const q = st.pts[st.pts.length - 1]; if (Math.hypot(p.x - q[0], p.y - q[1]) >= 0.001) st.pts.push([p.x, p.y]); }
    }
    drawOrtho(); drawPano();
  }
  // ペンを離した：少し待ってから保存する（その間に描き続ければ同じ線）
  function endStroke() {
    const st = K.stroke; if (!st || st.up) return;
    if (st.kind === 'detect' || st.method === 'rect') { commitStroke(st); return; }
    st.up = true;
    clearTimeout(joinTimer);
    joinTimer = setTimeout(() => { if (K.stroke === st) commitStroke(st); }, JOIN_MS);
  }
  function commitStroke(st) {
    if (st.done) return;
    st.done = true;
    if (K.stroke === st) K.stroke = null;
    saveStroke(st);
  }
  const saveStroke = serial(async (st) => {
    if (st.kind === 'detect') { await runDetect(st); return; }
    let g = st.pts.length < 2 ? null : (st.method === 'rect' ? strokeGeom(st) : simplify(st.pts, SIMP_TOL));
    if (GEOM[st.kind] === 'line') {           // ひび割れ：なぞった線（閉じない）
      if (!g || lineLen(g) < 0.01) {
        if (st.pts.length > 1) toast('線が短すぎるため記入しませんでした（1 cm 未満）');
        drawOrtho(); drawPano(); return;
      }
      await createGeom(st.kind, g, st.source, st.sourceIndex);
      return;
    }
    if (g && st.method !== 'rect' && g.length > 3 && Math.hypot(g[0][0] - g[g.length - 1][0], g[0][1] - g[g.length - 1][1]) < CLOSE_DIST) g.pop();
    if (!g || g.length < 3 || polyArea(g) < 1e-4) {
      if (st.pts.length > 1) toast('図形が小さすぎるため記入しませんでした（1 cm² 未満）');
      drawOrtho(); drawPano(); return;
    }
    await createGeom(st.kind, g, st.source, st.sourceIndex);
  });

  // ---------------------------------------------------------------- ひび割れの自動検出
  async function runDetect(st) {
    const [a, b] = [st.pts[0], st.pts[st.pts.length - 1]];
    const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
    if (st.pts.length < 2 || (x1 - x0) < 0.3 || (y1 - y0) < 0.3) { toast('検出する範囲を、オルソ上でドラッグして指定してください（30 cm 以上）'); drawOrtho(); return; }
    K.detRange = [x0, x1, y0, y1]; K.cands = []; K.candSel = null; K.detInfo = '検出中…';
    drawOrtho(); renderCands();
    const r = await api('api/crack_detect', { x0, x1, y0, y1 });
    if (!r.ok) { K.detInfo = null; K.detRange = null; toast(r.error || '検出できませんでした'); drawOrtho(); renderCands(); return; }
    K.cands = r.cands;
    K.detInfo = `x ${x0.toFixed(1)}〜${x1.toFixed(1)} m で ${r.cands.length} 本（${r.seconds.toFixed(1)} 秒）`;
    drawOrtho(); renderCands();
    toast(`ひび割れの候補を ${r.cands.length} 本検出しました。候補ごとに採用・削除するか、「すべて採用」を押してください。`, true);
  }
  // 候補を採用（ひび割れとして保存。まとめて 1 回の操作として元に戻せる）
  const adoptCands = serial(async (idx) => {
    const list = idx.map((i) => K.cands[i]).filter(Boolean);
    if (!list.length) return;
    const r = await api('api/crack_adopt', { cands: list });
    if (!r.ok) { toast(r.error || '保存できませんでした'); return; }
    K.undo.push({ t: 'group', ids: r.sketches.map((s) => s.id) }); K.redo = [];
    const drop = new Set(idx);
    K.cands = K.cands.filter((_, i) => !drop.has(i)); K.candSel = null;
    if (!K.cands.length) { K.detRange = null; K.detInfo = null; }
    await reload(); renderCands();
    toast(`${r.sketches.length} 本をひび割れとして保存しました（${r.sketches[0].code}${r.sketches.length > 1 ? '〜' + r.sketches[r.sketches.length - 1].code : ''}。Ctrl+Z でまとめて戻せます）`, true);
  });
  function dropCand(i) {
    K.cands.splice(i, 1); K.candSel = null;
    if (!K.cands.length) { K.detRange = null; K.detInfo = null; }
    drawOrtho(); renderCands();
  }
  function clearCands() { K.cands = []; K.candSel = null; K.detRange = null; K.detInfo = null; drawOrtho(); renderCands(); }
  function renderCands() {
    const box = $('cands');
    if (!box) return;
    if (!K.detInfo) { box.hidden = true; return; }
    box.hidden = false;
    const n = { 大: 0, 中: 0, 小: 0 }; K.cands.forEach((c) => { n[c.cls]++; });
    const rows = K.cands.map((c, i) => `<tr data-i="${i}" class="${i === K.candSel ? 'sel' : ''}"><td>${i + 1}</td>
      <td><i class="dot" style="background:${CLS_COLORS[c.cls]}"></i>${c.cls}</td><td>${c.length_m.toFixed(2)} m</td>
      <td title="見かけの幅 ${c.width_mm} mm・暗さ ${c.contrast}">${c.index.toFixed(1)}</td>
      <td><button data-a="ok" title="採用">採用</button><button data-a="del" title="削除">✕</button></td></tr>`).join('');
    box.innerHTML = `<div class="candhead"><b>自動検出の候補</b>　${K.detInfo}<br>
      <span class="clsleg"><i class="dot" style="background:${CLS_COLORS['大']}"></i>大 ${n['大']}　<i class="dot" style="background:${CLS_COLORS['中']}"></i>中 ${n['中']}　<i class="dot" style="background:${CLS_COLORS['小']}"></i>小 ${n['小']}</span></div>
      <div class="tools"><button id="cand-all" ${K.cands.length ? '' : 'disabled'}>すべて採用</button><button id="cand-clear">候補をすべて破棄</button></div>
      <div class="candwrap"><table><thead><tr><th>#</th><th>区分</th><th>長さ</th><th>指標</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`;
    $('cand-all').onclick = () => adoptCands(K.cands.map((_, i) => i));
    $('cand-clear').onclick = clearCands;
    box.querySelectorAll('tbody tr').forEach((tr) => {
      const i = +tr.dataset.i;
      tr.addEventListener('click', (ev) => {
        const a = ev.target.dataset && ev.target.dataset.a;
        if (a === 'ok') { adoptCands([i]); return; }
        if (a === 'del') { dropCand(i); return; }
        K.candSel = i; focusGeom(K.cands[i].geom, 0.8); drawOrtho(); renderCands();
      });
    });
    const selRow = box.querySelector('tr.sel'); if (selRow) selRow.scrollIntoView({ block: 'nearest' });
  }
  function focusGeom(g, m) {
    const xs = g.map((p) => p[0]), ys = g.map((p) => p[1]);
    const a = A.imgPt(Math.min(...xs) - m, Math.max(...ys) + m), b = A.imgPt(Math.max(...xs) + m, Math.min(...ys) - m);
    const va = S.osd.viewport.imageToViewportCoordinates(a), vb = S.osd.viewport.imageToViewportCoordinates(b);
    S.osd.viewport.fitBounds(new OpenSeadragon.Rect(va.x, va.y, vb.x - va.x, vb.y - va.y));
  }
  // 「大小で色分け」：指標がないひび割れ（手入力）も計算して区分を付けてから、区分の色で表示する
  async function setColorByClass(on) {
    K.colorByClass = on;
    $('clsleg').hidden = !on;
    if (on) {
      toast('ひび割れの大小を計算しています…', true);
      const r = await api('api/crack_classify', {});
      if (!r.ok) { toast(r.error || '計算できませんでした'); return; }
      await reload();
      toast(`大小で色分けしました（新たに計算 ${r.measured} 本、区分 ${r.classified} 本）`, true);
    } else render();
  }

  // ---------------------------------------------------------------- 既存の線へのスナップ
  function nearestOnSketches(p) {
    let best = null;
    for (const s of K.list) {
      if (s.kind === 'span') continue;         // 径間区分線には吸着しない
      const g = s.geom, closed = GEOM[s.kind] === 'polygon';
      const n = closed ? g.length : g.length - 1;
      for (let i = 0; i < n; i++) {
        const a = g[i], b = g[(i + 1) % g.length];
        const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
        let t = L ? ((p.x - a[0]) * dx + (p.y - a[1]) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
        const q = { x: a[0] + t * dx, y: a[1] + t * dy };
        const d = Math.hypot(q.x - p.x, q.y - p.y);
        if (!best || d < best.d) best = { ...q, d, sid: s.id };
      }
    }
    return best;
  }
  function snapOrtho(p) {
    const q = nearestOnSketches(p);
    return q && q.d <= pxToM(SNAP_PX) ? q : null;
  }
  function panoScreen(x, y) {
    const a = geo.orthoToPano(S.cams[S.cur], x, y, S.v.surface);
    return S.psv.dataHelper.sphericalCoordsToViewerCoords({ yaw: geo.toPsvYaw(a.yaw), pitch: a.pitch });
  }
  function snapPano(p, vx, vy) {
    const q = nearestOnSketches(p);
    if (!q || vx == null) return null;
    const v = panoScreen(q.x, q.y);
    return v && Math.hypot(v.x - vx, v.y - vy) <= SNAP_PX ? q : null;
  }

  // ---------------------------------------------------------------- オルソ
  function drawOrtho() {
    if (!S.osd || !S.v || !S.osd.world.getItemCount()) { svg.innerHTML = ''; return; }
    const parts = [];
    for (const s of K.list) {
      const pts = s.geom.map((p) => toEl(p[0], p[1]).map((v) => v.toFixed(1)).join(',')).join(' ');
      const c = colorOf(s), sel = s.id === K.sel;
      const w = sel ? 4 : 2.5;
      if (s.kind === 'span') parts.push(`<polyline points="${pts}" fill="none" stroke="${c}" stroke-width="${sel ? 5 : 3.5}" stroke-dasharray="12 6" stroke-linecap="round"/>`);
      else if (GEOM[s.kind] === 'line') parts.push(`<polyline points="${pts}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"/>`);
      else parts.push(`<polygon points="${pts}" fill="${c}" fill-opacity="${sel ? 0.35 : 0.22}" stroke="${c}" stroke-width="${w}" stroke-linejoin="round"/>`);
      if (sel && K.tool === 'select') {   // 頂点の移動は「選択」のときだけ
        s.geom.forEach((p, i) => {
          const [x, y] = toEl(p[0], p[1]);
          const on = K.vsel && K.vsel.id === s.id && K.vsel.i === i;
          parts.push(`<circle class="h${on ? ' on' : ''}" data-id="${s.id}" data-i="${i}" cx="${x}" cy="${y}" r="${on ? 7.5 : 6}"/>`);
        });
      }
      if (S.osd.viewport.getZoom(true) > 0) {
        const [lx, ly] = toEl(s.geom[0][0], s.geom[0][1]);
        if (s.kind === 'span') {             // 線の端部（車道側の端）に名前（A1・P3 など）
          const top = s.geom[0][1] > s.geom[1][1] ? s.geom[0] : s.geom[1];
          const [tx, ty] = toEl(top[0], top[1]);
          parts.push(`<text x="${tx}" y="${ty - 8}" text-anchor="middle" fill="#f5d0fe" stroke="#000" stroke-width="3" paint-order="stroke" font-size="14" font-weight="700">${esc(spanLabel(s))}</text>`);
        } else parts.push(`<text x="${lx + 6}" y="${ly - 6}" fill="#fff" stroke="#000" stroke-width="3" paint-order="stroke" font-size="12" font-weight="600">${s.code}</text>`);
      }
    }
    // 径間番号（第1径間、第2径間 …）：径間区分線の間に表示
    const sl = spanLines();
    if (sl.length && K.settings.show_span_numbers !== false) {
      const top = Math.max(...sl.flatMap((l) => l.geom.map((p) => p[1])));
      const xs = sl.map((l) => lineXAt(l.geom, top));
      const mids = [xs[0] - 1.5, ...xs.slice(1).map((x, i) => (x + xs[i]) / 2), xs[xs.length - 1] + 1.5];
      mids.forEach((x, k) => {
        const [ex, ey] = toEl(x, top);
        parts.push(`<text x="${ex}" y="${ey - 4}" text-anchor="middle" fill="#fdf4ff" stroke="#701a75" stroke-width="4" paint-order="stroke" font-size="15" font-weight="700">第${k + 1}径間</text>`);
      });
    }
    // 自動検出の範囲と候補（区分の色、破線）
    if (K.detRange) {
      const [x0, x1, y0, y1] = K.detRange;
      const a = toEl(x0, y1), b = toEl(x1, y0);
      parts.push(`<rect x="${a[0]}" y="${a[1]}" width="${b[0] - a[0]}" height="${b[1] - a[1]}" fill="none" stroke="#fff" stroke-width="1.5" stroke-dasharray="4 4"/>`);
    }
    K.cands.forEach((c, i) => {
      const pts = c.geom.map((p) => toEl(p[0], p[1]).map((v) => v.toFixed(1)).join(',')).join(' ');
      const on = K.candSel === i;
      parts.push(`<polyline points="${pts}" fill="none" stroke="${CLS_COLORS[c.cls]}" stroke-width="${on ? 5 : 3}" stroke-dasharray="${on ? '' : '5 3'}" stroke-linecap="round"/>`);
    });
    const d = K.draft;
    if (d && d.source === 'ortho') {
      const ps = d.pts.map((p) => toEl(p[0], p[1]));
      const m = K.snap || K.mouse;
      if (m) ps.push(toEl(m.x, m.y));
      if (GEOM[d.kind] === 'polygon' && ps.length > 2) ps.push(ps[0]);
      parts.push(`<polyline points="${ps.map((p) => p.join(',')).join(' ')}" fill="none" stroke="${COLORS[d.kind]}" stroke-width="2.5" stroke-dasharray="6 4"/>`);
      d.pts.forEach((p) => { const [x, y] = toEl(p[0], p[1]); parts.push(`<circle cx="${x}" cy="${y}" r="3.5" fill="${COLORS[d.kind]}" stroke="#fff"/>`); });
    } else if (d && d.source === 'pano') {
      const ps = d.pts.map((p) => toEl(p[0], p[1]).join(',')).join(' ');
      parts.push(`<polyline points="${ps}" fill="none" stroke="${COLORS[d.kind]}" stroke-width="2.5" stroke-dasharray="6 4"/>`);
    }
    const st = K.stroke;
    if (st && st.pts.length > 1) {
      const ps = strokeGeom(st).map((p) => toEl(p[0], p[1]).join(',')).join(' ');
      const c = st.kind === 'detect' ? '#ffffff' : COLORS[st.kind];
      if (GEOM[st.kind] === 'line' || st.method !== 'rect') parts.push(`<polyline points="${ps}" fill="none" stroke="${c}" stroke-width="2.5"/>`);
      else parts.push(`<polygon points="${ps}" fill="${c}" fill-opacity="0.12" stroke="${c}" stroke-width="2.5" stroke-dasharray="6 4"/>`);
    }
    if (K.snap && clickDrawing()) {     // スナップ先の印（ひし形）
      const [x, y] = toEl(K.snap.x, K.snap.y);
      parts.push(`<rect x="${x - 5}" y="${y - 5}" width="10" height="10" transform="rotate(45 ${x} ${y})" fill="none" stroke="#facc15" stroke-width="2.5"/>`);
    }
    svg.innerHTML = parts.join('');
  }

  function segDist(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
    let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
  }
  function inside(px, py, ps) {
    let c = false;
    for (let i = 0, j = ps.length - 1; i < ps.length; j = i++) {
      if ((ps[i][1] > py) !== (ps[j][1] > py) && px < (ps[j][0] - ps[i][0]) * (py - ps[i][1]) / (ps[j][1] - ps[i][1]) + ps[i][0]) c = !c;
    }
    return c;
  }
  function hitTest(pos) {
    let best = null, bd = 8;
    for (const s of K.list) {
      const ps = s.geom.map((p) => toEl(p[0], p[1]));
      const closed = GEOM[s.kind] === 'polygon';
      if (closed && inside(pos.x, pos.y, ps)) { const d0 = 1; if (d0 < bd) { bd = d0; best = s.id; } }
      for (let i = 0; i < ps.length - (closed ? 0 : 1); i++) {
        const a = ps[i], b = ps[(i + 1) % ps.length];
        const d = segDist(pos.x, pos.y, a[0], a[1], b[0], b[1]);
        if (d < bd) { bd = d; best = s.id; }
      }
    }
    return best;
  }

  function hitCand(pos) {
    let best = null, bd = 8;
    K.cands.forEach((c, k) => {
      const ps = c.geom.map((p) => toEl(p[0], p[1]));
      for (let i = 0; i < ps.length - 1; i++) {
        const d = segDist(pos.x, pos.y, ps[i][0], ps[i][1], ps[i + 1][0], ps[i + 1][1]);
        if (d < bd) { bd = d; best = k; }
      }
    });
    return best;
  }
  function onOrthoClick(p, pos) {
    if (K.mode !== 'sketch') return false;
    if (K.tool === 'select') { const id = hitTest(pos); if (id !== K.sel) K.vsel = null; K.sel = id; render(); return true; }
    if (K.tool === 'detect') {                 // 候補をクリックで選ぶ（範囲はドラッグで指定）
      const k = hitCand(pos);
      if (k != null) { K.candSel = k; drawOrtho(); renderCands(); }
      return true;
    }
    if (dragMethod()) return true;            // 自由線・矩形はドラッグで描く
    // 描画中のクリックは選択に使わず、頂点にする。既存の線の近くなら、その線上の点にスナップする
    const sn = snapOrtho(p);
    addVertex(sn ? { x: sn.x, y: sn.y } : p, 'ortho', null);
    return true;
  }
  // 指のタップ（ペンで描く設定のとき）：スケッチモードでは図形の選択だけ行う
  function onOrthoTap(pos) {
    if (K.mode !== 'sketch') return false;
    if (K.draft || K.stroke) return true;
    const id = hitTest(pos);
    if (id !== K.sel) K.vsel = null;
    K.sel = id; render();
    return true;
  }
  // 描画・ドラッグの途中でないか（もう一方の端末の変更を取り込んでよいか）
  const idle = () => !K.draft && !K.stroke && !K.drag && !K.pdrag && !document.activeElement?.matches?.('input, textarea');
  const samePtr = (ptr) => !ptr || !K.stroke.ptr || ((ptr.id == null || K.stroke.ptr.id == null || ptr.id === K.stroke.ptr.id) && (!ptr.type || ptr.type === K.stroke.ptr.type));
  function onOrthoPress(p, ptr) {
    if (!dragMethod()) return false;
    if (K.stroke && !K.stroke.up) return true;   // 描いている途中の別のポインター（手のひら・指）は無視
    startStroke(p, 'ortho', null, ptr);
    return true;
  }
  function onOrthoDrag(p, ptr) {
    if (!K.stroke || K.stroke.source !== 'ortho' || K.stroke.up) return false;
    if (!samePtr(ptr)) return true;          // 別のポインター：線は伸ばさず、画面も動かさない
    addStrokePt(p);
    return true;
  }
  function onOrthoRelease(ptr) {
    if (!K.stroke || K.stroke.source !== 'ortho' || !samePtr(ptr)) return false;
    endStroke();
    return true;
  }
  function onOrthoDblClick() {
    if (K.mode !== 'sketch') return false;
    if (K.draft && K.draft.source === 'ortho') finish();
    return true;
  }
  function onOrthoMove(p) {
    K.mouse = p;
    const had = !!K.snap;
    K.snap = clickDrawing() ? snapOrtho(p) : null;
    if ((K.draft && K.draft.source === 'ortho') || had || K.snap) drawOrtho();
  }

  // 頂点のドラッグ
  svg.addEventListener('pointerdown', (ev) => {
    const t = ev.target;
    if (!t.classList || !t.classList.contains('h') || K.mode !== 'sketch' || K.tool !== 'select') return;
    ev.preventDefault(); ev.stopPropagation();
    const s = byId(+t.dataset.id);
    K.drag = { id: s.id, i: +t.dataset.i, before: s.geom.map((p) => [...p]) };
    K.vsel = { id: s.id, i: +t.dataset.i };   // クリックした頂点を選ぶ（Delete で頂点を削除）
    t.setPointerCapture?.(ev.pointerId);
  });
  window.addEventListener('pointermove', (ev) => {
    if (!K.drag) return;
    const s = byId(K.drag.id); const p = fromClient(ev);
    s.geom[K.drag.i] = [p.x, p.y];
    drawOrtho();
  });
  window.addEventListener('pointerup', async () => {
    if (!K.drag) return;
    const dr = K.drag; K.drag = null;
    const s = byId(dr.id);
    const after = s.geom.map((p) => [...p]);
    s.geom = dr.before;
    if (JSON.stringify(after) !== JSON.stringify(dr.before)) await updateSketch(dr.id, { geom: after });
  });

  // ---------------------------------------------------------------- 360°
  function subdivide(g, closed) {
    const out = [];
    const n = closed ? g.length : g.length - 1;
    for (let i = 0; i < n; i++) {
      const a = g[i], b = g[(i + 1) % g.length];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const m = Math.max(1, Math.ceil(L / STEP));
      for (let k = 0; k < m; k++) out.push([a[0] + (b[0] - a[0]) * k / m, a[1] + (b[1] - a[1]) * k / m]);
    }
    if (!closed) out.push(g[g.length - 1]);
    return out;
  }
  function projectRuns(g, closed, cam) {
    const runs = []; let cur = [];
    for (const q of subdivide(g, closed)) {
      const d = Math.hypot(q[0] - cam.x, q[1] - cam.y);
      if (d > PANO_MAX) { if (cur.length > 1) runs.push(cur); cur = []; continue; }
      const a = geo.orthoToPano(cam, q[0], q[1], S.v.surface);
      cur.push([geo.toPsvYaw(a.yaw), a.pitch]);
    }
    if (cur.length > 1) runs.push(cur);
    return runs;
  }
  function drawPano() {
    if (!S.markers || S.cur < 0) return;
    for (const m of S.markers.getMarkers()) if (m.id.startsWith('sk-') || m.id.startsWith('vh-') || m.id === 'draft' || m.id === 'stroke' || m.id === 'snap') S.markers.removeMarker(m.id, false);
    const cam = S.cams[S.cur];
    for (const s of K.list) {
      const closed = GEOM[s.kind] === 'polygon';
      const runs = projectRuns(s.geom, closed, cam);
      const sel = s.id === K.sel, c = colorOf(s);
      const tip = { content: `${s.kind === 'span' ? esc(spanLabel(s)) + '（' + s.code + '）' : s.code + ' ' + NAMES[s.kind] + ' ' + fmtVal(s)}${s.crack_class ? '（' + s.crack_class + '）' : ''}${s.memo ? '<br>' + s.memo : ''}` };
      if (closed) {
        if (runs.length !== 1 || runs[0].length < 3) continue;   // 一部が遠い多角形は描かない
        S.markers.addMarker({ id: `sk-${s.id}`, polygon: runs[0], tooltip: tip, data: { sid: s.id },
          svgStyle: { fill: c + (sel ? '66' : '40'), stroke: c, strokeWidth: sel ? '4px' : '2.5px', strokeLinejoin: 'round' } });
      } else {
        runs.forEach((r, k) => S.markers.addMarker({ id: `sk-${s.id}-${k}`, polyline: r, tooltip: tip, data: { sid: s.id },
          svgStyle: { fill: 'none', stroke: c, strokeWidth: sel ? '5px' : (s.kind === 'span' ? '4px' : '3px'), strokeLinecap: 'round', strokeLinejoin: 'round',
                      ...(s.kind === 'span' ? { strokeDasharray: '14 7' } : {}) } }));
      }
      // 選択中の図形の頂点（「選択」ツールのとき）：ドラッグで移動、クリックで選んで Delete で削除
      if (sel && K.mode === 'sketch' && K.tool === 'select') {
        s.geom.forEach((p, i) => {
          if (Math.hypot(p[0] - cam.x, p[1] - cam.y) > PANO_MAX) return;
          const a = geo.orthoToPano(cam, p[0], p[1], S.v.surface);
          const on = K.vsel && K.vsel.id === s.id && K.vsel.i === i;
          S.markers.addMarker({ id: `vh-${i}`, position: { yaw: geo.toPsvYaw(a.yaw), pitch: a.pitch }, html: `<div class="vh${on ? ' on' : ''}"></div>`,
                                anchor: 'center center', size: { width: 14, height: 14 } });
        });
      }
    }
    const d = K.draft;
    if (d && d.pts.length) {
      const runs = projectRuns(d.pts.length > 1 ? d.pts : [d.pts[0], [d.pts[0][0] + 0.001, d.pts[0][1]]], false, cam);
      if (runs.length) S.markers.addMarker({ id: 'draft', polyline: runs[0],
        svgStyle: { fill: 'none', stroke: COLORS[d.kind], strokeWidth: '3px', strokeDasharray: '8 5' } });
    }
    const st = K.stroke;
    if (st && st.pts.length > 1) {
      const runs = projectRuns(strokeGeom(st), st.method === 'rect', cam);
      if (runs.length) S.markers.addMarker({ id: 'stroke', polyline: runs[0],
        svgStyle: { fill: 'none', stroke: COLORS[st.kind], strokeWidth: '3px', strokeDasharray: '8 5' } });
    }
    drawPanoSnap();
  }
  function drawPanoSnap() {
    if (!S.markers) return;
    const q = clickDrawing() ? K.panoSnap : null;
    const has = S.markers.getMarkers().some((m) => m.id === 'snap');
    if (!q) { if (has) S.markers.removeMarker('snap', false); return; }
    const a = geo.orthoToPano(S.cams[S.cur], q.x, q.y, S.v.surface);
    const conf = { id: 'snap', position: { yaw: geo.toPsvYaw(a.yaw), pitch: a.pitch }, html: '<div class="snap-mark"></div>',
                   anchor: 'center center', size: { width: 14, height: 14 } };
    if (has) S.markers.updateMarker(conf); else S.markers.addMarker(conf);
  }

  // 360°画像上のドラッグ（自由線・矩形）と、スナップ先の印
  function panoPoint(ev) {
    const r = S.psv.container.getBoundingClientRect();
    const sp = S.psv.dataHelper.viewerCoordsToSphericalCoords({ x: ev.clientX - r.left, y: ev.clientY - r.top });
    if (!sp) return null;
    return geo.panoToOrtho(S.cams[S.cur], geo.fromPsvYaw(sp.yaw), sp.pitch, S.v.surface);
  }
  let snapRaf = 0;
  // 360°画像上で、選択中の図形の頂点のうち、画面上 10 px 以内で最も近いもの
  function panoVertexAt(vx, vy) {
    const s = K.sel && byId(K.sel); if (!s) return null;
    const cam = S.cams[S.cur];
    let best = null;
    s.geom.forEach((p, i) => {
      if (Math.hypot(p[0] - cam.x, p[1] - cam.y) > PANO_MAX) return;
      const v = panoScreen(p[0], p[1]); if (!v) return;
      const d = Math.hypot(v.x - vx, v.y - vy);
      if (d <= 10 && (!best || d < best.d)) best = { i, d };
    });
    return best;
  }
  let dragRaf = 0;
  function attachPano() {
    const el = S.psv.container;
    el.addEventListener('pointerdown', (ev) => { K.lastPtr = ev.pointerType; }, true);
    // 頂点のドラッグ（「選択」ツール）。画像の回転より先に受け取る
    el.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || K.mode !== 'sketch' || K.tool !== 'select' || !K.sel || ev.target.closest('.psv-navbar')) return;
      const r = el.getBoundingClientRect();
      const h = panoVertexAt(ev.clientX - r.left, ev.clientY - r.top);
      if (!h) return;
      ev.preventDefault(); ev.stopPropagation();
      const s = byId(K.sel);
      K.pdrag = { id: s.id, i: h.i, before: s.geom.map((p) => [...p]), moved: false };
      K.vsel = { id: s.id, i: h.i };
      drawOrtho(); drawPano();
    }, true);
    el.addEventListener('pointermove', (ev) => {
      if (!K.pdrag) return;
      ev.stopPropagation();
      const p = panoPoint(ev);
      if (!p) return;                            // 地平線より上には動かさない（直前の位置のまま）
      const s = byId(K.pdrag.id);
      s.geom[K.pdrag.i] = [p.x, p.y]; K.pdrag.moved = true;
      cancelAnimationFrame(dragRaf);
      dragRaf = requestAnimationFrame(() => { drawOrtho(); drawPano(); });
    }, true);
    window.addEventListener('pointerup', async () => {
      if (!K.pdrag) return;
      const dr = K.pdrag; K.pdrag = null;
      const s = byId(dr.id);
      const after = s.geom.map((p) => [...p]);
      s.geom = dr.before;
      if (!dr.moved || JSON.stringify(after) === JSON.stringify(dr.before)) { drawOrtho(); drawPano(); return; }
      const cam = S.cams[S.cur], q = after[dr.i];
      const dist = Math.hypot(q[0] - cam.x, q[1] - cam.y);
      if (dist > WARN_DIST) toast(`撮影位置から ${dist.toFixed(1)} m 離れています。${WARN_DIST} m より遠い点は誤差が大きくなります。`);
      await updateSketch(dr.id, { geom: after });
    });
    el.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || !dragMethod() || K.tool === 'detect' || ev.target.closest('.psv-navbar')) return;
      if (ev.pointerType === 'touch' && !K.fingerDraw) return;   // 指は画像の回転に使う
      if (K.stroke && !K.stroke.up) { ev.preventDefault(); ev.stopPropagation(); return; }   // 描いている途中の別のポインター
      const p = panoPoint(ev);
      if (!p) { toast('地平線より上は記入できません。路面からドラッグしてください。'); return; }
      ev.preventDefault(); ev.stopPropagation();   // 画像の回転を止める（以降の mousedown も発生しない）
      startStroke(p, 'pano', S.cur, { id: ev.pointerId, type: ev.pointerType });
    }, true);
    el.addEventListener('pointermove', (ev) => {
      if (K.stroke && K.stroke.source === 'pano' && !K.stroke.up) {
        ev.stopPropagation();
        if (!samePtr({ id: ev.pointerId, type: ev.pointerType })) return;
        const evs = ev.getCoalescedEvents ? ev.getCoalescedEvents() : [];
        const ps = (evs.length ? evs : [ev]).map(panoPoint).filter(Boolean);
        if (ps.length) addStrokePt(ps);
        ev.stopPropagation(); return;
      }
      if (!clickDrawing()) { if (K.panoSnap) { K.panoSnap = null; drawPanoSnap(); } return; }
      cancelAnimationFrame(snapRaf);
      snapRaf = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        const p = panoPoint(ev);
        K.panoSnap = p ? snapPano(p, ev.clientX - r.left, ev.clientY - r.top) : null;
        drawPanoSnap();
      });
    }, true);
    const panoUp = (ev) => { if (K.stroke && K.stroke.source === 'pano' && samePtr({ id: ev.pointerId, type: ev.pointerType })) endStroke(); };
    window.addEventListener('pointerup', panoUp);
    window.addEventListener('pointercancel', panoUp);
    // iPad：ペン（Apple Pencil）のタッチは画像の回転に使わない（回転は指）。360°ビューアーはタッチイベントで回転するので、ここで止める
    // ペンかどうか：Safari の touchType、またはその直前の pointerdown の種類（pen）で判断する
    let penDown = false;
    el.addEventListener('pointerdown', (ev) => { if (ev.pointerType === 'pen') penDown = true; }, true);
    const penUp = (ev) => { if (ev.pointerType === 'pen') setTimeout(() => { penDown = false; }, 50); };
    window.addEventListener('pointerup', penUp, true);
    window.addEventListener('pointercancel', penUp, true);
    const stylus = (ev) => penDown || [...ev.changedTouches].some((t) => t.touchType === 'stylus');
    // ペンのタッチ（と描いている途中のタッチ）をビューアーに渡さない。preventDefault で画面のスクロール・拡大と、
    // そこから起きる pointercancel（線が途中で切れる）も止める。「頂点」のときはタップ（クリック）は渡し、動き（回転）だけ止める
    const blockTouch = (ev) => {
      if (ev.target.closest && ev.target.closest('.psv-navbar')) return;
      const drawing = K.mode === 'sketch' && K.tool !== 'select';
      const pen = stylus(ev);
      let block = false;
      if (K.stroke && K.stroke.source === 'pano' && !K.stroke.up) block = true;
      else if (drawing && (pen || K.fingerDraw)) block = dragMethod() || (pen && ev.type === 'touchmove');
      if (block) { ev.stopImmediatePropagation(); if (ev.cancelable) ev.preventDefault(); }
      logInput(ev, block, pen);
    };
    ['touchstart', 'touchmove', 'touchend', 'touchcancel'].forEach((t) => el.addEventListener(t, blockTouch, { capture: true, passive: false }));
    ['pointerdown', 'pointerup', 'pointercancel'].forEach((t) => el.addEventListener(t, (ev) => logInput(ev, null), true));
  }
  // 入力の記録（ヘッダーの版をタップで表示）：iPad でペン・指がどう届いているかを確かめる
  const inlog = [];
  let lastMove = '';
  function logInput(ev, block, pen) {
    const log = $('inlog'); if (!log || log.hidden) return;
    let t;
    if (ev.type.startsWith('touch')) {
      const tt = [...ev.changedTouches].map((x) => x.touchType || '?').join(',');
      t = `${ev.type} [${tt}] pen=${pen ? 1 : 0} ${block ? '止めた' : 'ビューアーへ'}`;
      if (ev.type === 'touchmove') { if (t === lastMove) return; lastMove = t; } else lastMove = '';
    } else t = `${ev.type} ${ev.pointerType} id=${ev.pointerId}`;
    const d = new Date();
    inlog.push(`${String(d.getSeconds()).padStart(2, '0')}.${String(d.getMilliseconds()).padStart(3, '0')} ${t}`);
    if (inlog.length > 30) inlog.shift();
    log.textContent = `入力の記録（${K.mode}/${K.tool}/${method()}${K.stroke ? '/描画中' : ''}）\n` + inlog.join('\n');
  }
  if ($('appver')) $('appver').onclick = () => { const l = $('inlog'); l.hidden = !l.hidden; if (!l.hidden) l.textContent = '入力の記録：360°画像をペン・指で触ってください'; };
  function onPanoClick(data) {
    if (K.mode !== 'sketch' || K.tool === 'select' || data.rightclick) return false;
    if (K.lastPtr === 'touch' && !K.fingerDraw) return false;   // 指のタップは描かない（ペンで描く）
    if (K.tool === 'detect') { toast('自動検出の範囲は、オルソ上でドラッグして指定してください。'); return true; }
    if (dragMethod()) return true;            // 自由線・矩形はドラッグで描く
    const cam = S.cams[S.cur];
    let p = geo.panoToOrtho(cam, geo.fromPsvYaw(data.yaw), data.pitch, S.v.surface);
    const sn = p && snapPano(p, data.viewerX, data.viewerY);   // 既存の線の近くなら、その線上の点にする
    if (sn) p = { x: sn.x, y: sn.y };
    if (!p) { toast('地平線より上は記入できません。路面をクリックしてください。'); return true; }
    const dist = Math.hypot(p.x - cam.x, p.y - cam.y);
    if (dist > WARN_DIST) toast(`撮影位置から ${dist.toFixed(1)} m 離れています。${WARN_DIST} m より遠い点は誤差が大きくなります。`);
    addVertex(p, 'pano', S.cur);
    return true;
  }
  function onPanoDblClick() {
    if (K.mode === 'sketch' && K.draft && K.draft.source === 'pano') finish();
  }
  function onPanoMarker(marker) {
    const sid = marker?.data?.sid;
    if (!sid || (K.mode === 'sketch' && K.tool !== 'select')) return;
    if (sid !== K.sel) K.vsel = null;
    K.sel = sid; render();
  }

  // ---------------------------------------------------------------- パネル
  function renderList() {
    const tb = $('list').querySelector('tbody');
    const rows = [...K.list].sort((a, b) => a.code.localeCompare(b.code));
    const sl = spanLines();
    tb.innerHTML = rows.map((s) => { const c = centroid(s.geom); const k = s.kind === 'span' ? null : spanOf(c.x, c.y, sl);
      return `<tr data-id="${s.id}" class="${s.id === K.sel ? 'sel' : ''}">
      <td>${s.code}</td><td><i class="dot" style="background:${colorOf(s)}"></i>${s.kind === 'span' && s.span_name ? esc(s.span_name) : NAMES[s.kind]}${s.crack_class ? '（' + s.crack_class + '）' : ''}${s.source === 'auto' ? ' <small>自動</small>' : ''}</td><td>${fmtVal(s)}</td>
      <td>${k || ''}</td>
      <td title="${s.main_image}">${s.main_index}：${s.main_image.replace(/^IMG_\d+_/, '').replace('.insp', '')}</td></tr>`; }).join('');
    $('listcount').textContent = `（${rows.length} 件）`;
    tb.querySelectorAll('tr').forEach((tr) => tr.addEventListener('click', () => focus(+tr.dataset.id)));
  }
  function renderSel() {
    const box = $('selinfo');
    const s = K.sel && byId(K.sel);
    if (!s) { box.hidden = true; return; }
    box.hidden = false;
    const src = s.source === 'pano' ? `360°（${s.source_index}：${s.source_image}）` : SRC_NAMES[s.source] || s.source;
    const sp = spanText(s);
    const cls = s.kind === 'crack' && s.crack_index != null
      ? `大小：<b style="color:${CLS_COLORS[s.crack_class] || '#111'}">${s.crack_class || '未区分'}</b>（指標 ${s.crack_index.toFixed(1)}、見かけの幅 ${s.crack_width_mm} mm、暗さ ${s.crack_contrast}）<br>` : '';
    const pt = s.kind === 'span' ? `名前（端部に表示）：<input id="spanname" class="spanname" maxlength="20" placeholder="A1、P3 など" value="${esc(s.span_name || '')}"><br>
      左右の点：(${s.geom[0][0].toFixed(2)}, ${s.geom[0][1].toFixed(2)}) − (${s.geom[1][0].toFixed(2)}, ${s.geom[1][1].toFixed(2)}) m<br>` : '';
    box.innerHTML = `<b>${s.code}</b> ${s.kind === 'span' ? '' : NAMES[s.kind]}　<b>${fmtVal(s)}</b>${sp ? '　' + sp : ''}<br>${cls}${pt}
      主画像：${s.main_index}（${s.main_image}）<br>記入元：${src}<br>
      作成 ${s.created_at.replace('T', ' ')}　更新 ${s.updated_at.replace('T', ' ')}<br>
      <textarea id="memo" placeholder="メモ">${s.memo.replace(/</g, '&lt;')}</textarea>
      <div class="tools"><button id="sel-360">360°で見る</button><button id="sel-del">削除</button></div>`;
    $('memo').addEventListener('change', (e) => updateSketch(s.id, { memo: e.target.value }));
    if ($('spanname')) $('spanname').addEventListener('change', (e) => updateSketch(s.id, { span_name: e.target.value.trim() }));
    $('sel-360').onclick = () => { const c = centroid(s.geom); S.target = c; A.openCamera(s.main_index, c); };
    $('sel-del').onclick = deleteSelected;
  }
  function focus(id) {
    const s = byId(id); if (!s) return;
    if (id !== K.sel) K.vsel = null;
    K.sel = id;
    const xs = s.geom.map((p) => p[0]), ys = s.geom.map((p) => p[1]);
    const m = 1.5;
    const a = A.imgPt(Math.min(...xs) - m, Math.max(...ys) + m), b = A.imgPt(Math.max(...xs) + m, Math.min(...ys) - m);
    const va = S.osd.viewport.imageToViewportCoordinates(a), vb = S.osd.viewport.imageToViewportCoordinates(b);
    S.osd.viewport.fitBounds(new OpenSeadragon.Rect(va.x, va.y, vb.x - va.x, vb.y - va.y));
    const c = centroid(s.geom); S.target = c;
    // 360°画像は、図形が画面に収まる程度に拡大して開く（図形を隠さないよう地点の印は付けない）
    const cam = S.cams[s.main_index];
    const ext = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 0.3);
    const dist = Math.hypot(c.x - cam.x, c.y - cam.y, cam.z);
    const fovDeg = Math.min(90, Math.max(30,2.2 * Math.atan2(ext, dist) * 180 / Math.PI));
    A.openCamera(s.main_index, c, { mark: false, zoom: Math.round(100 * (90 - fovDeg) / 60) });
    render();
  }
  function renderHint() {
    const h = $('hint');
    if (K.tool === 'select') h.innerHTML = '図形をクリックで選択（オルソ・360°とも）。白い頂点をドラッグで移動、頂点をクリックして Delete でその頂点を削除。'
      + '頂点を選んでいないときの Delete は図形の削除です（Esc で頂点の選択を解除）。<br>右クリックでその地点の 360°画像を開きます。';
    else if (K.tool === 'span') {
      const n = K.draft ? K.draft.pts.length : 0;
      h.innerHTML = `径間区分：地覆の根元（路面との境目）の印を、左右 2 か所クリックします（${n}／2 点）。360°画像でもオルソでも指定できます。<br>`
        + '記入後、詳細欄で名前（A1、P3 など）を入れると線の端部に表示します。間の「第k径間」は右の「径間番号を表示」で表示・非表示を切り替えます。Esc で取消。';
    } else if (K.tool === 'detect') {
      h.innerHTML = 'ひび割れ自動検出：オルソ上で範囲をドラッグすると検出します（白線・継ぎ目・縁は除外）。候補は大＝赤・中＝橙・小＝黄の破線です。<br>'
        + '候補はクリックまたは一覧で選び、「採用」でひび割れとして保存、「✕」で削除します。大小は範囲内の相対的な順位です。';
    }
    else if (dragMethod()) {
      h.innerHTML = method() === 'free'
        ? (GEOM[K.tool] === 'line'
          ? `${NAMES[K.tool]}（自由線）：オルソまたは 360°画像の路面を、ペン（マウス）でなぞります。離すとその線で保存します。<br>`
          : `${NAMES[K.tool]}（自由線）：オルソまたは 360°画像の路面を、ペン（マウス）でなぞって囲みます。離すと閉じて保存します。<br>`)
        : `${NAMES[K.tool]}（矩形）：対角の 2 点をドラッグで指定します（道路の座標軸に平行な長方形）。<br>`;
      h.innerHTML += 'ドラッグ中は画面を動かせません。移動はホイール（拡大縮小）か、描き方を「頂点」にして行ってください。Esc で取消。';
    } else {
      const n = K.draft ? K.draft.pts.length : 0;
      h.innerHTML = `${NAMES[K.tool]}：オルソまたは 360°画像の路面をクリックして頂点を追加（${n} 点）。`
        + '既存の線の近くでは、線上の点に吸着します（黄色の◇）。<br>'
        + 'ダブルクリック／Enter で確定、Esc で取消、Backspace で直前の頂点を削除。<br>右クリックで 360°画像を開きます。';
    }
    if (matchMedia('(pointer: coarse)').matches) {
      h.innerHTML += '<br><b>iPad：</b>' + (K.fingerDraw ? '指・ペンで描きます。' : 'ペンで描き、指で移動・拡大（2 本指でつまむ）。')
        + '「✓ 確定」「1点戻す」「取消」ボタンがダブルクリック・Backspace・Esc の代わり。指の長押しでその地点の 360°画像を開きます。';
    }
  }
  function setMode(m) {
    K.mode = m;
    $('mode-view').classList.toggle('active', m === 'view');
    $('mode-sketch').classList.toggle('active', m === 'sketch');
    $('toolbar').hidden = m !== 'sketch';
    if (m === 'view') { K.draft = null; setTool('select'); }
    if (S.osd) S.osd.gestureSettingsMouse.dblClickToZoom = m === 'view';
    render(); renderHint();
  }
  function setTool(t) {
    K.tool = t; K.vsel = null;
    if (K.draft && K.draft.kind !== t) K.draft = null;
    document.querySelectorAll('#toolbar [data-tool]').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
    $('ortho-wrap').classList.toggle('drawing', K.mode === 'sketch' && t !== 'select');
    $('methods').hidden = !hasMethods();
    showMethod();
    K.snap = null; K.panoSnap = null; K.stroke = null;
    drawOrtho(); drawPano(); renderHint();
  }
  function showMethod() {     // ひび割れには矩形がない（矩形を選んでいたら自由線）
    const m = method();
    document.querySelectorAll('#methods [data-method]').forEach((b) => {
      b.classList.toggle('active', b.dataset.method === m);
      if (b.dataset.method === 'rect') b.hidden = K.tool === 'crack';
    });
  }
  function setMethod(m) {
    K.method = m; K.draft = null; K.stroke = null;
    showMethod();
    drawOrtho(); drawPano(); renderHint();
  }
  // タッチ端末（iPad）はペンでなぞる自由線を最初から選んでおく
  if (matchMedia('(pointer: coarse)').matches) { K.method = 'free'; showMethod(); }
  document.querySelectorAll('#methods [data-method]').forEach((b) => { b.onclick = () => setMethod(b.dataset.method); });
  $('mode-view').onclick = () => setMode('view');
  $('mode-sketch').onclick = () => setMode('sketch');
  document.querySelectorAll('#toolbar [data-tool]').forEach((b) => { b.onclick = () => setTool(b.dataset.tool); });
  $('undo').onclick = undo; $('redo').onclick = redo; $('del').onclick = deleteSelected;
  // タッチ用（キーボードの代わり）
  $('finish').onclick = () => { if (K.draft) finish(); };
  $('backpt').onclick = () => { if (K.draft) { K.draft.pts.pop(); if (!K.draft.pts.length) K.draft = null; drawOrtho(); drawPano(); renderHint(); } };
  $('cancelbtn').onclick = () => cancel();
  $('fingerdraw').onchange = (e) => { K.fingerDraw = e.target.checked; renderHint(); };
  $('clscolor').onchange = (e) => setColorByClass(e.target.checked);
  $('spannum').onchange = async (e) => {           // 径間番号（第k径間）の表示・非表示（出力にも反映）
    const r = await api('api/settings', { key: 'show_span_numbers', value: e.target.checked });
    if (r.ok) { K.settings = r.settings; render(); }
  };

  window.addEventListener('keydown', (ev) => {
    if ($('tab-view').hidden) return;
    const tag = (ev.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea') return;
    const ctrl = ev.ctrlKey || ev.metaKey;
    if (ctrl && ev.key.toLowerCase() === 'z' && !ev.shiftKey) { ev.preventDefault(); undo(); }
    else if (ctrl && (ev.key.toLowerCase() === 'y' || (ev.key.toLowerCase() === 'z' && ev.shiftKey))) { ev.preventDefault(); redo(); }
    else if (ev.key === 'Enter') { if (K.draft) { ev.preventDefault(); finish(); } }
    else if (ev.key === 'Escape') cancel();
    else if (ev.key === 'Backspace') { if (K.draft) { ev.preventDefault(); K.draft.pts.pop(); if (!K.draft.pts.length) K.draft = null; drawOrtho(); drawPano(); renderHint(); } }
    else if (ev.key === 'Delete') { if (K.tool === 'detect' && K.candSel != null) dropCand(K.candSel); else deleteSelected(); }
  });

  renderHint();

  // ---------------------------------------------------------------- 自動操作（動作確認用）
  const auto = {
    // 自動操作用：指定範囲 [m] にオルソを拡大（クリック点の重複判定は画面上 3px のため、拡大してから記入する）
    fit(x0, y0, x1, y1) {
      const a = S.osd.viewport.imageToViewportCoordinates(A.imgPt(x0, y1));
      const b = S.osd.viewport.imageToViewportCoordinates(A.imgPt(x1, y0));
      S.osd.viewport.fitBounds(new OpenSeadragon.Rect(a.x, a.y, b.x - a.x, b.y - a.y), true);
    },
    orthoXY(x, y) { const [ex, ey] = toEl(x, y); return onOrthoClick({ x, y }, { x: ex, y: ey }); },
    // ドラッグの模擬（自由線・矩形）：pts は路面座標 [[x, y], ...]
    async orthoDrag(pts) { onOrthoPress({ x: pts[0][0], y: pts[0][1] }); for (const q of pts.slice(1)) onOrthoDrag({ x: q[0], y: q[1] }); onOrthoRelease(); await queue; },
    async panoDrag(yps) {   // yps: [[yaw(math, 度), pitch(度)], ...]
      const cam = S.cams[S.cur];
      const pts = yps.map(([a, b]) => geo.panoToOrtho(cam, a * Math.PI / 180, b * Math.PI / 180, S.v.surface));
      startStroke(pts[0], 'pano', S.cur); for (const q of pts.slice(1)) addStrokePt(q); endStroke(); await queue;
    },
    detect: async (x0, x1, y0, y1) => { await runDetect({ pts: [[x0, y0], [x1, y1]] }); },
    adopt: async (idx) => { await adoptCands(idx); await queue; },
    // 360°画像で、選択中の図形の頂点 i を (yaw, pitch)（数学の向き、度）へ動かす（ドラッグの模擬）
    async panoMoveVertex(i, yawDeg, pitchDeg) {
      const s = byId(K.sel); const cam = S.cams[S.cur];
      const p = geo.panoToOrtho(cam, yawDeg * Math.PI / 180, pitchDeg * Math.PI / 180, S.v.surface);
      if (!p) return false;
      const g = s.geom.map((q) => [...q]); g[i] = [p.x, p.y];
      await updateSketch(s.id, { geom: g }); await queue; return true;
    },
    panoScreen,
    panoYP(yawDeg, pitchDeg) {
      const pos = { yaw: geo.toPsvYaw(yawDeg * Math.PI / 180), pitch: pitchDeg * Math.PI / 180 };
      const v = S.psv.dataHelper.sphericalCoordsToViewerCoords(pos);
      return onPanoClick({ ...pos, viewerX: v.x, viewerY: v.y });
    },
  };

  return { load: reload, drawOrtho, drawPano, onOrthoClick, onOrthoDblClick, onOrthoMove, onPanoClick, onPanoDblClick, onPanoMarker,
           onOrthoPress, onOrthoDrag, onOrthoRelease, onOrthoTap, idle, attachPano, setMethod,
           toast, setColorByClass, clearCands, setMode, setTool, finish, cancel, undo, redo, focus, deleteSelected, auto, get list() { return K.list; }, get state() { return K; } };
}
