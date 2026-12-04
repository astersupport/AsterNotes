const MIN_SCALE = 0.25;
const MAX_SCALE = 8;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function getCaption(img) {
  const alt = (img.getAttribute('alt') || '').trim();
  if (alt && alt !== '图片' && alt !== 'image') return alt;
  const title = (img.getAttribute('title') || '').trim();
  if (title) return title;
  const rawSrc = img.dataset.localSrc || img.getAttribute('src') || '';
  if (!rawSrc || rawSrc.startsWith('data:') || rawSrc.startsWith('blob:')) return '';
  const cleaned = rawSrc.split(/[?#]/, 1)[0];
  const name = cleaned.split(/[\\/]/).pop() || '';
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

function isPreviewableImage(img) {
  if (!(img instanceof HTMLImageElement)) return false;
  if (!img.currentSrc && !img.src) return false;
  if (!img.complete || img.naturalWidth === 0 || img.naturalHeight === 0) return false;
  if (img.closest('.toastui-editor-toolbar, .doc-inline-title-wrap, .doc-meta-bar, button')) {
    return false;
  }
  return Boolean(img.closest('.toastui-editor-contents, .cm-content'));
}

async function imageElementToPngBlob(img) {
  const width = img.naturalWidth;
  const height = img.naturalHeight;
  if (!width || !height) {
    throw new Error('图片尚未加载完成');
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法初始化画布');
  ctx.drawImage(img, 0, 0, width, height);

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('无法导出图片数据'));
    }, 'image/png');
  });
}

export function createImageLightbox({
  containers = [],
  isTauriRuntime,
  invoke,
  setStatus
} = {}) {
  const dialog = document.createElement('dialog');
  dialog.id = 'imageLightboxDialog';
  dialog.className = 'image-lightbox-dialog';
  dialog.setAttribute('aria-label', '图片全屏预览');
  dialog.innerHTML = `
    <div class="image-lightbox-shell">
      <header class="image-lightbox-bar">
        <div class="image-lightbox-info">
          <span class="image-lightbox-counter" id="lightboxCounter"></span>
          <span class="image-lightbox-caption" id="lightboxCaption"></span>
        </div>
        <div class="image-lightbox-controls">
          <button type="button" class="lightbox-btn" data-action="zoom-out" title="缩小 (-)">−</button>
          <button type="button" class="lightbox-btn lightbox-scale-btn" data-action="reset" title="适应窗口 (0)">100%</button>
          <button type="button" class="lightbox-btn" data-action="zoom-in" title="放大 (+)">+</button>
          <button type="button" class="lightbox-btn" data-action="actual" title="原始尺寸 (1:1)">1:1</button>
          <button type="button" class="lightbox-btn" data-action="rotate" title="旋转 90° (R)">↻</button>
          <button type="button" class="lightbox-btn" data-action="copy" title="复制图片到剪贴板">复制</button>
          <button type="button" class="lightbox-btn lightbox-close-btn" data-action="close" title="关闭 (Esc)" aria-label="关闭">×</button>
        </div>
      </header>
      <div class="image-lightbox-stage" id="lightboxStage">
        <img class="image-lightbox-img" id="lightboxImg" alt="" draggable="false" />
        <button type="button" class="lightbox-nav lightbox-prev" data-action="prev" title="上一张 (←)" aria-label="上一张">‹</button>
        <button type="button" class="lightbox-nav lightbox-next" data-action="next" title="下一张 (→)" aria-label="下一张">›</button>
      </div>
    </div>
  `;
  document.body.appendChild(dialog);

  const stageEl = dialog.querySelector('#lightboxStage');
  const imgEl = dialog.querySelector('#lightboxImg');
  const counterEl = dialog.querySelector('#lightboxCounter');
  const captionEl = dialog.querySelector('#lightboxCaption');
  const scaleBtn = dialog.querySelector('[data-action="reset"]');
  const prevBtn = dialog.querySelector('[data-action="prev"]');
  const nextBtn = dialog.querySelector('[data-action="next"]');
  const copyBtn = dialog.querySelector('[data-action="copy"]');

  let gallery = []; // [{ src, alt, caption }]
  let currentIndex = 0;
  let scale = 1;
  let tx = 0;
  let ty = 0;
  let rotation = 0;

  // 指针交互状态（统一支持鼠标拖拽与移动端双指缩放/轻滑切图）
  const activePointers = new Map();
  let dragStart = null;
  let pinchState = null;
  let lastTap = { time: 0, x: 0, y: 0 };
  let movedDuringGesture = false;

  function applyTransform(animate = false) {
    imgEl.classList.toggle('is-animating', animate);
    imgEl.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(${scale}) rotate(${rotation}deg)`;
    stageEl.classList.toggle('is-zoomed', scale > 1.02);
    scaleBtn.textContent = `${Math.round(scale * 100)}%`;
  }

  function resetTransform(animate = false) {
    scale = 1;
    tx = 0;
    ty = 0;
    rotation = 0;
    applyTransform(animate);
  }

  function zoomTo(nextScale, anchorX = null, anchorY = null, animate = false) {
    const clamped = clamp(nextScale, MIN_SCALE, MAX_SCALE);
    if (Math.abs(clamped - scale) < 0.001) return;

    if (anchorX !== null && anchorY !== null) {
      const rect = stageEl.getBoundingClientRect();
      const dx = anchorX - (rect.left + rect.width / 2);
      const dy = anchorY - (rect.top + rect.height / 2);
      const ratio = clamped / scale;
      tx = dx - (dx - tx) * ratio;
      ty = dy - (dy - ty) * ratio;
    }

    scale = clamped;
    if (scale <= 1.01 && Math.abs(scale - 1) < 0.02 && rotation % 360 === 0) {
      tx = 0;
      ty = 0;
    }
    applyTransform(animate);
  }

  function toggleActualSize() {
    if (!imgEl.naturalWidth || !imgEl.clientWidth) return;
    const actualScale = clamp(imgEl.naturalWidth / imgEl.clientWidth, MIN_SCALE, MAX_SCALE);
    if (Math.abs(scale - actualScale) < 0.08 || Math.abs(actualScale - 1) < 0.05) {
      scale = 1;
      tx = 0;
      ty = 0;
      applyTransform(true);
    } else {
      scale = actualScale;
      tx = 0;
      ty = 0;
      applyTransform(true);
    }
  }

  function showAt(index) {
    if (!gallery.length) return;
    currentIndex = (index + gallery.length) % gallery.length;
    const item = gallery[currentIndex];

    resetTransform(false);
    imgEl.src = item.src;
    imgEl.alt = item.alt || '';
    counterEl.textContent = gallery.length > 1 ? `${currentIndex + 1} / ${gallery.length}` : '图片预览';
    captionEl.textContent = item.caption || '';
    captionEl.title = item.caption || '';

    const multi = gallery.length > 1;
    prevBtn.hidden = !multi;
    nextBtn.hidden = !multi;
  }

  function openFromImage(clickedImg, scopeRoot) {
    const imgs = [...scopeRoot.querySelectorAll('img')].filter(isPreviewableImage);
    if (!imgs.length) return;

    const index = imgs.indexOf(clickedImg);
    if (index === -1) return;

    gallery = imgs.map((img) => ({
      src: img.currentSrc || img.src,
      alt: img.getAttribute('alt') || '',
      caption: getCaption(img)
    }));

    showAt(index);
    if (!dialog.open) {
      dialog.showModal();
    }
  }

  function close() {
    activePointers.clear();
    dragStart = null;
    pinchState = null;
    if (dialog.open) {
      dialog.close();
    }
  }

  async function copyCurrentImage() {
    if (!copyBtn) return;
    copyBtn.disabled = true;
    try {
      const blob = await imageElementToPngBlob(imgEl);
      const { copyImageBlob } = await import('./local-images.js');
      await copyImageBlob(blob, isTauriRuntime?.() ? { invoke } : {});
      copyBtn.textContent = '已复制';
      setStatus?.('图片已复制到剪贴板', 2200);
      window.setTimeout(() => {
        copyBtn.textContent = '复制';
      }, 1600);
    } catch (err) {
      const msg = err?.name === 'SecurityError'
        ? '跨域网络图片暂不支持直接复制'
        : (err?.message || String(err));
      setStatus?.(`复制图片失败：${msg}`, 4000);
    } finally {
      copyBtn.disabled = false;
    }
  }

  // 工具栏与切图按钮点击
  dialog.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    e.stopPropagation();
    const action = btn.dataset.action;
    if (action === 'close') close();
    else if (action === 'prev') showAt(currentIndex - 1);
    else if (action === 'next') showAt(currentIndex + 1);
    else if (action === 'zoom-in') zoomTo(scale * 1.28, null, null, true);
    else if (action === 'zoom-out') zoomTo(scale / 1.28, null, null, true);
    else if (action === 'reset') resetTransform(true);
    else if (action === 'actual') toggleActualSize();
    else if (action === 'rotate') {
      rotation = (rotation + 90) % 360;
      applyTransform(true);
    } else if (action === 'copy') {
      void copyCurrentImage();
    }
  });

  // 滚轮缩放（以指针位置为锚点）
  stageEl.addEventListener('wheel', (e) => {
    if (!dialog.open) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
    zoomTo(scale * factor, e.clientX, e.clientY, false);
  }, { passive: false });

  // 双击快速放大 / 还原（桌面鼠标）
  imgEl.addEventListener('dblclick', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (scale > 1.05) {
      scale = 1;
      tx = 0;
      ty = 0;
      applyTransform(true);
    } else {
      zoomTo(2, e.clientX, e.clientY, true);
    }
  });

  // Pointer Events：统一处理单指/鼠标拖拽、双指缩放、移动端双击与左右滑动切图
  stageEl.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    stageEl.setPointerCapture?.(e.pointerId);
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    movedDuringGesture = false;

    if (activePointers.size === 1) {
      dragStart = {
        x: e.clientX,
        y: e.clientY,
        tx,
        ty,
        targetIsBackdrop: e.target === stageEl
      };
      pinchState = null;
    } else if (activePointers.size === 2) {
      const [p1, p2] = [...activePointers.values()];
      pinchState = {
        dist: Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1,
        midX: (p1.x + p2.x) / 2,
        midY: (p1.y + p2.y) / 2,
        scale,
        tx,
        ty
      };
      dragStart = null;
      movedDuringGesture = true;
    }
  });

  stageEl.addEventListener('pointermove', (e) => {
    if (!activePointers.has(e.pointerId)) return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size === 2 && pinchState) {
      const [p1, p2] = [...activePointers.values()];
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
      const midX = (p1.x + p2.x) / 2;
      const midY = (p1.y + p2.y) / 2;

      const rect = stageEl.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const nextScale = clamp(pinchState.scale * (dist / pinchState.dist), MIN_SCALE, MAX_SCALE);
      const ratio = nextScale / pinchState.scale;
      const startDx = pinchState.midX - cx;
      const startDy = pinchState.midY - cy;

      scale = nextScale;
      tx = (midX - cx) - (startDx - pinchState.tx) * ratio;
      ty = (midY - cy) - (startDy - pinchState.ty) * ratio;
      applyTransform(false);
      return;
    }

    if (activePointers.size === 1 && dragStart) {
      const dx = e.clientX - dragStart.x;
      const dy = e.clientY - dragStart.y;
      if (Math.hypot(dx, dy) > 5) {
        movedDuringGesture = true;
      }
      if (scale > 1.02 || Math.abs(tx) > 1 || Math.abs(ty) > 1) {
        tx = dragStart.tx + dx;
        ty = dragStart.ty + dy;
        applyTransform(false);
      }
    }
  });

  function finishPointer(e) {
    if (!activePointers.has(e.pointerId)) return;
    const wasSingle = activePointers.size === 1;
    const start = dragStart;
    activePointers.delete(e.pointerId);

    if (activePointers.size < 2) {
      pinchState = null;
    }

    if (activePointers.size === 1) {
      const [remaining] = [...activePointers.values()];
      dragStart = {
        x: remaining.x,
        y: remaining.y,
        tx,
        ty,
        targetIsBackdrop: false
      };
      return;
    }

    if (wasSingle && start) {
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;

      // 移动端未放大时左右快速滑动切图
      if (
        e.pointerType === 'touch' &&
        scale <= 1.02 &&
        gallery.length > 1 &&
        Math.abs(dx) > 64 &&
        Math.abs(dx) > Math.abs(dy) * 1.4
      ) {
        showAt(dx < 0 ? currentIndex + 1 : currentIndex - 1);
        dragStart = null;
        return;
      }

      if (!movedDuringGesture) {
        if (start.targetIsBackdrop) {
          close();
          dragStart = null;
          return;
        }
        // 移动端触屏双击图片切换放大 / 还原
        if (e.pointerType === 'touch') {
          const now = Date.now();
          if (now - lastTap.time < 300 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 36) {
            lastTap = { time: 0, x: 0, y: 0 };
            if (scale > 1.05) {
              scale = 1;
              tx = 0;
              ty = 0;
              applyTransform(true);
            } else {
              zoomTo(2.2, e.clientX, e.clientY, true);
            }
          } else {
            lastTap = { time: now, x: e.clientX, y: e.clientY };
          }
        }
      }
    }
    dragStart = null;
  }

  stageEl.addEventListener('pointerup', finishPointer);
  stageEl.addEventListener('pointercancel', finishPointer);

  // 键盘快捷键
  dialog.addEventListener('keydown', (e) => {
    if (!dialog.open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowLeft' && gallery.length > 1) {
      e.preventDefault();
      showAt(currentIndex - 1);
    } else if (e.key === 'ArrowRight' && gallery.length > 1) {
      e.preventDefault();
      showAt(currentIndex + 1);
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      zoomTo(scale * 1.25, null, null, true);
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      zoomTo(scale / 1.25, null, null, true);
    } else if (e.key === '0') {
      e.preventDefault();
      resetTransform(true);
    } else if (e.key.toLowerCase() === 'r') {
      e.preventDefault();
      rotation = (rotation + 90) % 360;
      applyTransform(true);
    }
  });

  // 委托绑定编辑区与阅读区的图片点击事件
  for (const container of containers.filter(Boolean)) {
    container.addEventListener('click', (e) => {
      if (e.defaultPrevented || e.button !== 0) return;
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;

      const img = e.target instanceof HTMLImageElement ? e.target : null;
      if (!img || !isPreviewableImage(img)) return;

      // 若用户刚刚拖选了文字，则不误触放大
      const sel = window.getSelection();
      if (sel && sel.type === 'Range' && sel.toString().trim().length > 0) return;

      const scopeRoot = img.closest('.toastui-editor-contents, .cm-content') || container;
      e.preventDefault();
      openFromImage(img, scopeRoot);
    });
  }

  return {
    close,
    isOpen: () => dialog.open
  };
}