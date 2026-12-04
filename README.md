# SnapText – Hindi & English OCR Extension

Screenshot any content → OCR extracts text → Instantly copied to clipboard.
No ChatGPT, no Gemini, no waiting. Works offline after first language download.

---

## Installation (3 Steps)

### Step 1 — Open Chrome Extensions
Go to: `chrome://extensions/`
Or: Chrome Menu → More Tools → Extensions

### Step 2 — Enable Developer Mode
Toggle **"Developer mode"** in the top-right corner of the Extensions page.

### Step 3 — Load the Extension
Click **"Load unpacked"** → Select the `ocr-extension` folder (this folder).

Done! The 📸 SnapText icon appears in your Chrome toolbar.

---

## How to Use

1. **Click the SnapText icon** in the toolbar
2. **Click "Select Area & Copy Text"** button
3. **Click and drag** on the page to select any text area
4. **Release** — text and the selected screenshot are copied to the clipboard together.
5. Paste into a compatible app; the app chooses whether it uses the image or text clipboard format.

## Keyboard Shortcuts

- **Full screen — Fast:** `Ctrl+Shift+Y`
- **Full screen — Exact:** `Ctrl+Shift+U`
- **Capture area — Fast:** `Ctrl+Shift+K`
- **Capture area — Exact:** `Ctrl+Shift+L`

Change shortcuts or resolve key conflicts at `chrome://extensions/shortcuts`.

---

## Features

- ✅ Hindi (Devanagari) + English text recognition
- ✅ Works on any webpage, PDF, image
- ✅ Fully local OCR — no data sent anywhere
- ✅ Copies the screenshot and extracted text together to the clipboard
- ✅ Shows extracted text preview in popup
- ✅ Press Esc to cancel selection anytime

---

## First Use Note

On first use, Tesseract.js will download language data files (~10MB for Hindi, ~2MB for English) from a CDN. This is a one-time download. After that, OCR works faster.

---

## Tips for Best Results

- Select a region with **clear, readable text**
- Works best on **high-contrast** text (black on white)
- For small text, **zoom in** the page first (Ctrl +)
- Minimum selection size is 20×20 pixels
- For Hindi text, the font should be reasonably sized (12px+)

---

## Troubleshooting

**"Cannot capture on browser system pages"**
→ Navigate to a regular website (not chrome:// pages)

**"No text found"**
→ Try selecting a larger area, or zoom in first

**OCR is slow first time**
→ Normal — language files are downloading. Subsequent uses are faster.

---

## Files

```
ocr-extension/
├── manifest.json       # Extension config
├── background.js       # Screenshot capture + OCR logic
├── content.js          # Selection overlay UI
├── content.css         # Overlay styles
├── popup.html          # Toolbar popup UI
├── popup.js            # Popup logic
├── icons/
│   ├── icon16.png
│   ├── icon48.png
│   └── icon128.png
└── README.md           # This file
```
