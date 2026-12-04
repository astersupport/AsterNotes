export function createNavHistory({
  backBtn,
  forwardBtn,
  onNavigate,
  onError,
  maxLength = 60
}) {
  let entries = [];
  let index = -1;
  let isNavigating = false;

  function canGoBack() {
    return index > 0;
  }

  function canGoForward() {
    return index >= 0 && index < entries.length - 1;
  }

  function updateButtons() {
    if (backBtn) backBtn.disabled = !canGoBack();
    if (forwardBtn) forwardBtn.disabled = !canGoForward();
  }

  function collapseDuplicates() {
    const next = [];
    let nextIndex = -1;
    for (let i = 0; i < entries.length; i += 1) {
      const path = entries[i];
      if (!next.length || next[next.length - 1] !== path) {
        next.push(path);
      }
      if (i === index) {
        nextIndex = next.length - 1;
      }
    }
    entries = next;
    index = Math.min(nextIndex, entries.length - 1);
    updateButtons();
  }

  function record(filePath) {
    if (!filePath || isNavigating) return;
    if (entries[index] === filePath) {
      updateButtons();
      return;
    }
    entries = entries.slice(0, index + 1);
    entries.push(filePath);
    if (entries.length > maxLength) {
      entries = entries.slice(entries.length - maxLength);
    }
    index = entries.length - 1;
    updateButtons();
  }

  function replacePath(oldPath, newPath) {
    if (!oldPath || !newPath || oldPath === newPath) return;
    let changed = false;
    entries = entries.map((item) => {
      if (item === oldPath) {
        changed = true;
        return newPath;
      }
      if (item.startsWith(`${oldPath}\\`) || item.startsWith(`${oldPath}/`)) {
        changed = true;
        return `${newPath}${item.slice(oldPath.length)}`;
      }
      return item;
    });
    if (changed) collapseDuplicates();
  }

  function removePath(targetPath) {
    if (!targetPath) return;
    const isMatch = (item) =>
      item === targetPath ||
      item.startsWith(`${targetPath}\\`) ||
      item.startsWith(`${targetPath}/`);

    const next = [];
    let removedBeforeOrAt = 0;
    for (let i = 0; i < entries.length; i += 1) {
      if (isMatch(entries[i])) {
        if (i <= index) removedBeforeOrAt += 1;
      } else {
        next.push(entries[i]);
      }
    }
    entries = next;
    index = entries.length ? Math.max(0, index - removedBeforeOrAt) : -1;
    collapseDuplicates();
  }

  async function go(delta) {
    if (isNavigating) return false;
    const nextIndex = index + delta;
    if (nextIndex < 0 || nextIndex >= entries.length) return false;

    const targetPath = entries[nextIndex];
    isNavigating = true;
    try {
      const opened = await onNavigate(targetPath);
      if (opened) {
        index = nextIndex;
        return true;
      }
      return false;
    } catch (error) {
      onError?.(error);
      return false;
    } finally {
      isNavigating = false;
      updateButtons();
    }
  }

  backBtn?.addEventListener('click', () => void go(-1));
  forwardBtn?.addEventListener('click', () => void go(1));

  document.addEventListener('keydown', (event) => {
    if (document.querySelector('dialog[open]')) return;
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.target?.closest?.('input, textarea, select')) return;

    if (event.key === 'ArrowLeft') {
      if (!canGoBack()) return;
      event.preventDefault();
      void go(-1);
    } else if (event.key === 'ArrowRight') {
      if (!canGoForward()) return;
      event.preventDefault();
      void go(1);
    }
  });

  // 鼠标侧键后退 / 前进
  window.addEventListener('mouseup', (event) => {
    if (event.button === 3 && canGoBack()) {
      event.preventDefault();
      void go(-1);
    } else if (event.button === 4 && canGoForward()) {
      event.preventDefault();
      void go(1);
    }
  });

  updateButtons();

  return {
    record,
    replacePath,
    removePath,
    back: () => go(-1),
    forward: () => go(1),
    canGoBack,
    canGoForward
  };
}