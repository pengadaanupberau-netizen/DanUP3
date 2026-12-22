/* Dashboard Monitoring Pengadaan 2026 — client-side, tanpa backend */
(function () {
  'use strict';
  const DEFAULT_FILE_ID = '1L8kyOmnyt7-F5bl6BN0WsB0auGJVGR7P';
  const NEEDED = ['Terkontrak (SPK)', 'Mon. Nilai (SPK)', 'Dokumen (SPK)', 'Terkontrak (PJ)', 'Mon. Nilai (PJ)', 'Dokumen (PJ)', 'MITRA TERKONTRAK & IDD'];
  const MONTHS = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  const PAL = ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24', '#fb7185', '#f472b6', '#22d3ee', '#818cf8', '#a3e635', '#fb923c'];
  const LS_DATA = 'pgd.data.v2', LS_SET = 'pgd.settings.v1';

  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const norm = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const num = v => { if (typeof v === 'number') return isFinite(v) ? v : 0; if (typeof v === 'string' && v.trim() !== '') { const x = parseFloat(v.replace(/,/g, '')); return isFinite(x) ? x : 0; } return 0; };
  const isNum = v => (typeof v === 'number' && isFinite(v)) || (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v)));
  const txt = v => (v == null ? '' : String(v)).replace(/\s*\n\s*/g, ' · ').trim();
  const dt = v => { const n = num(v); return n > 20000 && n < 80000 ? new Date(Math.round((n - 25569) * 864e5)) : null; };
  const fDate = d => d ? d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—';
  const rp = n => 'Rp ' + Math.round(n).toLocaleString('id-ID');
  const short = n => { const a = Math.abs(n); if (a >= 1e12) return (n / 1e12).toFixed(2).replace('.', ',') + ' T'; if (a >= 1e9) return (n / 1e9).toFixed(2).replace('.', ',') + ' M'; if (a >= 1e6) return (n / 1e6).toFixed(1).replace('.', ',') + ' jt'; return Math.round(n).toLocaleString('id-ID'); };
  const pct = n => (n * 100).toFixed(2).replace('.', ',') + '%';

  let DATA = null, MODEL = null, charts = {}, trendMode = 'count', hpsMode = 'all', durasiMode = 'month', sortKey = 'tgl', sortDir = -1, timer = null, busy = false;
  const settings = Object.assign({ fileId: DEFAULT_FILE_ID, bridgeUrl: '', key: '', auto: false, interval: 5 }, JSON.parse(localStorage.getItem(LS_SET) || '{}'));

  /* ---------- data in/out ---------- */
  function gridFromRows(rows) {
    const g = [];
    (rows || []).forEach(o => { g[o.r - 1] = [].concat(o.c == null ? [] : o.c); });
    for (let i = 0; i < g.length; i++) if (!g[i]) g[i] = [];
    return g;
  }
  function extractWorkbook(wb) {
    const sheets = {};
    NEEDED.forEach(name => {
      const real = wb.SheetNames.find(n => norm(n) === norm(name));
      if (!real) return;
      const ws = wb.Sheets[real];
      const ref = XLSX.utils.decode_range(ws['!ref'] || 'A1');
      const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: null, range: { s: { r: 0, c: 0 }, e: ref.e } });
      const lim = /^dokumen/i.test(name) ? 55 : 40;
      sheets[name] = aoa.map(r => r.slice(0, lim));
    });
    if (!sheets['Terkontrak (SPK)']) throw new Error('Sheet "Terkontrak (SPK)" tidak ditemukan — pastikan file benar.');
    return sheets;
  }
  function loadInitial() {
    try { const c = JSON.parse(localStorage.getItem(LS_DATA) || 'null'); if (c && c.sheets) return Object.assign(c, { origin: 'cache' }); } catch (e) { }
    const s = window.SNAPSHOT; const sheets = {};
    Object.keys(s.sheets).forEach(k => sheets[k] = gridFromRows(s.sheets[k]));
    return { sheets, syncedAt: s.syncedAt, fileName: s.fileName, modifiedTime: null, origin: 'snapshot' };
  }
  function applyData(d) {
    DATA = d;
    try { localStorage.setItem(LS_DATA, JSON.stringify({ sheets: d.sheets, syncedAt: d.syncedAt, fileName: d.fileName, modifiedTime: d.modifiedTime })); } catch (e) { }
    MODEL = buildModel(d.sheets);
    render();
  }

  /* ---------- model ---------- */
  const rowsOf = (g, first = 1) => (g || []).slice(first).filter(r => r && r.length);
  function buildModel(S) {
    const findCol = (g, re, fb) => { const h = (g && g[0]) || []; const i = h.findIndex(v => re.test(txt(v))); return i >= 0 ? i : fb; };
    const dokSPK = {}, dokPJ = {};
    const spkEprocI = findCol(S['Dokumen (SPK)'], /eproc/i, 3), spkKatI = findCol(S['Dokumen (SPK)'], /kategori/i, 5), spkMetI = findCol(S['Dokumen (SPK)'], /metode/i, 6), spkDurI = findCol(S['Dokumen (SPK)'], /total\s*hari/i, 41);
    rowsOf(S['Dokumen (SPK)']).forEach(r => { if (r[spkEprocI]) dokSPK[txt(r[spkEprocI])] = { kategori: txt(r[spkKatI]), metode: txt(r[spkMetI]), durasi: isNum(r[spkDurI]) ? num(r[spkDurI]) : null }; });
    const pjEprocI = findCol(S['Dokumen (PJ)'], /eproc/i, 1), pjMetI = findCol(S['Dokumen (PJ)'], /metode/i, 5), pjKatI = findCol(S['Dokumen (PJ)'], /kategori/i, 6), pjNoI = findCol(S['Dokumen (PJ)'], /nomor\s*pj/i, 44), pjDurI = findCol(S['Dokumen (PJ)'], /total\s*hari/i, 49);
    rowsOf(S['Dokumen (PJ)']).forEach(r => {
      const info = {};
      if (txt(r[pjKatI])) info.kategori = txt(r[pjKatI]);
      if (txt(r[pjMetI])) info.metode = txt(r[pjMetI]);
      if (isNum(r[pjDurI])) info.durasi = num(r[pjDurI]);
      if (r[pjEprocI]) dokPJ[txt(r[pjEprocI])] = Object.assign({}, dokPJ[txt(r[pjEprocI])] || {}, info);
      if (r[pjNoI]) dokPJ[txt(r[pjNoI])] = Object.assign({}, dokPJ[txt(r[pjNoI])] || {}, info);
    });
    const nilai = {};
    rowsOf(S['Mon. Nilai (SPK)']).forEach(r => {
      if (!isNum(r[0])) return;
      const hps = num(r[5]), nego = num(r[7]);
      let eff = num(r[11]); if (!eff && hps > 0 && nego > 0) eff = Math.max(hps - nego, 0);
      nilai[num(r[0])] = { hps, nego, ppn: num(r[8]), eff };
    });
    const list = [];
    rowsOf(S['Terkontrak (SPK)']).forEach(r => {
      if (!isNum(r[0]) || !r[1]) return;
      const n = nilai[num(r[0])] || { hps: 0, nego: 0, ppn: 0, eff: 0 }; const dk = dokSPK[txt(r[13])] || {};
      list.push({ jenis: 'SPK', no: num(r[0]), nomor: txt(r[1]), paket: txt(r[2]), tgl: dt(r[3]), hari: num(r[4]), batas: dt(r[5]), penyedia: txt(r[6]), nilai: num(r[7]), bidang: txt(r[8]) || '—', direksi: txt(r[9]), anggaran: txt(r[10]) || '—', sumber: txt(r[11]), jenisKontrak: txt(r[12]), eproc: txt(r[13]), tw: num(r[15]), bulan: txt(r[17]), hps: n.hps, nego: n.nego, ppn: n.ppn, eff: n.eff, kategori: dk.kategori || '—', metode: dk.metode || '—', durasi: dk.durasi ?? null });
    });
    const pj = { hps: 0, nego: 0, eff: 0, rows: [] };
    rowsOf(S['Mon. Nilai (PJ)']).forEach(r => {
      if (!isNum(r[0])) return;
      const hps = num(r[4]), nego = num(r[7]);
      let eff = num(r[11]); if (!eff && hps > 0 && nego > 0) eff = Math.max(hps - nego, 0);
      pj.hps += hps; pj.nego += nego; pj.eff += eff;
      pj.rows.push({ no: num(r[0]), bidang: txt(r[1]).replace(/ · /g, ' & ') || '—', hps, nego, ppn: num(r[8]), eff });
    });
    rowsOf(S['Terkontrak (PJ)']).forEach(r => {
      if (!isNum(r[0]) || !r[1]) return; const dk = Object.assign({}, dokPJ[txt(r[13])] || {}, dokPJ[txt(r[1])] || {});
      list.push({ jenis: 'PJ', no: num(r[0]), nomor: txt(r[1]), paket: txt(r[2]), tgl: dt(r[3]), hari: num(r[4]), batas: dt(r[5]), penyedia: txt(r[6]), nilai: num(r[7]), bidang: txt(r[8]).replace(/ · /g, ' & ') || '—', direksi: txt(r[9]), anggaran: '—', sumber: txt(r[12]), jenisKontrak: txt(r[10]), eproc: txt(r[13]), tw: num(r[15]), bulan: txt(r[17]), hps: 0, nego: 0, ppn: 0, eff: 0, kategori: dk.kategori || '—', metode: dk.metode || '—', durasi: dk.durasi ?? null });
    });
    list.forEach(c => { c.m = c.tgl ? c.tgl.getUTCMonth() : Math.max(MONTHS.findIndex(m => norm(m) === norm(c.bulan)), 0); c.mName = MONTHS[c.m]; c.id = c.jenis + c.no; });
    const idd = {};
    /* Posisi kolom tidak diandalkan (sel kosong bisa terhapus di snapshot): cari nama vendor, lalu hasil IDD (Tinggi/Sedang/Rendah/Kelas…) setelahnya sebelum vendor berikutnya */
    const isVendor = v => typeof v === 'string' && /^\s*(PT|CV|UD|KOPERASI|KOP\.?|YAYASAN|PERUSAHAAN)\b/i.test(v) && !/^\s*(TOTAL|VENDOR)/i.test(v);
    const isHasil = v => typeof v === 'string' && /^\s*(tinggi|sedang|rendah|kelas|belum)/i.test(v);
    rowsOf(S['MITRA TERKONTRAK & IDD'], 3).forEach(r => {
      for (let i = 0; i < r.length; i++) {
        if (!isVendor(r[i])) continue;
        for (let j = i + 1; j < r.length && !isVendor(r[j]); j++) {
          if (isHasil(r[j])) { const k = txt(r[i]); if (!idd[k]) idd[k] = txt(r[j]); break; }
        }
      }
    });
    return { list, idd, pj };
  }

  /* ---------- aggregation helpers ---------- */
  const groupBy = (arr, fn, val = () => 1) => { const m = new Map(); arr.forEach(x => { const k = fn(x); m.set(k, (m.get(k) || 0) + val(x)); }); return m; };

  /* ---------- render ---------- */
  function mk(id, cfg) {
    if (charts[id]) charts[id].destroy();
    if (typeof Chart === 'undefined') return;
    charts[id] = new Chart($('#' + id), cfg);
  }
  function renderKPIs() {
    const L = MODEL.list, spk = L.filter(c => c.jenis === 'SPK'), pj = L.filter(c => c.jenis === 'PJ');
    const sum = a => a.reduce((s, c) => s + c.nilai, 0);
    const vendors = new Set(L.map(c => c.penyedia).filter(Boolean));
    const sudah = [...vendors].filter(v => MODEL.idd[v]).length;
    const spkHps = spk.reduce((s, c) => s + c.hps, 0), spkEff = spk.reduce((s, c) => s + c.eff, 0);
    const pjHps = MODEL.pj.hps, pjEff = MODEL.pj.eff;
    const hps = spkHps + pjHps, eff = spkEff + pjEff;
    const today = new Date(), aktif = L.filter(c => c.batas && c.batas >= today).length;
    const k = [
      ['Total Terkontrak', L.length, rp(sum(L)) + ' (incl. PPN)', '#38bdf8', '📑'],
      ['Kontrak SPK', spk.length, rp(sum(spk)), '#a78bfa', '🧾'],
      ['Kontrak PJ', pj.length, rp(sum(pj)), '#f472b6', '🤝'],
      ['Mitra Terkontrak', vendors.size, `${sudah} sudah IDD · ${vendors.size - sudah} belum`, '#34d399', '🏢'],
      ['Efisiensi HPS (Total)', pct(hps ? eff / hps : 0), 'Hemat ' + rp(eff), '#fbbf24', '📉'],
      ['Efisiensi HPS (SPK)', pct(spkHps ? spkEff / spkHps : 0), 'Hemat ' + rp(spkEff), '#f59e0b', '📊'],
      ['Efisiensi HPS (PJ)', pct(pjHps ? pjEff / pjHps : 0), 'Hemat ' + rp(pjEff), '#ec4899', '📈'],
      ['Masa Kontrak Aktif', aktif, `${L.length - aktif} sudah lewat batas kontrak`, '#fb7185', '⏳']
    ];
    $('#kpis').innerHTML = k.map((x, i) => `<div class="kpi" style="--k:${x[3]};animation-delay:${i * 60}ms"><span class="ic">${x[4]}</span><div class="l">${x[0]}</div><div class="v">${x[1]}</div><div class="s">${x[2]}</div></div>`).join('');
  }
  function renderCharts() {
    const L = MODEL.list, spk = L.filter(c => c.jenis === 'SPK'), dark = document.documentElement.classList.contains('dark');
    if (typeof Chart !== 'undefined') {
      Chart.defaults.color = dark ? '#94a3b8' : '#64748b'; Chart.defaults.font.family = 'Inter, sans-serif'; Chart.defaults.borderColor = dark ? 'rgba(255,255,255,.08)' : 'rgba(100,116,139,.15)';
    }
    const legend = { position: 'bottom', labels: { boxWidth: 10, usePointStyle: true } };
    const donut = (id, map, fmt) => { const e = [...map.entries()].sort((a, b) => b[1] - a[1]); mk(id, { type: 'doughnut', data: { labels: e.map(x => x[0]), datasets: [{ data: e.map(x => x[1]), backgroundColor: PAL, borderColor: dark ? '#11182d' : '#fff', borderWidth: 2 }] }, options: { maintainAspectRatio: false, cutout: '62%', plugins: { legend, tooltip: { callbacks: { label: c => ` ${c.label}: ${fmt ? fmt(c.parsed) : c.parsed}` } } } } }); };

    const val = trendMode === 'value', f = c => val ? c.nilai : 1;
    const ser = j => MONTHS.map((_, i) => L.filter(c => c.jenis === j && c.m === i).reduce((s, c) => s + f(c), 0));
    mk('cTrend', { type: 'bar', data: { labels: MONTHS.map(m => m.slice(0, 3)), datasets: [{ label: 'SPK', data: ser('SPK'), backgroundColor: '#38bdf8', borderRadius: 6 }, { label: 'PJ', data: ser('PJ'), backgroundColor: '#a78bfa', borderRadius: 6 }] }, options: { maintainAspectRatio: false, scales: { x: { stacked: true, grid: { display: false } }, y: { stacked: true, ticks: { callback: v => val ? short(v) : v } } }, plugins: { legend: { position: 'top', align: 'end', labels: { usePointStyle: true, boxWidth: 8 } }, tooltip: { callbacks: { label: c => ` ${c.dataset.label}: ${val ? rp(c.parsed.y) : c.parsed.y + ' kontrak'}` } } } } });

    donut('cBidang', groupBy(L, c => c.bidang, c => c.nilai), v => rp(v));
    donut('cAOAI', groupBy(spk, c => c.anggaran));
    donut('cKategori', groupBy(L, c => c.kategori));
    donut('cMetode', groupBy(L, c => c.metode));
    const vend = [...new Set(L.map(c => c.penyedia))];
    donut('cIDD', groupBy(vend, v => MODEL.idd[v] || 'Belum IDD'));

    const v10 = [...groupBy(L, c => c.penyedia, c => c.nilai).entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
    mk('cVendor', { type: 'bar', data: { labels: v10.map(x => x[0].replace(/^PT\.? /, '')), datasets: [{ data: v10.map(x => x[1]), backgroundColor: '#34d399', borderRadius: 6 }] }, options: { indexAxis: 'y', maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => ' ' + rp(c.parsed.x) } } }, scales: { x: { ticks: { callback: v => short(v) } }, y: { grid: { display: false }, ticks: { font: { size: 11 } } } } } });

    const hpsSrc = hpsMode === 'SPK' ? spk : hpsMode === 'PJ' ? MODEL.pj.rows : [...spk, ...MODEL.pj.rows];
    const bid = [...new Set(hpsSrc.map(c => c.bidang))];
    const hpsByBid = bid.map(b => hpsSrc.filter(c => c.bidang === b).reduce((s, c) => s + c.hps, 0));
    const negoByBid = bid.map(b => hpsSrc.filter(c => c.bidang === b).reduce((s, c) => s + c.nego, 0));
    mk('cHps', { type: 'bar', data: { labels: bid, datasets: [{ label: 'HPS', data: hpsByBid, backgroundColor: '#fbbf24', borderRadius: 6 }, { label: 'Hasil Negosiasi', data: negoByBid, backgroundColor: '#fb7185', borderRadius: 6 }] }, options: { maintainAspectRatio: false, scales: { x: { grid: { display: false } }, y: { ticks: { callback: v => short(v) } } }, plugins: { legend: { position: 'top', align: 'end', labels: { usePointStyle: true, boxWidth: 8 } }, tooltip: { callbacks: { label: c => ` ${c.dataset.label}: ${rp(c.parsed.y)}`, afterBody: items => { const idx = items[0].dataIndex, h = hpsByBid[idx], n = negoByBid[idx]; if (!h) return ''; const ef = Math.max(h - n, 0); return `Efisiensi: ${rp(ef)} (${pct(ef / h)})`; } } } } } });

    const withDur = L.filter(c => c.durasi != null);
    const avg = a => a.length ? a.reduce((s, c) => s + c.durasi, 0) / a.length : 0;
    const fHari = n => n.toFixed(2).replace('.', ',') + ' hari';
    const spkD = withDur.filter(c => c.jenis === 'SPK'), pjD = withDur.filter(c => c.jenis === 'PJ');
    const metaEl = $('#durasiMeta');
    if (metaEl) metaEl.textContent = withDur.length ? `Rata-rata keseluruhan · SPK: ${spkD.length ? fHari(avg(spkD)) : '—'} (${spkD.length} paket) · PJ: ${pjD.length ? fHari(avg(pjD)) : '—'} (${pjD.length} paket)` : 'Data durasi pengadaan belum tersedia.';
    if (durasiMode === 'month') {
      const mStats = j => MONTHS.map((_, i) => { const a = withDur.filter(c => c.jenis === j && c.m === i); return { avg: a.length ? +avg(a).toFixed(2) : null, n: a.length }; });
      const spkM = mStats('SPK'), pjM = mStats('PJ');
      mk('cDurasi', { type: 'bar', data: { labels: MONTHS.map(m => m.slice(0, 3)), datasets: [{ label: 'SPK (hari)', data: spkM.map(x => x.avg), backgroundColor: '#38bdf8', borderRadius: 6 }, { label: 'PJ (hari)', data: pjM.map(x => x.avg), backgroundColor: '#a78bfa', borderRadius: 6 }] }, options: { maintainAspectRatio: false, scales: { x: { grid: { display: false } }, y: { beginAtZero: true, ticks: { callback: v => v + ' hr' } } }, plugins: { legend: { position: 'top', align: 'end', labels: { usePointStyle: true, boxWidth: 8 } }, tooltip: { callbacks: { label: c => { const st = (c.datasetIndex === 0 ? spkM : pjM)[c.dataIndex]; return st && st.n ? ` ${c.dataset.label.split(' ')[0]}: ${fHari(st.avg)} (${st.n} paket)` : ''; } } } } } });
    } else {
      const bList = [...new Set(withDur.map(c => c.bidang))].map(b => { const a = withDur.filter(c => c.bidang === b); return { b, avg: +avg(a).toFixed(2), n: a.length }; }).sort((x, y) => y.avg - x.avg);
      mk('cDurasi', { type: 'bar', data: { labels: bList.map(x => x.b), datasets: [{ label: 'Rata-rata Durasi', data: bList.map(x => x.avg), backgroundColor: '#34d399', borderRadius: 6 }] }, options: { maintainAspectRatio: false, scales: { x: { grid: { display: false } }, y: { beginAtZero: true, ticks: { callback: v => v + ' hr' } } }, plugins: { legend: { display: false }, tooltip: { callbacks: { label: c => { const st = bList[c.dataIndex]; return ` Rata-rata: ${fHari(st.avg)} (${st.n} paket)`; } } } } } });
    }
  }

  const COLS = [['jenis', 'Jenis'], ['nomor', 'Nomor Kontrak'], ['paket', 'Paket Pengadaan'], ['penyedia', 'Penyedia'], ['bidang', 'Bidang'], ['tgl', 'Tgl Kontrak'], ['batas', 'Batas'], ['nilai', 'Nilai (incl. PPN)']];
  function fillFilters() {
    const opt = (sel, vals, keep) => { const cur = keep ? $(sel).value : ''; const first = $(sel).options[0].outerHTML; $(sel).innerHTML = first + vals.map(v => `<option>${esc(v)}</option>`).join(''); $(sel).value = vals.includes(cur) ? cur : ''; };
    opt('#fBidang', [...new Set(MODEL.list.map(c => c.bidang))].sort(), 1);
    opt('#fTW', [...new Set(MODEL.list.map(c => c.tw).filter(Boolean))].sort().map(t => 'TW ' + t), 1);
    opt('#fBulan', MONTHS.filter((_, i) => MODEL.list.some(c => c.m === i)), 1);
  }
  function filtered() {
    const q = norm($('#q').value), j = $('#fJenis').value, b = $('#fBidang').value, tw = $('#fTW').value, bl = $('#fBulan').value;
    const out = MODEL.list.filter(c => (!j || c.jenis === j) && (!b || c.bidang === b) && (!tw || 'TW ' + c.tw === tw) && (!bl || c.mName === bl) && (!q || norm([c.nomor, c.paket, c.penyedia, c.eproc, c.bidang].join(' ')).includes(q)));
    const k = sortKey; out.sort((a, b2) => { let x = a[k], y = b2[k]; if (x instanceof Date) x = x.getTime(); if (y instanceof Date) y = y.getTime(); if (x == null) x = -Infinity; if (y == null) y = -Infinity; return (x > y ? 1 : x < y ? -1 : 0) * sortDir; });
    return out;
  }
  function renderTable() {
    $('#tbl thead').innerHTML = '<tr>' + COLS.map(c => `<th data-k="${c[0]}">${c[1]}${sortKey === c[0] ? (sortDir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('') + '</tr>';
    const rows = filtered(); $('#rowCount').textContent = `${rows.length} dari ${MODEL.list.length}`;
    $('#tbl tbody').innerHTML = rows.map(c => `<tr data-id="${c.id}"><td><span class="tag ${c.jenis === 'PJ' ? 'pj' : ''}">${c.jenis}</span></td><td>${esc(c.nomor)}</td><td class="pkg">${esc(c.paket)}</td><td>${esc(c.penyedia)}</td><td>${esc(c.bidang)}</td><td>${fDate(c.tgl)}</td><td>${fDate(c.batas)}</td><td class="num">${rp(c.nilai)}</td></tr>`).join('') || '<tr><td colspan="8" class="muted" style="padding:30px;text-align:center">Tidak ada data.</td></tr>';
  }
  function showDetail(id) {
    const c = MODEL.list.find(x => x.id === id); if (!c) return;
    const f = [['Jenis', c.jenis + (c.jenisKontrak ? ' · ' + c.jenisKontrak : '')], ['Nomor', c.nomor], ['No. EPROC', c.eproc], ['Penyedia', c.penyedia + (MODEL.idd[c.penyedia] ? ` (IDD: ${MODEL.idd[c.penyedia]})` : '')], ['Bidang / User', c.bidang], ['Direksi Pekerjaan', c.direksi], ['Anggaran', c.anggaran + (c.sumber ? ' — ' + c.sumber : '')], ['Kategori / Metode', `${c.kategori} · ${c.metode}`], ['Tanggal Kontrak', fDate(c.tgl)], ['Durasi Pengadaan', c.durasi != null ? c.durasi + ' hari' : '—'], ['Jangka Waktu', c.hari + ' hari'], ['Batas Kontrak', fDate(c.batas)], ['Triwulan', c.tw ? 'TW ' + c.tw : '—'], ['HPS (excl. PPN)', c.hps ? rp(c.hps) : '—'], ['Hasil Negosiasi', c.nego ? rp(c.nego) : '—'], ['Efisiensi', c.hps ? `${rp(c.eff)} (${pct(c.eff / c.hps)})` : '—'], ['Nilai Terkontrak', rp(c.nilai)]];
    $('#detailBody').innerHTML = `<h2>${esc(c.paket)}</h2><dl class="dl">${f.map(x => `<dt>${x[0]}</dt><dd>${esc(x[1])}</dd>`).join('')}</dl>`;
    $('#mDetail').hidden = false;
  }
  function render() {
    $('#fileName').textContent = DATA.fileName || '—';
    renderKPIs(); renderCharts(); fillFilters(); renderTable(); renderMitra(); setStatus(null);
  }

  /* ---------- sync ---------- */
  function setStatus(kind, msg) {
    const el = $('#syncStatus'); el.className = 'sync-status ' + (kind || 'ok');
    const when = DATA && DATA.syncedAt ? new Date(DATA.syncedAt).toLocaleString('id-ID') : '—';
    const src = DATA ? ({ snapshot: 'data awal', cache: 'tersimpan', drive: 'Google Drive', upload: 'unggahan' }[DATA.origin] || '') : '';
    $('#syncText').textContent = msg || `Terakhir: ${when} · ${src}`;
  }
  function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(t._t); t._t = setTimeout(() => t.classList.remove('show'), 3800); }
  function b64ToBuf(b64) {
    const bin = atob(b64), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return u.buffer;
  }
  async function bridgeJson(params) {
    const sep = settings.bridgeUrl.includes('?') ? '&' : '?';
    const r = await fetch(settings.bridgeUrl + sep + new URLSearchParams(params));
    if (!r.ok) throw new Error('Apps Script HTTP ' + r.status);
    const j = await r.json();
    if (!j.ok) throw new Error(j.error || 'Apps Script mengembalikan error');
    return j;
  }
  async function syncDrive(manual) {
    if (busy) return;
    if (!settings.bridgeUrl && !settings.key) { if (manual) { toast('Isi URL Web App Apps Script dulu di Pengaturan, atau gunakan Unggah .xlsx'); openSettings(); } return; }
    busy = true; $('#btnSync').classList.add('spin'); setStatus('', 'Menyinkronkan…');
    try {
      if (settings.bridgeUrl) {
        const meta = await bridgeJson({ action: 'meta', id: settings.fileId });
        if (DATA.modifiedTime && DATA.modifiedTime === meta.modifiedTime && DATA.origin !== 'snapshot') {
          DATA.syncedAt = new Date().toISOString(); applyData(DATA); toast('Data sudah versi terbaru ✓'); return;
        }
        const f = await bridgeJson({ action: 'file', id: settings.fileId });
        const wb = XLSX.read(b64ToBuf(f.base64), { type: 'array' });
        applyData({ sheets: extractWorkbook(wb), syncedAt: new Date().toISOString(), fileName: f.name || meta.name, modifiedTime: f.modifiedTime || meta.modifiedTime, origin: 'drive' });
        toast('Sinkronisasi berhasil — data diperbarui ✓');
        return;
      }
      const base = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(settings.fileId)}`;
      const mr = await fetch(`${base}?fields=name,modifiedTime&supportsAllDrives=true&key=${encodeURIComponent(settings.key)}`);
      if (!mr.ok) throw new Error(await apiError(mr));
      const meta = await mr.json();
      if (DATA.modifiedTime && DATA.modifiedTime === meta.modifiedTime && DATA.origin !== 'snapshot') {
        DATA.syncedAt = new Date().toISOString(); applyData(DATA); toast('Data sudah versi terbaru ✓'); return;
      }
      const fr = await fetch(`${base}?alt=media&supportsAllDrives=true&key=${encodeURIComponent(settings.key)}`);
      if (!fr.ok) throw new Error(await apiError(fr));
      const wb = XLSX.read(await fr.arrayBuffer(), { type: 'array' });
      applyData({ sheets: extractWorkbook(wb), syncedAt: new Date().toISOString(), fileName: meta.name, modifiedTime: meta.modifiedTime, origin: 'drive' });
      toast('Sinkronisasi berhasil — data diperbarui ✓');
    } catch (e) { console.error(e); setStatus('err', 'Gagal sinkron'); toast('Gagal sinkron: ' + e.message); }
    finally { busy = false; $('#btnSync').classList.remove('spin'); if (DATA) { const s = $('#syncStatus'); if (!s.classList.contains('err')) setStatus('ok'); } }
  }
  async function apiError(r) {
    let m = ''; try { m = (await r.json()).error.message; } catch (e) { }
    if (r.status === 404) return 'File tidak ditemukan / belum dibagikan "Siapa saja dengan link".';
    if (r.status === 403 || r.status === 400) return (m || 'Akses ditolak') + ' — cek API Key & Drive API aktif.';
    return m || 'HTTP ' + r.status;
  }
  function setAuto() { clearInterval(timer); if (settings.auto && (settings.bridgeUrl || settings.key)) timer = setInterval(() => syncDrive(false), settings.interval * 60000); }
  function openSettings() { $('#sBridge').value = settings.bridgeUrl || ''; $('#sFileId').value = settings.fileId; $('#sKey').value = settings.key; $('#sAuto').checked = settings.auto; $('#sInterval').value = settings.interval; $('#mSettings').hidden = false; }

  /* ---------- events ---------- */
  function csv() {
    const rows = filtered(), h = ['Jenis', 'Nomor', 'Paket', 'Penyedia', 'Bidang', 'Tgl Kontrak', 'Batas', 'Nilai'];
    const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
    const body = rows.map(c => [c.jenis, c.nomor, c.paket, c.penyedia, c.bidang, fDate(c.tgl), fDate(c.batas), c.nilai].map(q).join(','));
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\ufeff' + [h.map(q).join(','), ...body].join('\n')], { type: 'text/csv' })); a.download = 'kontrak-pengadaan.csv'; a.click();
  }
  function applyTheme(dark) {
    document.documentElement.classList.toggle('dark', dark);
    try { localStorage.setItem('pgd.theme', dark ? 'dark' : 'light'); } catch (e) { }
    const b = $('#btnTheme');
    if (b) { b.textContent = dark ? '☀️' : '🌙'; b.title = dark ? 'Ubah ke mode siang' : 'Ubah ke mode malam'; }
    if (MODEL) renderCharts();
  }
  function bind() {
    $('#btnSync').onclick = () => syncDrive(true);
    $('#btnTheme').onclick = () => applyTheme(!document.documentElement.classList.contains('dark'));
    applyTheme(document.documentElement.classList.contains('dark'));
    $('#btnSettings').onclick = openSettings;
    $('#btnCsv').onclick = csv;
    $('#fileInput').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      try { const wb = XLSX.read(await f.arrayBuffer(), { type: 'array' }); applyData({ sheets: extractWorkbook(wb), syncedAt: new Date().toISOString(), fileName: f.name, modifiedTime: null, origin: 'upload' }); toast('File dimuat: ' + f.name); }
      catch (err) { toast('Gagal membaca file: ' + err.message); }
      e.target.value = '';
    };
    ['#q', '#fJenis', '#fBidang', '#fTW', '#fBulan'].forEach(s => $(s).addEventListener('input', renderTable));
    $('#tbl thead').onclick = e => { const th = e.target.closest('th'); if (!th) return; const k = th.dataset.k; sortDir = sortKey === k ? -sortDir : 1; sortKey = k; renderTable(); };
    $('#tbl tbody').onclick = e => { const tr = e.target.closest('tr[data-id]'); if (tr) showDetail(tr.dataset.id); };
    $('#segTrend').onclick = e => { const b = e.target.closest('button'); if (!b) return; trendMode = b.dataset.m; [...$('#segTrend').children].forEach(x => x.classList.toggle('on', x === b)); renderCharts(); };
    $('#segHps').onclick = e => { const b = e.target.closest('button'); if (!b) return; hpsMode = b.dataset.m; [...$('#segHps').children].forEach(x => x.classList.toggle('on', x === b)); renderCharts(); };
    $('#segDurasi').onclick = e => { const b = e.target.closest('button'); if (!b) return; durasiMode = b.dataset.m; [...$('#segDurasi').children].forEach(x => x.classList.toggle('on', x === b)); renderCharts(); };
    document.querySelectorAll('.modal').forEach(m => m.addEventListener('click', e => { if (e.target === m || e.target.hasAttribute('data-close')) m.hidden = true; }));
    document.addEventListener('keydown', e => { if (e.key === 'Escape') document.querySelectorAll('.modal').forEach(m => m.hidden = true); });
    $('#sSave').onclick = () => {
      Object.assign(settings, { bridgeUrl: $('#sBridge').value.trim(), fileId: $('#sFileId').value.trim().replace(/^.*\/d\/([\w-]+).*$/, '$1') || DEFAULT_FILE_ID, key: $('#sKey').value.trim(), auto: $('#sAuto').checked, interval: +$('#sInterval').value });
      localStorage.setItem(LS_SET, JSON.stringify(settings)); $('#mSettings').hidden = true; setAuto(); syncDrive(true);
    };
    $('#sReset').onclick = () => { localStorage.removeItem(LS_DATA); location.reload(); };
  }

  /* ---------- mitra terkontrak ---------- */
  let mSort = 'nilai', mDir = -1;
  const MCOLS = [['nama', 'Mitra / Penyedia'], ['spk', 'SPK'], ['pj', 'PJ'], ['jml', 'Total Kontrak'], ['nilai', 'Nilai (incl. PPN)'], ['idd', 'Hasil IDD']];
  function renderMitra() {
    if (!MODEL) return;
    const m = new Map();
    MODEL.list.forEach(c => { if (!c.penyedia) return; const o = m.get(c.penyedia) || { nama: c.penyedia, spk: 0, pj: 0, jml: 0, nilai: 0 }; o[c.jenis === 'PJ' ? 'pj' : 'spk']++; o.jml++; o.nilai += c.nilai; m.set(c.penyedia, o); });
    let rows = [...m.values()].map(o => Object.assign(o, { idd: MODEL.idd[o.nama] || '' }));
    const q = norm($('#qMitra').value), f = $('#fIDD').value;
    const total = rows.length;
    rows = rows.filter(o => (!q || norm(o.nama).includes(q)) && (!f || (f === 'sudah') === !!o.idd));
    rows.sort((a, b) => { const x = a[mSort], y = b[mSort]; return (x > y ? 1 : x < y ? -1 : 0) * mDir; });
    $('#tblMitra thead').innerHTML = '<tr>' + MCOLS.map(c => `<th data-k="${c[0]}">${c[1]}${mSort === c[0] ? (mDir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('') + '</tr>';
    $('#mitraCount').textContent = `${rows.length} dari ${total}`;
    $('#tblMitra tbody').innerHTML = rows.map(o => `<tr><td>${esc(o.nama)}</td><td>${o.spk}</td><td>${o.pj}</td><td>${o.jml}</td><td class="num">${rp(o.nilai)}</td><td>${o.idd ? `<span class="tag ok">${esc(o.idd)}</span>` : '<span class="tag" style="background:rgba(225,29,72,.12);color:#e11d48">Belum IDD</span>'}</td></tr>`).join('') || '<tr><td colspan="6" class="muted" style="padding:30px;text-align:center">Tidak ada data.</td></tr>';
  }
  /* ---------- navigasi sidebar ---------- */
  function showView(view, jenis) {
    $('#viewDash').hidden = view !== 'dash'; $('#viewKontrak').hidden = view !== 'kontrak'; $('#viewMitra').hidden = view !== 'mitra'; $('#viewRegulasi').hidden = view !== 'regulasi';
    $('#grpKontrak').classList.toggle('open', view === 'kontrak');
    document.querySelectorAll('.side .nav').forEach(a => {
      const v = a.dataset.view, on = v === view && (v === 'dash' || v === 'mitra' || v === 'regulasi' || (a.classList.contains('sub-i') ? (a.dataset.j || '') === (jenis || '') : false));
      a.classList.toggle('on', on);
    });
    if (view === 'kontrak') { $('#fJenis').value = jenis || ''; renderTable(); }
    else if (view === 'mitra') renderMitra();
    else Object.values(charts).forEach(c => c.resize());
    window.scrollTo(0, 0);
  }
  function bindNav() {
    document.querySelectorAll('.side .nav').forEach(a => a.addEventListener('click', e => {
      e.preventDefault(); showView(a.dataset.view, a.dataset.j || '');
    }));
    $('#qMitra').addEventListener('input', renderMitra); $('#fIDD').addEventListener('input', renderMitra);
    $('#tblMitra thead').onclick = e => { const th = e.target.closest('th'); if (!th) return; const k = th.dataset.k; mDir = mSort === k ? -mDir : (k === 'nama' || k === 'idd' ? 1 : -1); mSort = k; renderMitra(); };
    showView('dash');
  }
  window.addEventListener('DOMContentLoaded', () => {
    bind(); bindNav(); applyData(loadInitial()); setAuto();
    if (settings.bridgeUrl || settings.key) syncDrive(false);
  });
})();






