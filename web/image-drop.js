import { Prec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';

const supportedTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const supportedExt = /\.(?:png|jpe?g|gif|webp)$/i;
const extForType = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };

export function localImageStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `image-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}

export function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function formatImageMarkdown(relative, alt = 'image') {
  const safeAlt = String(alt).replace(/[[\]\r\n]/g, ' ').trim() || 'image';
  const dest = /[\s()<>]/.test(relative)
    ? `<${relative.replace(/[<>]/g, encodeURIComponent)}>`
    : relative;
  return `![${safeAlt}](${dest})`;
}

function normalizeMime(value) {
  const clean = String(value ?? '').split(';')[0].trim().toLowerCase();
  return supportedTypes.has(clean) ? clean : '';
}

// Check both `items` (preserving item.type for WebKitGTK bitmaps whose File has
// an empty type/name) and `files` as a fallback.
export function extractImageFiles(dataTransfer) {
  if (!dataTransfer) return [];
  const files = [];
  if (dataTransfer.items?.length) {
    for (const item of dataTransfer.items) {
      if (item.kind !== 'file') continue;
      const file = item.getAsFile?.();
      if (!file) continue;
      const type = normalizeMime(file.type) || normalizeMime(item.type);
      if (type || supportedExt.test(file.name ?? '')) {
        files.push({ file, type });
      }
    }
  }
  if (!files.length && dataTransfer.files?.length) {
    for (const file of dataTransfer.files) {
      const type = normalizeMime(file.type);
      if (type || supportedExt.test(file.name ?? '')) {
        files.push({ file, type });
      }
    }
  }
  return files;
}

async function readBytes(file) {
  const buffer = typeof file.arrayBuffer === 'function'
    ? await file.arrayBuffer()
    : await new Response(file).arrayBuffer();
  return new Uint8Array(buffer);
}

export function insertSavedImages(view, saved, { startDoc, dropPos = null } = {}) {
  if (!saved?.length || view.state.readOnly) return;
  const text = saved.map((item) => formatImageMarkdown(item.relative, item.alt)).join('\n');
  const sameDoc = startDoc == null || view.state.doc === startDoc;
  const useDrop = dropPos != null && sameDoc;
  const pos = useDrop ? Math.min(dropPos, view.state.doc.length) : view.state.selection.main.head;
  const from = useDrop ? pos : view.state.selection.main.from;
  const to = useDrop ? pos : view.state.selection.main.to;
  view.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + text.length },
    userEvent: 'input.drop',
    annotations: isolateHistory.of('full'),
  });
  view.focus();
}

// Intercepts pasted or HTML5-dropped PNG/JPEG/GIF/WebP files, saves them
// through the native backend without overwriting existing files, and inserts
// plain Markdown. Runs at high precedence so CodeMirror's default paste handler
// cannot swallow clipboard bitmaps first.
export function createImageDrop({ isTauri, run, saveImage, onSaved = () => {}, onError = () => {} }) {
  function handleFiles(view, entries, dropPos = null) {
    if (!isTauri()) {
      onError('Run the desktop app to paste or drop local images.');
      return true;
    }
    const startDoc = view.state.doc;
    void run(async () => {
      const saved = [];
      for (const { file, type } of entries) {
        const bytes = await readBytes(file);
        const ext = extForType[type] ?? 'png';
        const generic = !file.name || /^image\.(?:png|jpe?g|gif|webp)$/i.test(file.name);
        const rawName = generic ? `${localImageStamp()}.${ext}` : file.name;
        const result = await saveImage({ data: bytesToBase64(bytes), name: rawName });
        saved.push(result);
      }
      insertSavedImages(view, saved, { startDoc, dropPos });
      if (saved.length) onSaved(saved);
    });
    return true;
  }

  return Prec.high(EditorView.domEventHandlers({
    paste(event, view) {
      if (view.state.readOnly) return false;
      const entries = extractImageFiles(event.clipboardData);
      if (!entries.length) return false;
      event.preventDefault();
      return handleFiles(view, entries);
    },
    dragover(event) {
      if (event.dataTransfer?.types && [...event.dataTransfer.types].includes('Files')) {
        event.preventDefault();
        return true;
      }
      return false;
    },
    drop(event, view) {
      if (view.state.readOnly) return false;
      const entries = extractImageFiles(event.dataTransfer);
      if (!entries.length) return false;
      event.preventDefault();
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      return handleFiles(view, entries, pos);
    },
  }));
}

// Handles Tauri's native OS drag-and-drop event (`image-drop`), which fires on
// Linux (X11/Wayland), macOS and Windows even when Tauri's native
// dragDropEnabled intercepts HTML5 drop events.
export async function setupNativeImageDrop({ desktop, listen, view, window = globalThis, run, importDropped, onSaved = () => {} }) {
  if (!desktop) return () => {};
  return listen('image-drop', ({ payload }) => {
    if (!payload?.token || view.state.readOnly) return;
    let dropPos = null;
    if (typeof payload.x === 'number' && typeof payload.y === 'number') {
      const dpr = window.devicePixelRatio || 1;
      const x = payload.x / dpr;
      const y = payload.y / dpr;
      const rect = view.dom.getBoundingClientRect?.();
      const inside = !rect || rect.width === 0 || rect.height === 0
        || (x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom);
      if (inside) dropPos = view.posAtCoords({ x, y });
    }
    const startDoc = view.state.doc;
    void run(async () => {
      const saved = await importDropped(payload.token);
      insertSavedImages(view, saved, { startDoc, dropPos });
      if (saved?.length) onSaved(saved);
    });
  });
}
