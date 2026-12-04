import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { createTextPack, encodeTextPack } from './textpack.js';

const VAULT_STORAGE_KEY = 'rollcat.vault.rootPath';
const SIDEBAR_COLLAPSED_KEY = 'rollcat.vault.collapsed';
const SORT_MODE_STORAGE_KEY = 'aster.vault.sortMode';
const PINNED_COLLAPSED_KEY = 'aster.vault.pinnedCollapsed';

const SORT_MODES = [
  { id: 'name-asc', label: 'A↓', title: '当前排序：名称 A-Z（点击切换）' },
  { id: 'name-desc', label: 'Z↓', title: '当前排序：名称 Z-A（点击切换）' },
  { id: 'mtime-desc', label: '🕒↓', title: '当前排序：最近修改优先（点击切换）' },
  { id: 'mtime-asc', label: '🕒↑', title: '当前排序：最早修改优先（点击切换）' },
];

function isAndroidRuntime() {
  return document.documentElement.classList.contains('android-runtime') || /Android/i.test(navigator.userAgent);
}

function isMobileViewport() {
  return window.matchMedia('(max-width: 820px)').matches;
}

function splitNameAndExt(fileName, isDir) {
  if (isDir) return { stem: fileName, ext: '' };
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0) return { stem: fileName, ext: '' };
  return { stem: fileName.slice(0, dot), ext: fileName.slice(dot) };
}

function findRelativeDirInTree(treeNode, targetPath, currentRel = '') {
  if (!treeNode) return null;
  for (const child of treeNode.children || []) {
    if (child.path === targetPath) return currentRel;
    if (child.isDir) {
      const nextRel = currentRel ? `${currentRel}/${child.name}` : child.name;
      const hit = findRelativeDirInTree(child, targetPath, nextRel);
      if (hit !== null) return hit;
    }
  }
  return null;
}

export function createVaultSidebar({
  sidebarEl,
  toggleSidebarBtnEl,
  containerEl,
  pickBtnEl,
  refreshBtnEl,
  vaultTitleEl,
  onSelectFile,
  onFileRenamed,
  onFileDeleted,
  onTreeUpdated,
  onCopyNoteLink,
  onFileDuplicated,
  onTrashChanged,
  getMetaMap,
  getAllTags,
  onTogglePin,
  onConvertToTextPack,
  onBatchConvertFolder,
}) {
  let rootPath = localStorage.getItem(VAULT_STORAGE_KEY) || '';
  let activeFilePath = '';
  let selectedFolderPath = '';
  let cachedTree = null;
  let sortMode = localStorage.getItem(SORT_MODE_STORAGE_KEY) || 'name-asc';
  if (!SORT_MODES.some((m) => m.id === sortMode)) sortMode = 'name-asc';
  let searchQuery = '';
  let activeTag = '';
  let pendingInlineRenamePath = '';
  let isInlineEditing = false;
  let pinnedCollapsed = localStorage.getItem(PINNED_COLLAPSED_KEY) === '1';
  const expandedDirs = new Set();

  const newNoteBtn = document.getElementById('btn-vault-new-note');
  const newFolderBtn = document.getElementById('btn-vault-new-folder');
  const sortBtn = document.getElementById('btn-vault-sort');
  const collapseBtn = document.getElementById('btn-vault-collapse');
  const searchInput = document.getElementById('vault-search-input');
  const tagBarEl = document.getElementById('vault-tag-bar');
  const contextMenuEl = document.getElementById('vault-context-menu');
  const backdropEl = document.getElementById('vault-backdrop');

  function updateSortButtonUI() {
    if (!sortBtn) return;
    const current = SORT_MODES.find((m) => m.id === sortMode) || SORT_MODES[0];
    sortBtn.textContent = current.label;
    sortBtn.title = current.title;
  }
  updateSortButtonUI();

  function applySidebarCollapsed(collapsed) {
    if (!sidebarEl) return;
    sidebarEl.style.transform = '';
    sidebarEl.classList.toggle('is-collapsed', collapsed);
    if (backdropEl) {
      backdropEl.hidden = collapsed || !isMobileViewport();
    }
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, collapsed ? '1' : '0');
  }

  const storedCollapsed = localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
  applySidebarCollapsed(storedCollapsed !== null ? storedCollapsed === '1' : isMobileViewport());

  toggleSidebarBtnEl?.addEventListener('click', () => {
    applySidebarCollapsed(!sidebarEl.classList.contains('is-collapsed'));
  });

  backdropEl?.addEventListener('click', () => {
    applySidebarCollapsed(true);
  });

  // 手机端左滑收起侧边栏
  let touchStartX = 0;
  let touchStartY = 0;
  let isSwipingSidebar = false;

  document.addEventListener('touchstart', (e) => {
    if (!isMobileViewport() || !sidebarEl || sidebarEl.classList.contains('is-collapsed')) return;
    if (e.touches.length !== 1) return;
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
    isSwipingSidebar = true;
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!isSwipingSidebar || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - touchStartX;
    const dy = e.touches[0].clientY - touchStartY;
    if (dx < -10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      sidebarEl.style.transition = 'none';
      sidebarEl.style.transform = `translateX(${dx}px)`;
    }
  }, { passive: true });

  document.addEventListener('touchend', (e) => {
    if (!isSwipingSidebar) return;
    isSwipingSidebar = false;
    sidebarEl.style.transition = '';
    const endX = e.changedTouches[0]?.clientX ?? touchStartX;
    const endY = e.changedTouches[0]?.clientY ?? touchStartY;
    const dx = endX - touchStartX;
    const dy = endY - touchStartY;

    if (dx < -45 && Math.abs(dx) > Math.abs(dy)) {
      applySidebarCollapsed(true);
    } else {
      sidebarEl.style.transform = '';
    }
  }, { passive: true });

  function getTargetDir() {
    return selectedFolderPath || rootPath;
  }

  function findNodeByPath(node, targetPath) {
    if (!node || !targetPath) return null;
    if (node.path === targetPath) return node;
    for (const child of node.children || []) {
      const hit = findNodeByPath(child, targetPath);
      if (hit) return hit;
    }
    return null;
  }

  function expandAncestorsOf(node, targetPath) {
    if (!node || !targetPath) return false;
    if (node.path === targetPath) return true;
    for (const child of node.children || []) {
      if (expandAncestorsOf(child, targetPath)) {
        if (node.isDir) expandedDirs.add(node.path);
        return true;
      }
    }
    return false;
  }

  function highlightSelectedFolderInPlace(folderPath) {
    containerEl.querySelectorAll('.vault-item.is-folder-selected').forEach((el) => {
      el.classList.remove('is-folder-selected');
    });
    if (!folderPath) return;
    const liveRow = [...containerEl.querySelectorAll('.vault-item')].find(
      (el) => el.dataset.path === folderPath
    );
    liveRow?.classList.add('is-folder-selected');
  }

  function getNoteMeta(filePath) {
    const map = getMetaMap?.();
    return map?.get(filePath) || { pinned: false, tags: [] };
  }

  function renderTagBar() {
    if (!tagBarEl) return;
    const tags = getAllTags?.() || [];
    if (activeTag && !tags.some((t) => t.tag === activeTag)) {
      activeTag = '';
    }
    if (!rootPath || !tags.length) {
      tagBarEl.hidden = true;
      tagBarEl.replaceChildren();
      return;
    }

    tagBarEl.hidden = false;
    tagBarEl.replaceChildren();

    const allChip = document.createElement('button');
    allChip.type = 'button';
    allChip.className = `vault-tag-chip${!activeTag ? ' is-active' : ''}`;
    allChip.textContent = '全部';
    allChip.addEventListener('click', () => {
      if (!activeTag) return;
      activeTag = '';
      renderTagBar();
      renderFilteredTree();
    });
    tagBarEl.appendChild(allChip);

    for (const { tag, count } of tags) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `vault-tag-chip${activeTag === tag ? ' is-active' : ''}`;
      chip.innerHTML = `<span>#${tag}</span><span class="vault-tag-count">${count}</span>`;
      chip.addEventListener('click', () => {
        activeTag = activeTag === tag ? '' : tag;
        renderTagBar();
        renderFilteredTree();
      });
      tagBarEl.appendChild(chip);
    }
  }

  function setTagFilter(tag) {
    activeTag = activeTag === tag ? '' : (tag || '');
    applySidebarCollapsed(false);
    renderTagBar();
    renderFilteredTree();
  }

  async function pickVaultFolder() {
    if (isAndroidRuntime()) {
      try {
        const picked = await invoke('pick_android_vault');
        if (!picked?.uri) return;
        rootPath = picked.uri;
        selectedFolderPath = '';
        activeTag = '';
        localStorage.setItem(VAULT_STORAGE_KEY, rootPath);
        expandedDirs.clear();
        expandedDirs.add(rootPath);
        await refreshTree();
      } catch (err) {
        console.warn('选择 Android 仓库取消或失败:', err);
      }
      return;
    }

    const selected = await open({
      directory: true,
      multiple: false,
      title: '选择 TextPack 本地仓库文件夹',
    });
    if (!selected || typeof selected !== 'string') return;

    rootPath = selected;
    selectedFolderPath = '';
    activeTag = '';
    localStorage.setItem(VAULT_STORAGE_KEY, rootPath);
    expandedDirs.clear();
    expandedDirs.add(rootPath);
    await refreshTree();
  }

  async function refreshTree() {
    if (isInlineEditing) return;
    if (!rootPath) {
      cachedTree = null;
      renderTagBar();
      renderEmpty();
      onTrashChanged?.();
      return;
    }

    try {
      cachedTree = await invoke('scan_vault_tree', { rootPath });
      if (vaultTitleEl) {
        vaultTitleEl.textContent = cachedTree.name;
        vaultTitleEl.title = `${cachedTree.name}（点击回到根目录）`;
      }
      expandedDirs.add(cachedTree.path);
      if (selectedFolderPath && !findNodeByPath(cachedTree, selectedFolderPath)) {
        selectedFolderPath = '';
      }
      renderTagBar();
      renderFilteredTree();
      onTreeUpdated?.(cachedTree, rootPath);
    } catch (err) {
      containerEl.innerHTML = `<div class="vault-empty">无法读取仓库目录<br/>${err}<br/><br/>请点击上方 📂 重新授权文件夹</div>`;
    }
  }

  function renderEmpty() {
    if (vaultTitleEl) vaultTitleEl.textContent = '未选择仓库';
    containerEl.innerHTML = `<div class="vault-empty">尚未打开本地仓库<br/>点击上方 📂 选择文件夹</div>`;
  }

  function compareNodes(a, b) {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;

    if (!a.isDir && !b.isDir) {
      const pinA = getNoteMeta(a.path).pinned ? 1 : 0;
      const pinB = getNoteMeta(b.path).pinned ? 1 : 0;
      if (pinA !== pinB) return pinB - pinA;
    }

    if (sortMode === 'mtime-desc' || sortMode === 'mtime-asc') {
      const diff = (Number(a.modifiedAt) || 0) - (Number(b.modifiedAt) || 0);
      if (diff !== 0) return sortMode === 'mtime-desc' ? -diff : diff;
      return a.name.localeCompare(b.name, 'zh-CN', { numeric: true });
    }

    const dir = sortMode === 'name-desc' ? -1 : 1;
    return a.name.localeCompare(b.name, 'zh-CN', { numeric: true }) * dir;
  }

  function filterAndSortNodes(nodes) {
    const kw = searchQuery.trim().toLowerCase();
    const result = [];

    for (const node of nodes) {
      if (node.isDir) {
        const filteredChildren = filterAndSortNodes(node.children || []);
        const dirNameMatch = !activeTag && (!kw || node.name.toLowerCase().includes(kw));
        if (dirNameMatch || filteredChildren.length > 0) {
          result.push({ ...node, children: filteredChildren });
        }
      } else {
        const meta = getNoteMeta(node.path);
        const tagOk = !activeTag || (meta.tags || []).includes(activeTag);
        const kwOk = !kw || node.name.toLowerCase().includes(kw);
        if (tagOk && kwOk) {
          result.push(node);
        }
      }
    }

    result.sort(compareNodes);
    return result;
  }

  function collectPinnedNodes(nodes, list = []) {
    for (const node of nodes || []) {
      if (node.isDir) {
        collectPinnedNodes(node.children || [], list);
      } else if (getNoteMeta(node.path).pinned) {
        list.push(node);
      }
    }
    return list;
  }

  function triggerInlineRename(rowEl, node) {
    if (!node || isInlineEditing) return;

    const liveRow = rowEl?.isConnected
      ? rowEl
      : [...containerEl.querySelectorAll('.vault-item')].find(
          (el) => el.dataset.path === node.path
        );

    const nameSpan = liveRow?.querySelector('.vault-name');
    if (!liveRow || !nameSpan) return;

    isInlineEditing = true;
    const { stem, ext } = splitNameAndExt(node.name, node.isDir);
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'vault-inline-input';
    input.value = stem;

    nameSpan.replaceWith(input);
    liveRow.scrollIntoView({ block: 'nearest' });
    input.focus();
    input.select();

    let finished = false;
    const commit = async (save) => {
      if (finished) return;
      finished = true;
      isInlineEditing = false;

      const typed = input.value.trim();
      if (!save || !typed || typed === stem) {
        await refreshTree();
        return;
      }

      const nextFullName = node.isDir ? typed : `${typed.replace(/\.(textpack|md|markdown)$/i, '')}${ext}`;
      try {
        const newPath = await invoke('rename_vault_item', {
          oldPath: node.path,
          newName: nextFullName,
        });
        if (activeFilePath === node.path) {
          activeFilePath = newPath;
          onFileRenamed?.(node.path, newPath);
        } else if (node.isDir && activeFilePath && activeFilePath.startsWith(node.path)) {
          const updatedFilePath = `${newPath}${activeFilePath.slice(node.path.length)}`;
          const prevFilePath = activeFilePath;
          activeFilePath = updatedFilePath;
          onFileRenamed?.(prevFilePath, updatedFilePath);
        }
        if (selectedFolderPath === node.path) {
          selectedFolderPath = newPath;
        }
        if (expandedDirs.has(node.path)) {
          expandedDirs.delete(node.path);
          expandedDirs.add(newPath);
        }
      } catch (err) {
        window.alert(`重命名失败：${err?.message || err}`);
      }
      await refreshTree();
    };

    input.addEventListener('click', (e) => e.stopPropagation());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        void commit(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        void commit(false);
      }
    });
    input.addEventListener('blur', () => {
      void commit(true);
    });
  }

  function renderFilteredTree() {
    containerEl.innerHTML = '';
    if (!cachedTree) return renderEmpty();

    const list = filterAndSortNodes(cachedTree.children || []);
    if (list.length === 0) {
      const emptyMsg = activeTag
        ? `标签 #${activeTag} 下暂无匹配笔记`
        : (searchQuery ? '没有匹配的笔记' : '当前目录为空，点击上方 📝 新建笔记');
      containerEl.innerHTML = `<div class="vault-empty">${emptyMsg}</div>`;
      return;
    }

    const fragment = document.createDocumentFragment();

    // 若存在置顶笔记且未按搜索词/标签过滤，顶部展示可点击折叠的「📌 已置顶」快捷入口
    if (!searchQuery.trim() && !activeTag) {
      const pinnedList = collectPinnedNodes(cachedTree.children || []).sort(compareNodes);
      if (pinnedList.length) {
        const pinnedSection = document.createElement('div');
        pinnedSection.className = 'vault-pinned-section';

		const head = document.createElement('div');
		head.className = 'vault-pinned-header';
		head.setAttribute('role', 'button');
		head.setAttribute('tabindex', '0');
		head.setAttribute('aria-expanded', String(!pinnedCollapsed));
		head.title = pinnedCollapsed ? '点击展开已置顶笔记' : '点击折叠已置顶笔记';
		head.innerHTML = `
		<span class="vault-chevron ${pinnedCollapsed ? '' : 'is-expanded'}" aria-hidden="true">
		  <svg class="vault-chevron-svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
			<path d="M6 4l4 4-4 4"/>
		  </svg>
		</span>
		<span>📌 已置顶 (${pinnedList.length})</span>
		`;

		const itemsBox = document.createElement('div');
		itemsBox.className = `vault-pinned-list${pinnedCollapsed ? ' is-collapsed' : ''}`;
		for (const pNode of pinnedList) {
		itemsBox.appendChild(buildNodeEl(pNode, 0, { isPinnedShortcut: true }));
		}

		const togglePinned = (e) => {
		e.stopPropagation();
		pinnedCollapsed = !pinnedCollapsed;
		try { localStorage.setItem(PINNED_COLLAPSED_KEY, pinnedCollapsed ? '1' : '0'); } catch {}
		itemsBox.classList.toggle('is-collapsed', pinnedCollapsed);
		head.setAttribute('aria-expanded', String(!pinnedCollapsed));
		head.title = pinnedCollapsed ? '点击展开已置顶笔记' : '点击折叠已置顶笔记';
		head.querySelector('.vault-chevron')?.classList.toggle('is-expanded', !pinnedCollapsed);
		};

		head.addEventListener('click', togglePinned);
		head.addEventListener('keydown', (e) => {
		if (e.key === 'Enter' || e.key === ' ') {
		  e.preventDefault();
		  togglePinned(e);
		}
		});

		pinnedSection.append(head, itemsBox);
		fragment.appendChild(pinnedSection);
		}
		}

    list.forEach((child) => fragment.appendChild(buildNodeEl(child, 0)));
    containerEl.appendChild(fragment);

    if (pendingInlineRenamePath) {
      const targetPath = pendingInlineRenamePath;
      pendingInlineRenamePath = '';
      setTimeout(() => {
        const targetRow = [...containerEl.querySelectorAll('.vault-item:not(.is-pinned-shortcut)')].find(
          (el) => el.dataset.path === targetPath
        );
        if (targetRow && targetRow._vaultNode) {
          triggerInlineRename(targetRow, targetRow._vaultNode);
        }
      }, 60);
    }
  }

  function buildNodeEl(node, depth, { isPinnedShortcut = false } = {}) {
    const wrapper = document.createElement('div');
    const row = document.createElement('div');
    row.className = `vault-item${isPinnedShortcut ? ' is-pinned-shortcut' : ''}`;
    row.dataset.path = node.path;
    row._vaultNode = node;
    row.style.paddingLeft = `${8 + depth * 14}px`;

    if (node.isDir && node.path === selectedFolderPath) {
      row.classList.add('is-folder-selected');
    }
    if (!node.isDir && node.path === activeFilePath) {
      row.classList.add('is-active');
    }

    if (node.isDir) {
      const isExpanded = Boolean(searchQuery.trim() || activeTag) || expandedDirs.has(node.path);
      row.innerHTML = `
        <span class="vault-chevron ${isExpanded ? 'is-expanded' : ''}" aria-hidden="true">
          <svg class="vault-chevron-svg" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M6 4l4 4-4 4"/>
          </svg>
        </span>
        <span class="vault-icon">📁</span>
        <span class="vault-name"></span>
        <button type="button" class="vault-more-dot" title="操作菜单" aria-label="文件夹操作">⋮</button>
      `;
      row.querySelector('.vault-name').textContent = node.name;

      const moreBtn = row.querySelector('.vault-more-dot');
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        selectedFolderPath = node.path;
        highlightSelectedFolderInPlace(node.path);
        const rect = moreBtn.getBoundingClientRect();
        showContextMenu(rect.left, rect.bottom + 4, node, row);
      });

      const childrenBox = document.createElement('div');
      childrenBox.className = isExpanded ? 'vault-children' : 'vault-children is-collapsed';
      (node.children || []).forEach((child) => {
        childrenBox.appendChild(buildNodeEl(child, depth + 1));
      });

      row.addEventListener('click', (e) => {
        e.stopPropagation();
        if (isInlineEditing) return;
        selectedFolderPath = node.path;
        const chevronEl = row.querySelector('.vault-chevron');
        if (expandedDirs.has(node.path)) {
          expandedDirs.delete(node.path);
          childrenBox.classList.add('is-collapsed');
          chevronEl?.classList.remove('is-expanded');
        } else {
          expandedDirs.add(node.path);
          childrenBox.classList.remove('is-collapsed');
          chevronEl?.classList.add('is-expanded');
        }
        highlightSelectedFolderInPlace(node.path);
      });

      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        selectedFolderPath = node.path;
        highlightSelectedFolderInPlace(node.path);
        showContextMenu(e.clientX, e.clientY, node, row);
      });

      wrapper.append(row, childrenBox);
    } else {
      const badge = node.ext === 'textpack' ? '📦' : '📄';
      const isPinned = getNoteMeta(node.path).pinned;
      row.innerHTML = `
        <span class="vault-chevron is-spacer"></span>
        <span class="vault-icon">${badge}</span>
        <span class="vault-name"></span>
        ${isPinned && !isPinnedShortcut ? '<span class="vault-pin-mark" title="已置顶">📌</span>' : ''}
        <button type="button" class="vault-more-dot" title="操作菜单" aria-label="笔记操作">⋮</button>
      `;
      row.querySelector('.vault-name').textContent = node.name;

      const moreBtn = row.querySelector('.vault-more-dot');
      moreBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const rect = moreBtn.getBoundingClientRect();
        showContextMenu(rect.left, rect.bottom + 4, node, row);
      });

      row.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (isInlineEditing) return;
        activeFilePath = node.path;
        selectedFolderPath = node.parentPath === rootPath ? '' : (node.parentPath || '');
        renderFilteredTree();
        if (isMobileViewport()) {
          applySidebarCollapsed(true);
        }
        if (onSelectFile) await onSelectFile(node.path);
      });

      row.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        showContextMenu(e.clientX, e.clientY, node, row);
      });

      wrapper.appendChild(row);
    }

    return wrapper;
  }

  async function createNewNoteInDir(targetDir) {
    if (!rootPath) {
      window.alert('请先点击左侧 📂 选择本地仓库文件夹，再新建笔记。');
      await pickVaultFolder();
      return false;
    }
    const dir = targetDir || getTargetDir();
    try {
      const bytes = Array.from(await encodeTextPack(createTextPack(), ''));
      const createdPath = await invoke('create_vault_note', {
        parentDir: dir,
        baseStem: '未命名',
        ext: 'textpack',
        bytes,
      });

      expandedDirs.add(dir);
      activeFilePath = createdPath;
      if (onSelectFile) {
        await onSelectFile(createdPath);
      }
      pendingInlineRenamePath = createdPath;
      await refreshTree();
      return true;
    } catch (err) {
      console.error('新建笔记失败:', err);
      window.alert(`新建笔记失败：${err?.message || err}`);
      return false;
    }
  }

  async function createNewFolderInDir(targetDir) {
    if (!rootPath) {
      window.alert('请先点击左侧 📂 选择本地仓库文件夹，再新建文件夹。');
      await pickVaultFolder();
      return false;
    }
    const dir = targetDir || getTargetDir();
    try {
      const created = await invoke('create_unique_vault_folder', {
        parentDir: dir,
        baseName: '未命名文件夹',
      });
      expandedDirs.add(dir);
      expandedDirs.add(created);
      selectedFolderPath = created;
      pendingInlineRenamePath = created;
      await refreshTree();
      return true;
    } catch (err) {
      console.error('新建文件夹失败:', err);
      window.alert(`新建文件夹失败：${err?.message || err}`);
      return false;
    }
  }

  function collectAllFolders(node, list = []) {
    if (!node) return list;
    list.push({
      name: node.path === rootPath ? `${node.name}（根目录）` : node.name,
      subPath: node.path === rootPath ? '/' : node.name,
      path: node.path,
    });
    for (const child of node.children || []) {
      if (child.isDir) collectAllFolders(child, list);
    }
    return list;
  }

  function openMoveDialog(node) {
    const dialog = document.getElementById('vaultMoveDialog');
    const descEl = document.getElementById('vaultMoveDesc');
    const filterInput = document.getElementById('vaultMoveFilterInput');
    const listEl = document.getElementById('vaultMoveList');
    const closeBtn = document.getElementById('closeVaultMoveBtn');
    const cancelBtn = document.getElementById('cancelVaultMoveBtn');

    descEl.textContent = `将「${node.name}」移动到：`;
    filterInput.value = '';

    const allFolders = collectAllFolders(cachedTree).filter((f) => f.path !== node.path);

    const renderOptions = () => {
      const kw = filterInput.value.trim().toLowerCase();
      const filtered = allFolders.filter((f) => !kw || f.name.toLowerCase().includes(kw));
      listEl.replaceChildren();
      if (!filtered.length) {
        listEl.textContent = '没有匹配的文件夹';
        return;
      }
      filtered.forEach((folder) => {
        const item = document.createElement('div');
        item.className = 'document-list-item';
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'document-list-main';
        btn.innerHTML = `<strong>📁 ${folder.name}</strong>`;
        btn.onclick = async () => {
          dialog.close();
          try {
            const movedPath = await invoke('move_vault_item', {
              sourcePath: node.path,
              sourceParent: node.parentPath || rootPath,
              targetDir: folder.path,
            });
            if (activeFilePath === node.path) {
              activeFilePath = movedPath;
              onFileRenamed?.(node.path, movedPath);
            }
            expandedDirs.add(folder.path);
            await refreshTree();
          } catch (err) {
            window.alert(`移动失败：${err?.message || err}`);
          }
        };
        item.append(btn);
        listEl.append(item);
      });
    };

    filterInput.oninput = renderOptions;
    closeBtn.onclick = () => dialog.close();
    cancelBtn.onclick = () => dialog.close();
    renderOptions();
    dialog.showModal();
  }

  async function executeMoveToTrash(node) {
    const originalRelDir = findRelativeDirInTree(cachedTree, node.path) || '';
    try {
      await invoke('trash_vault_item', {
        rootPath,
        targetPath: node.path,
        sourceParent: node.parentPath || rootPath,
        originalRelDir,
      });
      if (
        activeFilePath === node.path ||
        activeFilePath.startsWith(`${node.path}\\`) ||
        activeFilePath.startsWith(`${node.path}/`)
      ) {
        activeFilePath = '';
      }
      if (selectedFolderPath === node.path) selectedFolderPath = '';
      onFileDeleted?.(node.path, node.name, node.isDir);
      await refreshTree();
      onTrashChanged?.();
    } catch (err) {
      window.alert(`移入回收站失败：${err?.message || err}`);
    }
  }

  function requestTrashItem(node) {
    if (!node.isDir) {
      void executeMoveToTrash(node);
      return;
    }

    const dialog = document.getElementById('vaultDeleteDialog');
    const titleEl = document.getElementById('vaultDeleteTitle');
    const descEl = document.getElementById('vaultDeleteDesc');
    const cancelBtn = document.getElementById('cancelVaultDeleteBtn');
    const confirmBtn = document.getElementById('confirmVaultDeleteBtn');

    const prevTitle = titleEl?.textContent || '';
    const prevConfirm = confirmBtn?.textContent || '';
    if (titleEl) titleEl.textContent = '移至回收站？';
    if (confirmBtn) confirmBtn.textContent = '移至回收站';
    descEl.textContent = `将文件夹「${node.name}」及其内部所有笔记移至仓库回收站 (.trash)？可随时在左下角回收站中恢复。`;

    const cleanup = () => {
      if (titleEl) titleEl.textContent = prevTitle;
      if (confirmBtn) confirmBtn.textContent = prevConfirm;
    };

    cancelBtn.onclick = () => {
      cleanup();
      dialog.close();
    };
    confirmBtn.onclick = async () => {
      cleanup();
      dialog.close();
      await executeMoveToTrash(node);
    };

    dialog.showModal();
  }

  function hideContextMenu() {
    if (contextMenuEl) {
      contextMenuEl.hidden = true;
      contextMenuEl.innerHTML = '';
    }
  }

  function showContextMenu(x, y, node, rowEl) {
    if (!contextMenuEl || !rootPath) return;
    const targetDir = node ? (node.isDir ? node.path : (node.parentPath || rootPath)) : getTargetDir();

    const items = [
      { icon: '📝', label: '新建笔记 (.textpack)', action: () => createNewNoteInDir(targetDir) },
      { icon: '📁', label: '新建文件夹', action: () => createNewFolderInDir(targetDir) },
    ];

    if (node) {
      items.push({ divider: true });
      if (!node.isDir) {
        if (node.ext === 'textpack') {
          const isPinned = getNoteMeta(node.path).pinned;
          items.push({
            icon: '📌',
            label: isPinned ? '取消置顶' : '置顶笔记',
            action: () => onTogglePin?.(node.path),
          });
        } else {
          items.push({
            icon: '📦',
            label: '转为 TextPack',
            action: () => onConvertToTextPack?.(node.path, {
              name: node.name,
              parentPath: node.parentPath || rootPath,
              originalRelDir: findRelativeDirInTree(cachedTree, node.path) || '',
            }),
          });
        }
        items.push({
          icon: '🔗',
          label: '复制笔记链接',
          action: () => onCopyNoteLink?.(node.path, node.name),
        });
        items.push({
          icon: '📋',
          label: '创建副本',
          action: async () => {
            try {
              const copyPath = await invoke('duplicate_vault_file', { filePath: node.path });
              await onFileDuplicated?.(copyPath);
              activeFilePath = copyPath;
              await refreshTree();
              if (onSelectFile) await onSelectFile(copyPath);
            } catch (err) {
              window.alert(`创建副本失败：${err?.message || err}`);
            }
          },
        });
      }else {
        items.push({
          icon: '📦',
          label: '批量将 .md 转为 TextPack',
          action: () => onBatchConvertFolder?.(node),
        });
      }
      items.push({
        icon: '📂',
        label: `将${node.isDir ? '文件夹' : '文件'}移动到...`,
        action: () => openMoveDialog(node),
      });
      if (!isAndroidRuntime()) {
        items.push({ divider: true });
        items.push({
          icon: '🔗',
          label: '复制路径',
          action: async () => {
            await navigator.clipboard.writeText(node.path);
          },
        });
        items.push({
          icon: '↗',
          label: '在系统资源管理器中显示',
          action: async () => {
            try {
              await invoke('reveal_in_explorer', { targetPath: node.path });
            } catch (err) {
              window.alert(`打开资源管理器失败：${err?.message || err}`);
            }
          },
        });
      }
      items.push({ divider: true });
      items.push({
        icon: '✏️',
        label: '重命名',
        action: () => triggerInlineRename(rowEl, node),
      });
      items.push({
        icon: '🗑',
        label: '移至回收站',
        danger: true,
        action: () => requestTrashItem(node),
      });
    }

    contextMenuEl.innerHTML = '';
    for (const item of items) {
      if (item.divider) {
        const div = document.createElement('div');
        div.className = 'vault-ctx-divider';
        contextMenuEl.appendChild(div);
        continue;
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `vault-ctx-item${item.danger ? ' is-danger' : ''}`;
      btn.innerHTML = `<span class="vault-ctx-icon">${item.icon}</span><span>${item.label}</span>`;
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        hideContextMenu();
        await item.action();
      });
      contextMenuEl.appendChild(btn);
    }

    contextMenuEl.hidden = false;
    const menuWidth = 210;
    const menuHeight = contextMenuEl.offsetHeight || 260;
    contextMenuEl.style.left = `${Math.max(8, Math.min(x, window.innerWidth - menuWidth - 8))}px`;
    contextMenuEl.style.top = `${Math.max(8, Math.min(y, window.innerHeight - menuHeight - 8))}px`;
  }

  window.addEventListener('aster:vault-action', async (e) => {
    const { action, filePath } = e.detail || {};
    if (!filePath || !rootPath) return;

    if (!cachedTree) {
      await refreshTree();
    }
    const node = findNodeByPath(cachedTree, filePath);
    if (!node) {
      window.alert('当前文件不在已打开的本地仓库目录中，无法执行此操作。');
      return;
    }

    if (action === 'move') {
      openMoveDialog(node);
    } else if (action === 'rename') {
      applySidebarCollapsed(false);
      expandAncestorsOf(cachedTree, filePath);
      renderFilteredTree();
      requestAnimationFrame(() => {
        const liveRow = [...containerEl.querySelectorAll('.vault-item:not(.is-pinned-shortcut)')].find(
          (el) => el.dataset.path === filePath
        );
        if (liveRow) triggerInlineRename(liveRow, node);
      });
    }
  });

  document.addEventListener('click', hideContextMenu);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideContextMenu();
  });

  vaultTitleEl?.addEventListener('click', () => {
    selectedFolderPath = '';
    highlightSelectedFolderInPlace('');
  });
  containerEl?.addEventListener('click', () => {
    selectedFolderPath = '';
    highlightSelectedFolderInPlace('');
  });
  containerEl?.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, null, null);
  });

  newNoteBtn?.addEventListener('click', () => void createNewNoteInDir(getTargetDir()));
  newFolderBtn?.addEventListener('click', () => void createNewFolderInDir(getTargetDir()));

  sortBtn?.addEventListener('click', () => {
    const idx = SORT_MODES.findIndex((m) => m.id === sortMode);
    sortMode = SORT_MODES[(idx + 1) % SORT_MODES.length].id;
    try { localStorage.setItem(SORT_MODE_STORAGE_KEY, sortMode); } catch {}
    updateSortButtonUI();
    renderFilteredTree();
  });

  collapseBtn?.addEventListener('click', () => {
    if (expandedDirs.size > 1) {
      expandedDirs.clear();
      if (rootPath) expandedDirs.add(rootPath);
    } else if (cachedTree) {
      const expandAll = (nodes) => {
        for (const n of nodes) {
          if (n.isDir) {
            expandedDirs.add(n.path);
            expandAll(n.children || []);
          }
        }
      };
      expandAll(cachedTree.children || []);
    }
    renderFilteredTree();
  });

  searchInput?.addEventListener('input', (e) => {
    searchQuery = e.target.value || '';
    renderFilteredTree();
  });

  pickBtnEl?.addEventListener('click', pickVaultFolder);
  refreshBtnEl?.addEventListener('click', refreshTree);

  void listen('vault://changed', () => {
    void refreshTree();
  });
  window.addEventListener('focus', () => {
    if (rootPath) void refreshTree();
  });

  refreshTree();

  return {
    pickVaultFolder,
    refreshTree,
    refreshMeta: () => {
      renderTagBar();
      if (!isInlineEditing && cachedTree) renderFilteredTree();
    },
    setTagFilter,
    hasVault: () => Boolean(rootPath),
    getRootPath: () => rootPath,
    getTree: () => cachedTree,
    getNodeInfo: (filePath) => {
      const node = findNodeByPath(cachedTree, filePath);
      if (!node) return null;
      return {
        name: node.name,
        parentPath: node.parentPath || rootPath,
        originalRelDir: findRelativeDirInTree(cachedTree, filePath) || '',
      };
    },
    createNote: () => createNewNoteInDir(getTargetDir()),
    setActiveFile: (p) => {
      activeFilePath = p || '';
      if (!isInlineEditing && cachedTree) renderFilteredTree();
    },
  };
}