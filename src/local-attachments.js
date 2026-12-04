import { invoke } from '@tauri-apps/api/core';

const SPECIAL_SCHEME_RE = /^(?:https?:|mailto:|tel:|aster:|javascript:|data:|blob:|#)/i;
const NOTE_EXT_RE = /\.(?:md|markdown|mdown|mkd|textpack)$/i;
const ATTACHMENT_WIKI_RE = /!?\[\[([^\]|\r\n]+?\.(?:pdf|docx?|xlsx?|pptx?|zip|rar|7z|tar|gz|csv|txt|rtf|epub|mp3|wav|m4a|flac|mp4|mov|mkv|webm|xmind|drawio|psd|ai|sketch|fig|apk))(?:\|([^\]\r\n]*))?\]\]/gi;

function isLocalAttachmentHref(rawHref) {
  const href = String(rawHref || '').trim();
  if (!href) return false;
  if (SPECIAL_SCHEME_RE.test(href)) return false;
  const pathOnly = href.split(/[?#]/, 1)[0].trim();
  if (!pathOnly) return false;
  if (NOTE_EXT_RE.test(pathOnly)) return false;
  return true;
}

function getFileBaseName(rawTarget) {
  const cleaned = String(rawTarget || '').split(/[?#]/, 1)[0].replace(/\\/g, '/');
  const last = cleaned.split('/').pop() || cleaned;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

// 将阅读模式中的 Obsidian 附件语法 ![[手册.pdf]] / [[附件/数据.xlsx|别名]] 渲染为可点击胶囊
export function enhanceAttachmentLinks(root) {
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  let node = walker.nextNode();
  while (node) {
    const parent = node.parentElement;
    if (
      parent &&
      !parent.closest('code, pre, a, button, script, style, .aster-attachment-link') &&
      node.nodeValue &&
      node.nodeValue.includes('[[')
    ) {
      textNodes.push(node);
    }
    node = walker.nextNode();
  }

  for (const textNode of textNodes) {
    const text = textNode.nodeValue || '';
    ATTACHMENT_WIKI_RE.lastIndex = 0;
    const matches = [...text.matchAll(ATTACHMENT_WIKI_RE)];
    if (!matches.length) continue;

    const frag = document.createDocumentFragment();
    let lastIndex = 0;
    for (const m of matches) {
      if (m.index > lastIndex) {
        frag.appendChild(document.createTextNode(text.slice(lastIndex, m.index)));
      }
      const targetRef = m[1].trim();
      const alias = (m[2] || '').trim();
      const label = alias || getFileBaseName(targetRef);

      const link = document.createElement('a');
      link.className = 'aster-attachment-link';
      link.href = 'javascript:void(0)';
      link.dataset.attachmentRef = targetRef;
      link.title = `使用系统默认程序打开：${targetRef}`;
      link.textContent = `📎 ${label}`;
      frag.appendChild(link);

      lastIndex = m.index + m[0].length;
    }
    if (lastIndex < text.length) {
      frag.appendChild(document.createTextNode(text.slice(lastIndex)));
    }
    textNode.parentNode?.replaceChild(frag, textNode);
  }
}

function findWikiAttachmentAtClick(event) {
  let range = null;
  if (document.caretRangeFromPoint) {
    range = document.caretRangeFromPoint(event.clientX, event.clientY);
  } else if (document.caretPositionFromPoint) {
    const pos = document.caretPositionFromPoint(event.clientX, event.clientY);
    if (pos) {
      range = document.createRange();
      range.setStart(pos.offsetNode, pos.offset);
    }
  }
  if (!range || range.startContainer.nodeType !== Node.TEXT_NODE) return null;

  const text = range.startContainer.nodeValue || '';
  const offset = range.startOffset;
  ATTACHMENT_WIKI_RE.lastIndex = 0;
  for (const m of text.matchAll(ATTACHMENT_WIKI_RE)) {
    const start = m.index;
    const end = start + m[0].length;
    if (offset >= start && offset <= end) {
      return m[1].trim();
    }
  }
  return null;
}

export function createAttachmentOpener({
  containers = [],
  isTauriRuntime,
  getRootPath,
  getCurrentPath,
  getNodeInfo,
  setStatus
}) {
  async function openRef(sourceRef) {
    if (!isTauriRuntime?.()) {
      setStatus?.('请在 Windows 或 Android 客户端中打开本地附件');
      return;
    }
    const rootPath = getRootPath?.();
    const docPath = getCurrentPath?.() || rootPath;
    if (!rootPath) {
      setStatus?.('请先在左侧打开本地仓库文件夹');
      return;
    }

    const nodeInfo = docPath ? getNodeInfo?.(docPath) : null;
    try {
      const openedName = await invoke('open_vault_asset', {
        rootPath,
        docPath,
        docParent: nodeInfo?.parentPath || null,
        sourceRef
      });
      setStatus?.(`已用系统默认程序打开：${openedName}`, 2400);
    } catch (err) {
      setStatus?.(`打开附件失败：${err?.message || err}`, 5000);
    }
  }

  for (const container of containers.filter(Boolean)) {
    container.addEventListener('click', (e) => {
      if (e.defaultPrevented || e.button !== 0) return;

      const sel = window.getSelection();
      if (sel && sel.type === 'Range' && sel.toString().trim().length > 0) return;

      // 1. 点击已渲染的附件胶囊或标准 Markdown 链接 <a href="附件/xxx.pdf">
      const link = e.target?.closest?.('a');
      if (link && container.contains(link)) {
        if (link.dataset.attachmentRef) {
          e.preventDefault();
          e.stopImmediatePropagation();
          void openRef(link.dataset.attachmentRef);
          return;
        }
        const rawHref = link.getAttribute('href');
        if (isLocalAttachmentHref(rawHref)) {
          // Shift+点击保留给编辑模式修改链接，正常点击直接打开附件
          if (e.shiftKey || e.altKey) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          void openRef(rawHref);
          return;
        }
        return;
      }

      // 2. 编辑模式下 Ctrl+点击纯文本形态的 ![[xxx.pdf]] 也可直开
      if (e.ctrlKey || e.metaKey) {
        const wikiRef = findWikiAttachmentAtClick(e);
        if (wikiRef) {
          e.preventDefault();
          e.stopImmediatePropagation();
          void openRef(wikiRef);
        }
      }
    }, true);
  }

  return { openRef };
}