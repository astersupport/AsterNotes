function formatRelativeTime(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function appendHighlightedText(container, text, terms) {
  if (!text) return;
  if (!terms.length) {
    container.textContent = text;
    return;
  }
  const escaped = terms
    .filter(Boolean)
    .map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!escaped.length) {
    container.textContent = text;
    return;
  }
  const regex = new RegExp(`(${escaped.join('|')})`, 'gi');
  let lastIndex = 0;
  let match;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      container.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
    }
    const mark = document.createElement('mark');
    mark.textContent = match[0];
    container.appendChild(mark);
    lastIndex = match.index + match[0].length;
    if (match[0].length === 0) break;
  }
  if (lastIndex < text.length) {
    container.appendChild(document.createTextNode(text.slice(lastIndex)));
  }
}

export function createGlobalSearch({
  vaultIndex,
  hasVault,
  onSelectResult,
  setStatus
}) {
  const dialog = document.getElementById('globalSearchDialog');
  const input = document.getElementById('globalSearchInput');
  const clearBtn = document.getElementById('globalSearchClearBtn');
  const listEl = document.getElementById('globalSearchList');
  const metaEl = document.getElementById('globalSearchMeta');
  const triggerBtn = document.getElementById('btn-open-global-search');

  let results = [];
  let activeIndex = 0;

  function updateStatusText() {
    if (!metaEl) return;
    const st = vaultIndex.getStatus();
    const query = input?.value.trim() || '';
    const indexPart = st.indexing
      ? `正在增量索引 ${st.completed} / ${st.total}…`
      : `已索引 ${st.count} 篇笔记`;

    if (!query) {
      metaEl.textContent = `${indexPart} · 最近修改`;
    } else {
      metaEl.textContent = `找到 ${results.length} 条结果 · ${indexPart}`;
    }
  }

  function setActiveIndex(nextIndex) {
    if (!results.length) {
      activeIndex = -1;
      return;
    }
    activeIndex = (nextIndex + results.length) % results.length;
    const rows = listEl?.querySelectorAll('.global-search-item') || [];
    rows.forEach((row, idx) => {
      const active = idx === activeIndex;
      row.classList.toggle('is-active', active);
      row.setAttribute('aria-selected', String(active));
      if (active) {
        row.scrollIntoView({ block: 'nearest' });
      }
    });
  }

  async function chooseResult(item) {
    if (!item) return;
    const query = input?.value.trim() || '';
    close();
    await onSelectResult?.(item, query);
  }

  function renderResults() {
    if (!listEl) return;
    const query = input?.value.trim() || '';
    const terms = query ? query.toLowerCase().split(/\s+/).filter(Boolean) : [];
    if (clearBtn) clearBtn.hidden = !query;

    results = vaultIndex.search(query);
    activeIndex = results.length ? 0 : -1;
    listEl.replaceChildren();
    updateStatusText();

    if (!results.length) {
      const empty = document.createElement('div');
      empty.className = 'global-search-empty';
      empty.textContent = query
        ? `没有找到包含「${query}」的笔记`
        : '当前仓库暂无已索引的笔记';
      listEl.appendChild(empty);
      return;
    }

    const fragment = document.createDocumentFragment();
    results.forEach((item, idx) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.role = 'option';
      row.className = `global-search-item${idx === activeIndex ? ' is-active' : ''}`;
      row.setAttribute('aria-selected', String(idx === activeIndex));

      const topLine = document.createElement('div');
      topLine.className = 'global-search-item-head';

      const titleWrap = document.createElement('div');
      titleWrap.className = 'global-search-item-title';

      const icon = document.createElement('span');
      icon.className = 'global-search-item-icon';
      icon.textContent = `${item.pinned ? '📌 ' : ''}${item.ext === 'textpack' ? '📦' : '📄'}`;

      const titleText = document.createElement('strong');
      appendHighlightedText(titleText, item.title, terms);
      titleWrap.append(icon, titleText);

      const rightInfo = document.createElement('span');
      rightInfo.className = 'global-search-item-path';
      const dirLabel = item.relDir ? item.relDir : '根目录';
      const timeLabel = formatRelativeTime(item.modifiedAt);
      rightInfo.textContent = timeLabel ? `${dirLabel} · ${timeLabel}` : dirLabel;

      topLine.append(titleWrap, rightInfo);
      row.appendChild(topLine);

	if (item.tags?.length) {
	  const tagLine = document.createElement('div');
	  tagLine.className = 'global-search-item-tags';
	  item.tags.forEach((tag) => {
		const chip = document.createElement('span');
		chip.className = 'global-search-tag';
		chip.textContent = `#${tag}`;
		tagLine.appendChild(chip);
	  });
	  row.appendChild(tagLine);
	}


      if (item.snippet) {
        const snippetEl = document.createElement('div');
        snippetEl.className = 'global-search-item-snippet';
        appendHighlightedText(snippetEl, item.snippet, terms);
        row.appendChild(snippetEl);
      }

      row.addEventListener('mouseenter', () => {
        if (activeIndex !== idx) setActiveIndex(idx);
      });
      row.addEventListener('click', () => {
        void chooseResult(item);
      });

      fragment.appendChild(row);
    });

    listEl.appendChild(fragment);
  }

  function open(initialQuery = null) {
    if (!hasVault?.()) {
      setStatus?.('请先在左侧选择本地仓库文件夹');
      return;
    }
    if (!dialog) return;
    if (typeof initialQuery === 'string' && input) {
      input.value = initialQuery;
    }
    renderResults();
    if (!dialog.open) {
      dialog.showModal();
    }
    window.requestAnimationFrame(() => {
      input?.focus({ preventScroll: true });
      input?.select();
    });
  }

  function close() {
    if (dialog?.open) dialog.close();
  }

  input?.addEventListener('input', renderResults);
  clearBtn?.addEventListener('click', () => {
    if (!input) return;
    input.value = '';
    renderResults();
    input.focus();
  });

  dialog?.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex(activeIndex + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex(activeIndex - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (activeIndex >= 0 && results[activeIndex]) {
        void chooseResult(results[activeIndex]);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  });

  dialog?.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });

  triggerBtn?.addEventListener('click', () => open());

  // 全局快捷键 Ctrl+K / Cmd+K
  document.addEventListener('keydown', (event) => {
    const isMod = event.ctrlKey || event.metaKey;
    if (!isMod || event.altKey || event.shiftKey) return;
    if (event.key.toLowerCase() !== 'k') return;

    const openDialogs = [...document.querySelectorAll('dialog[open]')];
    if (openDialogs.length && !(openDialogs.length === 1 && openDialogs[0] === dialog)) {
      return;
    }

    event.preventDefault();
    event.stopImmediatePropagation();
    if (dialog?.open) {
      close();
    } else {
      open();
    }
  }, true);

  return {
    open,
    close,
    refreshIfOpen: () => {
      if (dialog?.open) renderResults();
    }
  };
}