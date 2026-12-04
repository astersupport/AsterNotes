import { invoke } from '@tauri-apps/api/core';

function formatDeletedTime(timestamp) {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const hhmm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isSameDay) return `今天 ${hhmm}`;
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${hhmm}`;
}

function askDangerConfirm({ title, description, confirmLabel = '确认删除' }) {
  return new Promise((resolve) => {
    const dialog = document.getElementById('vaultDeleteDialog');
    const titleEl = document.getElementById('vaultDeleteTitle');
    const descEl = document.getElementById('vaultDeleteDesc');
    const cancelBtn = document.getElementById('cancelVaultDeleteBtn');
    const confirmBtn = document.getElementById('confirmVaultDeleteBtn');

    if (!dialog || !descEl || !cancelBtn || !confirmBtn) {
      resolve(window.confirm(description));
      return;
    }

    const prevTitle = titleEl?.textContent || '';
    const prevConfirm = confirmBtn.textContent || '';
    if (titleEl) titleEl.textContent = title;
    descEl.textContent = description;
    confirmBtn.textContent = confirmLabel;

    let settled = false;
    const finish = (accepted) => {
      if (settled) return;
      settled = true;
      if (titleEl) titleEl.textContent = prevTitle;
      confirmBtn.textContent = prevConfirm;
      if (dialog.open) dialog.close();
      resolve(accepted);
    };

    cancelBtn.onclick = () => finish(false);
    confirmBtn.onclick = () => finish(true);
    dialog.oncancel = (e) => {
      e.preventDefault();
      finish(false);
    };
    dialog.showModal();
  });
}

export function createVaultTrash({
  getRootPath,
  onRestored,
  setStatus,
}) {
  const openBtn = document.getElementById('btn-vault-trash');
  const badgeEl = document.getElementById('vault-trash-badge');
  const dialogEl = document.getElementById('vaultTrashDialog');
  const closeBtn = document.getElementById('closeVaultTrashBtn');
  const doneBtn = document.getElementById('doneVaultTrashBtn');
  const emptyBtn = document.getElementById('emptyVaultTrashBtn');
  const listEl = document.getElementById('vaultTrashList');

  let cachedItems = [];

  function updateBadge(count) {
    if (!badgeEl) return;
    if (count > 0) {
      badgeEl.textContent = count > 99 ? '99+' : String(count);
      badgeEl.hidden = false;
    } else {
      badgeEl.hidden = true;
    }
    if (emptyBtn) {
      emptyBtn.disabled = count === 0;
    }
  }

  async function refreshCount() {
    const rootPath = getRootPath?.();
    if (!rootPath) {
      cachedItems = [];
      updateBadge(0);
      return [];
    }
    try {
      cachedItems = await invoke('list_vault_trash', { rootPath });
      updateBadge(cachedItems.length);
      if (dialogEl?.open) {
        renderList();
      }
      return cachedItems;
    } catch {
      return cachedItems;
    }
  }

  function renderList() {
    if (!listEl) return;
    listEl.replaceChildren();
    updateBadge(cachedItems.length);

    if (!cachedItems.length) {
      const empty = document.createElement('div');
      empty.className = 'vault-trash-empty';
      empty.textContent = '回收站为空，没有已删除的笔记。';
      listEl.appendChild(empty);
      return;
    }

    for (const item of cachedItems) {
      const row = document.createElement('div');
      row.className = 'document-list-item vault-trash-item';

      const info = document.createElement('div');
      info.className = 'vault-trash-info';

      const icon = item.isDir ? '📁' : (item.ext === 'textpack' ? '📦' : '📄');
      const title = document.createElement('strong');
      title.className = 'vault-trash-name';
      title.textContent = `${icon} ${item.name}`;

      const meta = document.createElement('span');
      meta.className = 'document-list-meta';
      const loc = item.originalRelDir ? item.originalRelDir : '根目录';
      const when = formatDeletedTime(item.deletedAt);
      meta.textContent = when ? `原位置：${loc} · ${when}` : `原位置：${loc}`;

      info.append(title, meta);

      const actions = document.createElement('div');
      actions.className = 'vault-trash-item-actions';

      const restoreBtn = document.createElement('button');
      restoreBtn.type = 'button';
      restoreBtn.className = 'vault-trash-restore-btn';
      restoreBtn.textContent = '恢复';
      restoreBtn.addEventListener('click', async () => {
        const rootPath = getRootPath?.();
        if (!rootPath) return;
        restoreBtn.disabled = true;
        try {
          const restoredPath = await invoke('restore_vault_trash_item', {
            rootPath,
            trashPath: item.path,
          });
          await refreshCount();
          await onRestored?.(restoredPath, item);
        } catch (err) {
          setStatus?.(`恢复失败：${err?.message || err}`, 5000);
          restoreBtn.disabled = false;
        }
      });

      const purgeBtn = document.createElement('button');
      purgeBtn.type = 'button';
      purgeBtn.className = 'vault-trash-purge-btn';
      purgeBtn.textContent = '彻底删除';
      purgeBtn.addEventListener('click', async () => {
        const rootPath = getRootPath?.();
        if (!rootPath) return;
        const ok = await askDangerConfirm({
          title: '彻底删除此项目？',
          description: item.isDir
            ? `确定要永久删除文件夹「${item.name}」及其内部所有内容吗？此操作不可撤销。`
            : `确定要永久删除笔记「${item.name}」吗？此操作不可撤销。`,
          confirmLabel: '永久删除',
        });
        if (!ok) return;
        try {
          await invoke('delete_vault_trash_item', {
            rootPath,
            trashPath: item.path,
          });
          await refreshCount();
          setStatus?.(`已永久删除：${item.name}`);
        } catch (err) {
          setStatus?.(`彻底删除失败：${err?.message || err}`, 5000);
        }
      });

      actions.append(restoreBtn, purgeBtn);
      row.append(info, actions);
      listEl.appendChild(row);
    }
  }

  async function open() {
    const rootPath = getRootPath?.();
    if (!rootPath) {
      setStatus?.('请先在左侧选择本地仓库文件夹');
      return;
    }
    if (!dialogEl) return;
    await refreshCount();
    renderList();
    if (!dialogEl.open) {
      dialogEl.showModal();
    }
  }

  function close() {
    if (dialogEl?.open) dialogEl.close();
  }

  openBtn?.addEventListener('click', () => void open());
  closeBtn?.addEventListener('click', close);
  doneBtn?.addEventListener('click', close);
  dialogEl?.addEventListener('click', (e) => {
    if (e.target === dialogEl) close();
  });

  emptyBtn?.addEventListener('click', async () => {
    const rootPath = getRootPath?.();
    if (!rootPath || !cachedItems.length) return;
    const ok = await askDangerConfirm({
      title: '清空回收站？',
      description: `确定要永久清空回收站中的全部 ${cachedItems.length} 个项目吗？此操作无法撤销。`,
      confirmLabel: '确认清空',
    });
    if (!ok) return;
    try {
      await invoke('empty_vault_trash', { rootPath });
      await refreshCount();
      setStatus?.('回收站已清空');
    } catch (err) {
      setStatus?.(`清空回收站失败：${err?.message || err}`, 5000);
    }
  });

  return {
    open,
    close,
    refreshCount,
  };
}