chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'SNAPTEXT_CAPTURE_VISIBLE_TAB') {
    captureVisibleTab()
      .then((imageUrl) => sendResponse({ ok: true, imageUrl }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));

    return true;
  }

  if (message?.type === 'SNAPTEXT_START_AREA_CAPTURE') {
    startAreaCapture(message.recognitionMode)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));

    return true;
  }

  if (message?.type === 'SNAPTEXT_AREA_SELECTED') {
    finishAreaCapture(message.rect, message.selectedText, sender.tab, message.recognitionMode)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message }));

    return true;
  }

  return false;
});

chrome.commands.onCommand.addListener((command) => {
  const shortcutActions = {
    'capture-full-fast': { kind: 'full', recognitionMode: 'fast' },
    'capture-full-exact': { kind: 'full', recognitionMode: 'exact' },
    'capture-area-fast': { kind: 'area', recognitionMode: 'fast' },
    'capture-area-exact': { kind: 'area', recognitionMode: 'exact' }
  };
  const action = shortcutActions[command];
  if (!action) return;

  const operation = action.kind === 'area'
    ? startAreaCapture(action.recognitionMode)
    : startFullCaptureFromShortcut(action.recognitionMode);

  operation.catch((error) => showShortcutError(error));
});

async function captureVisibleTab(windowId) {
  const targetWindowId = typeof windowId === 'number'
    ? windowId
    : (await getActiveTab()).windowId;

  return chrome.tabs.captureVisibleTab(targetWindowId, {
    format: 'png',
    quality: 100
  });
}

async function startFullCaptureFromShortcut(recognitionMode) {
  const tab = await getActiveTab();
  assertNormalTab(tab);

  await chrome.storage.local.set({
    snaptextPendingShortcutCapture: {
      kind: 'full',
      recognitionMode,
      requestedAt: Date.now()
    }
  });

  const opened = await openPopupBestEffort();
  if (!opened) {
    throw new Error('Could not open SnapText. Open its popup once, then try the shortcut again.');
  }
}

async function startAreaCapture(recognitionMode = 'fast') {
  const tab = await getActiveTab();

  assertNormalTab(tab);

  await injectContentAssets(tab.id);

  await chrome.tabs.sendMessage(tab.id, {
    type: 'SNAPTEXT_BEGIN_AREA_SELECT',
    recognitionMode: normalizeRecognitionMode(recognitionMode)
  });
}

async function finishAreaCapture(rect, selectedText, tab, recognitionMode = 'fast') {
  if (!tab || typeof tab.windowId !== 'number') {
    throw new Error('The selected tab is no longer available.');
  }

  if (!rect || rect.width < 8 || rect.height < 8) {
    throw new Error('Selected area is too small.');
  }

  await wait(120);
  const imageUrl = await captureVisibleTab(tab.windowId);

  await sendPageStatus(tab.id, {
    status: 'working',
    title: 'Area captured',
    detail: 'Preparing OCR...'
  });

  await chrome.storage.local.set({
    snaptextPendingAreaCapture: {
      imageUrl,
      rect,
      selectedText: normalizeText(selectedText || ''),
      recognitionMode: normalizeRecognitionMode(recognitionMode),
      tabId: tab.id,
      capturedAt: Date.now()
    }
  });

  await chrome.action.setBadgeText({ text: 'OCR' });
  await chrome.action.setBadgeBackgroundColor({ color: '#23c7d9' });
  await openPopupBestEffort();
}

async function injectContentAssets(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content.js']
  });

  await chrome.scripting.insertCSS({
    target: { tabId },
    files: ['content.css']
  });
}

async function sendPageStatus(tabId, status) {
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: 'SNAPTEXT_SHOW_STATUS',
      ...status
    });
  } catch (error) {
    // The popup will still show progress if the page is no longer reachable.
  }
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab || typeof tab.id !== 'number' || typeof tab.windowId !== 'number') {
    throw new Error('No active tab was found.');
  }

  return tab;
}

function assertNormalTab(tab) {
  const blockedUrls = ['chrome://', 'chrome-extension://', 'edge://', 'about:', 'devtools://'];
  if (blockedUrls.some((prefix) => (tab.url || '').startsWith(prefix))) {
    throw new Error('Open a normal web page before capturing.');
  }
}

async function openPopupBestEffort() {
  if (!chrome.action.openPopup) return false;

  try {
    await chrome.action.openPopup();
    return true;
  } catch (error) {
    return false;
  }
}

async function showShortcutError(error) {
  console.error('SnapText shortcut failed:', error);
  await chrome.action.setBadgeText({ text: '!' });
  await chrome.action.setBadgeBackgroundColor({ color: '#d93025' });

  try {
    const tab = await getActiveTab();
    await sendPageStatus(tab.id, {
      status: 'error',
      title: 'SnapText shortcut failed',
      detail: error.message || 'Could not start capture.'
    });
  } catch (statusError) {
    console.error('Could not show shortcut error:', statusError);
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeRecognitionMode(mode) {
  return mode === 'exact' ? 'exact' : 'fast';
}

function normalizeText(text) {
  return text
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
