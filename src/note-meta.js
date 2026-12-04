import { invoke } from '@tauri-apps/api/core';
import {
  createTextPack,
  decodeTextPack,
  encodeTextPack,
  ensureTextPackNoteId,
  getTextPackAsterMeta,
  isTextPackFile,
  updateTextPackAsterMeta
} from './textpack.js';
import { serializeTextDocument } from './text-format.js';
import { convertMarkdownContentToTextPack } from './vault-migrate.js';

function stripExtension(name) {
  const dot = String(name || '').lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : String(name || '');
}

function fileNameFromPath(filePath) {
  const parts = String(filePath || '').split(/[\\/]/);
  return parts[parts.length - 1] || '未命名';
}

function parentDirFromPath(filePath) {
  const str = String(filePath || '');
  const idx = Math.max(str.lastIndexOf('\\'), str.lastIndexOf('/'));
  return idx > 0 ? str.slice(0, idx) : '';
}

export function createNoteMeta({
  isTauriRuntime,
  getTitleWraps,
  getCurrentPath,
  getCurrentTextPack,
  setCurrentTextPack,
  getCurrentMarkdown,
  isCurrentDirty,
  flushAutoSave,
  saveCurrent,
  getRootPath,
  getNodeInfo,
  getAllTags,
  onMetaUpdated,
  onClickTag,
  onConverted,
  setStatus
}) {
  const datalistId = 'aster-vault-tags-datalist';
  let datalistEl = document.getElementById(datalistId);
  if (!datalistEl) {
    datalistEl = document.createElement('datalist');
    datalistEl.id = datalistId;
    document.body.appendChild(datalistEl);
  }

  const barRefs = [];
  let isConverting = false;

  function ensureMounted() {
    const wraps = getTitleWraps?.() || [];
    for (const wrap of wraps) {
      if (!wrap || wrap.querySelector('.doc-meta-bar')) continue;
      const bar = document.createElement('div');
      bar.className = 'doc-meta-bar';
      bar.hidden = true;
      wrap.appendChild(bar);
      barRefs.push(bar);
    }
  }

  function refreshSuggestions() {
    if (!datalistEl) return;
    const allTags = getAllTags?.() || [];
    datalistEl.replaceChildren();
    for (const { tag } of allTags) {
      const opt = document.createElement('option');
      opt.value = tag;
      datalistEl.appendChild(opt);
    }
  }

  async function applyCurrentPatch(patch, successMsg) {
    const filePath = getCurrentPath?.();
    const currentPack = getCurrentTextPack?.();
    if (!filePath || !currentPack) return;

    try {
      const { textPack: nextPack, meta } = updateTextPackAsterMeta(currentPack, patch);
      setCurrentTextPack?.(nextPack);
      syncCurrentDocument();
      await onMetaUpdated?.(filePath, meta);
      await saveCurrent?.();
      if (successMsg) setStatus?.(successMsg);
    } catch (err) {
      setStatus?.(`更新笔记属性失败：${err?.message || err}`, 5000);
    }
  }

  function renderTextPackMetaBar(bar, meta) {
    bar.replaceChildren();

    const pinBtn = document.createElement('button');
    pinBtn.type = 'button';
    pinBtn.className = `meta-pin-btn${meta.pinned ? ' is-pinned' : ''}`;
    pinBtn.title = meta.pinned ? '点击取消置顶' : '置顶到左侧栏顶部';
    pinBtn.textContent = meta.pinned ? '📌 已置顶' : '📌 置顶';
    pinBtn.addEventListener('click', () => {
      void applyCurrentPatch({ pinned: !meta.pinned }, meta.pinned ? '已取消置顶' : '已置顶笔记');
    });
    bar.appendChild(pinBtn);

    const tagsWrap = document.createElement('div');
    tagsWrap.className = 'meta-tags-wrap';

    for (const tag of meta.tags) {
      const chip = document.createElement('span');
      chip.className = 'meta-tag-chip';

      const labelBtn = document.createElement('button');
      labelBtn.type = 'button';
      labelBtn.className = 'meta-tag-label';
      labelBtn.textContent = `#${tag}`;
      labelBtn.title = `在左侧栏筛选 #${tag}`;
      labelBtn.addEventListener('click', () => {
        onClickTag?.(tag);
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'meta-tag-remove';
      removeBtn.textContent = '×';
      removeBtn.title = `移除标签 #${tag}`;
      removeBtn.setAttribute('aria-label', `移除标签 ${tag}`);
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const nextTags = meta.tags.filter((t) => t !== tag);
        void applyCurrentPatch({ tags: nextTags });
      });

      chip.append(labelBtn, removeBtn);
      tagsWrap.appendChild(chip);
    }

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'meta-tag-add-btn';
    addBtn.textContent = '+ 标签';
    addBtn.title = '为当前笔记添加标签（保存在 info.json，不污染正文）';

    addBtn.addEventListener('click', () => {
      refreshSuggestions();
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'meta-tag-input';
      input.placeholder = '输入标签后回车…';
      input.setAttribute('list', datalistId);
      input.autocomplete = 'off';
      input.spellcheck = false;

      let closed = false;
      const commit = (shouldAdd) => {
        if (closed) return;
        closed = true;
        const raw = input.value.trim();
        if (shouldAdd && raw) {
          const added = raw
            .split(/[,，\s]+/)
            .map((s) => s.trim().replace(/^#+/, ''))
            .filter(Boolean);
          if (added.length) {
            void applyCurrentPatch({ tags: [...meta.tags, ...added] });
            return;
          }
        }
        syncCurrentDocument();
      };

      input.addEventListener('keydown', (e) => {
        if (e.isComposing) return;
        if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
          e.preventDefault();
          e.stopPropagation();
          commit(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          commit(false);
        }
      });
      input.addEventListener('blur', () => commit(true));

      addBtn.replaceWith(input);
      input.focus();
    });

    tagsWrap.appendChild(addBtn);
    bar.appendChild(tagsWrap);
  }

  function renderMarkdownConvertBar(bar, filePath) {
    bar.replaceChildren();

    const hint = document.createElement('span');
    hint.className = 'meta-md-badge';
    hint.textContent = 'Markdown 兼容模式';

    const convertBtn = document.createElement('button');
    convertBtn.type = 'button';
    convertBtn.className = 'meta-convert-btn';
    convertBtn.disabled = isConverting;
    convertBtn.textContent = isConverting ? '正在转换…' : '📦 转为 TextPack';
    convertBtn.title = '打包本地图片并升级为 .textpack，启用置顶、标签与防断链链接（原 .md 将移入回收站）';
    convertBtn.addEventListener('click', () => {
      void convertMarkdownToTextPack(filePath);
    });

    bar.append(hint, convertBtn);
  }

  function syncCurrentDocument() {
    ensureMounted();
    const filePath = getCurrentPath?.();
    const textPack = getCurrentTextPack?.();
    const inVault = Boolean(filePath && isTauriRuntime?.() && getRootPath?.());

    for (const bar of barRefs) {
      if (!filePath || !inVault) {
        bar.hidden = true;
        bar.replaceChildren();
        continue;
      }

      bar.hidden = false;
      if (textPack) {
        renderTextPackMetaBar(bar, getTextPackAsterMeta(textPack));
      } else {
        renderMarkdownConvertBar(bar, filePath);
      }
    }
  }

  // 右键左侧栏任意 .textpack 直接切换置顶状态
  async function togglePinForPath(filePath) {
    if (!isTauriRuntime?.() || !filePath || !isTextPackFile(filePath)) return;

    if (filePath === getCurrentPath?.() && getCurrentTextPack?.()) {
      const currentMeta = getTextPackAsterMeta(getCurrentTextPack());
      await applyCurrentPatch(
        { pinned: !currentMeta.pinned },
        currentMeta.pinned ? '已取消置顶' : '已置顶笔记'
      );
      return;
    }

    try {
      const rawBytes = await invoke('read_vault_file', { filePath });
      const decoded = await decodeTextPack(new Uint8Array(rawBytes));
      const prevMeta = getTextPackAsterMeta(decoded.textPack);
      const { textPack: nextPack, meta } = updateTextPackAsterMeta(decoded.textPack, {
        pinned: !prevMeta.pinned
      });
      const serialized = decoded.originalSerializedContent ?? serializeTextDocument(decoded.content, decoded);
      const encoded = await encodeTextPack(nextPack, serialized);
      await invoke('write_vault_file', {
        filePath,
        bytes: Array.from(encoded)
      });
      await onMetaUpdated?.(filePath, meta);
      setStatus?.(meta.pinned ? `已置顶：${stripExtension(fileNameFromPath(filePath))}` : '已取消置顶');
    } catch (err) {
      setStatus?.(`切换置顶失败：${err?.message || err}`, 5000);
    }
  }

  // 单篇 .md 一键无损升级为 .textpack（旧 .md 自动移入 .trash 回收站）
  async function convertMarkdownToTextPack(filePath, explicitNodeInfo = null) {
    if (isConverting || !isTauriRuntime?.() || !filePath) return null;
    const rootPath = getRootPath?.();
    if (!rootPath) {
      setStatus?.('请先在左侧打开本地仓库文件夹');
      return null;
    }
    if (isTextPackFile(filePath)) {
      setStatus?.('当前文档已经是 TextPack 格式');
      return null;
    }

    isConverting = true;
    syncCurrentDocument();
    const isCurrent = filePath === getCurrentPath?.();

    try {
      if (isCurrent && isCurrentDirty?.()) {
        await flushAutoSave?.();
      }

      const nodeInfo = explicitNodeInfo || getNodeInfo?.(filePath) || {};
      const fileName = nodeInfo.name || fileNameFromPath(filePath);
      const baseStem = stripExtension(fileName) || '未命名';
      const parentDir = nodeInfo.parentPath || parentDirFromPath(filePath) || rootPath;
      const originalRelDir = nodeInfo.originalRelDir || '';

      let markdownContent = '';
      if (isCurrent) {
        markdownContent = getCurrentMarkdown?.() || '';
      } else {
        const rawBytes = await invoke('read_vault_file', { filePath });
        markdownContent = new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(rawBytes));
      }

	  const { textPack, serializedContent, missingImages } = await convertMarkdownContentToTextPack({
		 markdown: markdownContent,
		 rootPath,
		 filePath,
		 parentPath: parentDir
	   });
	   const imageFallback = missingImages.length > 0;
	   const encoded = await encodeTextPack(textPack, serializedContent);

      const newPath = await invoke('create_vault_note', {
        parentDir,
        baseStem,
        ext: 'textpack',
        bytes: Array.from(encoded)
      });

      // 将旧 .md 移入 .trash 回收站，保证 100% 可回退
      await invoke('trash_vault_item', {
        rootPath,
        targetPath: filePath,
        sourceParent: parentDir,
        originalRelDir
      });

      await onConverted?.({
        oldPath: filePath,
        newPath,
        wasCurrent: isCurrent,
        baseStem,
        imageFallback
      });

      return newPath;
    } catch (err) {
      setStatus?.(`转为 TextPack 失败：${err?.message || err}`, 5000);
      return null;
    } finally {
      isConverting = false;
      syncCurrentDocument();
    }
  }

  return {
    syncCurrentDocument,
    refreshSuggestions,
    togglePinForPath,
    convertMarkdownToTextPack
  };
}