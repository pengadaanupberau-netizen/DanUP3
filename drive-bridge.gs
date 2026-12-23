/**
 * Google Apps Script Web App — Jembatan Google Drive & AI Gemini untuk Dashboard Monitoring Pengadaan 2026
 *
 * Cara pasang:
 * 1. Buka https://script.google.com → New Project
 * 2. Hapus isi awal, tempel seluruh kode ini, lalu simpan (Ctrl+S)
 * 3. (Untuk Telaah AI Regulasi) Buka Project Settings (⚙) → Script Properties → Add script property:
 *    - Property: GEMINI_API_KEY
 *    - Value: API Key Gemini dari https://aistudio.google.com/apikey
 * 4. Klik Deploy → New deployment (atau Manage deployments → Edit → New version) → pilih jenis: Web app
 *    - Execute as: Me (email Anda)
 *    - Who has access: Anyone
 * 5. Klik Deploy → Authorize access (izinkan akses Google Drive & layanan eksternal)
 * 6. Salin Web app URL (https://script.google.com/macros/s/.../exec)
 * 7. Tempel URL tersebut di Dashboard → ⚙ Pengaturan Sinkronisasi → URL Web App Apps Script
 */

function getProp_(name) {
  return (PropertiesService.getScriptProperties().getProperty(name) || '').trim();
}
function getGeminiKey_() { return getProp_('GEMINI_API_KEY'); }
function getGroqKey_() { return getProp_('GROQ_API_KEY'); }
function getOpenRouterKey_() { return getProp_('OPENROUTER_API_KEY'); }

function doGet(e) {
  try {
    var p = (e && e.parameter) || {};
    var action = (p.action || 'ping').toLowerCase();
    var id = (p.id || '').trim();

    if (action === 'ping') {
      return jsonOut({
        ok: true,
        app: 'Dashboard Pengadaan Drive & AI Bridge',
        hasGemini: !!getGeminiKey_(),
        hasGroq: !!getGroqKey_(),
        hasOpenRouter: !!getOpenRouterKey_(),
        time: new Date().toISOString()
      });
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

function callOpenAICompat_(endpoint, apiKey, model, messages, extraHeaders) {
  var headers = { Authorization: 'Bearer ' + apiKey };
  if (extraHeaders) {
    Object.keys(extraHeaders).forEach(function (k) { headers[k] = extraHeaders[k]; });
  }
  var resp = UrlFetchApp.fetch(endpoint, {
    method: 'post',
    contentType: 'application/json',
    headers: headers,
    payload: JSON.stringify({ model: model, messages: messages, temperature: 0.1 }),
    muteHttpExceptions: true
  });
  var code = resp.getResponseCode();
  var data = {};
  try { data = JSON.parse(resp.getContentText() || '{}'); } catch (pe) { }
  if (code >= 200 && code < 300) {
    var txt = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || '';
    return { ok: true, text: txt || '(Model tidak memberi jawaban)', model: model };
  }
  return { ok: false, status: code, error: (data.error && data.error.message) ? data.error.message : ('HTTP ' + code) };
}

function doPost(e) {
  try {
    var raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    var req = JSON.parse(raw);
    var action = String(req.action || 'gemini').toLowerCase();

    if (action === 'ai' || action === 'ai_test' || action === 'gemini' || action === 'gemini_test') {
      var isTest = action === 'ai_test' || action === 'gemini_test';
      var prov = String(req.provider || '').toLowerCase();
      var gKey = getGeminiKey_(), qKey = getGroqKey_(), oKey = getOpenRouterKey_();
      if (!prov) prov = gKey ? 'gemini' : (qKey ? 'groq' : (oKey ? 'openrouter' : 'gemini'));
      if (prov === 'gemini' && !gKey && (qKey || oKey)) prov = qKey ? 'groq' : 'openrouter';

      if (prov === 'groq' || prov === 'openrouter') {
        var key = prov === 'groq' ? qKey : oKey;
        if (!key) throw new Error((prov === 'groq' ? 'GROQ_API_KEY' : 'OPENROUTER_API_KEY') + ' belum diisi di Apps Script → Project Settings → Script Properties.');
        var endpoint = prov === 'groq' ? 'https://api.groq.com/openai/v1/chat/completions' : 'https://openrouter.ai/api/v1/chat/completions';
        var defaultModel = prov === 'groq' ? 'llama-3.3-70b-versatile' : 'google/gemma-3-27b-it:free';
        var mdl = (req.model && !/^gemini/i.test(req.model)) ? String(req.model).trim() : defaultModel;
        var msgs = isTest ? [{ role: 'user', content: 'Balas singkat: OK' }] : (req.messages || []);
        var extra = prov === 'openrouter' ? { 'HTTP-Referer': 'https://pengadaanupberau-netizen.github.io/DanUP3/', 'X-Title': 'Dashboard Pengadaan UP3 Berau' } : null;
        var res = callOpenAICompat_(endpoint, key, mdl, msgs, extra);
        res.provider = prov;
        return jsonOut(res);
      }

      var apiKey = gKey;
      if (!apiKey) {
        throw new Error('Belum ada API Key di Apps Script. Isi GEMINI_API_KEY, GROQ_API_KEY, atau OPENROUTER_API_KEY di Project Settings → Script Properties.');
      }
      var pref = ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-2.0-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash-lite'];
      var models = [];
      if (req.model && /^gemini/i.test(req.model)) models.push(String(req.model).trim());
      for (var i = 0; i < pref.length; i++) {
        if (models.indexOf(pref[i]) === -1) models.push(pref[i]);
      }

      var payload = isTest
        ? { contents: [{ role: 'user', parts: [{ text: 'Balas singkat: OK' }] }], generationConfig: { maxOutputTokens: 16, temperature: 0 } }
        : req.body;

      var lastErr = 'Gagal menghubungi Gemini API';
      var lastStatus = 500;
      var tried = [];

      for (var mIdx = 0; mIdx < models.length; mIdx++) {
        var m = models[mIdx];
        tried.push(m);
        var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(m) + ':generateContent?key=' + encodeURIComponent(apiKey);
        var resp = UrlFetchApp.fetch(url, {
          method: 'post',
          contentType: 'application/json',
          payload: JSON.stringify(payload),
          muteHttpExceptions: true
        });
        var code = resp.getResponseCode();
        var data = {};
        try { data = JSON.parse(resp.getContentText() || '{}'); } catch (pe) { }

        if (code >= 200 && code < 300) {
          var parts = (data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
          var text = parts.map(function (p) { return p.text || ''; }).join('');
          return jsonOut({ ok: true, provider: 'gemini', text: text || '(Model tidak memberi jawaban)', model: m });
        }
        lastStatus = code;
        lastErr = (data.error && data.error.message) ? data.error.message : ('HTTP ' + code);
        if (code !== 404 && code !== 503 && code !== 429) break;
      }

      return jsonOut({ ok: false, status: lastStatus, error: lastErr + ' (model dicoba: ' + tried.join(', ') + ')' });
    }

    throw new Error('Action POST tidak dikenal: ' + action);
  } catch (err) {
    return jsonOut({ ok: false, error: err && err.message ? err.message : String(err) });
  }
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
