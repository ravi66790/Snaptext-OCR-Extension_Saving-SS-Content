const captureBtn = document.getElementById('captureBtn');
const areaBtn = document.getElementById('areaBtn');
const copyBtn = document.getElementById('copyBtn');
const fastMode = document.getElementById('fastMode');
const exactMode = document.getElementById('exactMode');
const previewImage = document.getElementById('previewImage');
const emptyPreview = document.getElementById('emptyPreview');
const previewFrame = document.getElementById('previewFrame');
const selectionBox = document.getElementById('selectionBox');
const captureMeta = document.getElementById('captureMeta');
const openImageBtn = document.getElementById('openImageBtn');
const outputText = document.getElementById('outputText');
const summaryText = document.getElementById('summaryText');
const summaryMeta = document.getElementById('summaryMeta');
const charCount = document.getElementById('charCount');
const loader = document.getElementById('loader');
const copyBadge = document.getElementById('copyBadge');
const statusDot = document.getElementById('statusDot');
const statusText = document.getElementById('statusText');

const BLOCKED_URLS = ['chrome://', 'chrome-extension://', 'edge://', 'about:', 'devtools://'];
const OCR_LANGUAGE = 'eng';
const TESSERACT_BASE = chrome.runtime.getURL('vendor/tesseract/');

let currentImageUrl = '';
let currentText = '';
let activeTabId = null;
let lastScreenshotDownloadId = null;
let isWorking = false;
let isSelectingArea = false;
let selectionStart = null;
let aiSummarizerPromise = null;

document.addEventListener('DOMContentLoaded', initPopup);
captureBtn.addEventListener('click', () => captureAndExtract('full', getRecognitionMode()));
areaBtn.addEventListener('click', () => startPageAreaCapture());
copyBtn.addEventListener('click', () => copyExtractedText(true));
openImageBtn.addEventListener('click', openSavedScreenshot);
fastMode.addEventListener('change', saveRecognitionMode);
exactMode.addEventListener('change', saveRecognitionMode);
outputText.addEventListener('input', () => {
  currentText = outputText.value;
  updateCharCount(currentText);
  copyBtn.disabled = !currentText.trim();
});

async function initPopup() {
  await restoreRecognitionMode();
  const { snaptextPendingShortcutCapture } = await chrome.storage.local.get('snaptextPendingShortcutCapture');
  if (snaptextPendingShortcutCapture?.kind === 'full') {
    await chrome.storage.local.remove('snaptextPendingShortcutCapture');
    await captureAndExtract('full', snaptextPendingShortcutCapture.recognitionMode);
    return;
  }

  const handledPending = await processPendingAreaCapture();
  if (!handledPending) await restoreLastSession();
}

async function restoreLastSession() {
  try {
    const { snaptextLastCapture } = await chrome.storage.local.get('snaptextLastCapture');

    if (!snaptextLastCapture) {
      updateStatus('idle', 'Ready to capture the active tab.');
      setControlsDisabled(false);
      return;
    }

    const { imageUrl, text, capturedAt } = snaptextLastCapture;
    if (imageUrl) {
      currentImageUrl = imageUrl;
      setPreview(imageUrl);
      captureMeta.textContent = formatCaptureTime(capturedAt);
    }

    if (snaptextLastCapture.downloadId) {
      lastScreenshotDownloadId = snaptextLastCapture.downloadId;
      showSavedScreenshotAction(lastScreenshotDownloadId);
    }

    if (text) {
      setOutput(text);
      setSummary('Generating AI summary...');
      setSummary(await generateAiSummary(text));
      updateStatus('success', 'Previous extraction restored.');
      showCopyBadge();
    } else {
      updateStatus('idle', 'Ready to capture the active tab.');
    }
  } catch (error) {
    updateStatus('error', 'Could not restore the previous capture.');
  } finally {
    setControlsDisabled(false);
  }
}

async function startPageAreaCapture(recognitionMode = getRecognitionMode()) {
  if (isWorking) return;

  try {
    isWorking = true;
    prepareAiSummarizer();
    setControlsDisabled(true);
    hideCopyBadge();
    setOutput('');
    setSummary('');
    updateStatus('working', `Hiding popup. Select an area on the page (${recognitionMode} mode)...`);

    const response = await chrome.runtime.sendMessage({
      type: 'SNAPTEXT_START_AREA_CAPTURE',
      recognitionMode
    });
    if (!response?.ok) {
      throw new Error(response?.error || 'Could not start area capture.');
    }

    window.close();
  } catch (error) {
    updateStatus('error', getErrorMessage(error));
    isWorking = false;
    setControlsDisabled(false);
  }
}

async function processPendingAreaCapture() {
  const { snaptextPendingAreaCapture } = await chrome.storage.local.get('snaptextPendingAreaCapture');
  if (!snaptextPendingAreaCapture?.imageUrl || !snaptextPendingAreaCapture?.rect) return false;

  await chrome.storage.local.remove('snaptextPendingAreaCapture');
  await chrome.action.setBadgeText({ text: '' });

  try {
    activeTabId = snaptextPendingAreaCapture.tabId || null;
    await preparePageStatus(activeTabId);
    updateStatus('working', 'Area captured. Starting OCR...');

    const croppedImageUrl = await cropImageToPageRect(
      snaptextPendingAreaCapture.imageUrl,
      snaptextPendingAreaCapture.rect
    );

    currentImageUrl = croppedImageUrl;
    setPreview(croppedImageUrl);
    captureMeta.textContent = 'Area selected';
    saveScreenshotFile(croppedImageUrl);
    setOutput('');
    setSummary('');

    const recognitionMode = snaptextPendingAreaCapture.recognitionMode || getRecognitionMode();
    if (recognitionMode === 'fast' && snaptextPendingAreaCapture.selectedText) {
      await finishWithExtractedText(croppedImageUrl, snaptextPendingAreaCapture.selectedText, 'Fast text extraction complete.');
    } else {
      await processCapturedImage(croppedImageUrl, null, { forceOcr: true });
    }
  } catch (error) {
    updateStatus('error', getErrorMessage(error));
    setControlsDisabled(false);
  }

  return true;
}

async function captureAndExtract(mode = 'full', recognitionMode = getRecognitionMode()) {
  if (isWorking) return;

  try {
    isWorking = true;
    isSelectingArea = false;
    selectionStart = null;
    setControlsDisabled(true);
    hideCopyBadge();
    setOutput('');
    setSummary('');
    setLoader(mode === 'full');
    updateStatus('working', 'Capturing active visible tab...');
    prepareAiSummarizer();

    const tab = await getActiveTab();
    activeTabId = tab?.id || null;
    if (!tab || isBlockedUrl(tab.url || '')) {
      throw new Error('Open a normal web page before capturing.');
    }

    const response = await chrome.runtime.sendMessage({ type: 'SNAPTEXT_CAPTURE_VISIBLE_TAB' });
    if (!response?.ok || !response.imageUrl) {
      throw new Error(response?.error || 'Chrome did not return a screenshot.');
    }

    await preparePageStatus(activeTabId);
    updateStatus('working', 'Screenshot captured. Starting OCR...');

    currentImageUrl = response.imageUrl;
    setPreview(currentImageUrl);
    captureMeta.textContent = formatCaptureTime(Date.now());
    saveScreenshotFile(currentImageUrl);

    await processCapturedImage(currentImageUrl, activeTabId, {
      forceOcr: recognitionMode === 'exact'
    });
  } catch (error) {
    updateStatus('error', getErrorMessage(error));
    isWorking = false;
    isSelectingArea = false;
    setLoader(false);
    setControlsDisabled(false);
  }
}

async function processCapturedImage(imageUrl, tabId, options = {}) {
  try {
    isWorking = true;
    isSelectingArea = false;
    setControlsDisabled(true);
    setLoader(true);
    updateStatus('working', 'Screenshot captured. Extracting text...');

    const fastText = options.forceOcr ? '' : await extractVisiblePageText(tabId);
    const extractedText = fastText || await extractTextFromImage(imageUrl, tabId);
    const cleanText = normalizeText(extractedText);

    if (!cleanText) {
      await copyImageToClipboard(imageUrl);
      throw new Error('No readable text was found. Screenshot image copied instead.');
    }

    await finishWithExtractedText(imageUrl, cleanText, fastText ? 'Fast text extraction complete.' : 'OCR extraction complete.');
  } catch (error) {
    updateStatus('error', getErrorMessage(error));
  } finally {
    isWorking = false;
    isSelectingArea = false;
    setLoader(false);
    setControlsDisabled(false);
    previewFrame.classList.remove('is-selecting');
    selectionBox.hidden = true;
  }
}

async function finishWithExtractedText(imageUrl, text, successMessage) {
  const cleanText = normalizeText(text);
  setOutput(cleanText);
  setSummary('Generating AI summary...');
  setSummary(await generateAiSummary(cleanText));
  updateStatus('working', 'Text extracted. Copying to clipboard...');
  const copiedImage = await copyExtractedText(false);

  await chrome.storage.local.set({
    snaptextLastCapture: {
      imageUrl,
      text: currentText,
      capturedAt: Date.now(),
      downloadId: lastScreenshotDownloadId
    }
  });

  updateStatus('success', copiedImage
    ? `${successMessage} Text and screenshot copied to clipboard.`
    : `${successMessage} Text copied; screenshot was not added.`);
  showCopyBadge();
}

async function saveScreenshotFile(imageUrl) {
  if (!imageUrl) return;

  try {
    const fileName = `snaptext-screenshot-${formatDateForFileName(Date.now())}.png`;
    const downloadId = await new Promise((resolve, reject) => {
      chrome.downloads.download({ url: imageUrl, filename: fileName, conflictAction: 'uniquify' }, (id) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        resolve(id);
      });
    });

    lastScreenshotDownloadId = downloadId;
    showSavedScreenshotAction(downloadId);
  } catch (error) {
    console.warn('Screenshot save failed:', error);
  }
}

function openSavedScreenshot() {
  if (typeof lastScreenshotDownloadId !== 'number') return;
  chrome.downloads.open(lastScreenshotDownloadId);
}

function showSavedScreenshotAction(downloadId) {
  if (!openImageBtn) return;
  openImageBtn.hidden = false;
  openImageBtn.disabled = false;

  if (!captureMeta.textContent.includes('Screenshot saved')) {
    captureMeta.textContent = `${captureMeta.textContent || 'Captured'} · Screenshot saved`;
  }
}

function formatDateForFileName(timestamp) {
  return new Date(timestamp)
    .toISOString()
    .replace(/[:.]/g, '-')
    .replace('T', '_')
    .slice(0, 19);
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function extractTextFromImage(imageUrl, tabId) {
  if (!window.Tesseract?.recognize) {
    return extractVisiblePageText(tabId);
  }

  try {
    const optimizedImageUrl = await optimizeImageForOcr(imageUrl);
    const result = await window.Tesseract.recognize(optimizedImageUrl, OCR_LANGUAGE, {
      workerPath: `${TESSERACT_BASE}worker.min.js`,
      workerBlobURL: false,
      corePath: TESSERACT_BASE,
      langPath: TESSERACT_BASE,
      gzip: true,
      cacheMethod: 'none',
      tessedit_pageseg_mode: '6',
      logger: handleOcrProgress
    });

    return result?.data?.text || '';
  } catch (error) {
    updateStatus('working', 'OCR was blocked. Reading visible page text...');
    return extractVisiblePageText(tabId);
  }
}

async function extractVisiblePageText(tabId) {
    if (!tabId) return '';

  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          const text = node.nodeValue.replace(/\s+/g, ' ').trim();
          if (!text) return NodeFilter.FILTER_REJECT;

          const parent = node.parentElement;
          if (!parent) return NodeFilter.FILTER_REJECT;

          const style = window.getComputedStyle(parent);
          const rect = parent.getBoundingClientRect();
          const isVisible =
            style.visibility !== 'hidden' &&
            style.display !== 'none' &&
            Number(style.opacity) !== 0 &&
            rect.bottom > 0 &&
            rect.right > 0 &&
            rect.top < window.innerHeight &&
            rect.left < window.innerWidth;

          return isVisible ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
        }
      });

      const chunks = [];
      while (walker.nextNode()) {
        chunks.push(walker.currentNode.nodeValue.replace(/\s+/g, ' ').trim());
      }

      return chunks.join('\n');
    }
  });

  return result?.result || '';
}

function enableAreaSelection() {
  isWorking = false;
  isSelectingArea = true;
  setLoader(false);
  captureBtn.disabled = true;
  areaBtn.disabled = true;
  copyBtn.disabled = true;
  selectionBox.hidden = true;
  previewFrame.classList.add('is-selecting');
  updateStatus('working', 'Drag on the preview to select the exact area.');
}

function beginAreaSelection(event) {
  if (!isSelectingArea || !currentImageUrl) return;

  event.preventDefault();
  previewFrame.setPointerCapture(event.pointerId);
  const point = getFramePoint(event);
  selectionStart = point;
  drawSelection(point.x, point.y, 0, 0);
  selectionBox.hidden = false;
}

function updateAreaSelection(event) {
  if (!isSelectingArea || !selectionStart) return;

  const point = getFramePoint(event);
  const rect = normalizeSelection(selectionStart, point);
  drawSelection(rect.x, rect.y, rect.width, rect.height);
}

async function finishAreaSelection(event) {
  if (!isSelectingArea || !selectionStart) return;

  const point = getFramePoint(event);
  const rect = normalizeSelection(selectionStart, point);
  selectionStart = null;

  if (rect.width < 12 || rect.height < 12) {
    selectionBox.hidden = true;
    updateStatus('error', 'Selected area is too small. Try a larger region.');
    return;
  }

  try {
    updateStatus('working', 'Cropping selected area...');
    setControlsDisabled(true);
    const croppedImageUrl = await cropImageToSelection(currentImageUrl, rect);
    currentImageUrl = croppedImageUrl;
    setPreview(croppedImageUrl);
    captureMeta.textContent = 'Area selected';
    saveScreenshotFile(croppedImageUrl);
    await processCapturedImage(croppedImageUrl, activeTabId);
  } catch (error) {
    updateStatus('error', getErrorMessage(error));
    isWorking = false;
    isSelectingArea = false;
    setControlsDisabled(false);
  } finally {
    previewFrame.classList.remove('is-selecting');
    selectionBox.hidden = true;
  }
}

function cancelAreaSelection() {
  selectionStart = null;
  selectionBox.hidden = true;
}

function getFramePoint(event) {
  const frameRect = previewFrame.getBoundingClientRect();
  return {
    x: Math.max(0, Math.min(frameRect.width, event.clientX - frameRect.left)),
    y: Math.max(0, Math.min(frameRect.height, event.clientY - frameRect.top))
  };
}

function normalizeSelection(start, end) {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(start.x - end.x),
    height: Math.abs(start.y - end.y)
  };
}

function drawSelection(x, y, width, height) {
  Object.assign(selectionBox.style, {
    left: `${x}px`,
    top: `${y}px`,
    width: `${width}px`,
    height: `${height}px`
  });
}

async function cropImageToSelection(imageUrl, selection) {
  const image = await loadImage(imageUrl);
  const frameRect = previewFrame.getBoundingClientRect();
  const rendered = getContainedImageRect(image, frameRect);

  const x1 = Math.max(rendered.x, selection.x);
  const y1 = Math.max(rendered.y, selection.y);
  const x2 = Math.min(rendered.x + rendered.width, selection.x + selection.width);
  const y2 = Math.min(rendered.y + rendered.height, selection.y + selection.height);

  if (x2 <= x1 || y2 <= y1) {
    throw new Error('Selection missed the screenshot. Drag inside the preview image.');
  }

  const scaleX = image.naturalWidth / rendered.width;
  const scaleY = image.naturalHeight / rendered.height;
  const sourceX = Math.round((x1 - rendered.x) * scaleX);
  const sourceY = Math.round((y1 - rendered.y) * scaleY);
  const sourceWidth = Math.round((x2 - x1) * scaleX);
  const sourceHeight = Math.round((y2 - y1) * scaleY);

  const canvas = document.createElement('canvas');
  canvas.width = sourceWidth;
  canvas.height = sourceHeight;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, sourceWidth, sourceHeight);

  return canvas.toDataURL('image/png');
}

async function optimizeImageForOcr(imageUrl) {
  const image = await loadImage(imageUrl);
  const maxWidth = 1600;
  const minWidth = 900;
  const scale = image.naturalWidth > maxWidth
    ? maxWidth / image.naturalWidth
    : image.naturalWidth < minWidth
      ? minWidth / image.naturalWidth
      : 1;
  const width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = Math.max(1, Math.round(image.naturalHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0, width, height);

  const imageData = context.getImageData(0, 0, width, height);
  const data = imageData.data;

  for (let index = 0; index < data.length; index += 4) {
    const gray = data[index] * 0.299 + data[index + 1] * 0.587 + data[index + 2] * 0.114;
    const contrasted = gray < 180 ? Math.max(0, gray - 24) : Math.min(255, gray + 18);
    data[index] = contrasted;
    data[index + 1] = contrasted;
    data[index + 2] = contrasted;
    data[index + 3] = 255;
  }

  context.putImageData(imageData, 0, 0);
  return canvas.toDataURL('image/png');
}

async function cropImageToPageRect(imageUrl, rect) {
  const image = await loadImage(imageUrl);
  const dpr = rect.devicePixelRatio || 1;
  const sourceX = Math.max(0, Math.round(rect.x * dpr));
  const sourceY = Math.max(0, Math.round(rect.y * dpr));
  const sourceWidth = Math.min(image.naturalWidth - sourceX, Math.round(rect.width * dpr));
  const sourceHeight = Math.min(image.naturalHeight - sourceY, Math.round(rect.height * dpr));

  if (sourceWidth <= 0 || sourceHeight <= 0) {
    throw new Error('Selected area could not be cropped.');
  }

  const canvas = document.createElement('canvas');
  canvas.width = sourceWidth;
  canvas.height = sourceHeight;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, sourceWidth, sourceHeight);

  return canvas.toDataURL('image/png');
}

function getContainedImageRect(image, frameRect) {
  const imageRatio = image.naturalWidth / image.naturalHeight;
  const frameRatio = frameRect.width / frameRect.height;

  if (imageRatio > frameRatio) {
    const width = frameRect.width;
    const height = width / imageRatio;
    return { x: 0, y: (frameRect.height - height) / 2, width, height };
  }

  const height = frameRect.height;
  const width = height * imageRatio;
  return { x: (frameRect.width - width) / 2, y: 0, width, height };
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not load screenshot for cropping.'));
    image.src = src;
  });
}

function handleOcrProgress(event) {
  if (!event?.status) return;

  if (event.status === 'recognizing text') {
    const percent = Math.max(1, Math.min(99, Math.round((event.progress || 0) * 100)));
    updateStatus('working', `Recognizing text... ${percent}%`, percent);
    return;
  }

  if (event.status === 'loading language traineddata') {
    updateStatus('working', 'Loading OCR language data...');
  }
}

async function copyExtractedText(isManual) {
  if (!currentText.trim()) {
    if (isManual) updateStatus('error', 'There is no extracted text to copy yet.');
    return;
  }

  try {
    const copiedImage = await copyTextAndImageToClipboard(currentText, currentImageUrl);
    showCopyBadge();
    if (isManual) {
      updateStatus('success', copiedImage
        ? 'Text and screenshot copied to clipboard again.'
        : 'Text copied; screenshot could not be added to the clipboard.');
    }
    return copiedImage;
  } catch (error) {
    outputText.focus();
    outputText.select();
    throw new Error('Clipboard access was blocked. Select the text and press Ctrl+C.');
  }
}

async function copyTextAndImageToClipboard(text, imageUrl) {
  if (!navigator.clipboard) {
    throw new Error('Clipboard access is unavailable in this browser context.');
  }

  if (!imageUrl || !navigator.clipboard.write || !window.ClipboardItem) {
    await navigator.clipboard.writeText(text);
    return false;
  }

  const response = await fetch(imageUrl);
  if (!response.ok) throw new Error('Could not read the screenshot for clipboard copying.');

  const imageBlob = await response.blob();
  await navigator.clipboard.write([
    new ClipboardItem({
      'text/plain': new Blob([text], { type: 'text/plain' }),
      'image/png': imageBlob
    })
  ]);
  return true;
}

async function copyImageToClipboard(imageUrl) {
  if (!navigator.clipboard?.write || !window.ClipboardItem) return;

  const response = await fetch(imageUrl);
  if (!response.ok) throw new Error('Could not read the screenshot for clipboard copying.');
  const blob = await response.blob();
  await navigator.clipboard.write([
    new ClipboardItem({
      [blob.type]: blob
    })
  ]);
}

function setPreview(imageUrl) {
  previewImage.src = imageUrl;
  previewImage.classList.add('is-visible');
  emptyPreview.hidden = true;
}

function setOutput(text) {
  currentText = text;
  outputText.value = text;
  updateCharCount(text);
  copyBtn.disabled = !text.trim();
}

function setSummary(text) {
  const cleanSummary = text.trim();
  summaryText.textContent = cleanSummary || 'A short smart summary will appear here after extraction.';
  summaryText.classList.toggle('is-empty', !cleanSummary);
  summaryMeta.textContent = cleanSummary ? `${cleanSummary.split(/\s+/).length} words` : 'Waiting';
}

function updateCharCount(text) {
  charCount.textContent = `${text.length} ${text.length === 1 ? 'character' : 'characters'}`;
}

function setLoader(visible) {
  loader.hidden = !visible;
  outputText.classList.toggle('is-processing', visible);
}

function setControlsDisabled(disabled) {
  captureBtn.disabled = disabled;
  areaBtn.disabled = disabled;
  fastMode.disabled = disabled;
  exactMode.disabled = disabled;
  copyBtn.disabled = disabled || !currentText.trim();
}

function updateStatus(type, message, progress = null) {
  statusDot.className = `status-dot ${type}`;
  statusText.textContent = message;
  notifyPageStatus(type, message, progress);
}

function showCopyBadge() {
  copyBadge.classList.add('is-visible');
  window.clearTimeout(showCopyBadge.timeoutId);
  showCopyBadge.timeoutId = window.setTimeout(() => {
    copyBadge.classList.remove('is-visible');
  }, 3200);
}

function hideCopyBadge() {
  copyBadge.classList.remove('is-visible');
}

async function saveScreenshotFile(imageUrl) {
  if (!imageUrl) return;

  try {
    const fileName = `snaptext-screenshot-${formatDateForFileName(Date.now())}.png`;
    const downloadId = await new Promise((resolve, reject) => {
      chrome.downloads.download({ url: imageUrl, filename: fileName, conflictAction: 'uniquify' }, (id) => {
        if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
        resolve(id);
      });
    });

    lastScreenshotDownloadId = downloadId;
    showSavedScreenshotAction(downloadId);
  } catch (error) {
    console.warn('Screenshot save failed:', error);
  }
}

function openSavedScreenshot() {
  if (typeof lastScreenshotDownloadId !== 'number') return;
  chrome.downloads.open(lastScreenshotDownloadId);
}

function showSavedScreenshotAction(downloadId) {
  if (!openImageBtn) return;
  openImageBtn.hidden = false;
  openImageBtn.disabled = false;
  captureMeta.textContent = `${captureMeta.textContent || 'Captured'} · Screenshot saved`;
}

function formatDateForFileName(timestamp) {
  return new Date(timestamp)
    .toISOString()
    .replace(/[:.]/g, '-')
    .replace('T', '_')
    .slice(0, 19);
}

function normalizeText(text) {
  return text
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function generateAiSummary(text) {
  const normalized = normalizeText(text);
  if (!normalized) return '';

  try {
    const aiSummary = await summarizeWithBuiltInAi(normalized);
    if (aiSummary) return aiSummary;
  } finally {
    disposeAiSummarizer();
  }

  const localSummary = generateLocalSummary(normalized);
  return `Chrome AI unavailable; local summary used.\n\n${localSummary}`;
}

async function summarizeWithBuiltInAi(text) {
  if (!('Summarizer' in self)) return '';

  const summarizer = await prepareAiSummarizer();
  if (!summarizer) return '';

  try {
    const summary = await summarizer.summarize(limitSummaryInput(text), {
      context: 'The user wants an actual generated summary, not copied opening, middle, or ending lines.'
    });

    return normalizeText(summary || '');
  } catch (error) {
    return '';
  }
}

function prepareAiSummarizer() {
  if (!('Summarizer' in self)) return null;
  if (aiSummarizerPromise) return aiSummarizerPromise;

  const options = {
    type: 'tldr',
    format: 'plain-text',
    length: 'medium',
    sharedContext: 'Summarize OCR extracted screen text. Write new concise summary text, not copied sentences.',
    expectedInputLanguages: ['en', 'hi'],
    outputLanguage: 'en',
    expectedContextLanguages: ['en']
  };

  aiSummarizerPromise = (async () => {
    const availability = await Summarizer.availability(options);
    if (availability === 'unavailable') return null;

    updateStatus(
      'working',
      availability === 'downloadable'
        ? 'Downloading Chrome AI model for summary...'
        : 'Generating AI summary...'
    );

    const summarizer = await Summarizer.create({
      ...options,
      monitor(monitor) {
        monitor.addEventListener('downloadprogress', (event) => {
          const percent = Math.max(1, Math.min(99, Math.round((event.loaded || 0) * 100)));
          updateStatus('working', `Downloading Chrome AI model... ${percent}%`, percent);
        });
      }
    });

    return summarizer;
  })().catch(() => {
    aiSummarizerPromise = null;
    return null;
  });

  return aiSummarizerPromise;
}

function disposeAiSummarizer() {
  const summarizerPromise = aiSummarizerPromise;
  aiSummarizerPromise = null;

  if (!summarizerPromise) return;

  summarizerPromise.then((summarizer) => {
    try {
      summarizer?.destroy?.();
    } catch (error) {
      // Chrome may already have released the session.
    }
  });
}

function limitSummaryInput(text) {
  const maxChars = 12000;
  if (text.length <= maxChars) return text;

  return `${text.slice(0, 7000)}\n\n${text.slice(-5000)}`;
}

function generateLocalSummary(text) {
  const normalized = normalizeText(text);
  if (!normalized) return '';

  const stopWords = new Set([
    'about', 'after', 'again', 'also', 'and', 'are', 'because', 'been', 'being', 'but',
    'can', 'could', 'did', 'does', 'for', 'from', 'had', 'has', 'have', 'her', 'his',
    'into', 'its', 'more', 'not', 'our', 'out', 'over', 'she', 'that', 'the', 'their',
    'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'was', 'were',
    'what', 'when', 'where', 'which', 'while', 'who', 'will', 'with', 'would', 'you',
    'your', 'click', 'login', 'sign', 'menu', 'home', 'search', 'subscribe', 'share',
    'privacy', 'terms', 'cookie', 'cookies', 'copyright', 'reserved'
  ]);

  const candidates = splitIntoSummaryUnits(normalized)
    .map((sentence) => cleanSummarySentence(sentence))
    .filter((sentence, index, sentences) =>
      sentence.length >= 28 &&
      sentence.length <= 260 &&
      !isBoilerplateSentence(sentence) &&
      sentences.indexOf(sentence) === index
    );

  if (candidates.length === 0) {
    return compactSummaryText(normalized, 280);
  }

  const frequencies = new Map();
  candidates.forEach((sentence) => {
    getSummaryWords(sentence, stopWords)
      .forEach((word) => frequencies.set(word, (frequencies.get(word) || 0) + 1));
  });

  const ranked = candidates
    .map((sentence, index) => {
      const words = getSummaryWords(sentence, stopWords);
      const uniqueWords = new Set(words);
      const keywordScore = words.reduce((sum, word) => sum + Math.min(4, frequencies.get(word) || 0), 0);
      const densityScore = keywordScore / Math.sqrt(words.length || 1);
      const detailScore = /(\d|%|\$|rs\.?|because|therefore|however|includes?|shows?|means?|causes?|results?)/i.test(sentence) ? 1.15 : 1;
      const lengthPenalty = sentence.length > 190 ? 0.82 : 1;

      return {
        sentence,
        index,
        score: (densityScore + uniqueWords.size * 0.55) * detailScore * lengthPenalty
      };
    })
    .sort((a, b) => b.score - a.score)
    .reduce((picked, item) => {
      if (picked.length >= 3) return picked;
      const isDuplicateIdea = picked.some((existing) => sentenceSimilarity(existing.sentence, item.sentence, stopWords) > 0.48);
      return isDuplicateIdea ? picked : [...picked, item];
    }, []);

  const focusTerms = [...frequencies.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, 4)
    .map(([word]) => word);

  const details = ranked
    .sort((a, b) => a.index - b.index)
    .map((item) => compactSummaryText(item.sentence, 145))
    .filter(Boolean);

  if (details.length === 1) {
    return compactSummaryText(details[0], 220);
  }

  const focus = focusTerms.length
    ? `Main topic: ${titleCaseWords(focusTerms.join(', '))}.`
    : 'Main topic: extracted content.';

  return `${focus} Key points: ${details.join(' ')}`;
}

function splitIntoSummaryUnits(text) {
  const withSentenceBreaks = text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((part) => part.replace(/\s+/g, ' '))
    .map((part) => part.trim())
    .filter(Boolean);

  if (withSentenceBreaks.length > 1) return withSentenceBreaks;

  return text
    .split(/[,;|-]\s+|\s{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function cleanSummarySentence(sentence) {
  return sentence
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\b\S+@\S+\.\S+\b/g, '')
    .replace(/\s+/g, ' ')
    .replace(/^[^\w\d]+|[^\w\d.!?%]+$/g, '')
    .trim();
}

function isBoilerplateSentence(sentence) {
  const lower = sentence.toLowerCase();
  const shortWords = lower.split(/\s+/).length <= 4;
  return shortWords || [
    'accept cookies',
    'all rights reserved',
    'click here',
    'follow us',
    'read more',
    'sign in',
    'subscribe now'
  ].some((phrase) => lower.includes(phrase));
}

function getSummaryWords(sentence, stopWords) {
  return sentence
    .toLowerCase()
    .match(/[a-z0-9]{3,}/g)
    ?.filter((word) => !stopWords.has(word))
    .filter((word) => !/^\d+$/.test(word))
    || [];
}

function sentenceSimilarity(first, second, stopWords) {
  const firstWords = new Set(getSummaryWords(first, stopWords));
  const secondWords = new Set(getSummaryWords(second, stopWords));
  if (!firstWords.size || !secondWords.size) return 0;

  const overlap = [...firstWords].filter((word) => secondWords.has(word)).length;
  return overlap / Math.min(firstWords.size, secondWords.size);
}

function compactSummaryText(text, maxLength) {
  const compact = cleanSummarySentence(text);
  if (compact.length <= maxLength) return compact;

  const trimmed = compact.slice(0, maxLength + 1);
  const lastBreak = Math.max(trimmed.lastIndexOf('.'), trimmed.lastIndexOf(','), trimmed.lastIndexOf(' '));
  return `${trimmed.slice(0, Math.max(60, lastBreak)).trim()}...`;
}

function titleCaseWords(text) {
  return text.replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

function isBlockedUrl(url) {
  return BLOCKED_URLS.some((prefix) => url.startsWith(prefix));
}

function formatCaptureTime(timestamp) {
  if (!timestamp) return 'Captured';
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit'
  }).format(new Date(timestamp));
}

function getErrorMessage(error) {
  if (error?.message) return error.message;
  if (typeof error === 'string') return error;

  try {
    return JSON.stringify(error);
  } catch (jsonError) {
    return 'Something went wrong while processing.';
  }
}

async function preparePageStatus(tabId) {
  if (!tabId) return;

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js']
    });

    await chrome.scripting.insertCSS({
      target: { tabId },
      files: ['content.css']
    });
  } catch (error) {
    // Some pages block content scripts; the popup remains the fallback UI.
  }
}

function notifyPageStatus(type, message, progress = null) {
  if (!activeTabId) return;

  if (type === 'idle') {
    chrome.tabs.sendMessage(activeTabId, { type: 'SNAPTEXT_HIDE_STATUS' }).catch(() => {});
    return;
  }

  const status = type === 'success' || type === 'error' ? type : 'working';
  const title = {
    working: 'SnapText is processing',
    success: 'SnapText complete',
    error: 'SnapText needs attention'
  }[status];

  chrome.tabs.sendMessage(activeTabId, {
    type: 'SNAPTEXT_SHOW_STATUS',
    status,
    title,
    detail: message,
    progress
  }).catch(() => {});
}

async function restoreRecognitionMode() {
  const { snaptextRecognitionMode } = await chrome.storage.local.get('snaptextRecognitionMode');
  const mode = snaptextRecognitionMode === 'exact' ? 'exact' : 'fast';
  fastMode.checked = mode === 'fast';
  exactMode.checked = mode === 'exact';
}

async function saveRecognitionMode() {
  await chrome.storage.local.set({ snaptextRecognitionMode: getRecognitionMode() });
  updateStatus('idle', `${getRecognitionMode() === 'fast' ? 'Fast' : 'Exact'} recognition mode selected.`);
}

function getRecognitionMode() {
  return exactMode.checked ? 'exact' : 'fast';
}
