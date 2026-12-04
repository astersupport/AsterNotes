const A4_WIDTH_PT = 595.28;
const A4_HEIGHT_PT = 841.89;
const PAGE_MARGIN_PT = 24;
const PRINTABLE_WIDTH_PT = A4_WIDTH_PT - PAGE_MARGIN_PT * 2;
const PRINTABLE_HEIGHT_PT = A4_HEIGHT_PT - PAGE_MARGIN_PT * 2;

function loadImageFromBlob(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err || new Error('解析渲染图片失败'));
    };
    img.src = url;
  });
}

function base64ToUint8Array(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function concatUint8Arrays(chunks) {
  const totalLength = chunks.reduce((sum, item) => sum + item.byteLength, 0);
  const result = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

function isBackgroundRow(data, width, rowIndex, bg) {
  const rowOffset = rowIndex * width * 4;
  const step = Math.max(1, Math.floor(width / 180));
  for (let x = 0; x < width; x += step) {
    const idx = rowOffset + x * 4;
    const diff =
      Math.abs(data[idx] - bg.r) +
      Math.abs(data[idx + 1] - bg.g) +
      Math.abs(data[idx + 2] - bg.b);
    if (diff > 24) return false;
  }
  return true;
}

function findCleanBreakY(ctx, width, startY, idealEndY, bg) {
  const maxScan = Math.min(180, Math.floor((idealEndY - startY) * 0.25));
  if (maxScan <= 8) return idealEndY;

  const scanTop = Math.max(startY + 1, idealEndY - maxScan);
  const scanHeight = idealEndY - scanTop;
  const imageData = ctx.getImageData(0, scanTop, width, scanHeight).data;

  let consecutiveBlank = 0;
  for (let row = scanHeight - 1; row >= 0; row -= 1) {
    if (isBackgroundRow(imageData, width, row, bg)) {
      consecutiveBlank += 1;
      if (consecutiveBlank >= 4) {
        return scanTop + row + 2;
      }
    } else {
      consecutiveBlank = 0;
    }
  }
  return idealEndY;
}

async function sliceBlobToJpegPages(blob) {
  const img = await loadImageFromBlob(blob);
  const width = img.naturalWidth || img.width;
  const height = img.naturalHeight || img.height;
  if (!width || !height) return [];

  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = width;
  fullCanvas.height = height;
  const fullCtx = fullCanvas.getContext('2d', { willReadFrequently: true });
  fullCtx.drawImage(img, 0, 0);

  const sample = fullCtx.getImageData(2, 2, 1, 1).data;
  const bg = {
    r: sample[3] > 0 ? sample[0] : 255,
    g: sample[3] > 0 ? sample[1] : 255,
    b: sample[3] > 0 ? sample[2] : 255
  };

  const maxSliceHeightPx = Math.max(
    1,
    Math.floor(width * (PRINTABLE_HEIGHT_PT / PRINTABLE_WIDTH_PT))
  );

  const slices = [];
  let y = 0;
  while (y < height) {
    let nextY = Math.min(height, y + maxSliceHeightPx);
    if (nextY < height) {
      nextY = findCleanBreakY(fullCtx, width, y, nextY, bg);
    }
    const sliceHeight = Math.max(1, nextY - y);

    const pageCanvas = document.createElement('canvas');
    pageCanvas.width = width;
    pageCanvas.height = sliceHeight;
    const pageCtx = pageCanvas.getContext('2d');
    pageCtx.fillStyle = `rgb(${bg.r}, ${bg.g}, ${bg.b})`;
    pageCtx.fillRect(0, 0, width, sliceHeight);
    pageCtx.drawImage(fullCanvas, 0, y, width, sliceHeight, 0, 0, width, sliceHeight);

    const dataUrl = pageCanvas.toDataURL('image/jpeg', 0.94);
    const jpegBytes = base64ToUint8Array(dataUrl.split(',')[1]);
    slices.push({ width, height: sliceHeight, jpegBytes, bg });

    y = nextY;
  }

  return slices;
}

export async function buildPdfFromImageBlobs(blobs) {
  const pages = [];
  for (const blob of blobs) {
    const sliced = await sliceBlobToJpegPages(blob);
    pages.push(...sliced);
  }
  if (!pages.length) {
    throw new Error('没有可写入 PDF 的页面内容');
  }

  const encoder = new TextEncoder();
  const chunks = [];
  let byteOffset = 0;
  const pushBytes = (bytes) => {
    chunks.push(bytes);
    byteOffset += bytes.byteLength;
  };
  const pushText = (str) => pushBytes(encoder.encode(str));

  pushBytes(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const totalObjects = 2 + pages.length * 3;
  const offsets = new Array(totalObjects + 1).fill(0);

  offsets[1] = byteOffset;
  pushText('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  const pageIds = pages.map((_, i) => 3 + i * 3);
  offsets[2] = byteOffset;
  pushText(
    `2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>\nendobj\n`
  );

  pages.forEach((page, i) => {
    const pageObjId = 3 + i * 3;
    const contentObjId = 4 + i * 3;
    const imageObjId = 5 + i * 3;

    const scale = Math.min(PRINTABLE_WIDTH_PT / page.width, PRINTABLE_HEIGHT_PT / page.height);
    const drawW = page.width * scale;
    const drawH = page.height * scale;
    const x = (A4_WIDTH_PT - drawW) / 2;
    const y = A4_HEIGHT_PT - PAGE_MARGIN_PT - drawH;

    const r = (page.bg.r / 255).toFixed(4);
    const g = (page.bg.g / 255).toFixed(4);
    const b = (page.bg.b / 255).toFixed(4);

    const contentStream =
      `${r} ${g} ${b} rg\n0 0 ${A4_WIDTH_PT.toFixed(2)} ${A4_HEIGHT_PT.toFixed(2)} re f\n` +
      `q\n${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${x.toFixed(2)} ${y.toFixed(2)} cm\n/Im0 Do\nQ\n`;
    const contentBytes = encoder.encode(contentStream);

    offsets[pageObjId] = byteOffset;
    pushText(
      `${pageObjId} 0 obj\n` +
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4_WIDTH_PT.toFixed(2)} ${A4_HEIGHT_PT.toFixed(2)}] ` +
      `/Resources << /XObject << /Im0 ${imageObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>\n` +
      `endobj\n`
    );

    offsets[contentObjId] = byteOffset;
    pushText(`${contentObjId} 0 obj\n<< /Length ${contentBytes.byteLength} >>\nstream\n`);
    pushBytes(contentBytes);
    pushText('\nendstream\nendobj\n');

    offsets[imageObjId] = byteOffset;
    pushText(
      `${imageObjId} 0 obj\n` +
      `<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} ` +
      `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpegBytes.byteLength} >>\n` +
      `stream\n`
    );
    pushBytes(page.jpegBytes);
    pushText('\nendstream\nendobj\n');
  });

  const xrefOffset = byteOffset;
  pushText(`xref\n0 ${totalObjects + 1}\n0000000000 65535 f \n`);
  for (let id = 1; id <= totalObjects; id += 1) {
    pushText(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  }
  pushText(
    `trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  return concatUint8Arrays(chunks);
}