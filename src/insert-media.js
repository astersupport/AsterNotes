import { invoke } from '@tauri-apps/api/core';

const MAX_ATTACHMENT_BYTES = 40 * 1024 * 1024;

function stripExtension(name) {
  const dot = String(name || '').lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : String(name || '');
}

function encodeRelPathForMarkdown(relPath) {
  return String(relPath || '')
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

export function createMediaInsertControls({
  mountContainer,
  getEditor,
  isTauriRuntime,
  getRootPath,
  getCurrentPath,
  getNodeInfo,
  setStatus
}) {
  if (!mountContainer) return null;

  const divider = document.createElement('span');
  divider.className = 'aster-toolbar-divider';
  divider.setAttribute('aria-hidden', 'true');

  const imageBtn = document.createElement('button');
  imageBtn.type = 'button';
  imageBtn.id = 'insertImageToolbarBtn';
  imageBtn.className = 'aster-nav-btn aster-media-btn';
  imageBtn.title = '插入图片（打包进当前 TextPack）';
  imageBtn.setAttribute('aria-label', '插入图片');
  imageBtn.innerHTML = `
    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="2.8" y="3.5" width="14.4" height="13" rx="2.2"/>
      <circle cx="7.4" cy="7.8" r="1.3" fill="currentColor" stroke="none"/>
      <path d="M3.2 14l4.2-4.1 2.9 2.8 2.2-2.1 4.3 3.9"/>
    </svg>
  `;

  const attachBtn = document.createElement('button');
  attachBtn.type = 'button';
  attachBtn.id = 'insertAttachmentToolbarBtn';
  attachBtn.className = 'aster-nav-btn aster-media-btn';
  attachBtn.title = '上传附件（PDF / Word / 压缩包等，存入同级「附件」目录）';
  attachBtn.setAttribute('aria-label', '上传附件');
  attachBtn.innerHTML = `
    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M15.8 9.2 9.4 15.6a4 4 0 0 1-5.6-5.6l7.1-7.1a2.6 2.6 0 0 1 3.7 3.7l-7.1 7.1a1.3 1.3 0 0 1-1.9-1.9l6.3-6.3"/>
    </svg>
  `;

  mountContainer.append(divider, imageBtn, attachBtn);

  function insertImageFile(file) {
    const editor = getEditor?.();
    if (!editor || !file) return;
    const alt = stripExtension(file.name) || '图片';
    editor.eventEmitter.emit(
      'addImageBlobHook',
      file,
      (imageUrl, altText) => {
        if (!imageUrl) return;
        editor.exec('addImage', {
          imageUrl,
          altText: altText || alt
        });
      },
      'ui'
    );
  }

  async function insertAttachmentFile(file) {
    if (!file) return;
    if (file.type && file.type.startsWith('image/')) {
      insertImageFile(file);
      return;
    }

    const editor = getEditor?.();
    if (!editor) return;

    if (!isTauriRuntime?.() || !getRootPath?.()) {
      setStatus?.('请先在左侧打开本地仓库文件夹，再上传附件');
      return;
    }

    if (file.size > MAX_ATTACHMENT_BYTES) {
      setStatus?.(`附件「${file.name}」超过 40MB，建议直接放入仓库「附件」目录后引用`, 5000);
      return;
    }

    const rootPath = getRootPath();
    const docPath = getCurrentPath?.() || rootPath;
    const nodeInfo = docPath ? getNodeInfo?.(docPath) : null;

    try {
      setStatus?.(`正在保存附件：${file.name}…`, 2500);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const saved = await invoke('save_vault_attachment', {
        rootPath,
        docPath,
        docParent: nodeInfo?.parentPath || null,
        fileName: file.name,
        bytes: Array.from(bytes)
      });

      const linkUrl = encodeRelPathForMarkdown(saved.relPath);
      editor.exec('addLink', {
        linkText: saved.fileName,
        linkUrl
      });
      setStatus?.(`已上传附件：${saved.fileName}（存入同级「附件」目录）`, 3200);
    } catch (err) {
      setStatus?.(`上传附件失败：${err?.message || err}`, 5000);
    }
  }

  function pickFiles({ accept = '', multiple = true, onFiles }) {
    const input = document.createElement('input');
    input.type = 'file';
    if (accept) input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    document.body.appendChild(input);

    input.addEventListener('change', async () => {
      const files = [...(input.files || [])];
      input.remove();
      if (files.length) {
        await onFiles(files);
      }
    });
    input.click();
  }

  imageBtn.addEventListener('click', () => {
    pickFiles({
      accept: 'image/*',
      multiple: true,
      onFiles: async (files) => {
        for (const f of files) {
          insertImageFile(f);
        }
      }
    });
  });

  attachBtn.addEventListener('click', () => {
    pickFiles({
      accept: '',
      multiple: true,
      onFiles: async (files) => {
        for (const f of files) {
          await insertAttachmentFile(f);
        }
      }
    });
  });

  return { imageBtn, attachBtn };
}