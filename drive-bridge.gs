/**
 * Google Apps Script Web App — Jembatan Google Drive untuk Dashboard Monitoring Pengadaan 2026
 *
 * Cara pasang:
 * 1. Buka https://script.google.com → New Project
 * 2. Hapus isi awal, tempel seluruh kode ini, lalu simpan (Ctrl+S)
 * 3. Klik Deploy → New deployment → pilih jenis: Web app
 *    - Execute as: Me (email Anda)
 *    - Who has access: Anyone
 * 4. Klik Deploy → Authorize access (izinkan akses Google Drive)
 * 5. Salin Web app URL (https://script.google.com/macros/s/.../exec)
 * 6. Tempel URL tersebut di Dashboard → ⚙ Pengaturan Sinkronisasi → URL Web App Apps Script
 */

function doGet(e) {
  try {
    var p = (e && e.parameter) || {};
    var action = (p.action || 'ping').toLowerCase();
    var id = (p.id || '').trim();

    if (action === 'ping') {
      return jsonOut({ ok: true, app: 'Dashboard Pengadaan Drive Bridge', time: new Date().toISOString() });
    }
    if (!id) throw new Error('Parameter id wajib diisi.');

    if (action === 'meta') {
      var f = DriveApp.getFileById(id);
      return jsonOut({
        ok: true,
        id: f.getId(),
        name: f.getName(),
        mimeType: f.getMimeType(),
        modifiedTime: f.getLastUpdated().toISOString(),
        size: f.getSize()
      });
    }

    if (action === 'file') {
      var file = DriveApp.getFileById(id);
      var mime = file.getMimeType();
      var name = file.getName();
      var modifiedTime = file.getLastUpdated().toISOString();

      if (mime === MimeType.GOOGLE_DOCS) {
        var text = DocumentApp.openById(id).getBody().getText();
        return jsonOut({ ok: true, id: id, name: name + '.txt', mimeType: 'text/plain', modifiedTime: modifiedTime, text: text });
      }
      if (mime === MimeType.GOOGLE_SHEETS) {
        var url = 'https://docs.google.com/spreadsheets/d/' + id + '/export?format=xlsx';
        var resp = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } });
        return jsonOut({
          ok: true,
          id: id,
          name: /\.xlsx$/i.test(name) ? name : name + '.xlsx',
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          modifiedTime: modifiedTime,
          base64: Utilities.base64Encode(resp.getBlob().getBytes())
        });
      }

      var blob = file.getBlob();
      return jsonOut({
        ok: true,
        id: id,
        name: name,
        mimeType: mime,
        modifiedTime: modifiedTime,
        base64: Utilities.base64Encode(blob.getBytes())
      });
    }

    if (action === 'list') {
      var folder = DriveApp.getFolderById(id);
      var out = [];
      walkFolder(folder, '', 0, out);
      return jsonOut({ ok: true, folder: folder.getName(), files: out });
    }

    throw new Error('Action tidak dikenal: ' + action);
  } catch (err) {
    return jsonOut({ ok: false, error: err && err.message ? err.message : String(err) });
  }
}

function walkFolder(folder, prefix, depth, out) {
  var files = folder.getFiles();
  while (files.hasNext()) {
    var f = files.next();
    if (f.isTrashed()) continue;
    var name = f.getName();
    var mime = f.getMimeType();
    if (/\.(pdf|docx|txt|md)$/i.test(name) || mime === MimeType.GOOGLE_DOCS) {
      out.push({
        id: f.getId(),
        name: name,
        path: prefix + name,
        mimeType: mime,
        modifiedTime: f.getLastUpdated().toISOString()
      });
    }
  }
  if (depth < 3) {
    var subs = folder.getFolders();
    while (subs.hasNext()) {
      var sub = subs.next();
      if (sub.isTrashed()) continue;
      walkFolder(sub, prefix + sub.getName() + '/', depth + 1, out);
    }
  }
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
