import { invoke } from '@tauri-apps/api/core';
import { getTextPackAsterMeta, isTextPackFile, peekTextPackForIndex } from './textpack.js';

const DB_NAME = 'aster_notes_vault_index_v1';
const STORE_NAME = 'notes';
const MAX_MD_INDEX_BYTES = 8 * 1024 * 1024;
const utf8Lossy = new TextDecoder('utf-8', { fatal: false });

function stripExtension(name) {
  const dot = String(name || '').lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : String(name || '');
}

function fileNameFromPath(filePath) {
  let raw = String(filePath || '');
  if (raw.startsWith('content://')) {
    try { raw = decodeURIComponent(raw); } catch {}
  }
  const parts = raw.split(/[\\/:]/);
  return parts[parts.length - 1] || '未命名';
}

function extractOutLinks(markdown) {
  const links = new Set();
  const text = String(markdown || '');
  const regex = /aster:\/\/note\/([A-Za-z0-9_-]+)/g;
  let match;
  while ((match = regex.exec(text)) !== null) {
    links.add(match[1]);
  }
  return [...links];
}

// 清洗 Markdown 语法用于摘要展示与全文检索
function toSearchablePlainText(markdown) {
  return String(markdown || '')
    .replace(/\r\n?/g, '\n')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\((?:[^)]*)\)/g, '$1')
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?(?:\[![^\]]+\][+-]?\s*)?/gm, '')
    .replace(/[*_~`]+/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function openIndexDb() {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'key' });
          store.createIndex('byRoot', 'rootPath', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbLoadByRoot(db, rootPath) {
  if (!db || !rootPath) return [];
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const index = tx.objectStore(STORE_NAME).index('byRoot');
      const req = index.getAll(rootPath);
      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => resolve([]);
    } catch {
      resolve([]);
    }
  });
}

async function idbPutRecords(db, records) {
  if (!db || !records.length) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const rec of records) {
        store.put(rec);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

async function idbDeleteKeys(db, keys) {
  if (!db || !keys.length) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const key of keys) {
        store.delete(key);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

function buildSnippet(plainText, terms) {
  if (!plainText) return '';
  const lower = plainText.toLowerCase();
  let hitPos = -1;
  for (const term of terms) {
    const pos = lower.indexOf(term);
    if (pos !== -1 && (hitPos === -1 || pos < hitPos)) {
      hitPos = pos;
    }
  }
  if (hitPos === -1) {
    return plainText.slice(0, 110).replace(/\n/g, ' ');
  }
  const start = Math.max(0, hitPos - 36);
  const end = Math.min(plainText.length, hitPos + 88);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < plainText.length ? '…' : '';
  return `${prefix}${plainText.slice(start, end).replace(/\n/g, ' ')}${suffix}`;
}

export function createVaultIndex({ isTauriRuntime, onStatusChange } = {}) {
  const recordsByPath = new Map();
  let currentRootPath = '';
  let dbPromise = openIndexDb();
  let hydratedRoot = '';
  let scanVersion = 0;
  let status = { indexing: false, completed: 0, total: 0 };

  function makeKey(rootPath, filePath) {
    return `${rootPath}::${filePath}`;
  }

  function emitStatus(next) {
    status = { ...status, ...next };
    onStatusChange?.({ ...status, count: recordsByPath.size });
  }

  function makeRecord({
    rootPath,
    filePath,
    name,
    ext,
    relDir,
    modifiedAt,
    size,
    noteId = null,
    tags = [],
    pinned = false,
    markdown = ''
  }) {
    const title = stripExtension(name);
    const plainText = toSearchablePlainText(markdown);
    return {
      key: makeKey(rootPath, filePath),
      rootPath,
      filePath,
      name,
      title,
      titleLower: title.toLowerCase(),
      ext: String(ext || '').toLowerCase(),
      relDir: relDir || '',
      relDirLower: (relDir || '').toLowerCase(),
      modifiedAt: Number(modifiedAt) || 0,
      size: Number(size) || 0,
      noteId,
      tags,
      pinned: Boolean(pinned),
      outLinks: extractOutLinks(markdown),
      plainText,
      plainTextLower: plainText.toLowerCase()
    };
  }

  async function ensureHydrated(rootPath) {
    if (!rootPath || hydratedRoot === rootPath) return;
    recordsByPath.clear();
    hydratedRoot = rootPath;
    currentRootPath = rootPath;
    const db = await dbPromise;
    const cached = await idbLoadByRoot(db, rootPath);
    for (const rec of cached) {
      if (rec?.filePath) {
        recordsByPath.set(rec.filePath, rec);
      }
    }
    emitStatus({ indexing: false, completed: recordsByPath.size, total: recordsByPath.size });
  }

  async function indexFileNode(rootPath, node) {
    const rawBytes = await invoke('read_vault_file', { filePath: node.path });
    const bytes = new Uint8Array(rawBytes);

    if (node.ext === 'textpack' || isTextPackFile(node.path, bytes)) {
      const parsed = peekTextPackForIndex(bytes);
      return makeRecord({
        rootPath,
        filePath: node.path,
        name: node.name,
        ext: 'textpack',
        relDir: node.relDir,
        modifiedAt: node.modifiedAt,
        size: node.size || bytes.byteLength,
        noteId: parsed?.noteId || null,
        tags: parsed?.tags || [],
        pinned: parsed?.pinned || false,
        markdown: parsed?.markdown || ''
      });
    }

    const markdown = bytes.byteLength <= MAX_MD_INDEX_BYTES ? utf8Lossy.decode(bytes) : '';
    return makeRecord({
      rootPath,
      filePath: node.path,
      name: node.name,
      ext: node.ext || 'md',
      relDir: node.relDir,
      modifiedAt: node.modifiedAt,
      size: node.size || bytes.byteLength,
      markdown
    });
  }

  async function syncTree(tree, rootPath) {
    if (!isTauriRuntime?.() || !tree || !rootPath) return;
    scanVersion += 1;
    const version = scanVersion;

    await ensureHydrated(rootPath);
    if (version !== scanVersion) return;

    const files = [];
    const walk = (nodes, relDir) => {
      for (const node of nodes || []) {
        if (node.isDir) {
          walk(node.children || [], relDir ? `${relDir}/${node.name}` : node.name);
        } else {
          files.push({
            path: node.path,
            name: node.name,
            ext: node.ext || '',
            relDir,
            modifiedAt: Number(node.modifiedAt) || 0,
            size: Number(node.size) || 0
          });
        }
      }
    };
    walk(tree.children || [], '');

    const validPaths = new Set(files.map((f) => f.path));
    const removedKeys = [];
    for (const [filePath, rec] of [...recordsByPath.entries()]) {
      if (!validPaths.has(filePath)) {
        recordsByPath.delete(filePath);
        removedKeys.push(rec.key);
      }
    }

    const toIndex = [];
    const metaUpdates = [];
    for (const f of files) {
      const cached = recordsByPath.get(f.path);
      const isFresh =
        cached &&
        cached.modifiedAt === f.modifiedAt &&
        cached.size === f.size &&
        f.modifiedAt > 0;

      if (isFresh) {
        if (cached.name !== f.name || cached.relDir !== f.relDir) {
          const updated = {
            ...cached,
            name: f.name,
            title: stripExtension(f.name),
            titleLower: stripExtension(f.name).toLowerCase(),
            relDir: f.relDir,
            relDirLower: f.relDir.toLowerCase()
          };
          recordsByPath.set(f.path, updated);
          metaUpdates.push(updated);
        }
      } else {
        toIndex.push(f);
      }
    }

    const db = await dbPromise;
    if (removedKeys.length) void idbDeleteKeys(db, removedKeys);
    if (metaUpdates.length) void idbPutRecords(db, metaUpdates);

    if (!toIndex.length) {
      emitStatus({ indexing: false, completed: files.length, total: files.length });
      return;
    }

    let completed = files.length - toIndex.length;
    const total = files.length;
    emitStatus({ indexing: true, completed, total });

    let cursor = 0;
    const batch = [];
    const concurrency = 4;

    const flushBatch = async () => {
      if (!batch.length) return;
      const chunk = batch.splice(0, batch.length);
      await idbPutRecords(db, chunk);
    };

    const worker = async () => {
      while (cursor < toIndex.length) {
        if (version !== scanVersion) return;
        const node = toIndex[cursor++];
        try {
          const rec = await indexFileNode(rootPath, node);
          if (version !== scanVersion) return;
          recordsByPath.set(node.path, rec);
          batch.push(rec);
          if (batch.length >= 16) {
            void flushBatch();
          }
        } catch {}
        completed += 1;
        if (completed % 6 === 0 || completed === total) {
          emitStatus({ indexing: completed < total, completed, total });
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, toIndex.length) }, worker));
    if (version !== scanVersion) return;
    await flushBatch();
    emitStatus({ indexing: false, completed: total, total });
  }

// 打开或保存当前文档时立即刷新内存与缓存（textPack 为准，支持清空全部标签或取消置顶）
  async function upsertOpenDocument({ filePath, content, textPack }) {
    if (!filePath || !currentRootPath) return;
    const existing = recordsByPath.get(filePath);
    const name = existing?.name || fileNameFromPath(filePath);
    const ext = textPack || isTextPackFile(filePath) ? 'textpack' : (existing?.ext || 'md');
    const meta = textPack ? getTextPackAsterMeta(textPack) : null;

    const rec = makeRecord({
      rootPath: currentRootPath,
      filePath,
      name,
      ext,
      relDir: existing?.relDir || '',
      modifiedAt: Date.now(),
      size: existing?.size || 0,
      noteId: meta ? (meta.noteId || existing?.noteId || null) : (existing?.noteId || null),
      tags: meta ? meta.tags : (existing?.tags || []),
      pinned: meta ? meta.pinned : Boolean(existing?.pinned),
      markdown: content || ''
    });
    recordsByPath.set(filePath, rec);
    emitStatus({ count: recordsByPath.size });
    const db = await dbPromise;
    void idbPutRecords(db, [rec]);
  }

  // 右键直接置顶/改标签时即时更新内存与 IndexedDB
  async function updateMeta(filePath, patch = {}) {
    if (!filePath) return;
    const existing = recordsByPath.get(filePath);
    if (!existing) return;
    const nextRec = {
      ...existing,
      modifiedAt: Date.now(),
      noteId: patch.noteId !== undefined ? patch.noteId : existing.noteId,
      pinned: patch.pinned !== undefined ? Boolean(patch.pinned) : Boolean(existing.pinned),
      tags: patch.tags !== undefined ? [...patch.tags] : (existing.tags || [])
    };
    recordsByPath.set(filePath, nextRec);
    emitStatus({ count: recordsByPath.size });
    const db = await dbPromise;
    void idbPutRecords(db, [nextRec]);
  }

  function getMetaMap() {
    const map = new Map();
    for (const [filePath, rec] of recordsByPath.entries()) {
      map.set(filePath, {
        noteId: rec.noteId || null,
        pinned: Boolean(rec.pinned),
        tags: Array.isArray(rec.tags) ? rec.tags : []
      });
    }
    return map;
  }

  function getAllTags() {
    const counts = new Map();
    for (const rec of recordsByPath.values()) {
      for (const tag of rec.tags || []) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    return [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((a, b) => (b.count - a.count) || a.tag.localeCompare(b.tag, 'zh-CN'));
  }

  async function handleRename(oldPath, newPath) {
    if (!oldPath || !newPath || oldPath === newPath || !currentRootPath) return;
    const db = await dbPromise;
    const deletedKeys = [];
    const addedRecords = [];

    for (const [filePath, rec] of [...recordsByPath.entries()]) {
      let nextPath = null;
      if (filePath === oldPath) {
        nextPath = newPath;
      } else if (filePath.startsWith(`${oldPath}\\`) || filePath.startsWith(`${oldPath}/`)) {
        nextPath = `${newPath}${filePath.slice(oldPath.length)}`;
      }
      if (!nextPath) continue;

      recordsByPath.delete(filePath);
      deletedKeys.push(rec.key);
      const nextName = fileNameFromPath(nextPath);
      const nextTitle = stripExtension(nextName);
      const nextRec = {
        ...rec,
        key: makeKey(currentRootPath, nextPath),
        filePath: nextPath,
        name: nextName,
        title: nextTitle,
        titleLower: nextTitle.toLowerCase()
      };
      recordsByPath.set(nextPath, nextRec);
      addedRecords.push(nextRec);
    }

    if (deletedKeys.length) void idbDeleteKeys(db, deletedKeys);
    if (addedRecords.length) void idbPutRecords(db, addedRecords);
  }

  async function handleDelete(targetPath) {
    if (!targetPath) return;
    const deletedKeys = [];
    for (const [filePath, rec] of [...recordsByPath.entries()]) {
      if (
        filePath === targetPath ||
        filePath.startsWith(`${targetPath}\\`) ||
        filePath.startsWith(`${targetPath}/`)
      ) {
        recordsByPath.delete(filePath);
        deletedKeys.push(rec.key);
      }
    }
    if (deletedKeys.length) {
      emitStatus({ count: recordsByPath.size });
      const db = await dbPromise;
      void idbDeleteKeys(db, deletedKeys);
    }
  }

  // 多词分词全文搜索（空关键词返回最近修改的笔记）
  function search(rawQuery, { limit = 40 } = {}) {
    const trimmed = String(rawQuery || '').trim();
    const all = [...recordsByPath.values()];

    if (!trimmed) {
      return all
        .sort((a, b) => (b.modifiedAt - a.modifiedAt) || a.title.localeCompare(b.title, 'zh-CN'))
        .slice(0, Math.min(limit, 24))
        .map((rec) => ({
          ...rec,
          score: 0,
          matchedIn: 'recent',
          snippet: rec.plainText.slice(0, 100).replace(/\n/g, ' ')
        }));
    }

    const terms = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
    const fullLower = trimmed.toLowerCase();
    const results = [];

    for (const rec of all) {
      let score = 0;
      let allMatched = true;
      let hitBody = false;
      let hitTitle = false;

      const recTagsLower = (rec.tags || []).map((t) => t.toLowerCase());

      for (const term of terms) {
        if (term.startsWith('#') && term.length > 1) {
          const tagKw = term.slice(1);
          const tagHit = recTagsLower.some((t) => t.includes(tagKw));
          if (!tagHit) {
            allMatched = false;
            break;
          }
          score += 110;
          continue;
        }

        const titlePos = rec.titleLower.indexOf(term);
        const dirPos = rec.relDirLower.indexOf(term);
        const bodyPos = rec.plainTextLower.indexOf(term);
        const tagHit = recTagsLower.some((t) => t.includes(term));

        if (titlePos === -1 && dirPos === -1 && bodyPos === -1 && !tagHit) {
          allMatched = false;
          break;
        }

        if (titlePos !== -1) {
          hitTitle = true;
          score += titlePos === 0 ? 120 : 80;
        }
        if (tagHit) {
          score += 90;
        }
        if (dirPos !== -1) {
          score += 25;
        }
        if (bodyPos !== -1) {
          hitBody = true;
          score += 35;
          let extra = 0;
          let from = bodyPos + term.length;
          while (extra < 5) {
            const nextPos = rec.plainTextLower.indexOf(term, from);
            if (nextPos === -1) break;
            extra += 1;
            from = nextPos + term.length;
          }
          score += extra * 4;
        }
      }

      if (!allMatched) continue;

      if (rec.titleLower === fullLower) score += 200;
      else if (rec.titleLower.includes(fullLower)) score += 60;
      else if (rec.plainTextLower.includes(fullLower)) score += 20;

      results.push({
        ...rec,
        score,
        matchedIn: hitTitle && hitBody ? 'both' : (hitTitle ? 'title' : 'content'),
        snippet: buildSnippet(rec.plainText, terms)
      });
    }

    results.sort((a, b) => (b.score - a.score) || (b.modifiedAt - a.modifiedAt));
    return results.slice(0, limit);
  }

  return {
    syncTree,
    upsertOpenDocument,
    updateMeta,
    handleRename,
    handleDelete,
    search,
    getMetaMap,
    getAllTags,
    getStatus: () => ({ ...status, count: recordsByPath.size }),
    getAllRecords: () => [...recordsByPath.values()]
  };
}