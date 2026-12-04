import { invoke } from '@tauri-apps/api/core';
import { addTextPackImage, createTextPack, encodeTextPack, ensureTextPackNoteId } from './textpack.js';

const utf8Lossy = new TextDecoder('utf-8', { fatal: false });
const REMOTE_OR_SPECIAL_RE = /^(?:https?:|data:|blob:|aster:|mailto:|#)/i;

function stripExtension(name) {
  const dot = String(name || '').lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : String(name || '');
}

function nextFrame() {
  return new Promise((resolve) => window.requestAnimationFrame(resolve));
}

// 兼容标准 Markdown / Obsidian ![[图片]] / HTML <img>，逐图查找并写入 TextPack（跳过代码块）
export async function convertMarkdownContentToTextPack({
  markdown,
  rootPath,
  filePath,
  parentPath
}) {
  const raw = String(markdown || '');
  const codeBlocks = [];
  let working = raw.replace(/(^|\r?\n)(```|~~~)[^\r\n]*\r?\n[\s\S]*?\r?\n\2(?=\r?\n|$)/g, (match) => {
    const token = `\uE000CODEBLOCK_${codeBlocks.length}\uE001`;
    codeBlocks.push(match);
    return token;
  });

  let textPack = createTextPack();
  const assetCache = new Map();
  const missingImages = [];
  let packedCount = 0;

  async function packLocalImage(sourceRef) {
    const trimmed = String(sourceRef || '').trim();
    if (!trimmed || REMOTE_OR_SPECIAL_RE.test(trimmed)) return null;

    if (assetCache.has(trimmed)) {
      return assetCache.get(trimmed);
    }

    try {
      const rawBytes = await invoke('read_vault_asset', {
        rootPath,
        docPath: filePath,
        docParent: parentPath || null,
        sourceRef: trimmed
      });
      const added = await addTextPackImage(textPack, new Uint8Array(rawBytes));
      textPack = added.textPack;
      packedCount += 1;
      assetCache.set(trimmed, added.relativePath);
      return added.relativePath;
    } catch {
      assetCache.set(trimmed, null);
      if (!missingImages.includes(trimmed)) {
        missingImages.push(trimmed);
      }
      return null;
    }
  }

  async function replaceAsync(input, regex, replacer) {
    const matches = [...input.matchAll(regex)];
    if (!matches.length) return input;
    let out = '';
    let lastIndex = 0;
    for (const match of matches) {
      out += input.slice(lastIndex, match.index);
      out += await replacer(...match);
      lastIndex = match.index + match[0].length;
    }
    out += input.slice(lastIndex);
    return out;
  }

  // 1. Obsidian 图片嵌入：![[Pasted image xxx.png]] 或 ![[附件/图.png|400]]
  working = await replaceAsync(
    working,
    /!\[\[([^\]|\r\n]+?\.(?:png|jpe?g|gif|webp))(?:\|([^\]\r\n]*))?\]\]/gi,
    async (full, rawTarget, rawAlias) => {
      const relativePath = await packLocalImage(rawTarget);
      if (!relativePath) return full;
      const cleanAlias = String(rawAlias || '').trim();
      const alt = cleanAlias && !/^\d+(?:x\d+)?$/i.test(cleanAlias)
        ? cleanAlias
        : (rawTarget.split(/[\\/]/).pop() || '图片');
      return `![${alt}](${relativePath})`;
    }
  );

  // 2. 标准 Markdown 图片：![alt](附件/图.png) 或 ![alt](<附件/含空格 图.png> "标题")
  working = await replaceAsync(
    working,
    /!\[([^\]\r\n]*)\]\(\s*(?:<([^>\r\n]+)>|([^\s)]+))([^)\r\n]*)\)/g,
    async (full, alt, angleUrl, bareUrl, tail) => {
      const sourceRef = angleUrl || bareUrl;
      if (!sourceRef || REMOTE_OR_SPECIAL_RE.test(sourceRef)) return full;
      const relativePath = await packLocalImage(sourceRef);
      if (!relativePath) return full;
      const suffix = tail ? tail : '';
      return `![${alt}](${relativePath}${suffix})`;
    }
  );

  // 3. HTML <img src="..."> 本地图片
  working = await replaceAsync(
    working,
    /<img\b([^>]*?)\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)')([^>]*)>/gi,
    async (full, before, doubleSrc, singleSrc, after) => {
      const sourceRef = doubleSrc || singleSrc;
      if (!sourceRef || REMOTE_OR_SPECIAL_RE.test(sourceRef)) return full;
      const relativePath = await packLocalImage(sourceRef);
      if (!relativePath) return full;
      const quote = doubleSrc !== undefined ? '"' : '\'';
      return `<img${before}src=${quote}${relativePath}${quote}${after}>`;
    }
  );

  const restored = working.replace(/\uE000CODEBLOCK_(\d+)\uE001/g, (_m, idx) => codeBlocks[Number(idx)] ?? '');
  const ensured = ensureTextPackNoteId(textPack);

  return {
    textPack: ensured.textPack,
    serializedContent: restored,
    packedCount,
    missingImages
  };
}

function findDirRelPath(rootTree, targetDirPath, currentRel = '') {
  if (!rootTree) return null;
  if (rootTree.path === targetDirPath) return currentRel;
  for (const child of rootTree.children || []) {
    if (child.isDir) {
      const nextRel = currentRel ? `${currentRel}/${child.name}` : child.name;
      if (child.path === targetDirPath) return nextRel;
      const found = findDirRelPath(child, targetDirPath, nextRel);
      if (found !== null) return found;
    }
  }
  return null;
}

function collectMarkdownFiles(dirNode, baseRelDir, rootPath, out = []) {
  for (const child of dirNode?.children || []) {
    if (child.isDir) {
      const nextRel = baseRelDir ? `${baseRelDir}/${child.name}` : child.name;
      collectMarkdownFiles(child, nextRel, rootPath, out);
    } else if (child.ext !== 'textpack') {
      out.push({
        path: child.path,
        name: child.name,
        parentPath: child.parentPath || dirNode.path || rootPath,
        originalRelDir: baseRelDir
      });
    }
  }
  return out;
}

export function createVaultMigrate({
  isTauriRuntime,
  getRootPath,
  getTree,
  getCurrentPath,
  isCurrentDirty,
  flushAutoSave,
  onBatchFinished,
  setStatus
}) {
  const dialog = document.getElementById('vaultMigrateDialog');
  const titleEl = document.getElementById('vaultMigrateTitle');
  const closeBtn = document.getElementById('closeVaultMigrateBtn');
  const confirmPanel = document.getElementById('vaultMigrateConfirmPanel');
  const summaryIntroEl = document.getElementById('vaultMigrateIntro');
  const progressPanel = document.getElementById('vaultMigrateProgressPanel');
  const progressBar = document.getElementById('vaultMigrateProgress');
  const progressPhaseEl = document.getElementById('vaultMigratePhase');
  const progressDetailEl = document.getElementById('vaultMigrateDetail');
  const resultPanel = document.getElementById('vaultMigrateResultPanel');
  const resultSummaryEl = document.getElementById('vaultMigrateResultSummary');
  const resultErrorsEl = document.getElementById('vaultMigrateErrors');
  const cancelBtn = document.getElementById('cancelVaultMigrateBtn');
  const startBtn = document.getElementById('startVaultMigrateBtn');

  let pendingFiles = [];
  let running = false;
  let aborted = false;

  function showPanel(mode) {
    if (confirmPanel) confirmPanel.hidden = mode !== 'confirm';
    if (progressPanel) progressPanel.hidden = mode !== 'progress';
    if (resultPanel) resultPanel.hidden = mode !== 'result';

    if (closeBtn) closeBtn.disabled = mode === 'progress';
    if (startBtn) {
      startBtn.hidden = mode !== 'confirm';
      startBtn.disabled = pendingFiles.length === 0;
    }
    if (cancelBtn) {
      cancelBtn.textContent = mode === 'progress' ? '中止剩余任务' : (mode === 'result' ? '完成' : '取消');
      cancelBtn.disabled = false;
    }
  }

  function close() {
    if (running) return;
    if (dialog?.open) dialog.close();
  }

  function open(targetDirNode = null) {
    if (!isTauriRuntime?.()) return;
    const rootPath = getRootPath?.();
    const tree = getTree?.();
    if (!rootPath || !tree) {
      setStatus?.('请先在左侧选择本地仓库文件夹');
      return;
    }
    if (!dialog) return;

    const scopeNode = targetDirNode || tree;
    const isWholeVault = !targetDirNode || scopeNode.path === tree.path;
    const baseRelDir = isWholeVault ? '' : (findDirRelPath(tree, scopeNode.path) || '');
    pendingFiles = collectMarkdownFiles(scopeNode, baseRelDir, rootPath);

    if (titleEl) {
      titleEl.textContent = isWholeVault
        ? '批量将仓库 .md 转为 TextPack'
        : `批量转换「${scopeNode.name}」内的 .md`;
    }

    if (summaryIntroEl) {
      summaryIntroEl.textContent = pendingFiles.length
        ? `共扫描到 ${pendingFiles.length} 篇 Markdown (.md) 笔记，准备升级为 .textpack 格式：`
        : '所选范围内没有待转换的 Markdown (.md) 文件，所有笔记均已是 TextPack 格式。';
    }

    showPanel('confirm');
    if (!dialog.open) dialog.showModal();
  }

  async function convertSingleMarkdown(file, rootPath) {
    const rawBytes = await invoke('read_vault_file', { filePath: file.path });
    const rawMarkdown = utf8Lossy.decode(new Uint8Array(rawBytes));

    const { textPack, serializedContent, packedCount, missingImages } = await convertMarkdownContentToTextPack({
      markdown: rawMarkdown,
      rootPath,
      filePath: file.path,
      parentPath: file.parentPath
    });

    const encoded = await encodeTextPack(textPack, serializedContent);
    const baseStem = stripExtension(file.name) || '未命名';

    const newPath = await invoke('create_vault_note', {
      parentDir: file.parentPath,
      baseStem,
      ext: 'textpack',
      bytes: Array.from(encoded)
    });

    await invoke('trash_vault_item', {
      rootPath,
      targetPath: file.path,
      sourceParent: file.parentPath,
      originalRelDir: file.originalRelDir
    });

    return { oldPath: file.path, newPath, name: file.name, packedCount, missingImages };
  }

  async function runBatch() {
    if (running || !pendingFiles.length) return;
    const rootPath = getRootPath?.();
    if (!rootPath) return;

    running = true;
    aborted = false;
    showPanel('progress');

    if (progressBar) {
      progressBar.max = pendingFiles.length;
      progressBar.value = 0;
    }
    if (progressPhaseEl) {
      progressPhaseEl.textContent = `正在准备转换（共 ${pendingFiles.length} 篇）…`;
    }
    if (progressDetailEl) {
      progressDetailEl.textContent = '';
    }
    await nextFrame();

    if (isCurrentDirty?.()) {
      await flushAutoSave?.();
    }

    const currentOpenPath = getCurrentPath?.();
    const convertedPairs = [];
    const warnings = [];
    const errors = [];
    let totalPackedImages = 0;

    for (let i = 0; i < pendingFiles.length; i += 1) {
      if (aborted) break;
      const file = pendingFiles[i];
      if (progressPhaseEl) {
        progressPhaseEl.textContent = `正在转换 ${i + 1} / ${pendingFiles.length}`;
      }
      if (progressDetailEl) {
        const prefix = file.originalRelDir ? `${file.originalRelDir}/` : '';
        progressDetailEl.textContent = `当前文件：${prefix}${file.name}`;
      }
      await nextFrame();

      try {
        const res = await convertSingleMarkdown(file, rootPath);
        convertedPairs.push(res);
        totalPackedImages += res.packedCount;
        if (res.missingImages.length) {
          warnings.push(`${file.name}：未找到图片 ${res.missingImages.join('、')}（已保留原链接）`);
        }
      } catch (err) {
        errors.push(`${file.name}：${err?.message || err}`);
      }

      if (progressBar) {
        progressBar.value = i + 1;
      }
      await nextFrame();
    }

    running = false;
    await onBatchFinished?.({
      convertedPairs,
      currentOpenPath,
      aborted
    });

    if (resultSummaryEl) {
      const parts = [`成功转换 ${convertedPairs.length} 篇`];
      if (totalPackedImages > 0) parts.push(`已自动打包 ${totalPackedImages} 张本地图片`);
      if (warnings.length) parts.push(`${warnings.length} 篇含缺失外链图`);
      if (errors.length) parts.push(`失败 ${errors.length} 篇`);
      if (aborted) parts.push('已中止剩余任务');
      resultSummaryEl.textContent = `${parts.join('，')}。所有已转换的原 .md 文件均已安全移入左下角回收站 (.trash)。`;
    }

    if (resultErrorsEl) {
      const logs = [...errors.map((e) => `❌ ${e}`), ...warnings.map((w) => `⚠️ ${w}`)];
      if (logs.length) {
        resultErrorsEl.hidden = false;
        resultErrorsEl.textContent = logs.join('\n');
      } else {
        resultErrorsEl.hidden = true;
        resultErrorsEl.textContent = '';
      }
    }

    showPanel('result');
    setStatus?.(`批量转换完成：成功 ${convertedPairs.length} 篇`, 4000);
  }

  startBtn?.addEventListener('click', () => void runBatch());
  closeBtn?.addEventListener('click', close);
  cancelBtn?.addEventListener('click', () => {
    if (running) {
      aborted = true;
      cancelBtn.disabled = true;
      cancelBtn.textContent = '正在中止…';
      return;
    }
    close();
  });
  dialog?.addEventListener('cancel', (e) => {
    if (running) e.preventDefault();
  });

  return { open };
}