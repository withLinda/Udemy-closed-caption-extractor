(() => {
  'use strict';

  const log = {
    info: (...a) => console.log('%c[Udemy CC]%c', 'color:#fff;background:#6b46c1;padding:2px 4px;border-radius:3px', '', ...a),
    warn: (...a) => console.warn('%c[Udemy CC]%c', 'color:#000;background:#facc15;padding:2px 4px;border-radius:3px', '', ...a),
    err:  (...a) => console.error('%c[Udemy CC]%c', 'color:#fff;background:#ef4444;padding:2px 4px;border-radius:3px', '', ...a),
  };

  // Defaults (keep concurrency conservative to minimize browser throttling)
  const DEFAULT_FETCH_CONCURRENCY = 1;     // scan lectures (API fetches)
  const DEFAULT_DOWNLOAD_CONCURRENCY = 3;  // caption downloads

  if (window.__UDEMY_CC_RUNNING__) {
    log.warn('Already running. Reload the page to restart.');
    return;
  }
  window.__UDEMY_CC_RUNNING__ = true;

  const MATCH_PATH = '/api-2.0/course-landing-components/';
  const LANDING_COMPONENTS_COMPONENTS = 'add_to_cart,available_coupons,base_purchase_section,buy_button,buy_for_team,cacheable_buy_button,cacheable_deal_badge,cacheable_discount_expiration,cacheable_price_text,cacheable_purchase_text,curated_for_ufb_notice_context,curriculum_context,deal_badge,discount_expiration,gift_this_course,incentives,instructor_links,lifetime_access_context,money_back_guarantee,price_text,purchase_tabs_context,purchase,recommendation,redeem_coupon,sidebar_container,purchase_body_container,one_click_checkout';
  const buildLandingUrl = (courseId) => `https://www.udemy.com/api-2.0/course-landing-components/${courseId}/me/?components=${LANDING_COMPONENTS_COMPONENTS}`;
  const extractCourseIdFromUrl = (u = '') => {
    const m = (u || '').match(/course-landing-components\/(\d+)\/me/);
    return m ? m[1] : null;
  };
  const LECTURE_FIELDS =
    'fields[lecture]=asset,description,download_url,is_free,last_watched_second&' +
    'fields[asset]=asset_type,length,media_license_token,course_is_drmed,media_sources,captions,thumbnail_sprite,slides,slide_urls,download_urls,external_url';

  const sanitize = (s, ext = 'vtt') =>
    (s || 'untitled')
      .replace(/[\/\\?%*:|"<>]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 180) + '.' + ext;

  function tableRowsForExport(courseId, items) {
    return items.map(it => ({
      object_index: it.object_index ?? '',
      lecture_id: it.id,
      title: it.title || '',
      learn_url: toAbs(it.learn_url || '/'),
      caption_api_url: lectureUrl(courseId, it.id),
    }));
  }

  function downloadText(filename, text, mime='text/plain') {
    const blob = new Blob([text], { type: mime + ';charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(()=>{ URL.revokeObjectURL(url); a.remove(); }, 800);
  }

  function exportCSV(rows) {
    const headers = ['object_index','lecture_id','title','learn_url','caption_api_url'];
    const esc = (v='') => `"${String(v).replace(/"/g,'""')}"`;
    const lines = [headers.join(',')].concat(rows.map(r => headers.map(h=>esc(r[h])).join(',')));
    downloadText('udemy_lectures.csv', lines.join('\n'), 'text/csv');
  }

  function exportHTML(rows) {
    const head = `<!doctype html><meta charset="utf-8"><title>Udemy Lectures</title>
    <style>body{font:14px system-ui;padding:16px}table{border-collapse:collapse;width:100%}
    th,td{border:1px solid #ccc;padding:6px 8px;text-align:left}th{background:#f8f8f8;position:sticky;top:0}</style>`;
    const headers = ['object_index','lecture_id','title','learn_url','caption_api_url'];
    const thead = `<thead><tr>${headers.map(h=>`<th>${escapeHtml(h)}</th>`).join('')}</tr></thead>`;
    const tbody = `<tbody>${rows.map(r=>`<tr>${headers.map(h=>{
      const v = String(r[h] ?? '');
      return h.endsWith('_url') ? `<td><a href="${escapeHtml(v)}" target="_blank" rel="noreferrer noopener">${escapeHtml(v)}</a></td>` : `<td>${escapeHtml(v)}</td>`;
    }).join('')}</tr>`).join('')}</tbody>`;
    downloadText('udemy_lectures.html', `${head}<table>${thead}${tbody}</table>`, 'text/html');
  }

  // Generic progress setter; `which` is 'scan' or 'dl'
  function setProgress(which, done, total) {
    const p = document.querySelector(`#${PANEL_ID} .udcc-progress-${which}`);
    if (!p) return;
    const pct = total ? Math.floor((done/total)*100) : 0;
    p.querySelector('.bar').style.width = pct + '%';
    p.querySelector('.txt').textContent = `${done}/${total} (${pct}%)`;
  }

  function isCrossOrigin(u) {
    const url = new URL(u, location.href);
    return url.origin !== location.origin;
  }

  function guessExt(u, title='') {
    const clean = (u||'').split('?')[0].toLowerCase();
    if (clean.endsWith('.srt') || /\.srt$/i.test(title)) return 'srt';
    if (clean.endsWith('.vtt') || /\.vtt$/i.test(title)) return 'vtt';
    return 'vtt';
  }

  // Detect File System Access API support
  function supportsFS() {
    return !!(window.showDirectoryPicker && window.FileSystemWritableFileStream);
  }

  // Pick a target folder
  async function pickDirectory() {
    try {
      const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
      return handle;
    } catch (e) {
      log.warn('Folder pick canceled or not available:', e);
      return null;
    }
  }

  // Write a Response stream to a file via FS API
  async function writeResponseToFile(dirHandle, filename, resp) {
    const fileHandle = await dirHandle.getFileHandle(filename, { create: true });
    const writable = await fileHandle.createWritable();
    // Stream to disk if possible
    if (resp.body && writable.write) {
      await resp.body.pipeTo(writable);
    } else {
      const blob = await resp.blob();
      await writable.write(blob);
      await writable.close();
    }
  }

  // Backoff helper (exponential with jitter)
  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
  async function withBackoff(task, tries = 5, base = 500) {
    let attempt = 0;
    while (true) {
      try { return await task(); }
      catch (e) {
        attempt++;
        if (attempt >= tries) throw e;
        const delay = base * Math.pow(2, attempt - 1) + Math.floor(Math.random()*250);
        await sleep(delay);
      }
    }
  }

  // Safer anchor download fallback (longer revoke delay)
  async function downloadViaAnchor(url, filename) {
    // This path is a last resort; may be blocked/throttled by the browser.
    const res = await fetch(url, { credentials: 'omit', mode: 'cors' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const blob = await res.blob();
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl; a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(blobUrl); a.remove(); }, 10000); // 10s, not 1s
  }

  // ---------- UI helpers ----------
  const PANEL_ID = 'udemy-cc-panel';
  const STYLE_ID = 'udemy-cc-style';
  const escapeHtml = (s = '') => s.replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
  const toAbs = (path) => (path && /^https?:/i.test(path)) ? path : new URL(path || '/', location.origin).href;

  function ensureStyle() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      /* Everforest LIGHT / HARD theme */
      #${PANEL_ID}{
        position:fixed;right:12px;top:12px;z-index:2147483647;
        background:#FFFBEF;color:#5C6A72;
        border:1px solid #E8E5D5;border-radius:10px;
        box-shadow:0 10px 30px rgba(0,0,0,.15);
        max-width:90vw;max-height:90vh;
        display:flex;flex-direction:column;
        font:14px/1.4 system-ui,-apple-system,Segoe UI,Roboto,Ubuntu,Cantarell,Noto Sans,sans-serif
      }
      #${PANEL_ID} .udcc-head{
        display:flex;align-items:center;justify-content:space-between;
        padding:8px 12px;background:#F8F5E4;border-bottom:1px solid #E8E5D5
      }
      #${PANEL_ID} .udcc-title{font-weight:600;color:#5C6A72}
      #${PANEL_ID} .udcc-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:8px 12px}
      #${PANEL_ID} .udcc-actions button{
        background:#EDEADA;border:1px solid #E8E5D5;border-radius:8px;
        padding:6px 10px;color:#5C6A72;cursor:pointer
      }
      #${PANEL_ID} .udcc-actions button:hover{filter:none;background:#F8F5E4}

      /* Colorful accents from Everforest (light hard) */
      #${PANEL_ID} #udcc-export-csv{ background:#E9F0E9; color:#3A94C5; }   /* blue tint */
      #${PANEL_ID} #udcc-export-html{ background:#FAEDCD; color:#DFA000; }  /* yellow tint */
      #${PANEL_ID} #udcc-download-all{ background:#ECF5ED; color:#8DA101; } /* green tint */
      #${PANEL_ID} #udcc-cancel{ background:#FCECED; color:#F85552; }       /* red tint */
      #${PANEL_ID} .udcc-actions button:disabled{ opacity:.5; cursor:not-allowed }
      #${PANEL_ID} .udcc-actions input[type=number]{
        width:64px;background:#FFFBEF;border:1px solid #E8E5D5;border-radius:6px;
        color:#5C6A72;padding:4px 6px
      }
      #${PANEL_ID} .udcc-progress-group{display:flex;flex-direction:column;gap:6px;flex:1}
      #${PANEL_ID} .udcc-progress{display:flex;align-items:center;gap:8px;width:100%}
      #${PANEL_ID} .udcc-progress .label{min-width:64px;font-weight:600;color:#708089}
      #${PANEL_ID} .udcc-progress .barwrap{flex:1;height:6px;background:#E8E5D5;border-radius:999px;overflow:hidden}
      #${PANEL_ID} .udcc-progress .bar{height:100%;width:0%}
      #${PANEL_ID} .udcc-progress-scan .bar{background:#3A94C5}  /* blue */
      #${PANEL_ID} .udcc-progress-dl .bar{background:#8DA101}    /* green */
      #${PANEL_ID} .udcc-progress .txt{font-variant-numeric:tabular-nums;color:#829181}
      #${PANEL_ID} .udcc-ready{color:#8DA101;font-weight:700}
      #${PANEL_ID} .udcc-body{overflow:auto}
      #${PANEL_ID} .udcc-close{background:transparent;border:none;color:#829181;font-size:20px;cursor:pointer}
      #${PANEL_ID} table{width:100%;border-collapse:collapse}
      #${PANEL_ID} th,#${PANEL_ID} td{
        padding:6px 8px;border-bottom:1px solid #E8E5D5;vertical-align:top;word-break:break-word
      }
      #${PANEL_ID} th{position:sticky;top:0;background:#FFFBEF}
      #${PANEL_ID} a{color:#3A94C5;text-decoration:underline}
    `;
    document.head.appendChild(style);
  }

  function buildUI(courseId, items) {
    try {
      ensureStyle();
      const existing = document.getElementById(PANEL_ID);
      if (existing) existing.remove();
      const panel = document.createElement('div');
      panel.id = PANEL_ID;
      panel.innerHTML = `
        <div class="udcc-head">
          <div class="udcc-title">Udemy CC — Lectures (${items.length})</div>
          <button class="udcc-close" aria-label="Close" title="Close">&times;</button>
        </div>
        <div class="udcc-actions">
          <button id="udcc-export-csv" title="Export table as CSV" disabled>Export CSV</button>
          <button id="udcc-export-html" title="Export table as HTML" disabled>Export HTML</button>
          <button id="udcc-download-all" title="Download all detected caption files" disabled>Download All Captions</button>
          <button id="udcc-pick-folder" title="Choose download folder">Pick Folder</button>
          <button id="udcc-retry-failed" title="Retry failed downloads" disabled>Retry Failed</button>
          <label>Concurrency
            <input id="udcc-concurrency" type="number" min="1" max="15" value="3"/>
          </label>
          <button id="udcc-cancel" title="Cancel ongoing downloads">Cancel</button>
          <div class="udcc-progress-group" style="width:100%">
            <div class="udcc-progress udcc-progress-scan" title="Scanning lectures">
              <span class="label">Scan</span>
              <div class="barwrap"><div class="bar"></div></div>
              <div class="txt">0/0 (0%)</div>
            </div>
            <div class="udcc-progress udcc-progress-dl" title="Caption downloads">
              <span class="label">Captions</span>
              <div class="barwrap"><div class="bar"></div></div>
              <div class="txt">0/0 (0%)</div>
            </div>
            <div class="udcc-ready" hidden>Ready ✓</div>
          </div>
        </div>
        <div class="udcc-body">
          <table class="udcc-table">
            <thead>
              <tr>
                <th>#</th>
                <th>ID</th>
                <th>Title</th>
                <th>Learn URL</th>
                <th>Lecture API URL</th>
                <th>Captions (per-track)</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody></tbody>
          </table>
        </div>`;
      document.body.appendChild(panel);
      panel.querySelector('.udcc-close')?.addEventListener('click', () => panel.remove());

      const tbody = panel.querySelector('tbody');
      for (const it of items) {
        const tr = document.createElement('tr');
        const td1 = document.createElement('td'); td1.textContent = String(it.object_index ?? '');
        const td2 = document.createElement('td'); td2.textContent = String(it.id);
        const td3 = document.createElement('td'); td3.textContent = it.title || '';

        const td4 = document.createElement('td');
        const aLearn = document.createElement('a');
        aLearn.href = toAbs(it.learn_url || '/');
        aLearn.target = '_blank'; aLearn.rel = 'noreferrer noopener';
        aLearn.textContent = toAbs(it.learn_url || '/');
        td4.appendChild(aLearn);

        const td5 = document.createElement('td');
        const apiUrl = lectureUrl(courseId, it.id);
        const aApi = document.createElement('a');
        aApi.href = apiUrl; aApi.target = '_blank'; aApi.rel = 'noreferrer noopener';
        aApi.textContent = apiUrl;
        td5.appendChild(aApi);

        // New cell: list caption track URLs (if available)
        const td6 = document.createElement('td');
        td6.innerHTML = '<em>pending scan…</em>'; // will be populated after scan
        // New cell: status
        const td7 = document.createElement('td');
        td7.innerHTML = ''; // will be populated with per-track checkboxes/status

        tr.append(td1, td2, td3, td4, td5, td6, td7);

        // Store element refs so we can update after scan
        it._tdCaptions = td6;
        it._tdStatus = td7;

        tbody.appendChild(tr);
      }

      // Wire up actions
      const btnCSV = panel.querySelector('#udcc-export-csv');
      const btnHTML = panel.querySelector('#udcc-export-html');
      const btnDL = panel.querySelector('#udcc-download-all');
      const btnCancel = panel.querySelector('#udcc-cancel');
      const btnPick = panel.querySelector('#udcc-pick-folder');
      const btnRetry = panel.querySelector('#udcc-retry-failed');
      const inputConc = panel.querySelector('#udcc-concurrency');

      btnCSV?.addEventListener('click', () => {
        exportCSV(tableRowsForExport(STATE.courseId, STATE.items));
      });
      btnHTML?.addEventListener('click', () => {
        exportHTML(tableRowsForExport(STATE.courseId, STATE.items));
      });
      btnDL?.addEventListener('click', async () => {
        const n = Math.min(15, Math.max(1, Number(inputConc?.value || 3))); // default 3
        STATE.cancelFlag = false;
        if (supportsFS() && !STATE.dirHandle) {
          STATE.dirHandle = await pickDirectory();
          if (!STATE.dirHandle) {
            log.warn('No folder selected; falling back to multi-download mode (may be throttled)');
          }
        }
        await downloadAllCaptions(n);
      });
      btnCancel?.addEventListener('click', () => { STATE.cancelFlag = true; });

      btnPick?.addEventListener('click', async () => {
        const handle = await pickDirectory();
        if (handle) {
          STATE.dirHandle = handle;
          log.info('Download folder selected.');
        }
      });

      btnRetry?.addEventListener('click', () => {
        STATE.cancelFlag = false;
        retryFailed();
      });
    } catch (e) { log.warn('UI build failed:', e); }
  }
  // ---------- end UI helpers ----------

  const pLimit = (limit) => {
    const q = [];
    let active = 0;
    const next = () => {
      if (active >= limit || q.length === 0) return;
      active++;
      const { fn, resolve, reject } = q.shift();
      Promise.resolve()
        .then(fn)
        .then((v) => { active--; resolve(v); next(); })
        .catch((e) => { active--; reject(e); next(); });
    };
    return (fn) => new Promise((resolve, reject) => { q.push({ fn, resolve, reject }); next(); });
  };
  // Concurrency for scanning lectures
  const withConcurrency = pLimit(DEFAULT_FETCH_CONCURRENCY);

  const STATE = {
    courseId: null,
    items: [],
    results: [],      // { it, captions:[{title,url}], u, status }
    cancelFlag: false,
    dirHandle: null,              // chosen directory handle (FS Access API)
    trackStates: new Map(),       // key -> { status: 'pending'|'saved'|'failed', filename, url }
    tracks: [],                   // flat list of tracks with resolved filenames
  };

  async function downloadFromUrl(url, filename) {
    // Prefer FS API to avoid multiple-download blocking
    if (supportsFS() && STATE.dirHandle) {
      return await withBackoff(async () => {
        const resp = await fetch(url, { credentials: 'omit', mode: 'cors' });
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        await writeResponseToFile(STATE.dirHandle, filename, resp);
      });
    }
    // Fallback to anchor+blob; remove iframe/new-tab fallback (unreliable for inline VTT)
    return await withBackoff(async () => {
      await downloadViaAnchor(url, filename);
    });
  }

  function findExistingLandingComponentsUrl() {
    try {
      const entries = performance.getEntriesByType('resource') || [];
      for (let i = entries.length - 1; i >= 0; i--) {
        const name = entries[i].name || '';
        if (name.includes(MATCH_PATH)) return name;
      }
    } catch {}
    return null;
  }

  function waitForLandingComponentsJson(timeoutMs = 20000) {
    return new Promise((resolve, reject) => {
      let done = false;
      const cleanup = [];

      const finish = (data, url) => {
        if (done) return;
        done = true;
        cleanup.forEach((f) => { try { f(); } catch {} });
        resolve({ data, url });
      };

      const timer = setTimeout(() => {
        if (!done) {
          cleanup.forEach((f) => { try { f(); } catch {} });
          reject(new Error('Timed out waiting for course-landing-components'));
        }
      }, timeoutMs);
      cleanup.push(() => clearTimeout(timer));

      if (window.fetch) {
        const orig = window.fetch;
        window.fetch = async function (...args) {
          const reqUrl = typeof args[0] === 'string' ? args[0] : (args[0]?.url || '');
          const res = await orig.apply(this, args);
          try {
            if (reqUrl.includes(MATCH_PATH)) {
              const clone = res.clone();
              if ((clone.headers.get('content-type') || '').includes('application/json')) {
                const json = await clone.json();
                finish(json, reqUrl);
              }
            }
          } catch {}
          return res;
        };
        cleanup.push(() => { window.fetch = orig; });
      }

      if (window.XMLHttpRequest) {
        const Orig = window.XMLHttpRequest;
        function PatchedXHR() {
          const xhr = new Orig();
          let url = '';
          const origOpen = xhr.open;
          xhr.open = function (method, u, ...rest) {
            url = (u || '').toString();
            return origOpen.call(this, method, u, ...rest);
          };
          xhr.addEventListener('load', function () {
            try {
              const finalUrl = xhr.responseURL || url;
              if (finalUrl && finalUrl.includes(MATCH_PATH)) {
                const ct = (xhr.getResponseHeader && xhr.getResponseHeader('Content-Type')) || '';
                if (ct.includes('application/json')) finish(JSON.parse(xhr.responseText), finalUrl);
              }
            } catch {}
          });
          return xhr;
        }
        window.XMLHttpRequest = PatchedXHR;
        cleanup.push(() => { window.XMLHttpRequest = Orig; });
      }
    });
  }

  async function getLandingComponents() {
    const existing = findExistingLandingComponentsUrl();
    if (existing) {
      const cid = extractCourseIdFromUrl(existing);
      if (cid) {
        const normalized = buildLandingUrl(cid);
        log.info('Using normalized course-landing-components URL:', normalized);
        const res = await fetch(normalized, { credentials: 'include' });
        if (!res.ok) throw new Error('Refetch failed: ' + res.status);
        const data = await res.json();
        return { data, url: normalized };
      } else {
        log.info('Reusing existing course-landing-components URL:', existing);
        const res = await fetch(existing, { credentials: 'include' });
        if (!res.ok) throw new Error('Refetch failed: ' + res.status);
        const data = await res.json();
        return { data, url: existing };
      }
    }
    log.info('Listening for course-landing-components...');
    const { data, url } = await waitForLandingComponentsJson();
    const cid = extractCourseIdFromUrl(url);
    if (cid) {
      const normalized = buildLandingUrl(cid);
      log.info('Using normalized course-landing-components URL:', normalized);
      const res = await fetch(normalized, { credentials: 'include' });
      if (!res.ok) throw new Error('Refetch failed: ' + res.status);
      const ndata = await res.json();
      return { data: ndata, url: normalized };
    }
    return { data, url };
  }

  function extractCurriculumItems(data) {
    const items = [];
    const sections = data?.curriculum_context?.data?.sections || [];
    let skipped = 0;
    for (const s of sections) {
      for (const it of (s?.items || [])) {
        if (!it) continue;
        // Only use actual lectures; avoid chapters/quizzes/etc. which have short IDs and cause 404s.
        if ((it.item_type || '').toLowerCase() !== 'lecture') { skipped++; continue; }
        const lectureId = Number(it.id);
        // Guard against malformed/short IDs (lecture IDs are typically 8 digits).
        if (!Number.isFinite(lectureId) || lectureId < 1_000_000) { skipped++; continue; }
        items.push({
          object_index: it.object_index,
          id: lectureId,
          title: it.title,
          learn_url: it.learn_url
        });
      }
    }
    if (skipped) log.warn('Skipped non-lecture/invalid items:', skipped);
    return items;
  }

  function extractCourseIds(data) {
    const ids = (data?.add_to_cart?.buyables || []).map(b => b?.id).filter(Boolean);
    return Array.from(new Set(ids));
  }

  function lectureUrl(courseId, lectureId) {
    return `https://www.udemy.com/api-2.0/users/me/subscribed-courses/${courseId}/lectures/${lectureId}/?${LECTURE_FIELDS}`;
  }

  function pickCaptions(asset) {
    const caps = asset?.captions || [];
    if (!caps.length) return [];
    const en = caps.filter(c => (c.locale_id || '').toLowerCase() === 'en_us');
    const sel = en.length ? en : [caps[0]];
    return sel.map(c => ({ title: c.title, url: c.url }));
  }

  async function downloadAllCaptions(limit) {
    try {
      const pending = STATE.tracks.filter(t => (STATE.trackStates.get(t.key)?.status || 'pending') !== 'saved');
      let done = 0;
      setProgress('dl', 0, STATE.tracks.length);
      const limitQ = pLimit(limit);

      await Promise.all(pending.map(t => limitQ(async () => {
        if (STATE.cancelFlag) return;
        const st = STATE.trackStates.get(t.key) || { status: 'pending' };
        try {
          await downloadFromUrl(t.url, t.filename);
          st.status = 'saved';
        } catch (e) {
          log.warn('Download failed for', t.filename, e);
          st.status = 'failed';
        }
        STATE.trackStates.set(t.key, st);
        // Update UI checkbox/label for this track
        const input = document.querySelector(`input[data-track="${CSS.escape(t.key)}"]`);
        if (input) {
          const label = input.closest('label');
          if (st.status === 'saved') { input.checked = true; input.disabled = true; label.style.color = '#8DA101'; label.innerHTML = label.innerHTML.replace(/ — (pending|failed)/, ' — saved'); }
          if (st.status === 'failed') { input.checked = false; input.disabled = false; label.style.color = '#F85552'; label.innerHTML = label.innerHTML.replace(/ — (pending|saved)/, ' — failed'); }
        }
        done++; setProgress('dl', done, STATE.tracks.length);
        STATE._savePersist?.();
      })));

      // Enable retry if anything failed
      const anyFailed = Array.from(STATE.trackStates.values()).some(s => s.status === 'failed');
      document.querySelector('#udcc-retry-failed')?.toggleAttribute('disabled', !anyFailed);
    } catch (e) {
      log.warn('Batch download error:', e);
    }
  }

  async function retryFailed() {
    const failed = STATE.tracks.filter(t => (STATE.trackStates.get(t.key)?.status) === 'failed');
    if (!failed.length) return;
    const n = Math.min(15, Math.max(1, Number(document.querySelector('#udcc-concurrency')?.value || 3)));
    STATE.cancelFlag = false;
    // Temporarily mark them pending in UI
    for (const t of failed) {
      const s = STATE.trackStates.get(t.key); s.status = 'pending'; STATE.trackStates.set(t.key, s);
      const input = document.querySelector(`input[data-track="${CSS.escape(t.key)}"]`);
      if (input) {
        const label = input.closest('label');
        label.style.color = '#708089';
        label.innerHTML = label.innerHTML.replace(/ — (saved|failed)/, ' — pending');
      }
    }
    STATE._savePersist?.();
    await downloadAllCaptions(n);
  }

  (async function run() {
    try {
      const { data, url } = await getLandingComponents();
      log.info('Captured:', url);
      const [courseId] = extractCourseIds(data);
      if (!courseId) { log.warn('No course id found.'); return; }
      const items = extractCurriculumItems(data);
      if (!items.length) { log.warn('No curriculum items found.'); return; }
      log.info('Course ID:', courseId, '| Items:', items.length);
      
      // Build a lightweight in-page table UI with lecture info + constructed caption API URLs
      buildUI(courseId, items);

      const jobs = items.map(it => async () => {
        const u = lectureUrl(courseId, it.id);
        try {
          const res = await fetch(u, { credentials: 'include' });
          if (!res.ok) return { it, captions: [], u, status: res.status };
          const json = await res.json();
          return { it, captions: pickCaptions(json.asset), u, status: 200 };
        } catch {
          return { it, captions: [], u, status: 'error' };
        }
      });

      // Scan progress
      let scanDone = 0;
      setProgress('scan', 0, items.length);
      const results = [];
      await Promise.all(jobs.map(j => withConcurrency(async () => {
        const r = await j();
        results.push(r);
        scanDone++;
        setProgress('scan', scanDone, items.length);
      })));

      // Cache for UI actions
      STATE.courseId = courseId;
      STATE.items = items;
      STATE.results = results;

      // Build track list
      const idxMap = new Map(STATE.items.map((it, i) => [it.id, (it.object_index ?? (i+1))]));
      const tracks = [];
      for (const r of STATE.results) {
        const list = r?.captions || [];
        list.forEach((track, i) => {
          const ext = guessExt(track.url, track.title);
          const idx = String(idxMap.get(r.it.id) || 0).padStart(3,'0');
          const base = `${idx} - ${r.it.title}${list.length > 1 ? ` [track-${i+1}]` : ''}`;
          const filename = sanitize(base, ext);
          const key = `${r.it.id}:${i}`;
          tracks.push({ key, it: r.it, url: track.url, filename });
        });
      }
      STATE.tracks = tracks;

      // Load persisted statuses
      const persistKey = `udcc:${STATE.courseId}`;
      let persisted = {};
      try { persisted = JSON.parse(localStorage.getItem(persistKey) || '{}'); } catch {}
      for (const t of tracks) {
        const prev = persisted[t.key];
        STATE.trackStates.set(t.key, { status: prev?.status || 'pending', filename: t.filename, url: t.url });
      }

      // Populate per-row "Captions" and "Status" cells
      const rByLecture = new Map();
      for (const t of tracks) {
        if (!rByLecture.has(t.it.id)) rByLecture.set(t.it.id, []);
        rByLecture.get(t.it.id).push(t);
      }
      for (const it of STATE.items) {
        const tlist = rByLecture.get(it.id) || [];
        // Captions cell
        if (it._tdCaptions) {
          if (!tlist.length) { it._tdCaptions.innerHTML = '<span style="color:#999">none</span>'; }
          else {
            it._tdCaptions.innerHTML = tlist.map(t => {
              return `<div><a href="${escapeHtml(t.url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(t.url)}</a></div>`;
            }).join('');
          }
        }
        // Status cell with checkboxes
        if (it._tdStatus) {
          it._tdStatus.innerHTML = tlist.map(t => {
            const st = STATE.trackStates.get(t.key)?.status || 'pending';
            const checked = st === 'saved' ? 'checked' : '';
            const cls = st === 'failed' ? ' style="color:#F85552"' : (st === 'saved' ? ' style="color:#8DA101"' : '');
            return `<label${cls}><input type="checkbox" data-track="${t.key}" ${checked} disabled /> ${escapeHtml(t.filename)} — ${st}</label>`;
          }).join('<br>');
        }
      }

      // Enable Retry if any failed
      const anyFailed = Array.from(STATE.trackStates.values()).some(s => s.status === 'failed');
      document.querySelector('#udcc-retry-failed')?.toggleAttribute('disabled', !anyFailed);

      // Update progress bars to reflect track count
      setProgress('dl', 0, tracks.length);

      // Persist helper
      function savePersist() {
        const dump = {};
        for (const [k, v] of STATE.trackStates.entries()) dump[k] = { status: v.status };
        localStorage.setItem(persistKey, JSON.stringify(dump));
      }
      STATE._savePersist = savePersist;

      const withCaps = results.filter(r => r.captions.length).length;
      const miss = results.length - withCaps;
      // Mark scan ready in UI; enable actions
      try {
        const panel = document.getElementById(PANEL_ID);
        panel?.querySelector('#udcc-export-csv')?.removeAttribute('disabled');
        panel?.querySelector('#udcc-export-html')?.removeAttribute('disabled');
        panel?.querySelector('#udcc-download-all')?.removeAttribute('disabled');
        const readyEl = panel?.querySelector('.udcc-ready');
        if (readyEl) readyEl.hidden = false;
      } catch {}
      log.info('Summary (ready):', {
        courseId,
        lecturesTotal: items.length,
        lecturesWithCaptions: withCaps,
        lecturesMissingCaptions: miss,
        sampleLectureApi: results[0]?.u || 'n/a'
      });
    } catch (e) {
      log.err('Fatal:', e);
    }
  })();
})();
