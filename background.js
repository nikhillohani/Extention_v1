/* ============================================================
   Inspect Tool — Background Service Worker v3
   Handles downloads (bypasses CORS), badge, messaging
   ============================================================ */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  /* ── DOWNLOAD via service worker fetch → blob → chrome.downloads ── */
  if (msg.type === 'DOWNLOAD') {
    const { url, name } = msg;

    // chrome.downloads.download can download directly from URL —
    // the service worker has host_permissions so CORS is not an issue.
    chrome.downloads.download(
      { url, filename: sanitizeName(name), saveAs: false, conflictAction: 'uniquify' },
      (downloadId) => {
        if (chrome.runtime.lastError || downloadId === undefined) {
          // Fallback: fetch as blob then create object URL
          fetchAsBlob(url, name, sendResponse);
        } else {
          sendResponse({ ok: true, downloadId });
        }
      }
    );
    return true; // keep channel open for async sendResponse
  }

  /* ── TOAST relay ── */
  if (msg.type === 'TOAST') {
    if (sender.tab?.id) {
      chrome.action.setBadgeText({ text: '●', tabId: sender.tab.id });
      chrome.action.setBadgeBackgroundColor({ color: '#34d399', tabId: sender.tab.id });
      setTimeout(() => chrome.action.setBadgeText({ text: '', tabId: sender.tab.id }), 1500);
    }
  }

  if (msg.type === 'DEACTIVATE') {
    if (sender.tab?.id) chrome.action.setBadgeText({ text: '', tabId: sender.tab.id });
  }

  if (msg.type === 'COLOR_PICKED') {
    // future: store color history
  }
});

/* fetch as blob then trigger download via object URL */
async function fetchAsBlob(url, name, sendResponse) {
  try {
    const resp = await fetch(url);
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const blob   = await resp.blob();
    const reader = new FileReader();
    reader.onloadend = () => {
      // Use data URL as download source
      chrome.downloads.download(
        { url: reader.result, filename: sanitizeName(name), saveAs: false },
        (id) => {
          if (chrome.runtime.lastError || id === undefined) {
            sendResponse({ ok: false });
          } else {
            sendResponse({ ok: true, downloadId: id });
          }
        }
      );
    };
    reader.readAsDataURL(blob);
  } catch {
    sendResponse({ ok: false });
  }
}

function sanitizeName(name) {
  // Remove path separators and invalid chars
  return (name || 'download').replace(/[/\\:*?"<>|]/g, '_').slice(0, 200);
}

/* Update badge on tab switch */
chrome.tabs.onActivated.addListener(({ tabId }) => {
  chrome.tabs.sendMessage(tabId, { type: 'STATUS' }, (reply) => {
    if (chrome.runtime.lastError) return;
    if (reply?.active) {
      chrome.action.setBadgeText({ text: 'ON', tabId });
      chrome.action.setBadgeBackgroundColor({ color: '#5b8def', tabId });
    } else {
      chrome.action.setBadgeText({ text: '', tabId });
    }
  });
});
