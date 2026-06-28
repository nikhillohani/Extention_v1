/* ============================================================
   Inspect Tool — Content Script v3
   Injected into every page. Activated/deactivated by popup.
   ============================================================ */

(function () {
  if (window.__inspectToolLoaded) return;
  window.__inspectToolLoaded = true;

  /* ── state ── */
  let active = false;
  let hovered = null;
  let selected = null;
  let eyedropMode = false;

  /* ── overlay elements ── */
  const overlay = mkEl('div', 'it-overlay');
  const tooltip = mkEl('div', 'it-tooltip');
  const panel   = mkEl('div', 'it-panel');
  document.body.appendChild(overlay);
  document.body.appendChild(tooltip);
  document.body.appendChild(panel);

  /* ── helpers ── */
  function mkEl(tag, cls) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    return el;
  }

  function rgb2hex(css) {
    const m = css.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    if (!m) return css;
    return '#' + [m[1], m[2], m[3]].map(n => parseInt(n).toString(16).padStart(2, '0')).join('');
  }

  function fname(url, fb) {
    try { const p = new URL(url).pathname; return p.split('/').pop() || fb; } catch { return fb; }
  }

  function copyText(text) {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
    } else {
      fallbackCopy(text);
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch {}
    document.body.removeChild(ta);
  }

  /*
   * dlFile — sends URL to background.js which uses fetch (no CORS issue
   * in service worker with host_permissions) and triggers download via
   * chrome.downloads.download(). Falls back to opening in new tab.
   */
  function dlFile(url, name) {
    chrome.runtime.sendMessage({ type: 'DOWNLOAD', url, name }, (resp) => {
      if (chrome.runtime.lastError || !resp?.ok) {
        // Hard fallback: open in new tab so user can save manually
        window.open(url, '_blank', 'noopener');
        showToast('Opened in new tab — right-click → Save as', 'info');
      }
    });
  }

  function showToast(msg, type) {
    chrome.runtime.sendMessage({ type: 'TOAST', msg, toastType: type });
  }

  /* ── activate / deactivate ── */
  function activate() {
    active = true;
    overlay.classList.add('it-active');
    document.addEventListener('mousemove', onMove, true);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);
    showToast('Inspect mode ON — click any element', 'info');
  }

  function deactivate() {
    active = false;
    eyedropMode = false;
    overlay.classList.remove('it-active');
    overlay.style.cssText = '';
    tooltip.style.display = 'none';
    panel.innerHTML = '';
    panel.classList.remove('it-panel-show');
    hovered = null; selected = null;
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
  }

  /* ── mouse move ── */
  function onMove(e) {
    if (!active) return;
    const el = e.target;
    if (el === overlay || el === tooltip || panel.contains(el)) return;

    if (eyedropMode) {
      const cs = window.getComputedStyle(el);
      const bg = cs.backgroundColor;
      const c = (bg && bg !== 'rgba(0, 0, 0, 0)') ? bg : cs.color;
      overlay.style.background = c || 'transparent';
      overlay.style.mixBlendMode = 'normal';
      tooltip.textContent = rgb2hex(c || '') || 'Pick color';
      positionTooltip(e);
      return;
    }

    if (el === hovered) return;
    hovered = el;

    const r = el.getBoundingClientRect();
    const scrollX = window.scrollX, scrollY = window.scrollY;
    overlay.style.cssText = `
      display:block;
      left:${r.left + scrollX}px;
      top:${r.top + scrollY}px;
      width:${r.width}px;
      height:${r.height}px;
      background:rgba(91,141,239,0.12);
      border:2px solid #5b8def;
    `;

    const tag = el.tagName.toLowerCase();
    const cls = el.className && typeof el.className === 'string'
      ? el.className.trim().split(/\s+/).slice(0, 3).map(c => '.' + c).join('') : '';
    tooltip.textContent = `<${tag}${cls}>`;
    positionTooltip(e);
  }

  function positionTooltip(e) {
    tooltip.style.display = 'block';
    const tx = e.clientX + 14;
    const ty = e.clientY - 32;
    tooltip.style.left = Math.min(tx, window.innerWidth - tooltip.offsetWidth - 10) + 'px';
    tooltip.style.top  = Math.max(ty, 8) + 'px';
  }

  /* ── click ── */
  function onClick(e) {
    if (!active) return;
    const el = e.target;
    if (panel.contains(el)) return;
    e.preventDefault();
    e.stopPropagation();

    if (eyedropMode) { doEyedrop(el); return; }

    selected = el;
    buildPanel(el);
  }

  /* ── keyboard ── */
  function onKey(e) {
    if (e.key === 'Escape') {
      if (eyedropMode) { eyedropMode = false; return; }
      chrome.runtime.sendMessage({ type: 'DEACTIVATE' });
      deactivate();
    }
  }

  /* ── eyedropper ── */
  function startEyedrop() {
    eyedropMode = true;
    showToast('Move over element — click to pick color', 'info');
  }

  function doEyedrop(el) {
    eyedropMode = false;
    overlay.style.background = 'rgba(91,141,239,0.12)';
    overlay.style.mixBlendMode = '';
    const cs = window.getComputedStyle(el);
    const bg = cs.backgroundColor;
    const c = (bg && bg !== 'rgba(0, 0, 0, 0)') ? bg : cs.color;
    const hex = rgb2hex(c);
    if (hex) {
      copyText(hex);
      showToast('Color ' + hex + ' copied!', 'ok');
      chrome.runtime.sendMessage({ type: 'COLOR_PICKED', color: hex });
    } else {
      showToast('Could not detect color.', 'err');
    }
  }

  /* ══════════════════════════════════════════════════════
     FONT DETECTION — reads document.fonts for src URLs
     ══════════════════════════════════════════════════════ */
  function getFontInfo(el) {
    const cs = window.getComputedStyle(el);
    const familyRaw  = cs.fontFamily  || '';
    const fontSize   = cs.fontSize    || '';
    const fontWeight = cs.fontWeight  || '';
    const lineHeight = cs.lineHeight  || '';
    const fontStyle  = cs.fontStyle   || 'normal';

    if (!familyRaw) return null;

    // Primary font (first in stack)
    const primaryFont = familyRaw.split(',')[0].trim().replace(/['"]/g, '');

    // Try to find a matching FontFace entry with a URL src
    let fontUrl = null;
    let fontFormat = null;
    if (document.fonts && document.fonts.size > 0) {
      for (const ff of document.fonts) {
        const ffName = ff.family.replace(/['"]/g, '').trim().toLowerCase();
        if (ffName === primaryFont.toLowerCase()) {
          // ff.status is 'loaded', 'loading', or 'unloaded'
          // ff has no direct .src in spec, but we can check via toString hack or CSS rules
          break;
        }
      }
      // Better: walk CSSStyleSheets for @font-face rules
      try {
        for (const sheet of document.styleSheets) {
          let rules;
          try { rules = sheet.cssRules || sheet.rules; } catch { continue; }
          if (!rules) continue;
          for (const rule of rules) {
            if (rule.type === CSSRule.FONT_FACE_RULE) {
              const ruleFamily = rule.style.getPropertyValue('font-family').replace(/['"]/g, '').trim();
              if (ruleFamily.toLowerCase() === primaryFont.toLowerCase()) {
                const src = rule.style.getPropertyValue('src');
                // Extract first url(...)
                const urlMatch = src.match(/url\(["']?([^"')]+)["']?\)/);
                if (urlMatch) {
                  fontUrl = urlMatch[1];
                  // Absolute URL
                  try { fontUrl = new URL(fontUrl, location.href).href; } catch {}
                  // Detect format
                  if (fontUrl.includes('.woff2')) fontFormat = 'woff2';
                  else if (fontUrl.includes('.woff')) fontFormat = 'woff';
                  else if (fontUrl.includes('.ttf'))  fontFormat = 'ttf';
                  else if (fontUrl.includes('.otf'))  fontFormat = 'otf';
                  else fontFormat = 'font';
                }
                break;
              }
            }
          }
          if (fontUrl) break;
        }
      } catch {}
    }

    return {
      primaryFont,
      familyRaw,
      fontSize,
      fontWeight,
      lineHeight,
      fontStyle,
      fontUrl,
      fontFormat,
      weightLabel: fontWeight === '400' ? 'Regular'
                 : fontWeight === '700' ? 'Bold'
                 : fontWeight === '300' ? 'Light'
                 : fontWeight === '500' ? 'Medium'
                 : fontWeight === '600' ? 'SemiBold'
                 : fontWeight === '800' ? 'ExtraBold'
                 : 'W' + fontWeight,
    };
  }

  /* ── build action panel ── */
  function buildPanel(el) {
    panel.innerHTML = '';
    panel.classList.remove('it-panel-show');

    const tag    = el.tagName.toLowerCase();
    const text   = (el.innerText || el.textContent || '').trim();
    const imgSrc = getImageSrc(el);
    const vidSrc = getVideoSrc(el);
    const cs     = window.getComputedStyle(el);
    const bgColor  = cs.backgroundColor;
    const fgColor  = cs.color;
    const domColor = (bgColor && bgColor !== 'rgba(0, 0, 0, 0)') ? bgColor : fgColor;
    const hex      = rgb2hex(domColor);
    const fontInfo = getFontInfo(el);

    // ── header
    const header = mkEl('div', 'it-panel-header');
    const tagBadge = mkEl('span', 'it-badge it-badge-el');
    tagBadge.textContent = '<' + tag + '>';
    const closeBtn = mkEl('button', 'it-close');
    closeBtn.innerHTML = '✕';
    closeBtn.title = 'Close';
    closeBtn.addEventListener('click', () => {
      panel.classList.remove('it-panel-show');
      panel.innerHTML = '';
      selected = null;
      overlay.style.cssText = '';
    });
    header.appendChild(tagBadge);
    header.appendChild(closeBtn);
    panel.appendChild(header);

    let hasActions = false;

    // ── Copy Text
    if (text.length > 0) {
      hasActions = true;
      const preview = mkEl('div', 'it-preview');
      preview.textContent = '"' + text.slice(0, 80) + (text.length > 80 ? '…' : '') + '"';
      panel.appendChild(preview);
      addBtn(panel, 'copy', copyIcon(), 'Copy text', () => {
        copyText(text);
        showToast('Text copied!', 'ok');
      });
    }

    // ── Image
    if (imgSrc) {
      hasActions = true;
      const prev = mkEl('img', 'it-img-preview');
      prev.src = imgSrc; prev.alt = '';
      panel.appendChild(prev);

      // Detect extension for filename
      const imgName = fname(imgSrc, 'image') || 'image';
      const hasExt  = /\.(jpe?g|png|gif|webp|svg|avif)(\?|$)/i.test(imgSrc);
      const dlName  = hasExt ? imgName : imgName + '.jpg';

      addBtn(panel, 'dl', dlIcon(), 'Download image', () => {
        dlFile(imgSrc, dlName);
        showToast('Downloading…', 'ok');
      });
      addBtn(panel, 'dl', newTabIcon(), 'Open image in new tab', () => {
        window.open(imgSrc, '_blank', 'noopener');
      });
      addBtn(panel, 'copy', copyIcon(), 'Copy image URL', () => {
        copyText(imgSrc);
        showToast('Image URL copied!', 'ok');
      });
    }

    // ── Video
    if (vidSrc) {
      hasActions = true;
      const vbadge = mkEl('span', 'it-badge it-badge-vid');

      if (vidSrc.type === 'direct' && vidSrc.url) {
        // Downloadable direct file
        const rawName = fname(vidSrc.url, 'video');
        const extMatch = vidSrc.url.match(/\.(mp4|webm|mov|mkv)/i);
        const vname = rawName + (extMatch ? extMatch[0] : '.mp4');
        vbadge.textContent = 'VIDEO · ' + vname;
        panel.appendChild(vbadge);
        addBtn(panel, 'dl', dlIcon(), 'Download video', () => {
          dlFile(vidSrc.url, vname);
          showToast('Downloading video…', 'ok');
        });
        addBtn(panel, 'dl', newTabIcon(), 'Open video in new tab', () => {
          window.open(vidSrc.url, '_blank', 'noopener');
        });
        addBtn(panel, 'copy', copyIcon(), 'Copy video URL', () => {
          copyText(vidSrc.url);
          showToast('Video URL copied!', 'ok');
        });
      } else {
        // Streaming video (blob/HLS) — not directly downloadable by browser
        vbadge.textContent = vidSrc.type === 'hls' ? 'HLS STREAM' : 'STREAMING VIDEO';
        panel.appendChild(vbadge);

        // Step-by-step yt-dlp instructions
        const hintBox = mkEl('div', 'it-stream-hint');
        hintBox.innerHTML =
          '<div class="it-ytdlp-title">📥 Download with yt-dlp</div>' +
          '<div class="it-ytdlp-steps">' +
            '<div class="it-ytdlp-step"><span class="it-step-num">1</span>Install: <code>winget install yt-dlp</code> (Win) &nbsp;/&nbsp; <code>brew install yt-dlp</code> (Mac)</div>' +
            '<div class="it-ytdlp-step"><span class="it-step-num">2</span>Click button below to copy command</div>' +
            '<div class="it-ytdlp-step"><span class="it-step-num">3</span>Paste in Terminal / CMD and run</div>' +
          '</div>';
        panel.appendChild(hintBox);

        // Big prominent copy button for yt-dlp command
        // Get best URL for yt-dlp — prefer canonical/og URL over location.href
        function getPageVideoUrl() {
          // og:url meta (YouTube, Instagram etc set this to the exact video URL)
          const og = document.querySelector('meta[property="og:url"]');
          if (og && og.content) return og.content;
          // canonical link
          const canon = document.querySelector('link[rel="canonical"]');
          if (canon && canon.href) return canon.href;
          return location.href;
        }
        const pageUrl = getPageVideoUrl();
        const ytdlpCmd = 'yt-dlp -f "bv[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/best" --merge-output-format mp4 "' + pageUrl + '"';
        const cmdBox = mkEl('div', 'it-cmd-box');
        cmdBox.textContent = ytdlpCmd;
        panel.appendChild(cmdBox);

        addBtn(panel, 'dl', copyIcon(), '📋 Copy yt-dlp command', () => {
          copyText(ytdlpCmd);
          showToast('Command copied — paste in Terminal!', 'ok');
        });

        if (vidSrc.url) {
          addBtn(panel, 'copy', copyIcon(), 'Copy stream URL (.m3u8)', () => {
            copyText(vidSrc.url);
            showToast('Stream URL copied!', 'ok');
          });
        }
      }
    }

    // ── Color
    if (domColor) {
      hasActions = true;
      const crow = mkEl('div', 'it-color-row');
      const swatch = mkEl('span', 'it-swatch');
      swatch.style.background = domColor;
      const clbl = mkEl('span', 'it-color-lbl');
      clbl.textContent = hex || domColor;
      crow.appendChild(swatch); crow.appendChild(clbl);
      panel.appendChild(crow);
      addBtn(panel, 'col', colorIcon(), 'Copy color ' + hex, () => {
        copyText(hex || domColor);
        showToast('Color copied!', 'ok');
      });
    }

    // ── Eyedropper
    addBtn(panel, 'col', eyeIcon(), 'Pick color from page', () => {
      panel.classList.remove('it-panel-show');
      startEyedrop();
    });

    // ── Font Info
    if (fontInfo) {
      hasActions = true;
      const sep = mkEl('div', 'it-sep'); panel.appendChild(sep);

      const fontRow = mkEl('div', 'it-font-row');
      const lhPx = parseFloat(fontInfo.lineHeight);
      fontRow.innerHTML =
        '<div class="it-font-name">' + fontInfo.primaryFont + '</div>' +
        '<div class="it-font-meta">' +
          fontInfo.fontSize + '&nbsp;·&nbsp;' + fontInfo.weightLabel +
          (fontInfo.fontStyle !== 'normal' ? '&nbsp;·&nbsp;' + fontInfo.fontStyle : '') +
          (!isNaN(lhPx) ? '&nbsp;·&nbsp;lh ' + lhPx.toFixed(0) + 'px' : '') +
        '</div>';
      panel.appendChild(fontRow);

      addBtn(panel, 'font', fontIcon(), 'Copy font name', () => {
        copyText(fontInfo.primaryFont);
        showToast('Font "' + fontInfo.primaryFont + '" copied!', 'ok');
      });
      addBtn(panel, 'font', fontStackIcon(), 'Copy CSS font-family', () => {
        copyText(fontInfo.familyRaw);
        showToast('Font stack copied!', 'ok');
      });

      if (fontInfo.fontUrl) {
        // Font file is downloadable
        const dlLabel = 'Download font (' + (fontInfo.fontFormat || 'file') + ')';
        addBtn(panel, 'dl', dlIcon(), dlLabel, () => {
          const fontFileName = fontInfo.primaryFont.replace(/\s+/g, '-') + '.' + (fontInfo.fontFormat || 'woff2');
          dlFile(fontInfo.fontUrl, fontFileName);
          showToast('Downloading font…', 'ok');
        });
      } else {
        // No local font file found — offer Google Fonts search
        addBtn(panel, 'font', searchIcon(), 'Find on Google Fonts', () => {
          const q = encodeURIComponent(fontInfo.primaryFont);
          window.open('https://fonts.google.com/?query=' + q, '_blank', 'noopener');
        });
      }
    }

    if (!hasActions) {
      const empty = mkEl('div', 'it-empty');
      empty.textContent = 'No text, image, or video found on this element.';
      panel.appendChild(empty);
    }

    positionPanel(el);
    panel.classList.add('it-panel-show');
  }

  function positionPanel(el) {
    const r = el.getBoundingClientRect();
    const pw = 290, ph = 380;
    let left = r.left + window.scrollX;
    let top  = r.bottom + window.scrollY + 8;
    if (left + pw > window.innerWidth - 12) left = window.innerWidth - pw - 12;
    if (left < 8) left = 8;
    if (top + ph > window.scrollY + window.innerHeight - 12)
      top = r.top + window.scrollY - ph - 8;
    if (top < window.scrollY + 8) top = window.scrollY + 8;
    panel.style.left = left + 'px';
    panel.style.top  = top + 'px';
    panel.style.width = pw + 'px';
  }

  function addBtn(parent, cls, iconSVG, label, cb) {
    const btn = mkEl('button', 'it-btn it-btn-' + cls);
    btn.innerHTML = iconSVG + '<span>' + label + '</span>';
    btn.addEventListener('click', e => { e.stopPropagation(); cb(); });
    parent.appendChild(btn);
  }

  /* ── detect image source ── */
  function getImageSrc(el) {
    if (el.tagName === 'IMG') return el.currentSrc || el.src;
    if (el.tagName === 'PICTURE') {
      const img = el.querySelector('img');
      return img ? (img.currentSrc || img.src) : null;
    }
    const cs = window.getComputedStyle(el);
    const bg = cs.backgroundImage;
    if (bg && bg !== 'none') {
      const m = bg.match(/url\(["']?([^"')]+)["']?\)/);
      if (m) return m[1];
    }
    const child = el.querySelector('img');
    if (child) return child.currentSrc || child.src;
    return null;
  }

  /* ── detect video source — multi-strategy + network sniff ── */
  function getVideoSrc(el) {
    let v = null;
    if (el.tagName === 'VIDEO') v = el;
    if (!v) v = el.querySelector('video');
    if (!v) {
      let cur = el.parentElement;
      for (let i = 0; i < 8 && cur; i++) {
        const found = cur.querySelector('video');
        if (found) { v = found; break; }
        cur = cur.parentElement;
      }
    }
    if (!v) v = document.querySelector('video');

    // Strategy: sniff network for direct mp4/webm URLs
    const networkMp4 = sniffNetworkVideo();

    if (!v && !networkMp4) return null;

    const src = v ? (v.currentSrc || v.src || '') : '';

    // Direct file from <video> src
    if (src && !src.startsWith('blob:') && !src.includes('.m3u8')) {
      return { url: src, type: 'direct', hint: null, networkUrl: networkMp4 };
    }

    // Check <source> children for direct URLs
    if (v) {
      const sources = v.querySelectorAll('source');
      for (const s of sources) {
        const ssrc = s.src || s.getAttribute('src') || '';
        if (ssrc && !ssrc.startsWith('blob:') && !ssrc.includes('.m3u8')) {
          return { url: ssrc, type: 'direct', hint: null, networkUrl: networkMp4 };
        }
      }
    }

    // If we found a network mp4 even though video tag is blob
    if (networkMp4) {
      return { url: networkMp4, type: 'direct', hint: null, networkUrl: networkMp4 };
    }

    // HLS
    if (src.includes('.m3u8')) {
      return { url: src, type: 'hls', hint: null, networkUrl: null };
    }
    if (v) {
      const sources = v.querySelectorAll('source');
      for (const s of sources) {
        const ssrc = s.src || s.getAttribute('src') || '';
        if (ssrc.includes('.m3u8')) return { url: ssrc, type: 'hls', hint: null, networkUrl: null };
      }
    }

    // Blob/streaming — truly undownloadable directly
    return { url: null, type: 'blob', hint: null, networkUrl: null };
  }

  /* sniff performance entries for video file URLs */
  function sniffNetworkVideo() {
    try {
      const entries = performance.getEntriesByType('resource');
      // Prefer largest mp4/webm (highest quality)
      const videos = entries
        .filter(e => /\.(mp4|webm|mov)(\?|$)/i.test(e.name) && !e.name.startsWith('blob:'))
        .sort((a, b) => (b.encodedBodySize || 0) - (a.encodedBodySize || 0));
      return videos.length ? videos[0].name : null;
    } catch { return null; }
  }

  /* ── SVG icons ── */
  function copyIcon() {
    return '<svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  }
  function dlIcon() {
    return '<svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
  }
  function newTabIcon() {
    return '<svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>';
  }
  function vidIcon() {
    return '<svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>';
  }
  function colorIcon() {
    return '<svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 8v8M8 12h8"/></svg>';
  }
  function eyeIcon() {
    return '<svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
  }
  function fontIcon() {
    return '<svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><polyline points="4 7 4 4 20 4 20 7"/><line x1="9" y1="20" x2="15" y2="20"/><line x1="12" y1="4" x2="12" y2="20"/></svg>';
  }
  function fontStackIcon() {
    return '<svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="15" y2="12"/><line x1="3" y1="18" x2="18" y2="18"/></svg>';
  }
  function searchIcon() {
    return '<svg width="14" height="14" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';
  }

  /* ── messages from popup / background ── */
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type === 'ACTIVATE')   { activate();   sendResponse({ ok: true }); }
    if (msg.type === 'DEACTIVATE') { deactivate(); sendResponse({ ok: true }); }
    if (msg.type === 'STATUS')     { sendResponse({ active }); }
    if (msg.type === 'EYEDROP')    startEyedrop();
  });

})();
