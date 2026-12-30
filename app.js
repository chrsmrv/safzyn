/* ==========================================================================
   safzyn — 100% Client-Side Document Watermark Engine
   Tidak ada data yang dikirim ke server mana pun.
   ========================================================================== */

(function () {
  'use strict';

  // ------------------------------------------------------------------------
  // Konstanta & Konfigurasi
  // ------------------------------------------------------------------------
  const BULAN_ID = [
    'Januari',
    'Februari',
    'Maret',
    'April',
    'Mei',
    'Juni',
    'Juli',
    'Agustus',
    'September',
    'Oktober',
    'November',
    'Desember',
  ];

  const PRESET_DOC_TYPES = ['KTP', 'KK', 'Ijazah', 'STNK'];
  const ALLOWED_EXTENSIONS = new Set(['pdf', 'jpg', 'jpeg', 'png']);
  const ALLOWED_MIMES = new Set(['application/pdf', 'image/jpeg', 'image/png']);

  const PREVIEW_MAX_EDGE = 1280;
  const EXPORT_MAX_EDGE = 2400;
  const EXPORT_MAX_PIXELS = 5_000_000; // Aman untuk RAM browser mobile
  const PDF_BASE_SCALE = 2.0; // ~144-200 DPI tajam untuk teks/NIK
  const JPEG_QUALITY = 0.9;
  const BATCH_DOWNLOAD_DELAY_MS = 480;

  // ------------------------------------------------------------------------
  // State Aplikasi (100% di memori lokal browser)
  // ------------------------------------------------------------------------
  const state = {
    files: [], // Array<{ id, file, kind, ext, docType, customLabel, pageCount, pdfDoc, imgEl, imgUrl, thumbUrl, error }>
    selectedFileId: null,
    previewPage: 1,
    results: [], // Array<{ id, filename, blob, url, thumbUrl, ext, size, sourceName, pageInfo }>
    isProcessing: false,
    isDownloadingAll: false,
    previewRenderToken: 0,
    previewBaseCache: { key: null, canvas: null, origW: 0, origH: 0 },
    rafId: null,
    nextId: 1,
    pdfWorkerReady: false,
    pdfWorkerLoadingPromise: null,
  };

  // ------------------------------------------------------------------------
  // Referensi Elemen DOM
  // ------------------------------------------------------------------------
  const el = {
    dropzone: document.getElementById('dropzone'),
    fileInput: document.getElementById('file-input'),
    btnSelectFiles: document.getElementById('btn-select-files'),
    btnClearFiles: document.getElementById('btn-clear-files'),
    uploadError: document.getElementById('upload-error'),
    fileListWrapper: document.getElementById('file-list-wrapper'),
    fileCountText: document.getElementById('file-count-text'),
    fileList: document.getElementById('file-list'),

    inputPeruntukan: document.getElementById('input-peruntukan'),
    inputTujuan: document.getElementById('input-tujuan'),
    autoDateDisplay: document.getElementById('auto-date-display'),
    wmLine1Preview: document.getElementById('wm-text-preview-line1'),
    wmLine2Preview: document.getElementById('wm-text-preview-line2'),

    modeInputs: document.querySelectorAll('input[name="wm-mode"]'),
    inputColor: document.getElementById('input-color'),
    colorHexLabel: document.getElementById('color-hex-label'),
    swatchBtns: document.querySelectorAll('.swatch-btn'),
    inputSizeRange: document.getElementById('input-size-range'),
    inputSizeNum: document.getElementById('input-size-num'),
    inputOpacity: document.getElementById('input-opacity'),
    opacityValueBadge: document.getElementById('opacity-value-badge'),

    outputFormatInputs: document.querySelectorAll('input[name="output-format"]'),
    outputRuleText: document.getElementById('output-rule-text'),
    tujuanWarning: document.getElementById('tujuan-warning'),

    btnProcess: document.getElementById('btn-process'),
    btnProcessLabel: document.getElementById('btn-process-label'),
    processProgress: document.getElementById('process-progress'),
    progressFill: document.getElementById('progress-fill'),
    progressText: document.getElementById('progress-text'),
    progressPercent: document.getElementById('progress-percent'),
    processError: document.getElementById('process-error'),

    previewSubtitle: document.getElementById('preview-subtitle'),
    previewPageNav: document.getElementById('preview-page-nav'),
    btnPrevPage: document.getElementById('btn-prev-page'),
    btnNextPage: document.getElementById('btn-next-page'),
    pageIndicator: document.getElementById('page-indicator'),
    previewCanvas: document.getElementById('preview-canvas'),
    previewLoading: document.getElementById('preview-loading'),
    previewDimensions: document.getElementById('preview-dimensions'),
    previewOutputName: document.getElementById('preview-output-name'),

    resultsCard: document.getElementById('results-card'),
    resultsCount: document.getElementById('results-count'),
    resultsList: document.getElementById('results-list'),
    btnDownloadAll: document.getElementById('btn-download-all'),
    btnDownloadAllLabel: document.getElementById('btn-download-all-label'),
    batchDownloadNote: document.getElementById('batch-download-note'),
    resultsStaleNote: document.getElementById('results-stale-note'),

    toastContainer: document.getElementById('toast-container'),
  };

  // ------------------------------------------------------------------------
  // Utilitas Umum
  // ------------------------------------------------------------------------
  function formatTanggalIndonesia(date = new Date()) {
    const hari = date.getDate();
    const bulan = BULAN_ID[date.getMonth()];
    const tahun = date.getFullYear();
    return `${hari} ${bulan} ${tahun}`;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  function getFileExtension(filename) {
    const idx = filename.lastIndexOf('.');
    return idx === -1 ? '' : filename.slice(idx + 1).toLowerCase();
  }

  function sanitizeFilenamePart(raw) {
    return String(raw || '')
      .trim()
      .replace(/[\/\\:*?"<>|\x00-\x1f\x7f]/g, '')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^[_.]+|[_.]+$/g, '');
  }

  function getEffectiveDocLabel(item) {
    if (!item) return 'KTP';
    if (item.docType === 'custom') {
      const cleaned = sanitizeFilenamePart(item.customLabel);
      return cleaned || 'Dokumen';
    }
    return sanitizeFilenamePart(item.docType) || 'Dokumen';
  }

  function buildOutputFilename(item, outputExt, pageIndex = null, totalPages = 1) {
    const docPart = getEffectiveDocLabel(item);
    const tujuanPart = sanitizeFilenamePart(el.inputTujuan.value);
    const parts = [docPart];
    if (tujuanPart) parts.push(tujuanPart);
    let base = `${parts.join('_')}_wm`;
    if (pageIndex !== null && totalPages > 1 && (outputExt === 'jpg' || outputExt === 'png')) {
      base += `_hal${pageIndex}`;
    }
    return `${base}.${outputExt}`;
  }

  function ensureUniqueFilename(filename, usedMap) {
    const lower = filename.toLowerCase();
    const count = usedMap.get(lower) || 0;
    usedMap.set(lower, count + 1);
    if (count === 0) return filename;

    const dotIdx = filename.lastIndexOf('.');
    if (dotIdx === -1) return `${filename}_${count + 1}`;
    const name = filename.slice(0, dotIdx);
    const ext = filename.slice(dotIdx);
    return `${name}_${count + 1}${ext}`;
  }

  function guessDocTypeFromName(filename) {
    const upper = filename.toUpperCase();
    if (/\bKTP\b|E[-_ ]?KTP/.test(upper)) return 'KTP';
    if (/\bKK\b|KARTU[-_ ]?KELUARGA/.test(upper)) return 'KK';
    if (/IJAZAH|IJZ/.test(upper)) return 'Ijazah';
    if (/STNK/.test(upper)) return 'STNK';
    return 'KTP';
  }

  function getOutputFormat() {
    const checked = document.querySelector('input[name="output-format"]:checked');
    return checked ? checked.value : 'pdf';
  }

  function getWatermarkSettings(isPlaceholder = false) {
    const peruntukan = el.inputPeruntukan.value.trim();
    const tujuan = el.inputTujuan.value.trim();
    const tanggal = formatTanggalIndonesia(new Date());

    let line1 = '';
    if (peruntukan && tujuan) {
      line1 = `${peruntukan} - ${tujuan}`;
    } else if (peruntukan) {
      line1 = peruntukan;
    } else if (tujuan) {
      line1 = tujuan;
    } else if (isPlaceholder) {
      line1 = 'Peruntukan - Tujuan';
    }

    const modeEl = document.querySelector('input[name="wm-mode"]:checked');
    const sizeVal = clamp(parseInt(el.inputSizeNum.value, 10) || 28, 14, 64);
    const opacityVal = clamp(parseInt(el.inputOpacity.value, 10) || 40, 10, 100);

    return {
      line1,
      line2: tanggal,
      hasUserText: Boolean(peruntukan || tujuan),
      mode: modeEl ? modeEl.value : 'tiled',
      color: el.inputColor.value || '#dc2626',
      size: sizeVal,
      opacity: opacityVal / 100,
    };
  }

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function computeBoundedSize(width, height, maxEdge, maxPixels) {
    let scale = 1;
    const longest = Math.max(width, height);
    if (longest > maxEdge) {
      scale = Math.min(scale, maxEdge / longest);
    }
    const pixels = width * height * scale * scale;
    if (pixels > maxPixels) {
      scale *= Math.sqrt(maxPixels / pixels);
    }
    return {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      scale,
    };
  }

  function isLightColor(hex) {
    const clean = (hex || '').replace('#', '');
    if (clean.length !== 6) return false;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return luminance > 0.78;
  }

  function yieldToBrowser() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function canvasToBlob(canvas, mimeType, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Gagal mengonversi hasil kanvas menjadi file.'));
        },
        mimeType,
        quality
      );
    });
  }

  function showToast(message, type = 'info') {
    const node = document.createElement('div');
    node.className = 'toast';
    if (type === 'error') node.classList.add('is-error');
    if (type === 'success') node.classList.add('is-success');
    node.textContent = message;
    el.toastContainer.appendChild(node);
    setTimeout(() => {
      node.style.opacity = '0';
      node.style.transition = 'opacity 0.2s ease';
      setTimeout(() => node.remove(), 220);
    }, 3200);
  }

  function showError(targetEl, message) {
    if (!message) {
      targetEl.textContent = '';
      targetEl.classList.add('hidden');
      return;
    }
    targetEl.textContent = message;
    targetEl.classList.remove('hidden');
  }

  // ------------------------------------------------------------------------
  // Inisialisasi PDF.js (Aman untuk HTTP maupun file:// offline)
  // ------------------------------------------------------------------------
  function loadScriptOnce(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[data-dynamic-src="${src}"]`);
      if (existing) {
        resolve();
        return;
      }
      const script = document.createElement('script');
      script.src = src;
      script.dataset.dynamicSrc = src;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error(`Gagal memuat modul lokal: ${src}`));
      document.head.appendChild(script);
    });
  }

  async function ensurePdfJsReady() {
    if (!window.pdfjsLib) {
      throw new Error('Pustaka PDF.js lokal tidak ditemukan. Pastikan folder "vendor/" tersedia.');
    }
    if (state.pdfWorkerReady) return;
    if (state.pdfWorkerLoadingPromise) {
      await state.pdfWorkerLoadingPromise;
      return;
    }

    state.pdfWorkerLoadingPromise = (async () => {
      // Pada file://, Web Worker eksternal diblokir oleh kebijakan CORS browser.
      // Memuat pdf.worker.min.js langsung ke thread utama (window.pdfjsWorker)
      // membuat PDF.js berjalan 100% offline tanpa error di Chrome/Edge/Firefox.
      if (window.location.protocol === 'file:') {
        if (!window.pdfjsWorker) {
          await loadScriptOnce('vendor/pdf.worker.min.js');
        }
      } else {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
      }
      state.pdfWorkerReady = true;
    })();

    try {
      await state.pdfWorkerLoadingPromise;
    } finally {
      state.pdfWorkerLoadingPromise = null;
    }
  }

  async function openPdfDocument(file) {
    await ensurePdfJsReady();
    const rawBuffer = await file.arrayBuffer();
    const primaryCopy = new Uint8Array(rawBuffer).slice();
    const backupCopy = new Uint8Array(rawBuffer).slice();

    try {
      const loadingTask = window.pdfjsLib.getDocument({
        data: primaryCopy,
        disableAutoFetch: true,
        disableStream: true,
      });
      return await loadingTask.promise;
    } catch (err) {
      // Fallback: jika worker gagal di lingkungan tertentu, muat worker inline
      if (!window.pdfjsWorker && err && err.name !== 'PasswordException') {
        await loadScriptOnce('vendor/pdf.worker.min.js');
        const retryTask = window.pdfjsLib.getDocument({
          data: backupCopy,
          disableAutoFetch: true,
          disableStream: true,
        });
        return await retryTask.promise;
      }
      throw err;
    }
  }

  // ------------------------------------------------------------------------
  // Pembuatan Thumbnail & Pembacaan File
  // ------------------------------------------------------------------------
  function createThumbnailFromCanvas(sourceCanvas, maxDim = 112) {
    const { width, height } = computeBoundedSize(sourceCanvas.width, sourceCanvas.height, maxDim, maxDim * maxDim);
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = width;
    thumbCanvas.height = height;
    const tCtx = thumbCanvas.getContext('2d');
    tCtx.fillStyle = '#ffffff';
    tCtx.fillRect(0, 0, width, height);
    tCtx.imageSmoothingEnabled = true;
    tCtx.imageSmoothingQuality = 'high';
    tCtx.drawImage(sourceCanvas, 0, 0, width, height);
    const dataUrl = thumbCanvas.toDataURL('image/jpeg', 0.8);
    thumbCanvas.width = 0;
    thumbCanvas.height = 0;
    return dataUrl;
  }

  function loadImageFromUrl(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('File gambar tidak dapat dibaca atau rusak.'));
      img.src = url;
    });
  }

  async function renderPdfPageToCanvas(pdfDoc, pageNum, maxEdge, maxPixels, baseScale = PDF_BASE_SCALE) {
    const page = await pdfDoc.getPage(pageNum);
    const unscaledViewport = page.getViewport({ scale: 1 });
    const origW = unscaledViewport.width;
    const origH = unscaledViewport.height;

    const target = computeBoundedSize(origW * baseScale, origH * baseScale, maxEdge, maxPixels);
    const effectiveScale = target.width / origW;
    const viewport = page.getViewport({ scale: effectiveScale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));

    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport }).promise;
    return { canvas, origW, origH };
  }

  function renderImageToCanvas(imgEl, maxEdge, maxPixels, opaqueWhite = false) {
    const origW = imgEl.naturalWidth || imgEl.width;
    const origH = imgEl.naturalHeight || imgEl.height;
    const { width, height } = computeBoundedSize(origW, origH, maxEdge, maxPixels);

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { alpha: !opaqueWhite });
    if (opaqueWhite) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(imgEl, 0, 0, width, height);
    return { canvas, origW, origH };
  }

  function buildPlaceholderDocumentCanvas() {
    const w = 1000;
    const h = 630;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');

    // Latar kartu dokumen simulasi
    const grad = ctx.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#eef5ff');
    grad.addColorStop(1, '#dbeafe');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Bingkai halus
    ctx.strokeStyle = '#93c5fd';
    ctx.lineWidth = 4;
    ctx.strokeRect(20, 20, w - 40, h - 40);

    // Header simulasi
    ctx.fillStyle = '#1e3a8a';
    ctx.font = '700 28px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('CONTOH PRATINJAU DOKUMEN (KTP / KK / IJAZAH / PDF)', w / 2, 78);

    ctx.fillStyle = '#475569';
    ctx.font = '500 18px "Segoe UI", Arial, sans-serif';
    ctx.fillText('Unggah file Anda untuk melihat pratinjau langsung pada dokumen asli', w / 2, 114);

    // Garis pemisah
    ctx.strokeStyle = '#93c5fd';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(60, 140);
    ctx.lineTo(w - 60, 140);
    ctx.stroke();

    // Blok simulasi data kiri
    ctx.textAlign = 'left';
    const labels = [
      ['Nomor Dokumen', '3201 0123 4567 8901'],
      ['Nama Lengkap', 'CONTOH NAMA PEMILIK'],
      ['Jenis Dokumen', 'Dokumen Identitas / Lampiran'],
      ['Tanggal Terbit', 'Contoh Pratinjau'],
    ];
    let y = 210;
    labels.forEach(([k, v]) => {
      ctx.fillStyle = '#64748b';
      ctx.font = '600 17px "Segoe UI", Arial, sans-serif';
      ctx.fillText(k, 70, y);
      ctx.fillStyle = '#1e293b';
      ctx.font = '700 22px "Segoe UI", Arial, sans-serif';
      ctx.fillText(`: ${v}`, 250, y);
      y += 66;
    });

    // Blok simulasi foto kanan
    ctx.fillStyle = '#bfdbfe';
    ctx.fillRect(720, 185, 200, 260);
    ctx.strokeStyle = '#60a5fa';
    ctx.lineWidth = 2;
    ctx.strokeRect(720, 185, 200, 260);

    // Siluet foto sederhana
    ctx.fillStyle = '#60a5fa';
    ctx.beginPath();
    ctx.arc(820, 275, 44, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(820, 415, 72, Math.PI, 0);
    ctx.fill();

    // Footer simulasi
    ctx.fillStyle = '#475569';
    ctx.font = 'italic 16px "Segoe UI", Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('Seluruh proses berjalan 100% lokal di browser Anda', w / 2, 560);

    return canvas;
  }

  // ------------------------------------------------------------------------
  // Mesin Penggambar Watermark (Inti Aplikasi)
  // ------------------------------------------------------------------------
  function drawTwoLineBlock(ctx, line1, line2, x, y, font1Size, font2Size, lineGap, useLightShadow) {
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    if (useLightShadow) {
      ctx.shadowColor = 'rgba(15, 23, 42, 0.42)';
      ctx.shadowBlur = Math.max(2, font1Size * 0.14);
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 1;
    } else {
      ctx.shadowColor = 'transparent';
      ctx.shadowBlur = 0;
    }

    if (line1 && line2) {
      const totalH = font1Size + lineGap + font2Size;
      const y1 = y - totalH / 2 + font1Size / 2;
      const y2 = y + totalH / 2 - font2Size / 2;

      ctx.font = `700 ${font1Size}px "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`;
      ctx.fillText(line1, x, y1);

      ctx.font = `600 ${font2Size}px "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`;
      ctx.fillText(line2, x, y2);
    } else {
      const text = line1 || line2;
      ctx.font = `700 ${font1Size}px "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`;
      ctx.fillText(text, x, y);
    }

    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
  }

  function applyWatermarkToCanvas(ctx, width, height, settings) {
    const { line1, line2, mode, color, size, opacity } = settings;
    if (!line1 && !line2) return;

    // Skala proporsional agar ukuran huruf konsisten pada KTP, foto 4K, maupun PDF A4
    const refScale = Math.max(0.35, Math.sqrt(width * height) / 900);
    let font1Size = Math.max(11, Math.round(size * refScale));
    let font2Size = Math.max(9, Math.round(font1Size * 0.72));
    let lineGap = Math.max(3, Math.round(font1Size * 0.28));
    const useLightShadow = isLightColor(color);

    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.fillStyle = color;

    if (mode === 'single') {
      // Pastikan teks panjang tidak terpotong di sisi kiri/kanan dokumen
      const maxTextWidth = width * 0.9;
      ctx.font = `700 ${font1Size}px "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`;
      const w1 = line1 ? ctx.measureText(line1).width : 0;
      ctx.font = `600 ${font2Size}px "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`;
      const w2 = line2 ? ctx.measureText(line2).width : 0;
      const maxMeasured = Math.max(w1, w2);

      if (maxMeasured > maxTextWidth && maxMeasured > 0) {
        const fitFactor = maxTextWidth / maxMeasured;
        font1Size = Math.max(10, font1Size * fitFactor);
        font2Size = Math.max(8, font2Size * fitFactor);
        lineGap = Math.max(2, lineGap * fitFactor);
      }

      drawTwoLineBlock(ctx, line1, line2, width / 2, height / 2, font1Size, font2Size, lineGap, useLightShadow);
    } else {
      // Mode Pola Miring Berulang (diagonal -30° memenuhi seluruh dokumen)
      ctx.font = `700 ${font1Size}px "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`;
      const w1 = line1 ? ctx.measureText(line1).width : 0;
      ctx.font = `600 ${font2Size}px "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`;
      const w2 = line2 ? ctx.measureText(line2).width : 0;

      const blockW = Math.max(w1, w2, 80 * refScale);
      const blockH = line1 && line2 ? font1Size + lineGap + font2Size : font1Size;

      const padX = Math.max(font1Size * 2.1, 56 * refScale);
      const padY = Math.max(font1Size * 2.6, 72 * refScale);
      const stepX = blockW + padX;
      const stepY = blockH + padY;

      const diag = Math.hypot(width, height);
      const halfSpan = diag * 0.65;

      ctx.translate(width / 2, height / 2);
      ctx.rotate((-30 * Math.PI) / 180);

      let rowIndex = 0;
      for (let y = -halfSpan; y <= halfSpan; y += stepY) {
        const offsetX = rowIndex % 2 === 1 ? stepX / 2 : 0;
        for (let x = -halfSpan - stepX; x <= halfSpan + stepX; x += stepX) {
          drawTwoLineBlock(ctx, line1, line2, x + offsetX, y, font1Size, font2Size, lineGap, useLightShadow);
        }
        rowIndex += 1;
      }
    }

    ctx.restore();
  }

  // ------------------------------------------------------------------------
  // Manajemen File Input & Labeling
  // ------------------------------------------------------------------------
  async function handleIncomingFiles(fileList) {
    const incoming = Array.from(fileList || []);
    if (incoming.length === 0) return;

    showError(el.uploadError, '');
    const rejected = [];
    const failed = [];
    let addedCount = 0;

    for (const file of incoming) {
      const ext = getFileExtension(file.name);
      const isSupportedExt = ALLOWED_EXTENSIONS.has(ext);
      const isSupportedMime = !file.type || ALLOWED_MIMES.has(file.type.toLowerCase());

      if (!isSupportedExt || (!isSupportedMime && !isSupportedExt)) {
        rejected.push(file.name);
        continue;
      }

      const kind = ext === 'pdf' ? 'pdf' : 'image';
      const item = {
        id: state.nextId++,
        file,
        kind,
        ext: ext === 'jpeg' ? 'jpg' : ext,
        docType: guessDocTypeFromName(file.name),
        customLabel: '',
        pageCount: 1,
        pdfDoc: null,
        imgEl: null,
        imgUrl: null,
        thumbUrl: null,
      };

      try {
        if (kind === 'pdf') {
          const pdfDoc = await openPdfDocument(file);
          item.pdfDoc = pdfDoc;
          item.pageCount = pdfDoc.numPages;

          // Render thumbnail halaman 1
          const { canvas: thumbSrc } = await renderPdfPageToCanvas(pdfDoc, 1, 240, 240 * 240, 1.0);
          item.thumbUrl = createThumbnailFromCanvas(thumbSrc);
          thumbSrc.width = 0;
          thumbSrc.height = 0;
        } else {
          const url = URL.createObjectURL(file);
          item.imgUrl = url;
          const imgEl = await loadImageFromUrl(url);
          item.imgEl = imgEl;

          const { canvas: thumbSrc } = renderImageToCanvas(imgEl, 240, 240 * 240, true);
          item.thumbUrl = createThumbnailFromCanvas(thumbSrc);
          thumbSrc.width = 0;
          thumbSrc.height = 0;
        }

        state.files.push(item);
        addedCount += 1;
      } catch (err) {
        if (item.imgUrl) URL.revokeObjectURL(item.imgUrl);
        if (item.pdfDoc) {
          try {
            await item.pdfDoc.destroy();
          } catch (_) {
            // abaikan
          }
        }
        const reason =
          err && err.name === 'PasswordException'
            ? 'terproteksi password'
            : 'gagal dibaca / rusak';
        failed.push(`${file.name} (${reason})`);
      }
    }

    const errors = [];
    if (rejected.length > 0) {
      errors.push(`Format tidak didukung (dilewati): ${rejected.join(', ')}.`);
    }
    if (failed.length > 0) {
      errors.push(`File gagal dimuat: ${failed.join(', ')}.`);
    }
    if (errors.length > 0) {
      showError(el.uploadError, errors.join(' '));
    }

    if (addedCount > 0) {
      if (!state.selectedFileId && state.files.length > 0) {
        state.selectedFileId = state.files[0].id;
        state.previewPage = 1;
      }
      clearResults();
      renderFileList();
      updateControlsState();
      invalidatePreviewBaseCache();
      schedulePreviewRender();
      showToast(`${addedCount} file berhasil ditambahkan.`, 'success');
    }
  }

  function cleanupFileItem(item) {
    if (item.imgUrl) {
      URL.revokeObjectURL(item.imgUrl);
      item.imgUrl = null;
    }
    if (item.pdfDoc) {
      try {
        item.pdfDoc.destroy();
      } catch (_) {
        // abaikan
      }
      item.pdfDoc = null;
    }
    item.imgEl = null;
  }

  function removeFile(id) {
    const idx = state.files.findIndex((f) => f.id === id);
    if (idx === -1) return;
    const [removed] = state.files.splice(idx, 1);
    cleanupFileItem(removed);

    if (state.selectedFileId === id) {
      const next = state.files[0] || null;
      state.selectedFileId = next ? next.id : null;
      state.previewPage = 1;
      invalidatePreviewBaseCache();
    }

    clearResults();
    renderFileList();
    updateControlsState();
    schedulePreviewRender();
  }

  function clearAllFiles() {
    state.files.forEach(cleanupFileItem);
    state.files = [];
    state.selectedFileId = null;
    state.previewPage = 1;
    el.fileInput.value = '';
    showError(el.uploadError, '');
    showError(el.processError, '');
    clearResults();
    invalidatePreviewBaseCache();
    renderFileList();
    updateControlsState();
    schedulePreviewRender();
  }

  function clearResults() {
    state.results.forEach((res) => {
      if (res.url) URL.revokeObjectURL(res.url);
    });
    state.results = [];
    el.resultsList.innerHTML = '';
    el.resultsCard.classList.add('hidden');
    el.batchDownloadNote.classList.add('hidden');
    if (el.resultsStaleNote) el.resultsStaleNote.classList.add('hidden');
  }

  function markResultsStale() {
    if (state.results.length > 0 && el.resultsStaleNote) {
      el.resultsStaleNote.classList.remove('hidden');
    }
  }

  function getSelectedFile() {
    return state.files.find((f) => f.id === state.selectedFileId) || null;
  }

  function getSampleOutputText(item) {
    const outExt = getOutputFormat();
    if (item.kind === 'pdf' && item.pageCount > 1 && (outExt === 'jpg' || outExt === 'png')) {
      const first = buildOutputFilename(item, outExt, 1, item.pageCount);
      const last = buildOutputFilename(item, outExt, item.pageCount, item.pageCount);
      return `${first} … ${last} (${item.pageCount} file)`;
    }
    return buildOutputFilename(item, outExt, item.kind === 'pdf' ? 1 : null, item.pageCount);
  }

  function refreshFileOutputPreviews() {
    state.files.forEach((item) => {
      const outEl = el.fileList.querySelector(`[data-output-preview="${item.id}"]`);
      if (outEl) {
        outEl.textContent = `Output: ${getSampleOutputText(item)}`;
      }
    });
  }

  function renderFileList() {
    const count = state.files.length;
    el.fileCountText.textContent = String(count);
    el.fileListWrapper.classList.toggle('hidden', count === 0);
    el.btnClearFiles.classList.toggle('hidden', count === 0);
    el.fileList.innerHTML = '';

    state.files.forEach((item) => {
      const isSelected = item.id === state.selectedFileId;
      const card = document.createElement('div');
      card.className = `file-item${isSelected ? ' is-selected' : ''}`;
      card.dataset.fileId = String(item.id);

      // Baris atas: thumbnail + nama + tombol hapus
      const top = document.createElement('div');
      top.className = 'file-item-top';

      const thumb = document.createElement('div');
      thumb.className = 'file-thumb';
      thumb.title = 'Klik untuk melihat pratinjau file ini';
      if (item.thumbUrl) {
        const img = document.createElement('img');
        img.src = item.thumbUrl;
        img.alt = item.file.name;
        thumb.appendChild(img);
      } else {
        thumb.textContent = item.ext.toUpperCase();
      }
      thumb.addEventListener('click', () => selectFileForPreview(item.id));

      const meta = document.createElement('div');
      meta.className = 'file-meta';
      meta.title = 'Klik untuk melihat pratinjau file ini';
      meta.addEventListener('click', () => selectFileForPreview(item.id));

      const nameEl = document.createElement('p');
      nameEl.className = 'file-name';
      nameEl.textContent = item.file.name;

      const infoEl = document.createElement('p');
      infoEl.className = 'file-info';

      const fmtBadge = document.createElement('span');
      fmtBadge.className = `badge ${item.kind === 'pdf' ? 'badge-pdf' : 'badge-img'}`;
      fmtBadge.textContent = item.ext.toUpperCase();
      infoEl.appendChild(fmtBadge);

      const sizeSpan = document.createElement('span');
      sizeSpan.textContent = formatBytes(item.file.size);
      infoEl.appendChild(sizeSpan);

      if (item.kind === 'pdf') {
        const pageSpan = document.createElement('span');
        pageSpan.textContent = `• ${item.pageCount} halaman`;
        infoEl.appendChild(pageSpan);
      }

      if (isSelected) {
        const selBadge = document.createElement('span');
        selBadge.className = 'badge badge-selected';
        selBadge.textContent = 'Pratinjau';
        infoEl.appendChild(selBadge);
      }

      meta.appendChild(nameEl);
      meta.appendChild(infoEl);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'file-remove-btn';
      removeBtn.title = `Hapus ${item.file.name}`;
      removeBtn.setAttribute('aria-label', `Hapus ${item.file.name}`);
      removeBtn.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <polyline points="3 6 5 6 21 6"></polyline>
          <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>
          <path d="M10 11v6"></path>
          <path d="M14 11v6"></path>
          <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
        </svg>
      `;
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeFile(item.id);
      });

      top.appendChild(thumb);
      top.appendChild(meta);
      top.appendChild(removeBtn);

      // Kontrol Label Jenis Dokumen (per file)
      const labelControls = document.createElement('div');
      labelControls.className = 'file-label-controls';

      const selectRow = document.createElement('div');
      selectRow.className = 'file-label-row';

      const labelEl = document.createElement('label');
      const selectId = `doc-type-${item.id}`;
      labelEl.setAttribute('for', selectId);
      labelEl.textContent = 'Jenis Dokumen:';

      const select = document.createElement('select');
      select.id = selectId;
      select.className = 'select';
      PRESET_DOC_TYPES.forEach((type) => {
        const opt = document.createElement('option');
        opt.value = type;
        opt.textContent = type;
        if (item.docType === type) opt.selected = true;
        select.appendChild(opt);
      });
      const customOpt = document.createElement('option');
      customOpt.value = 'custom';
      customOpt.textContent = 'Isi Sendiri (Custom)';
      if (item.docType === 'custom') customOpt.selected = true;
      select.appendChild(customOpt);

      selectRow.appendChild(labelEl);
      selectRow.appendChild(select);

      const customInput = document.createElement('input');
      customInput.type = 'text';
      customInput.className = `input${item.docType === 'custom' ? '' : ' hidden'}`;
      customInput.placeholder = 'Nama dokumen (mis: Surat Kuasa)';
      customInput.maxLength = 50;
      customInput.value = item.customLabel;
      customInput.setAttribute('aria-label', `Nama dokumen kustom untuk ${item.file.name}`);

      const outputPreview = document.createElement('div');
      outputPreview.className = 'file-output-preview';
      outputPreview.dataset.outputPreview = String(item.id);
      outputPreview.textContent = `Output: ${getSampleOutputText(item)}`;

      select.addEventListener('change', () => {
        item.docType = select.value;
        const isCustom = item.docType === 'custom';
        customInput.classList.toggle('hidden', !isCustom);
        if (isCustom) customInput.focus();
        refreshFileOutputPreviews();
        updatePreviewMeta();
        markResultsStale();
      });

      customInput.addEventListener('input', () => {
        item.customLabel = customInput.value;
        refreshFileOutputPreviews();
        updatePreviewMeta();
        markResultsStale();
      });

      labelControls.appendChild(selectRow);
      labelControls.appendChild(customInput);
      labelControls.appendChild(outputPreview);

      card.appendChild(top);
      card.appendChild(labelControls);
      el.fileList.appendChild(card);
    });
  }

  function selectFileForPreview(id) {
    if (state.selectedFileId === id) return;
    state.selectedFileId = id;
    state.previewPage = 1;
    invalidatePreviewBaseCache();
    renderFileList();
    schedulePreviewRender();
  }

  // ------------------------------------------------------------------------
  // Live Preview
  // ------------------------------------------------------------------------
  function invalidatePreviewBaseCache() {
    if (state.previewBaseCache.canvas) {
      state.previewBaseCache.canvas.width = 0;
      state.previewBaseCache.canvas.height = 0;
    }
    state.previewBaseCache = { key: null, canvas: null, origW: 0, origH: 0 };
  }

  function schedulePreviewRender() {
    if (state.rafId !== null) return;
    state.rafId = requestAnimationFrame(() => {
      state.rafId = null;
      renderLivePreview();
    });
  }

  async function renderLivePreview() {
    const token = ++state.previewRenderToken;
    const selected = getSelectedFile();
    const cacheKey = selected ? `${selected.id}:p${state.previewPage}` : 'placeholder';

    try {
      let baseCanvas = state.previewBaseCache.canvas;
      let origW = state.previewBaseCache.origW;
      let origH = state.previewBaseCache.origH;

      if (state.previewBaseCache.key !== cacheKey || !baseCanvas) {
        el.previewLoading.classList.remove('hidden');

        if (!selected) {
          baseCanvas = buildPlaceholderDocumentCanvas();
          origW = baseCanvas.width;
          origH = baseCanvas.height;
        } else if (selected.kind === 'pdf') {
          const safePage = clamp(state.previewPage, 1, selected.pageCount);
          state.previewPage = safePage;
          const rendered = await renderPdfPageToCanvas(
            selected.pdfDoc,
            safePage,
            PREVIEW_MAX_EDGE,
            PREVIEW_MAX_EDGE * PREVIEW_MAX_EDGE,
            2.0
          );
          baseCanvas = rendered.canvas;
          origW = Math.round(rendered.origW);
          origH = Math.round(rendered.origH);
        } else {
          const rendered = renderImageToCanvas(
            selected.imgEl,
            PREVIEW_MAX_EDGE,
            PREVIEW_MAX_EDGE * PREVIEW_MAX_EDGE,
            false
          );
          baseCanvas = rendered.canvas;
          origW = rendered.origW;
          origH = rendered.origH;
        }

        if (token !== state.previewRenderToken) {
          baseCanvas.width = 0;
          baseCanvas.height = 0;
          return;
        }

        invalidatePreviewBaseCache();
        state.previewBaseCache = { key: cacheKey, canvas: baseCanvas, origW, origH };
      }

      // Gambar base + watermark ke previewCanvas
      const pCanvas = el.previewCanvas;
      if (pCanvas.width !== baseCanvas.width || pCanvas.height !== baseCanvas.height) {
        pCanvas.width = baseCanvas.width;
        pCanvas.height = baseCanvas.height;
      }

      const ctx = pCanvas.getContext('2d');
      ctx.clearRect(0, 0, pCanvas.width, pCanvas.height);

      // Jika output JPG atau PDF, tampilkan latar putih agar akurat dengan hasil akhir
      const outExt = getOutputFormat();
      if (outExt === 'jpg' || outExt === 'pdf') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, pCanvas.width, pCanvas.height);
      }

      ctx.drawImage(baseCanvas, 0, 0);

      const wmSettings = getWatermarkSettings(!selected);
      applyWatermarkToCanvas(ctx, pCanvas.width, pCanvas.height, wmSettings);

      updatePreviewMeta();
    } catch (err) {
      console.error('Gagal merender pratinjau:', err);
      showToast('Gagal merender pratinjau dokumen.', 'error');
    } finally {
      if (token === state.previewRenderToken) {
        el.previewLoading.classList.add('hidden');
      }
    }
  }

  function updatePreviewMeta() {
    const selected = getSelectedFile();
    const outExt = getOutputFormat();

    if (!selected) {
      el.previewSubtitle.textContent = 'Contoh tampilan watermark sebelum file diunggah';
      el.previewPageNav.classList.add('hidden');
      el.previewDimensions.textContent = 'Contoh Dokumen (1000 × 630 px)';
      const dummyItem = { docType: 'KTP', customLabel: '' };
      const tujuan = sanitizeFilenamePart(el.inputTujuan.value) || 'Daftar_Beasiswa';
      el.previewOutputName.textContent = `${getEffectiveDocLabel(dummyItem)}_${tujuan}_wm.${outExt}`;
      return;
    }

    el.previewSubtitle.textContent = selected.file.name;

    if (selected.kind === 'pdf' && selected.pageCount > 1) {
      el.previewPageNav.classList.remove('hidden');
      el.pageIndicator.textContent = `Hal ${state.previewPage} / ${selected.pageCount}`;
      el.btnPrevPage.disabled = state.previewPage <= 1;
      el.btnNextPage.disabled = state.previewPage >= selected.pageCount;
    } else {
      el.previewPageNav.classList.add('hidden');
    }

    const { origW, origH } = state.previewBaseCache;
    if (selected.kind === 'pdf') {
      el.previewDimensions.textContent = `PDF Hal ${state.previewPage}/${selected.pageCount} (${origW} × ${origH} pt)`;
    } else {
      el.previewDimensions.textContent = `Gambar asli (${origW} × ${origH} px)`;
    }

    el.previewOutputName.textContent = buildOutputFilename(
      selected,
      outExt,
      selected.kind === 'pdf' ? state.previewPage : null,
      selected.pageCount
    );
  }

  // ------------------------------------------------------------------------
  // Pembaruan Kontrol UI
  // ------------------------------------------------------------------------
  function updateControlsState() {
    const tanggal = formatTanggalIndonesia(new Date());
    el.autoDateDisplay.textContent = tanggal;

    const wmPreview = getWatermarkSettings(true);
    el.wmLine1Preview.textContent = wmPreview.line1;
    el.wmLine2Preview.textContent = wmPreview.line2;

    const outExt = getOutputFormat();
    if (outExt === 'pdf') {
      el.outputRuleText.innerHTML =
        'Untuk PDF multi-halaman ke <strong>.pdf</strong>, seluruh halaman dokumen tetap digabung dalam 1 file PDF. Batch multi-file tetap terpisah.';
    } else {
      el.outputRuleText.innerHTML =
        `Untuk PDF multi-halaman ke <strong>.${outExt}</strong>, setiap halaman diekspor menjadi file gambar terpisah (<code>_hal1</code>, <code>_hal2</code>, dst).`;
    }

    const hasFiles = state.files.length > 0;
    const peruntukanEmpty = !el.inputPeruntukan.value.trim();
    const tujuanEmpty = !el.inputTujuan.value.trim();
    el.tujuanWarning.classList.toggle('hidden', !hasFiles || (!peruntukanEmpty && !tujuanEmpty));

    el.btnProcess.disabled = !hasFiles || state.isProcessing;
    if (!state.isProcessing) {
      el.btnProcessLabel.textContent = hasFiles
        ? `Proses ${state.files.length} File Dokumen`
        : 'Proses & Buat File Watermark';
    }

    refreshFileOutputPreviews();
    updatePreviewMeta();
  }

  function syncColorSwatches(hexColor) {
    const normalized = hexColor.toLowerCase();
    el.colorHexLabel.textContent = normalized.toUpperCase();
    el.swatchBtns.forEach((btn) => {
      const btnColor = (btn.dataset.color || '').toLowerCase();
      btn.classList.toggle('is-active', btnColor === normalized);
    });
  }

  // ------------------------------------------------------------------------
  // Proses Watermark & Ekspor (Batch Terpisah + Multi-Halaman PDF)
  // ------------------------------------------------------------------------
  function setProgress(percent, text) {
    const safePct = clamp(Math.round(percent), 0, 100);
    el.progressFill.style.width = `${safePct}%`;
    el.progressPercent.textContent = `${safePct}%`;
    if (text) el.progressText.textContent = text;
  }

  async function processAllDocuments() {
    if (state.isProcessing || state.files.length === 0) return;

    const outExt = getOutputFormat();
    if (outExt === 'pdf' && !(window.jspdf && window.jspdf.jsPDF)) {
      showError(el.processError, 'Pustaka jsPDF lokal tidak ditemukan. Pastikan folder "vendor/" tersedia.');
      return;
    }

    state.isProcessing = true;
    showError(el.processError, '');
    clearResults();
    el.processProgress.classList.remove('hidden');
    el.btnProcess.disabled = true;
    el.btnProcessLabel.textContent = 'Sedang Memproses...';
    setProgress(0, 'Menyiapkan dokumen...');

    const wmSettings = getWatermarkSettings(false);
    const totalUnits = state.files.reduce((sum, item) => sum + (item.kind === 'pdf' ? item.pageCount : 1), 0);
    let doneUnits = 0;
    const usedNames = new Map();
    const newResults = [];

    try {
      for (let fIdx = 0; fIdx < state.files.length; fIdx += 1) {
        const item = state.files[fIdx];

        if (item.kind === 'pdf') {
          if (outExt === 'pdf') {
            // Semua halaman dari 1 PDF input tetap dalam 1 file PDF output
            const { jsPDF } = window.jspdf;
            let pdfWriter = null;
            let firstThumbUrl = null;

            for (let p = 1; p <= item.pageCount; p += 1) {
              setProgress(
                (doneUnits / totalUnits) * 100,
                `Memproses ${item.file.name} (hal ${p}/${item.pageCount})...`
              );
              await yieldToBrowser();

              const { canvas, origW, origH } = await renderPdfPageToCanvas(
                item.pdfDoc,
                p,
                EXPORT_MAX_EDGE,
                EXPORT_MAX_PIXELS,
                PDF_BASE_SCALE
              );
              const ctx = canvas.getContext('2d', { alpha: false });
              applyWatermarkToCanvas(ctx, canvas.width, canvas.height, wmSettings);

              if (p === 1) {
                firstThumbUrl = createThumbnailFromCanvas(canvas);
              }

              const orientation = origW >= origH ? 'landscape' : 'portrait';
              if (!pdfWriter) {
                pdfWriter = new jsPDF({
                  orientation,
                  unit: 'pt',
                  format: [origW, origH],
                  compress: true,
                });
              } else {
                pdfWriter.addPage([origW, origH], orientation);
              }

              const jpegDataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
              pdfWriter.addImage(jpegDataUrl, 'JPEG', 0, 0, origW, origH, undefined, 'FAST');

              // Bebaskan memori kanvas segera
              canvas.width = 0;
              canvas.height = 0;
              doneUnits += 1;
            }

            const blob = pdfWriter.output('blob');
            const rawName = buildOutputFilename(item, 'pdf');
            const filename = ensureUniqueFilename(rawName, usedNames);
            newResults.push({
              id: state.nextId++,
              filename,
              blob,
              url: URL.createObjectURL(blob),
              thumbUrl: firstThumbUrl,
              ext: 'pdf',
              size: blob.size,
              sourceName: item.file.name,
              pageInfo: item.pageCount > 1 ? `${item.pageCount} halaman` : '1 halaman',
            });
          } else {
            // PDF ke JPG/PNG -> setiap halaman menjadi file gambar terpisah
            const mimeType = outExt === 'png' ? 'image/png' : 'image/jpeg';
            const quality = outExt === 'png' ? undefined : JPEG_QUALITY;

            for (let p = 1; p <= item.pageCount; p += 1) {
              setProgress(
                (doneUnits / totalUnits) * 100,
                `Mengekspor ${item.file.name} (hal ${p}/${item.pageCount})...`
              );
              await yieldToBrowser();

              const { canvas } = await renderPdfPageToCanvas(
                item.pdfDoc,
                p,
                EXPORT_MAX_EDGE,
                EXPORT_MAX_PIXELS,
                PDF_BASE_SCALE
              );
              const ctx = canvas.getContext('2d', { alpha: false });
              applyWatermarkToCanvas(ctx, canvas.width, canvas.height, wmSettings);

              const thumbUrl = createThumbnailFromCanvas(canvas);
              const blob = await canvasToBlob(canvas, mimeType, quality);

              canvas.width = 0;
              canvas.height = 0;
              doneUnits += 1;

              const rawName = buildOutputFilename(item, outExt, p, item.pageCount);
              const filename = ensureUniqueFilename(rawName, usedNames);
              newResults.push({
                id: state.nextId++,
                filename,
                blob,
                url: URL.createObjectURL(blob),
                thumbUrl,
                ext: outExt,
                size: blob.size,
                sourceName: item.file.name,
                pageInfo: item.pageCount > 1 ? `Halaman ${p} dari ${item.pageCount}` : '1 halaman',
              });
            }
          }
        } else {
          // Input gambar (JPG/PNG)
          setProgress((doneUnits / totalUnits) * 100, `Memproses ${item.file.name}...`);
          await yieldToBrowser();

          const flattenWhite = outExt === 'jpg' || outExt === 'pdf';
          const { canvas, origW, origH } = renderImageToCanvas(
            item.imgEl,
            EXPORT_MAX_EDGE,
            EXPORT_MAX_PIXELS,
            flattenWhite
          );
          const ctx = canvas.getContext('2d', { alpha: !flattenWhite });
          applyWatermarkToCanvas(ctx, canvas.width, canvas.height, wmSettings);

          const thumbUrl = createThumbnailFromCanvas(canvas);
          let blob;

          if (outExt === 'pdf') {
            const { jsPDF } = window.jspdf;
            // Konversi piksel ke poin (96 DPI -> 72 pt), dibatasi maks A4 (842 pt) agar rapi saat dicetak
            let pageW = origW * 0.75;
            let pageH = origH * 0.75;
            const maxPt = 842;
            const longestPt = Math.max(pageW, pageH);
            if (longestPt > maxPt) {
              const fit = maxPt / longestPt;
              pageW *= fit;
              pageH *= fit;
            }
            const orientation = pageW >= pageH ? 'landscape' : 'portrait';
            const pdfWriter = new jsPDF({
              orientation,
              unit: 'pt',
              format: [pageW, pageH],
              compress: true,
            });
            const jpegDataUrl = canvas.toDataURL('image/jpeg', JPEG_QUALITY);
            pdfWriter.addImage(jpegDataUrl, 'JPEG', 0, 0, pageW, pageH, undefined, 'FAST');
            blob = pdfWriter.output('blob');
          } else {
            const mimeType = outExt === 'png' ? 'image/png' : 'image/jpeg';
            const quality = outExt === 'png' ? undefined : JPEG_QUALITY;
            blob = await canvasToBlob(canvas, mimeType, quality);
          }

          canvas.width = 0;
          canvas.height = 0;
          doneUnits += 1;

          const rawName = buildOutputFilename(item, outExt);
          const filename = ensureUniqueFilename(rawName, usedNames);
          newResults.push({
            id: state.nextId++,
            filename,
            blob,
            url: URL.createObjectURL(blob),
            thumbUrl,
            ext: outExt,
            size: blob.size,
            sourceName: item.file.name,
            pageInfo: `${origW} × ${origH} px`,
          });
        }
      }

      setProgress(100, `Selesai! ${newResults.length} file siap diunduh.`);
      state.results = newResults;
      renderResults();
      showToast(`${newResults.length} file watermark berhasil dibuat.`, 'success');

      // Gulir halus ke hasil pada layar kecil/mobile
      if (window.innerWidth < 1024) {
        el.resultsCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (err) {
      console.error('Kesalahan saat memproses:', err);
      // Bersihkan URL sementara yang sempat dibuat
      newResults.forEach((res) => res.url && URL.revokeObjectURL(res.url));
      showError(
        el.processError,
        `Terjadi kesalahan saat memproses dokumen: ${err && err.message ? err.message : 'Gagal membuat file output.'}`
      );
      showToast('Gagal memproses dokumen.', 'error');
    } finally {
      state.isProcessing = false;
      updateControlsState();
    }
  }

  function renderResults() {
    const count = state.results.length;
    el.resultsCount.textContent = String(count);
    el.resultsList.innerHTML = '';

    if (count === 0) {
      el.resultsCard.classList.add('hidden');
      return;
    }

    el.resultsCard.classList.remove('hidden');
    el.btnDownloadAll.classList.toggle('hidden', count <= 1);
    el.batchDownloadNote.classList.toggle('hidden', count <= 1);
    if (el.resultsStaleNote) el.resultsStaleNote.classList.add('hidden');

    state.results.forEach((res) => {
      const itemEl = document.createElement('div');
      itemEl.className = 'result-item';

      const thumb = document.createElement('div');
      thumb.className = 'result-thumb';
      if (res.thumbUrl) {
        const img = document.createElement('img');
        img.src = res.thumbUrl;
        img.alt = res.filename;
        thumb.appendChild(img);
      } else {
        thumb.textContent = res.ext.toUpperCase();
      }

      const meta = document.createElement('div');
      meta.className = 'result-meta';

      const nameEl = document.createElement('p');
      nameEl.className = 'result-filename';
      nameEl.textContent = res.filename;

      const subEl = document.createElement('p');
      subEl.className = 'result-sub';

      const badge = document.createElement('span');
      badge.className = `badge ${res.ext === 'pdf' ? 'badge-pdf' : 'badge-img'}`;
      badge.textContent = res.ext.toUpperCase();
      subEl.appendChild(badge);

      const details = document.createElement('span');
      details.textContent = `${formatBytes(res.size)} • ${res.pageInfo}`;
      subEl.appendChild(details);

      meta.appendChild(nameEl);
      meta.appendChild(subEl);

      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'btn btn-outline btn-sm result-dl-btn';
      dlBtn.innerHTML = `
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
          <polyline points="7 10 12 15 17 10"></polyline>
          <line x1="12" y1="15" x2="12" y2="3"></line>
        </svg>
        <span>Download</span>
      `;
      dlBtn.addEventListener('click', () => triggerDownload(res));

      itemEl.appendChild(thumb);
      itemEl.appendChild(meta);
      itemEl.appendChild(dlBtn);
      el.resultsList.appendChild(itemEl);
    });
  }

  function triggerDownload(resultItem) {
    const a = document.createElement('a');
    a.href = resultItem.url;
    a.download = resultItem.filename;
    a.rel = 'noopener';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  async function downloadAllResults() {
    if (state.isDownloadingAll || state.results.length === 0) return;
    state.isDownloadingAll = true;
    el.btnDownloadAll.disabled = true;

    const total = state.results.length;
    try {
      for (let i = 0; i < total; i += 1) {
        el.btnDownloadAllLabel.textContent = `Mengunduh ${i + 1}/${total}...`;
        triggerDownload(state.results[i]);
        if (i < total - 1) {
          await sleep(BATCH_DOWNLOAD_DELAY_MS);
        }
      }
      showToast(`Pengunduhan ${total} file telah dimulai.`, 'success');
    } finally {
      state.isDownloadingAll = false;
      el.btnDownloadAll.disabled = false;
      el.btnDownloadAllLabel.textContent = 'Download Semua';
    }
  }

  // ------------------------------------------------------------------------
  // Binding Event Listener
  // ------------------------------------------------------------------------
  function bindEvents() {
    // Upload via tombol / area dropzone
    el.btnSelectFiles.addEventListener('click', (e) => {
      e.stopPropagation();
      el.fileInput.click();
    });

    el.dropzone.addEventListener('click', () => {
      el.fileInput.click();
    });

    el.dropzone.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        el.fileInput.click();
      }
    });

    el.fileInput.addEventListener('change', async () => {
      await handleIncomingFiles(el.fileInput.files);
      el.fileInput.value = '';
    });

    // Drag & Drop
    ['dragenter', 'dragover'].forEach((evtName) => {
      el.dropzone.addEventListener(evtName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.dropzone.classList.add('is-dragover');
      });
    });

    ['dragleave', 'drop'].forEach((evtName) => {
      el.dropzone.addEventListener(evtName, (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.dropzone.classList.remove('is-dragover');
      });
    });

    el.dropzone.addEventListener('drop', async (e) => {
      const dropped = e.dataTransfer ? e.dataTransfer.files : null;
      await handleIncomingFiles(dropped);
    });

    el.btnClearFiles.addEventListener('click', clearAllFiles);

    // Input teks watermark
    el.inputPeruntukan.addEventListener('input', () => {
      updateControlsState();
      markResultsStale();
      schedulePreviewRender();
    });

    el.inputTujuan.addEventListener('input', () => {
      updateControlsState();
      markResultsStale();
      schedulePreviewRender();
    });

    // Mode tata letak
    el.modeInputs.forEach((radio) => {
      radio.addEventListener('change', () => {
        markResultsStale();
        schedulePreviewRender();
      });
    });

    // Warna teks & swatches
    el.inputColor.addEventListener('input', () => {
      syncColorSwatches(el.inputColor.value);
      markResultsStale();
      schedulePreviewRender();
    });

    el.swatchBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const color = btn.dataset.color;
        if (!color) return;
        el.inputColor.value = color;
        syncColorSwatches(color);
        markResultsStale();
        schedulePreviewRender();
      });
    });

    // Ukuran huruf (slider <-> input angka)
    el.inputSizeRange.addEventListener('input', () => {
      el.inputSizeNum.value = el.inputSizeRange.value;
      markResultsStale();
      schedulePreviewRender();
    });

    el.inputSizeNum.addEventListener('input', () => {
      const raw = parseInt(el.inputSizeNum.value, 10);
      if (!Number.isNaN(raw)) {
        el.inputSizeRange.value = String(clamp(raw, 14, 64));
        markResultsStale();
        schedulePreviewRender();
      }
    });

    el.inputSizeNum.addEventListener('blur', () => {
      const clamped = clamp(parseInt(el.inputSizeNum.value, 10) || 28, 14, 64);
      el.inputSizeNum.value = String(clamped);
      el.inputSizeRange.value = String(clamped);
      markResultsStale();
      schedulePreviewRender();
    });

    // Transparansi
    el.inputOpacity.addEventListener('input', () => {
      el.opacityValueBadge.textContent = `${el.inputOpacity.value}%`;
      markResultsStale();
      schedulePreviewRender();
    });

    // Format output
    el.outputFormatInputs.forEach((radio) => {
      radio.addEventListener('change', () => {
        updateControlsState();
        markResultsStale();
        schedulePreviewRender();
      });
    });

    // Navigasi halaman PDF di preview
    el.btnPrevPage.addEventListener('click', () => {
      const selected = getSelectedFile();
      if (!selected || selected.kind !== 'pdf' || state.previewPage <= 1) return;
      state.previewPage -= 1;
      schedulePreviewRender();
    });

    el.btnNextPage.addEventListener('click', () => {
      const selected = getSelectedFile();
      if (!selected || selected.kind !== 'pdf' || state.previewPage >= selected.pageCount) return;
      state.previewPage += 1;
      schedulePreviewRender();
    });

    // Tombol proses & download semua
    el.btnProcess.addEventListener('click', processAllDocuments);
    el.btnDownloadAll.addEventListener('click', downloadAllResults);

    // Bersihkan Object URL & memori PDF saat halaman ditutup / di-refresh
    window.addEventListener('beforeunload', () => {
      state.files.forEach(cleanupFileItem);
      state.results.forEach((res) => res.url && URL.revokeObjectURL(res.url));
      invalidatePreviewBaseCache();
    });

    // Pastikan tanggal selalu real-time jika tab terbuka melewati tengah malam
    setInterval(() => {
      const current = formatTanggalIndonesia(new Date());
      if (el.autoDateDisplay.textContent !== current) {
        updateControlsState();
        schedulePreviewRender();
      }
    }, 60_000);
  }

  // ------------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------------
  function init() {
    syncColorSwatches(el.inputColor.value);
    bindEvents();
    updateControlsState();
    schedulePreviewRender();
  }

  init();
})();
