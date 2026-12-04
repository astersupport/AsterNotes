import { invoke } from '@tauri-apps/api/core';
import {
  addTextPackImage,
  createTextPack,
  decodeTextPack,
  encodeTextPack,
  ensureTextPackNoteId
} from './textpack.js';
import { serializeTextDocument } from './text-format.js';

const INBOX_STEM = '收集箱';
const INBOX_FILE_NAME = `${INBOX_STEM}.textpack`;

function formatTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function findInboxNode(tree) {
  for (const child of tree?.children || []) {
    if (!child.isDir && String(child.name || '').toLowerCase() === INBOX_FILE_NAME.toLowerCase()) {
      return child;
    }
  }
  return null;
}

export function createQuickCapture({
  isTauriRuntime,
  getRootPath,
  getTree,
  getCurrentPath,
  isCurrentDirty,
  flushAutoSave,
  onInboxWritten,
  onOpenInbox,
  setStatus
}) {
  const dialog = document.createElement('dialog');
  dialog.id = 'quickCaptureDialog';
  dialog.className = 'workspace-dialog quick-capture-dialog';
  dialog.setAttribute('aria-labelledby', 'quickCaptureTitle');
  dialog.innerHTML = `
    <header class="workspace-dialog-header">
      <div>
        <div class="dialog-eyebrow">快速捕获 (Ctrl+Shift+N)</div>
        <h2 id="quickCaptureTitle">收集箱速记</h2>
      </div>
      <button class="icon-button" id="closeQuickCaptureBtn" type="button" title="关闭（Esc）" aria-label="关闭">×</button>
    </header>
    <div class="quick-capture-body">
      <textarea
        id="quickCaptureInput"
        class="quick-capture-textarea"
        rows="5"
        placeholder="记下灵感、待办或直接 Ctrl+V 粘贴截图…（Ctrl+Enter 快速写入 收集箱.textpack）"
      ></textarea>
      <div id="quickCaptureImages" class="quick-capture-images" hidden></div>
    </div>
    <footer class="workspace-dialog-actions quick-capture-actions">
      <div class="quick-capture-left-actions">
        <button id="quickCaptureAddImgBtn" type="button" title="插入图片">🖼 添加图片</button>
        <button id="quickCaptureOpenInboxBtn" type="button" title="直接打开 收集箱.textpack">📥 打开收集箱</button>
      </div>
      <div class="quick-capture-right-actions">
        <button id="cancelQuickCaptureBtn" type="button">取消</button>
        <button class="primary" id="submitQuickCaptureBtn" type="button">写入收集箱</button>
      </div>
    </footer>
  `;
  document.body.appendChild(dialog);

  // 移动端右下角轻量单手速记悬浮按钮（桌面宽屏自动隐藏）
  const fabBtn = document.createElement('button');
  fabBtn.id = 'quickCaptureFab';
  fabBtn.type = 'button';
  fabBtn.className = 'quick-capture-fab';
  fabBtn.title = '收集箱速记 (Ctrl+Shift+N)';
  fabBtn.setAttribute('aria-label', '收集箱速记');
  fabBtn.textContent = '⚡';
  document.body.appendChild(fabBtn);

  const textarea = dialog.querySelector('#quickCaptureInput');
  const imagesBox = dialog.querySelector('#quickCaptureImages');
  const closeBtn = dialog.querySelector('#closeQuickCaptureBtn');
  const cancelBtn = dialog.querySelector('#cancelQuickCaptureBtn');
  const submitBtn = dialog.querySelector('#submitQuickCaptureBtn');
  const addImgBtn = dialog.querySelector('#quickCaptureAddImgBtn');
  const openInboxBtn = dialog.querySelector('#quickCaptureOpenInboxBtn');

  const pendingImages = []; // [{ blob, url }]
  let saving = false;

  function syncFabVisibility() {
    fabBtn.hidden = !isTauriRuntime?.() || !getRootPath?.();
  }

  function clearPendingImages() {
    while (pendingImages.length) {
      const item = pendingImages.pop();
      URL.revokeObjectURL(item.url);
    }
    renderPendingImages();
  }

  function renderPendingImages() {
    imagesBox.replaceChildren();
    if (!pendingImages.length) {
      imagesBox.hidden = true;
      return;
    }
    imagesBox.hidden = false;
    pendingImages.forEach((item, idx) => {
      const thumb = document.createElement('div');
      thumb.className = 'quick-capture-thumb';

      const img = document.createElement('img');
      img.src = item.url;
      img.alt = `待附图片 ${idx + 1}`;

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'quick-capture-thumb-remove';
      remove.textContent = '×';
      remove.title = '移除此图片';
      remove.addEventListener('click', () => {
        const [removed] = pendingImages.splice(idx, 1);
        if (removed) URL.revokeObjectURL(removed.url);
        renderPendingImages();
      });

      thumb.append(img, remove);
      imagesBox.appendChild(thumb);
    });
  }

  function addImageBlob(blob) {
    if (!blob) return;
    pendingImages.push({ blob, url: URL.createObjectURL(blob) });
    renderPendingImages();
  }

  function open() {
    if (!isTauriRuntime?.() || !getRootPath?.()) {
      setStatus?.('请先在左侧选择本地仓库文件夹');
      return;
    }
    if (!dialog.open) {
      dialog.showModal();
    }
    window.requestAnimationFrame(() => {
      textarea.focus({ preventScroll: true });
    });
  }

  function close() {
    if (saving) return;
    if (dialog.open) dialog.close();
  }

  async function submit() {
    if (saving) return;
    const rootPath = getRootPath?.();
    if (!rootPath) {
      setStatus?.('请先选择本地仓库文件夹');
      return;
    }

    const rawText = textarea.value.trim();
    if (!rawText && !pendingImages.length) {
      textarea.focus();
      setStatus?.('请输入速记内容或粘贴一张截图');
      return;
    }

    saving = true;
    submitBtn.disabled = true;
    submitBtn.textContent = '正在写入…';

    try {
      const inboxNode = findInboxNode(getTree?.());
      let inboxPath = inboxNode?.path || '';
      const isCurrentInbox = Boolean(inboxPath && inboxPath === getCurrentPath?.());

      // 若当前正打开着收集箱且有未落盘改动，先自动保存再追加，避免丢失编辑
      if (isCurrentInbox && isCurrentDirty?.()) {
        await flushAutoSave?.();
      }

      let textPack;
      let existingContent = '';
      let lineEnding = '\n';
      let hasBom = false;

      if (inboxPath) {
        const rawBytes = await invoke('read_vault_file', { filePath: inboxPath });
        const decoded = await decodeTextPack(new Uint8Array(rawBytes));
        textPack = decoded.textPack;
        existingContent = decoded.content || '';
        lineEnding = decoded.lineEnding || '\n';
        hasBom = Boolean(decoded.hasBom);
      } else {
        textPack = createTextPack();
      }

      const imageLines = [];
      for (const item of pendingImages) {
        const added = await addTextPackImage(textPack, item.blob);
        textPack = added.textPack;
        imageLines.push(`![速记截图](${added.relativePath})`);
      }

      const stamp = formatTimestamp();
      const isSingleLineOnly = rawText && !rawText.includes('\n') && !imageLines.length;
      let entryBlock;
      if (isSingleLineOnly) {
        entryBlock = `- **${stamp}** ${rawText}`;
      } else {
        const parts = [`### ${stamp}`];
        if (rawText) parts.push(rawText);
        if (imageLines.length) parts.push(imageLines.join('\n\n'));
        entryBlock = parts.join('\n\n');
      }

      const trimmedPrev = existingContent.trimEnd();
      const nextContent = trimmedPrev
        ? `${trimmedPrev}\n\n${entryBlock}\n`
        : `${entryBlock}\n`;

      const serialized = serializeTextDocument(nextContent, { lineEnding, hasBom });
      const ensured = ensureTextPackNoteId(textPack);
      const encoded = await encodeTextPack(ensured.textPack, serialized);

      let createdNew = false;
      if (inboxPath) {
        await invoke('write_vault_file', {
          filePath: inboxPath,
          bytes: Array.from(encoded)
        });
      } else {
        inboxPath = await invoke('create_vault_note', {
          parentDir: rootPath,
          baseStem: INBOX_STEM,
          ext: 'textpack',
          bytes: Array.from(encoded)
        });
        createdNew = true;
      }

      textarea.value = '';
      clearPendingImages();
      if (dialog.open) dialog.close();

      await onInboxWritten?.({
        inboxPath,
        encodedBytes: encoded,
        content: nextContent,
        textPack: ensured.textPack,
        isCurrentInbox,
        createdNew
      });

      setStatus?.(createdNew ? '已创建并写入 收集箱.textpack' : '已追加到 收集箱.textpack', 2600);
    } catch (err) {
      setStatus?.(`写入收集箱失败：${err?.message || err}`, 5000);
    } finally {
      saving = false;
      submitBtn.disabled = false;
      submitBtn.textContent = '写入收集箱';
    }
  }

  async function openInboxDirectly() {
    const rootPath = getRootPath?.();
    if (!rootPath) return;
    let inboxNode = findInboxNode(getTree?.());
    let inboxPath = inboxNode?.path || '';
    if (!inboxPath) {
      try {
        const ensured = ensureTextPackNoteId(createTextPack());
        const encoded = await encodeTextPack(ensured.textPack, '');
        inboxPath = await invoke('create_vault_note', {
          parentDir: rootPath,
          baseStem: INBOX_STEM,
          ext: 'textpack',
          bytes: Array.from(encoded)
        });
      } catch (err) {
        setStatus?.(`创建收集箱失败：${err?.message || err}`, 5000);
        return;
      }
    }
    close();
    await onOpenInbox?.(inboxPath);
  }

  textarea.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      void submit();
    }
  });

  textarea.addEventListener('paste', (e) => {
    const imgFile = [...(e.clipboardData?.items || [])]
      .find((item) => item.type.startsWith('image/'))
      ?.getAsFile();
    if (!imgFile) return;
    e.preventDefault();
    addImageBlob(imgFile);
  });

  addImgBtn.addEventListener('click', () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/gif,image/webp';
    input.multiple = true;
    input.onchange = () => {
      for (const file of input.files || []) {
        addImageBlob(file);
      }
    };
    input.click();
  });

  openInboxBtn.addEventListener('click', () => void openInboxDirectly());
  submitBtn.addEventListener('click', () => void submit());
  closeBtn.addEventListener('click', close);
  cancelBtn.addEventListener('click', close);
  fabBtn.addEventListener('click', open);

  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });

  // 全局快捷键 Ctrl+Shift+N / Cmd+Shift+N
  document.addEventListener('keydown', (event) => {
    const isMod = event.ctrlKey || event.metaKey;
    if (!isMod || !event.shiftKey || event.altKey) return;
    if (event.key.toLowerCase() !== 'n') return;

    const openDialogs = [...document.querySelectorAll('dialog[open]')];
    if (openDialogs.length && !(openDialogs.length === 1 && openDialogs[0] === dialog)) {
      return;
    }

    event.preventDefault();
    event.stopImmediatePropagation();
    if (dialog.open) close();
    else open();
  }, true);

  syncFabVisibility();

  return {
    open,
    close,
    syncFabVisibility
  };
}