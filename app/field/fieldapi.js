// 現場用（iPad 単体）の API：PC のサーバー（server.py・sketch_db.py）の代わりに、サービスワーカーの中で答える。
// 画面（app.js・sketch.js）は PC と同じものをそのまま使う。
(function (root) {
  const DB = root.FieldDB;
  const KINDS = {
    crack: { prefix: 'C', name: 'ひび割れ', geom: 'line' },
    pothole: { prefix: 'P', name: 'ポットホール', geom: 'polygon' },
    other: { prefix: 'O', name: 'その他', geom: 'polygon' },
    span: { prefix: '径間区分', name: '径間区分', geom: 'line' },
  };
  const SETTINGS = { show_span_numbers: true };
  const pad = (n) => String(n).padStart(2, '0');
  function now() {        // PC（sketch_db.now）と同じ形：ローカル時刻 YYYY-MM-DDTHH:MM:SS
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  const uid = () => (self.crypto && crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : (Date.now().toString(16) + Math.random().toString(16).slice(2)).padEnd(32, '0').slice(0, 32));
  const polylineLength = (p) => p.slice(1).reduce((a, q, i) => a + Math.hypot(q[0] - p[i][0], q[1] - p[i][1]), 0);
  function polygonArea(p) { let s = 0; for (let i = 0; i < p.length; i++) { const [x1, y1] = p[i], [x2, y2] = p[(i + 1) % p.length]; s += x1 * y2 - x2 * y1; } return Math.abs(s) / 2; }
  const centroid = (p) => [p.reduce((a, q) => a + q[0], 0) / p.length, p.reduce((a, q) => a + q[1], 0) / p.length];
  const round = (v, n) => Math.round(v * 10 ** n) / 10 ** n;
  function measure(kind, pts) { return KINDS[kind].geom === 'line' ? [round(polylineLength(pts), 4), null] : [null, round(polygonArea(pts), 5)]; }
  function check(kind, pts) {
    if (!KINDS[kind]) throw new Error('種類が不正です: ' + kind);
    const need = KINDS[kind].geom === 'line' ? 2 : 3;
    if (!Array.isArray(pts) || pts.length < need) throw new Error(`頂点が ${need} 点以上必要です`);
    if (kind === 'span' && pts.length !== 2) throw new Error('径間区分線は 2 点（左右の印）で指定してください');
    return pts.map((q) => [Number(q[0]), Number(q[1])]);
  }
  async function project() { return DB.kvGet('project'); }
  function nearest(cams, x, y) {
    let b = 0, bd = Infinity;
    cams.forEach((c, i) => { const d = Math.hypot(c.x - x, c.y - y); if (d < bd) { bd = d; b = i; } });
    return [b, cams[b].file];
  }
  const withName = (s) => ({ ...s, kind_name: KINDS[s.kind].name });
  async function list(includeDeleted = false) {
    const all = await DB.allSketches();
    return all.filter((s) => includeDeleted || !s.deleted).sort((a, b) => (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0)).map(withName);
  }
  async function renumberSpans() {
    const all = (await DB.allSketches()).filter((s) => s.kind === 'span');
    const live = all.filter((s) => !s.deleted).sort((a, b) => a.geom.reduce((t, q) => t + q[0], 0) - b.geom.reduce((t, q) => t + q[0], 0));
    live.forEach((s, k) => { s.code = `径間区分${k + 1}`; });
    all.filter((s) => s.deleted).forEach((s) => { s.code = `径間区分（削除${s.id}）`; });
    if (all.length) await DB.putSketches(all);
  }
  async function create(b) {
    const P = await project();
    const cams = P.viewer.cameras;
    const kind = b.kind; const pts = check(kind, b.geom);
    const [L, A] = measure(kind, pts);
    const si = b.source_index == null ? null : Number(b.source_index);
    const [mi, mf] = b.source === 'pano' && si != null ? [si, cams[si].file] : nearest(cams, ...centroid(pts));
    let code;
    if (kind === 'span') code = '_新規' + uid().slice(0, 8);
    else {
      const pre = KINDS[kind].prefix;
      const n = Math.max(0, ...(await DB.allSketches()).filter((s) => s.kind === kind).map((s) => parseInt(s.code.split('-')[1], 10) || 0));
      code = `${pre}-${String(n + 1).padStart(3, '0')}`;
    }
    const t = now();
    const s = { code, kind, geom: pts, length_m: L, area_m2: A, memo: b.memo || '', main_index: mi, main_image: mf,
                source: b.source || 'ortho', source_index: si, source_image: si == null ? null : cams[si].file,
                created_at: t, updated_at: t, deleted: 0, crack_class: null, crack_index: null, crack_width_mm: null,
                crack_contrast: null, span_name: null, uid: uid() };
    const [id] = await DB.putSketches([s]);
    if (kind === 'span') await renumberSpans();
    return withName(await DB.getSketch(id));
  }
  async function update(b) {
    const s = await DB.getSketch(Number(b.id));
    if (!s) throw new Error('スケッチがありません');
    let changed = false;
    if (b.geom != null) {
      const pts = check(s.kind, b.geom);
      [s.length_m, s.area_m2] = measure(s.kind, pts);
      s.geom = pts;
      if (s.source === 'ortho' || s.source === 'auto') {
        const P = await project();
        [s.main_index, s.main_image] = nearest(P.viewer.cameras, ...centroid(pts));
      }
      if (s.kind === 'crack' && s.crack_index != null) { s.crack_class = s.crack_index = s.crack_width_mm = s.crack_contrast = null; }
      changed = true;
    }
    if (b.memo != null) { s.memo = b.memo; changed = true; }
    if (b.span_name != null) { s.span_name = String(b.span_name).trim(); changed = true; }
    if (b.deleted != null) { s.deleted = b.deleted ? 1 : 0; changed = true; }
    if (!changed) return withName(s);
    s.updated_at = now();
    await DB.putSketches([s]);
    if (s.kind === 'span') await renumberSpans();
    return withName(await DB.getSketch(s.id));
  }
  async function settings() { return { ...SETTINGS, ...((await DB.kvGet('settings')) || {}) }; }
  async function status() {
    const P = await project();
    const rev = (await DB.kvGet('rev')) || 0;
    const exp = (await DB.kvGet('exported_rev')) || 0;
    return { project: P ? P.project : null, package: P ? P.project : null, dirty: !!P && rev > exp, rev, field: true };
  }
  const json = (o, code = 200) => new Response(JSON.stringify(o), { status: code, headers: { 'Content-Type': 'application/json; charset=utf-8' } });

  async function handle(rel, request) {
    try {
      if (request.method === 'GET') {
        if (rel === 'api/client') return json({ lan: true, field: true });
        if (rel === 'api/status') return json(await status());
        if (rel === 'api/project') {
          const P = await project();
          if (!P) return json({ open: false });
          return json({ open: true, info: { out: P.project, viewer: true, insp_dir: null }, viewer: P.viewer, summary: null,
                        base: 'proj/f/', ...(await status()) });
        }
        if (rel === 'api/sketches') return json(await list());
        if (rel === 'api/settings') return json(await settings());
        if (rel === 'api/job') return json({ running: false });
        return json({ ok: false, error: 'not found' }, 404);
      }
      const b = await request.json().catch(() => ({}));
      if (rel === 'api/sketch') {
        if (!(await project())) return json({ ok: false, error: '現場用データが取り込まれていません' });
        const s = b.op === 'create' ? await create(b) : await update(b);
        await DB.bumpRev();
        return json({ ok: true, sketch: s });
      }
      if (rel === 'api/settings') {
        if (!(b.key in SETTINGS)) return json({ ok: false, error: '設定の名前が不正です' });
        const cur = await settings(); cur[b.key] = b.value;
        await DB.kvSet('settings', cur); await DB.bumpRev();
        return json({ ok: true, settings: cur });
      }
      if (rel === 'api/crack_classify') return json({ ok: true, measured: 0, classified: 0, thresholds: [] });  // 大小は PC で計算済みのものを使う
      return json({ ok: false, error: 'この操作は iPad 単体ではできません（PC で行ってください）' });
    } catch (e) {
      return json({ ok: false, error: String(e && e.message || e) });
    }
  }
  root.FieldAPI = { handle, list, now };
})(self);
