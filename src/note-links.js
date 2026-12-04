import { invoke } from '@tauri-apps/api/core';
import {
  decodeTextPack,
  encodeTextPack,
  ensureTextPackNoteId,
  getTextPackNoteId,
  isTextPackFile,
  peekTextPackNoteId
} from './textpack.js';
import { serializeTextDocument } from './text-format.js';
import { copyText } from './local-images.js';

const CACHE_KEY = 'aster.noteLinks.cache.v1';
const NOTE_URL_PREFIX = 'aster://note/';
const PATH_URL_PREFIX = 'aster://path/';

function stripExtension(name) {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

function fileNameFromPath(filePath) {
  const parts = String(filePath || '').split(/[\\/]/);
  return parts[parts.length - 1] || '未命名';
}

export function parseAsterNoteLinkMarkdown(rawText) {
  const trimmed = String(rawText || '').trim();
  const match = trimmed.match(/^\[([^\r\n\]]+)\]\((aster:\/\/(?:note|path)\/[^\s)]+)\)$/);
  if (!match) return null;
  return {
    label: match[1].replace(/\\([\[\]\\])/g, '$1'),
    url: match[2]
  };
}

export function createNoteLinks({
  isTauriRuntime,
  getCurrentPath,
  getCurrentTextPack,
  setCurrentTextPack,
  saveCurrent,
  onOpenFile,
  setStatus
}) {
  const idToPath = new Map();
  const pathToId = new Map();
  const logicalPathToPath = new Map();
  const pathToLogicalPath = new Map();
  const pathToName = new Map();
  let allTextPackPaths = [];
  let scanVersion = 0;

  // 1. 加载本地缓存（冷启动瞬间可用）
  function loadCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return;
      for (const [filePath, noteId] of Object.entries(parsed)) {
        if (typeof filePath === 'string' && typeof noteId === 'string' && noteId) {
          pathToId.set(filePath, noteId);
          idToPath.set(noteId, filePath);
        }
      }
    } catch {}
  }

  function saveCache() {
    try {
      const obj = {};
      for (const [filePath, noteId] of pathToId.entries()) {
        obj[filePath] = noteId;
      }
      localStorage.setItem(CACHE_KEY, JSON.stringify(obj));
    } catch {}
  }

  function setMapping(filePath, noteId) {
    if (!filePath || !noteId) return;
    const prevId = pathToId.get(filePath);
    if (prevId && prevId !== noteId && idToPath.get(prevId) === filePath) {
      idToPath.delete(prevId);
    }
    pathToId.set(filePath, noteId);
    idToPath.set(noteId, filePath);
  }

  function registerOpenDocument(filePath, textPack) {
    if (!filePath || !textPack) return;
    const noteId = getTextPackNoteId(textPack);
    if (noteId) {
      setMapping(filePath, noteId);
      saveCache();
    }
  }

  function handleRename(oldPath, newPath) {
    if (!oldPath || !newPath || oldPath === newPath) return;
    const existingId = pathToId.get(oldPath);
    if (existingId) {
      pathToId.delete(oldPath);
      pathToId.set(newPath, existingId);
      idToPath.set(existingId, newPath);
      saveCache();
    }
    const oldLogical = pathToLogicalPath.get(oldPath);
    if (oldLogical) {
      pathToLogicalPath.delete(oldPath);
      logicalPathToPath.delete(oldLogical);
    }
    pathToName.delete(oldPath);
  }

  function handleDelete(targetPath) {
    if (!targetPath) return;
    let changed = false;
    for (const [filePath, noteId] of [...pathToId.entries()]) {
      if (
        filePath === targetPath ||
        filePath.startsWith(`${targetPath}\\`) ||
        filePath.startsWith(`${targetPath}/`)
      ) {
        pathToId.delete(filePath);
        if (idToPath.get(noteId) === filePath) idToPath.delete(noteId);
        changed = true;
      }
    }
    if (changed) saveCache();
  }

  async function indexPaths(paths, version) {
    if (!isTauriRuntime() || !paths.length) return;
    const concurrency = 4;
    let cursor = 0;
    let updated = false;

    const worker = async () => {
      while (cursor < paths.length) {
        if (version !== null && version !== scanVersion) return;
        const filePath = paths[cursor++];
        try {
          const rawBytes = await invoke('read_vault_file', { filePath });
          if (version !== null && version !== scanVersion) return;
          const noteId = peekTextPackNoteId(new Uint8Array(rawBytes));
          if (noteId) {
            setMapping(filePath, noteId);
            updated = true;
          }
        } catch {}
      }
    };

    await Promise.all(
      Array.from({ length: Math.min(concurrency, paths.length) }, worker)
    );
    if (updated) saveCache();
  }

  function syncTree(tree) {
    scanVersion += 1;
    const currentVersion = scanVersion;

    logicalPathToPath.clear();
    pathToLogicalPath.clear();
    pathToName.clear();
    const validSet = new Set();
    const textPacks = [];

    const walk = (nodes, prefix) => {
      for (const node of nodes || []) {
        const logical = prefix ? `${prefix}/${node.name}` : node.name;
        if (node.isDir) {
          walk(node.children || [], logical);
        } else {
          validSet.add(node.path);
          logicalPathToPath.set(logical, node.path);
          pathToLogicalPath.set(node.path, logical);
          pathToName.set(node.path, node.name);
          if (node.ext === 'textpack' || isTextPackFile(node.path)) {
            textPacks.push(node.path);
          }
        }
      }
    };

    if (tree?.children) {
      walk(tree.children, '');
    }
    allTextPackPaths = textPacks;

    // 清理已移出仓库的旧缓存项
    let pruned = false;
    const currentOpen = getCurrentPath?.();
    for (const [filePath, noteId] of [...pathToId.entries()]) {
      if (!validSet.has(filePath) && filePath !== currentOpen) {
        pathToId.delete(filePath);
        if (idToPath.get(noteId) === filePath) idToPath.delete(noteId);
        pruned = true;
      }
    }
    // 重建 id -> path
    idToPath.clear();
    for (const [filePath, noteId] of pathToId.entries()) {
      idToPath.set(noteId, filePath);
    }
    if (pruned) saveCache();

    const missing = textPacks.filter((p) => !pathToId.has(p));
    if (missing.length) {
      void indexPaths(missing, currentVersion);
    }
  }

  async function ensureNoteIdForPath(filePath) {
    // 1. 若目标正是当前打开的文档，直接在内存补齐并触发保存
    if (filePath === getCurrentPath?.() && getCurrentTextPack?.()) {
      const ensured = ensureTextPackNoteId(getCurrentTextPack());
      if (ensured.changed) {
        setCurrentTextPack?.(ensured.textPack);
        setMapping(filePath, ensured.noteId);
        saveCache();
        await saveCurrent?.();
      } else {
        setMapping(filePath, ensured.noteId);
      }
      return ensured.noteId;
    }

    // 2. 命中缓存直接返回
    const cached = pathToId.get(filePath);
    if (cached) return cached;

    // 3. 读取文件：已有 ID 直接索引，旧包无 ID 则补写后落盘
    const rawBytes = await invoke('read_vault_file', { filePath });
    const bytes = new Uint8Array(rawBytes);
    const existingId = peekTextPackNoteId(bytes);
    if (existingId) {
      setMapping(filePath, existingId);
      saveCache();
      return existingId;
    }

    const decoded = await decodeTextPack(bytes);
    const ensured = ensureTextPackNoteId(decoded.textPack);
    const serialized = decoded.originalSerializedContent ?? serializeTextDocument(decoded.content, decoded);
    const encoded = await encodeTextPack(ensured.textPack, serialized);
    await invoke('write_vault_file', {
      filePath,
      bytes: Array.from(encoded)
    });
    setMapping(filePath, ensured.noteId);
    saveCache();
    return ensured.noteId;
  }

  // 复制副本后强制分配全新 noteId，防止与原笔记冲突
  async function reassignNoteId(filePath) {
    if (!isTauriRuntime() || !filePath || !isTextPackFile(filePath)) return;
    try {
      const rawBytes = await invoke('read_vault_file', { filePath });
      const decoded = await decodeTextPack(new Uint8Array(rawBytes));
      const ensured = ensureTextPackNoteId(decoded.textPack, { forceNew: true });
      const serialized = decoded.originalSerializedContent ?? serializeTextDocument(decoded.content, decoded);
      const encoded = await encodeTextPack(ensured.textPack, serialized);
      await invoke('write_vault_file', {
        filePath,
        bytes: Array.from(encoded)
      });
      setMapping(filePath, ensured.noteId);
      saveCache();
    } catch (err) {
      console.warn('为副本重新分配 noteId 失败:', err);
    }
  }

  async function copyNoteLink(filePath, fallbackName) {
    if (!filePath) {
      setStatus?.('请先保存文档，再复制笔记链接');
      return;
    }
    const rawName = pathToName.get(filePath) || fallbackName || fileNameFromPath(filePath);
    const stem = stripExtension(rawName);
    const safeLabel = stem.replace(/([\[\]\\])/g, '\\$1');

    try {
      let url;
      if (isTextPackFile(filePath) || rawName.toLowerCase().endsWith('.textpack')) {
        const noteId = await ensureNoteIdForPath(filePath);
        url = `${NOTE_URL_PREFIX}${noteId}`;
      } else {
        const logical = pathToLogicalPath.get(filePath) || rawName;
        url = `${PATH_URL_PREFIX}${encodeURIComponent(logical)}`;
      }
      const markdownLink = `[${safeLabel}](${url})`;
      await copyText(markdownLink, isTauriRuntime() ? { invoke } : {});
      setStatus?.(`已复制笔记链接：${stem}`);
    } catch (err) {
      setStatus?.(`复制笔记链接失败：${err?.message || err}`);
    }
  }

  async function resolveHref(href) {
    if (!href) return null;
    if (href.startsWith(NOTE_URL_PREFIX)) {
      const noteId = href.slice(NOTE_URL_PREFIX.length).split(/[?#]/, 1)[0].trim();
      if (!noteId) return null;
      let targetPath = idToPath.get(noteId);
      if (!targetPath && allTextPackPaths.length) {
        // 兜底：若刚通过 Syncthing 同步进新笔记，全量重扫一次 info.json
        await indexPaths(allTextPackPaths, null);
        targetPath = idToPath.get(noteId);
      }
      return targetPath || null;
    }

    if (href.startsWith(PATH_URL_PREFIX)) {
      let logical = '';
      try {
        logical = decodeURIComponent(href.slice(PATH_URL_PREFIX.length).split(/[?#]/, 1)[0]);
      } catch {
        return null;
      }
      if (logicalPathToPath.has(logical)) return logicalPathToPath.get(logical);
      const targetName = fileNameFromPath(logical).toLowerCase();
      for (const [filePath, name] of pathToName.entries()) {
        if (name.toLowerCase() === targetName) return filePath;
      }
      return null;
    }

    return null;
  }

  async function openLink(href) {
    const targetPath = await resolveHref(href);
    if (!targetPath) {
      setStatus?.('未找到链接指向的笔记（可能已被删除或尚未同步）');
      return false;
    }
    if (targetPath === getCurrentPath?.()) {
      setStatus?.('当前已打开该笔记');
      return true;
    }
    return Boolean(await onOpenFile(targetPath));
  }

  // ==================== 编辑态悬浮跳转气泡（兼顾桌面与手机） ====================
  const popoverEl = document.createElement('div');
  popoverEl.id = 'note-link-popover';
  popoverEl.className = 'note-link-popover';
  popoverEl.hidden = true;
  document.body.appendChild(popoverEl);

  function hidePopover() {
    popoverEl.hidden = true;
    popoverEl.innerHTML = '';
  }

  function showLinkPopover(anchorEl, href) {
    const label = (anchorEl.textContent || '目标笔记').trim();
    popoverEl.innerHTML = '';

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'note-link-popover-btn';
    openBtn.textContent = `↗ 打开「${label}」`;
    openBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      hidePopover();
      void openLink(href);
    });

    popoverEl.appendChild(openBtn);
    popoverEl.hidden = false;

    const anchorRect = anchorEl.getBoundingClientRect();
    const popRect = popoverEl.getBoundingClientRect();
    const left = Math.max(
      8,
      Math.min(anchorRect.left, window.innerWidth - popRect.width - 8)
    );
    const spaceBelow = window.innerHeight - anchorRect.bottom;
    const top = spaceBelow >= popRect.height + 12
      ? anchorRect.bottom + 6
      : Math.max(8, anchorRect.top - popRect.height - 6);

    popoverEl.style.left = `${left}px`;
    popoverEl.style.top = `${top}px`;
  }

  // 捕获阶段拦截点击，防止 WebView 将 aster:// 交给系统浏览器
  document.addEventListener('click', (event) => {
    if (popoverEl.contains(event.target)) return;

    const anchor = event.target?.closest?.('a[href^="aster://"]');
    if (!anchor) {
      hidePopover();

      // 源码模式 / 大文档模式下支持 Ctrl+单击 跳转同行内的 aster:// 链接
      if (
        (event.ctrlKey || event.metaKey) &&
        event.target?.closest?.('.toastui-editor-md-container, #largeFileEditor')
      ) {
        const lineEl = event.target.closest('div, p, .cm-line');
        const match = lineEl?.textContent?.match(/aster:\/\/(?:note|path)\/[^\s)"']+/);
        if (match) {
          event.preventDefault();
          event.stopPropagation();
          void openLink(match[0]);
        }
      }
      return;
    }

    const href = anchor.getAttribute('href');
    if (!href) return;

    event.preventDefault();
    event.stopPropagation();

    const isWysiwyg = Boolean(anchor.closest('.toastui-editor-ww-container'));
    if (!isWysiwyg || event.ctrlKey || event.metaKey) {
      hidePopover();
      void openLink(href);
    } else {
      showLinkPopover(anchor, href);
    }
  }, true);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hidePopover();
  });
  window.addEventListener('blur', hidePopover);
  window.addEventListener('resize', hidePopover);
  document.addEventListener('scroll', hidePopover, true);

  loadCache();

  return {
    syncTree,
    registerOpenDocument,
    handleRename,
    handleDelete,
    reassignNoteId,
    copyNoteLink,
    openLink
  };
}