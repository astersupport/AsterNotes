import { invoke } from '@tauri-apps/api/core';
import { isTextPackFile } from './textpack.js';

const utf8Encoder = new TextEncoder();

function fingerprintBytes(input) {
  let bytes;
  if (typeof input === 'string') {
    bytes = utf8Encoder.encode(input);
  } else if (input instanceof Uint8Array) {
    bytes = input;
  } else {
    bytes = new Uint8Array(input || []);
  }
  let h1 = 0x811c9dc5;
  let h2 = 5381;
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    h1 = Math.imul(h1 ^ b, 0x01000193) >>> 0;
    h2 = (((h2 << 5) + h2) ^ b) >>> 0;
  }
  return `${bytes.length}:${h1.toString(16)}:${h2.toString(16)}`;
}

function findNodeInTree(treeNode, targetPath) {
  if (!treeNode || !targetPath) return null;
  if (treeNode.path === targetPath) return treeNode;
  for (const child of treeNode.children || []) {
    const hit = findNodeInTree(child, targetPath);
    if (hit) return hit;
  }
  return null;
}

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

function formatConflictStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

export function createExternalSync({
  isTauriRuntime,
  mountContainer,
  getCurrentPath,
  isCurrentDirty,
  isSaving,
  getRootPath,
  getNodeInfo,
  buildConflictCopyBytes,
  applyExternalReload,
  saveLocalOverwrite,
  onConflictCopyCreated,
  setStatus
}) {
  let trackedPath = null;
  let trackedHash = null;
  let trackedMeta = null;
  let suppressUntil = 0;
  let checking = false;
  let resolving = false;
  let warnedMissingPath = '';
  let conflict = null; // { filePath, diskBytes, diskHash }

  const bannerEl = document.createElement('div');
  bannerEl.className = 'external-sync-banner';
  bannerEl.setAttribute('role', 'alert');
  bannerEl.hidden = true;

  const textWrap = document.createElement('div');
  textWrap.className = 'external-sync-text';
  const titleEl = document.createElement('strong');
  titleEl.textContent = '检测到外部同步修改';
  const descEl = document.createElement('span');
  descEl.textContent = '当前文档在磁盘上已被外部更新（如 Syncthing），已暂停自动保存以防覆盖。';
  textWrap.append(titleEl, descEl);

  const actionsEl = document.createElement('div');
  actionsEl.className = 'external-sync-actions';

  const reloadBtn = document.createElement('button');
  reloadBtn.type = 'button';
  reloadBtn.className = 'external-sync-btn is-primary';
  reloadBtn.textContent = '加载外部版本';

  const keepLocalBtn = document.createElement('button');
  keepLocalBtn.type = 'button';
  keepLocalBtn.className = 'external-sync-btn';
  keepLocalBtn.textContent = '保留当前并覆盖';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'external-sync-btn';
  copyBtn.textContent = '另存冲突副本';

  actionsEl.append(reloadBtn, keepLocalBtn, copyBtn);
  bannerEl.append(textWrap, actionsEl);

  if (mountContainer) {
    mountContainer.prepend(bannerEl);
  }

  function setButtonsDisabled(disabled) {
    reloadBtn.disabled = disabled;
    keepLocalBtn.disabled = disabled;
    copyBtn.disabled = disabled;
  }

  function renderBanner() {
    const active = Boolean(conflict && conflict.filePath === getCurrentPath?.());
    bannerEl.hidden = !active;
    if (!active) {
      setButtonsDisabled(false);
    }
  }

  function reset() {
    trackedPath = null;
    trackedHash = null;
    trackedMeta = null;
    warnedMissingPath = '';
    conflict = null;
    renderBanner();
  }

  function trackDocument(filePath, rawBytesOrContent) {
    if (!filePath) {
      reset();
      return;
    }
    trackedPath = filePath;
    trackedHash = rawBytesOrContent != null ? fingerprintBytes(rawBytesOrContent) : null;
    trackedMeta = null;
    warnedMissingPath = '';
    conflict = null;
    renderBanner();
  }

  function markLocalSaved(filePath, rawBytesOrContent) {
    if (!filePath) return;
    if (filePath === trackedPath || filePath === getCurrentPath?.()) {
      trackedPath = filePath;
      if (rawBytesOrContent != null) {
        trackedHash = fingerprintBytes(rawBytesOrContent);
      }
      trackedMeta = null;
      suppressUntil = Date.now() + 700;
      if (conflict?.filePath === filePath) {
        conflict = null;
        renderBanner();
      }
    }
  }

  function handleRename(oldPath, newPath) {
    if (!oldPath || !newPath) return;
    if (trackedPath === oldPath) {
      trackedPath = newPath;
      trackedMeta = null;
    }
    if (conflict?.filePath === oldPath) {
      conflict.filePath = newPath;
    }
  }

  async function checkNow(hintMeta = null) {
    if (!isTauriRuntime?.() || checking || resolving || isSaving?.()) return;
    const filePath = getCurrentPath?.();
    if (!filePath || filePath !== trackedPath) return;
    if (Date.now() < suppressUntil) return;

    checking = true;
    try {
      const raw = await invoke('read_vault_file', { filePath });
      const diskBytes = new Uint8Array(raw);
      const diskHash = fingerprintBytes(diskBytes);

      if (getCurrentPath?.() !== filePath || isSaving?.()) return;
      if (hintMeta) trackedMeta = hintMeta;

      if (!trackedHash || diskHash === trackedHash) {
        trackedHash = diskHash;
        if (conflict?.filePath === filePath) {
          conflict = null;
          renderBanner();
        }
        return;
      }

      if (conflict && conflict.filePath === filePath && conflict.diskHash === diskHash) {
        return;
      }

      // 当前无未保存修改 -> 静默热重载，保留阅读/编辑模式与滚动位置
      if (!isCurrentDirty?.()) {
        conflict = null;
        renderBanner();
        trackedHash = diskHash;
        await applyExternalReload?.(filePath, diskBytes);
        setStatus?.('检测到外部同步修改，已自动刷新当前文档', 2800);
        return;
      }

      // 本地有未保存编辑 -> 展示冲突保护条，等待用户决策
      conflict = { filePath, diskBytes, diskHash };
      renderBanner();
    } catch {
      // Syncthing 写盘瞬间可能短暂占用文件，忽略单次瞬态错误，下次轮询自动恢复
    } finally {
      checking = false;
    }
  }

  async function onTreeUpdated(tree) {
    if (!isTauriRuntime?.() || !tree || !trackedPath) return;
    const filePath = getCurrentPath?.();
    if (!filePath || filePath !== trackedPath) return;
    if (isSaving?.()) return;

    const node = findNodeInTree(tree, filePath);
    if (!node) {
      if (warnedMissingPath !== filePath) {
        warnedMissingPath = filePath;
        setStatus?.('当前文档在外部已被移动或删除，如需保留请手动保存或另存', 5000);
      }
      return;
    }
    warnedMissingPath = '';

    const nextMeta = {
      modifiedAt: Number(node.modifiedAt) || 0,
      size: Number(node.size) || 0
    };

    if (
      trackedMeta &&
      nextMeta.modifiedAt > 0 &&
      trackedMeta.modifiedAt === nextMeta.modifiedAt &&
      trackedMeta.size === nextMeta.size
    ) {
      return;
    }

    await checkNow(nextMeta);
  }

  reloadBtn.addEventListener('click', async () => {
    if (!conflict || resolving) return;
    const { filePath, diskBytes, diskHash } = conflict;
    resolving = true;
    setButtonsDisabled(true);
    try {
      conflict = null;
      trackedHash = diskHash;
      renderBanner();
      await applyExternalReload?.(filePath, diskBytes);
      setStatus?.('已加载外部最新版本', 2800);
    } catch (err) {
      setStatus?.(`加载外部版本失败：${err?.message || err}`, 5000);
    } finally {
      resolving = false;
      setButtonsDisabled(false);
    }
  });

  keepLocalBtn.addEventListener('click', async () => {
    if (!conflict || resolving) return;
    resolving = true;
    setButtonsDisabled(true);
    try {
      conflict = null;
      renderBanner();
      await saveLocalOverwrite?.();
      setStatus?.('已用当前编辑内容覆盖外部修改', 3000);
    } catch (err) {
      setStatus?.(`覆盖保存失败：${err?.message || err}`, 5000);
    } finally {
      resolving = false;
      setButtonsDisabled(false);
    }
  });

  copyBtn.addEventListener('click', async () => {
    if (!conflict || resolving) return;
    const { filePath, diskBytes, diskHash } = conflict;
    const rootPath = getRootPath?.();
    if (!rootPath) return;

    resolving = true;
    setButtonsDisabled(true);
    try {
      const nodeInfo = getNodeInfo?.(filePath) || {};
      const origName = nodeInfo.name || fileNameFromPath(filePath);
      const isPack = isTextPackFile(origName);
      const ext = isPack ? 'textpack' : 'md';
      const baseStem = `${stripExtension(origName) || '未命名'} (冲突副本 ${formatConflictStamp()})`;
      const parentDir = nodeInfo.parentPath || parentDirFromPath(filePath) || rootPath;

      const copyBytes = await buildConflictCopyBytes?.(`${baseStem}.${ext}`);
      if (!copyBytes) throw new Error('无法生成冲突副本内容');

      const rawArr = typeof copyBytes === 'string'
        ? Array.from(utf8Encoder.encode(copyBytes))
        : Array.from(copyBytes);

      const copyPath = await invoke('create_vault_note', {
        parentDir,
        baseStem,
        ext,
        bytes: rawArr
      });

      conflict = null;
      trackedHash = diskHash;
      renderBanner();

      await onConflictCopyCreated?.(copyPath);
      await applyExternalReload?.(filePath, diskBytes);
      setStatus?.(`已将本地修改另存为「${fileNameFromPath(copyPath)}」，当前窗口已载入外部版本`, 5000);
    } catch (err) {
      setStatus?.(`另存冲突副本失败：${err?.message || err}`, 5000);
    } finally {
      resolving = false;
      setButtonsDisabled(false);
    }
  });

  return {
    trackDocument,
    markLocalSaved,
    handleRename,
    onTreeUpdated,
    checkNow,
    reset,
    hasConflict: () => Boolean(conflict && conflict.filePath === getCurrentPath?.())
  };
}