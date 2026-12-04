(() => {
  if (window.__snapTextAreaCaptureLoaded) return;
  window.__snapTextAreaCaptureLoaded = true;

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'SNAPTEXT_BEGIN_AREA_SELECT') {
      startAreaSelection(message.recognitionMode);
    }

    if (message?.type === 'SNAPTEXT_SHOW_STATUS') {
      showStatus(message);
    }

    if (message?.type === 'SNAPTEXT_HIDE_STATUS') {
      hideStatus();
    }
  });

  function startAreaSelection(recognitionMode = 'fast') {
    if (document.getElementById('__snaptext_area_overlay')) return;

    const overlay = document.createElement('div');
    overlay.id = '__snaptext_area_overlay';

    const bar = document.createElement('div');
    bar.className = '__snaptext_bar';
    bar.textContent = 'SnapText: drag over the content area to capture. Press Esc to cancel.';

    const selection = document.createElement('div');
    selection.className = '__snaptext_selection';

    overlay.append(bar, selection);
    document.documentElement.appendChild(overlay);

    let start = null;

    overlay.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      overlay.setPointerCapture(event.pointerId);
      start = clampPoint(event.clientX, event.clientY);
      drawSelection(selection, start.x, start.y, 0, 0);
      selection.hidden = false;
    });

    overlay.addEventListener('pointermove', (event) => {
      if (!start) return;

      const end = clampPoint(event.clientX, event.clientY);
      const rect = normalizeRect(start, end);
      drawSelection(selection, rect.x, rect.y, rect.width, rect.height);
    });

    overlay.addEventListener('pointerup', async (event) => {
      if (!start) return;

      const end = clampPoint(event.clientX, event.clientY);
      const rect = normalizeRect(start, end);
      start = null;

      if (rect.width < 12 || rect.height < 12) {
        selection.hidden = true;
        bar.textContent = 'Selection is too small. Drag a larger area.';
        return;
      }

      overlay.style.display = 'none';

      chrome.runtime.sendMessage({
        type: 'SNAPTEXT_AREA_SELECTED',
        rect: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          devicePixelRatio: window.devicePixelRatio || 1
        },
        selectedText: getVisibleTextInRect(rect),
        recognitionMode
      });

      cleanup();
    });

    const onKeyDown = (event) => {
      if (event.key === 'Escape') cleanup();
    };

    document.addEventListener('keydown', onKeyDown);

    function cleanup() {
      document.removeEventListener('keydown', onKeyDown);
      overlay.remove();
    }
  }

  function clampPoint(clientX, clientY) {
    return {
      x: Math.max(0, Math.min(window.innerWidth, clientX)),
      y: Math.max(0, Math.min(window.innerHeight, clientY))
    };
  }

  function normalizeRect(start, end) {
    return {
      x: Math.min(start.x, end.x),
      y: Math.min(start.y, end.y),
      width: Math.abs(start.x - end.x),
      height: Math.abs(start.y - end.y)
    };
  }

  function drawSelection(selection, x, y, width, height) {
    Object.assign(selection.style, {
      left: `${x}px`,
      top: `${y}px`,
      width: `${width}px`,
      height: `${height}px`
    });
  }

  function getVisibleTextInRect(selectionRect) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;

        const element = node.parentElement;
        if (!element || element.closest('#__snaptext_area_overlay, #__snaptext_status_panel')) {
          return NodeFilter.FILTER_REJECT;
        }

        const style = window.getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
          return NodeFilter.FILTER_REJECT;
        }

        const range = document.createRange();
        range.selectNodeContents(node);
        const intersects = Array.from(range.getClientRects()).some((rect) =>
          rect.right > selectionRect.x &&
          rect.left < selectionRect.x + selectionRect.width &&
          rect.bottom > selectionRect.y &&
          rect.top < selectionRect.y + selectionRect.height
        );
        range.detach();

        return intersects ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });

    const chunks = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const range = document.createRange();
      let selectedText = '';

      for (let index = 0; index < node.nodeValue.length; index += 1) {
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        const rect = range.getBoundingClientRect();
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        if (
          rect.width > 0 &&
          rect.height > 0 &&
          centerX >= selectionRect.x &&
          centerX <= selectionRect.x + selectionRect.width &&
          centerY >= selectionRect.y &&
          centerY <= selectionRect.y + selectionRect.height
        ) {
          selectedText += node.nodeValue[index];
        }
      }

      range.detach();
      const text = selectedText.replace(/\s+/g, ' ').trim();
      if (text) chunks.push(text);
    }

    return chunks.join('\n');
  }

  function showStatus({ status = 'working', title = 'SnapText OCR', detail = '', progress = null } = {}) {
    const panel = getStatusPanel();
    const state = ['working', 'success', 'error'].includes(status) ? status : 'working';
    const percent = typeof progress === 'number'
      ? Math.max(0, Math.min(100, Math.round(progress)))
      : null;

    panel.dataset.status = state;
    panel.querySelector('.__snaptext_status_title').textContent = title || 'SnapText OCR';
    panel.querySelector('.__snaptext_status_detail').textContent = detail || '';
    panel.querySelector('.__snaptext_status_progress').hidden = percent === null;
    panel.querySelector('.__snaptext_status_progress_bar').style.width = `${percent || 0}%`;

    window.clearTimeout(showStatus.hideTimeoutId);
    if (state !== 'working') {
      showStatus.hideTimeoutId = window.setTimeout(hideStatus, 5200);
    }
  }

  function getStatusPanel() {
    let panel = document.getElementById('__snaptext_status_panel');
    if (panel) return panel;

    panel = document.createElement('div');
    panel.id = '__snaptext_status_panel';
    panel.innerHTML = `
      <div class="__snaptext_status_icon" aria-hidden="true"></div>
      <div class="__snaptext_status_body">
        <div class="__snaptext_status_title">SnapText OCR</div>
        <div class="__snaptext_status_detail"></div>
        <div class="__snaptext_status_progress" hidden>
          <div class="__snaptext_status_progress_bar"></div>
        </div>
      </div>
    `;
    document.documentElement.appendChild(panel);
    return panel;
  }

  function hideStatus() {
    window.clearTimeout(showStatus.hideTimeoutId);
    document.getElementById('__snaptext_status_panel')?.remove();
  }

})();
