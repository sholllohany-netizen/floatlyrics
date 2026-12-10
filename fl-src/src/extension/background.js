let activeTabId = null;
let activeUpdatedAt = 0;

chrome.tabs?.onRemoved?.addListener((tabId) => {
  if (tabId === activeTabId) {
    activeTabId = null;
    activeUpdatedAt = 0;
  }
});

chrome.runtime.onMessage.addListener((message, sender) => {
  if (!message || message.type !== 'state' || !message.payload) return;
  const tabId = sender && sender.tab ? sender.tab.id : null;
  const status = message.payload.status;
  const now = Date.now();
  if (tabId !== null) {
    if (status === 'Playing') {
      activeTabId = tabId;
      activeUpdatedAt = now;
    } else if (activeTabId !== null && activeTabId !== tabId && now - activeUpdatedAt < 10000) {
      // Ignore Paused updates from background tabs while another music tab is active.
      return;
    }
  }
  fetch('http://127.0.0.1:17821/state', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(message.payload),
  }).catch(() => {
    // FloatLyrics may not be running; retrying on the next content-script tick is enough.
  });
});
