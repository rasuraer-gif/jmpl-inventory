// ============================================================
// app.js — JMPL Inventory Tracking System
// Main application bootstrap, routing and navigation
// ============================================================

// ── Global Utilities ───────────────────────────────────────
function escHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function debounce(fn, delay = 120) {
  let timer = null;
  return function(...args) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      fn.apply(this, args);
    }, delay);
  };
}

function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const icons = { success: '✅', error: '❌', warning: '⚠️', info: 'ℹ️' };
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  const iconSpan = document.createElement('span');
  iconSpan.className = 'toast-icon';
  iconSpan.textContent = icons[type] || 'ℹ️';
  const msgSpan = document.createElement('span');
  msgSpan.className = 'toast-msg';
  msgSpan.textContent = String(message || '');
  toast.appendChild(iconSpan);
  toast.appendChild(msgSpan);
  container.appendChild(toast);
  setTimeout(() => { toast.classList.add('out'); setTimeout(() => toast.remove(), 300); }, 3500);
}

// Dynamic asynchronous script loader with caching
function loadScriptAsync(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      if (existing.dataset.loaded === 'true' || window.XLSX || window.Chart || window.Html5Qrcode || window.html2pdf) return resolve();
      existing.addEventListener('load', () => resolve());
      existing.addEventListener('error', (e) => reject(e));
      return;
    }
    const script = document.createElement('script');
    script.src = src;
    script.async = true;
    script.onload = () => {
      script.dataset.loaded = 'true';
      resolve();
    };
    script.onerror = (e) => reject(e);
    document.head.appendChild(script);
  });
}
window.loadScriptAsync = loadScriptAsync;

function ensureXLSX() {
  if (typeof XLSX !== 'undefined') return Promise.resolve(window.XLSX);
  return loadScriptAsync('./xlsx.full.min.js').then(() => window.XLSX);
}
window.ensureXLSX = ensureXLSX;

// Global Loss Warning Dialog — shown when loss qty > 10% and no notes provided
function showLossWarning(onOk) {
  const existing = document.getElementById('_loss-warn-overlay');
  if (existing) existing.remove();
  const overlay = document.createElement('div');
  overlay.id = '_loss-warn-overlay';
  overlay.style.cssText = [
    'position:fixed','top:0','left:0','width:100%','height:100%',
    'background:rgba(0,0,0,0.65)','z-index:99999',
    'display:flex','align-items:center','justify-content:center',
    'backdrop-filter:blur(4px)'
  ].join(';');
  overlay.innerHTML = `
    <div style="background:var(--bg-card,#1e293b);border:1px solid var(--accent-red,#ef4444);border-radius:16px;
                padding:32px 28px;max-width:420px;width:90%;text-align:center;
                box-shadow:0 20px 60px rgba(239,68,68,0.3);animation:fadeInScale 0.2s ease;">
      <div style="font-size:48px;margin-bottom:12px;">⚠️</div>
      <h3 style="font-size:17px;font-weight:700;color:#f97316;margin:0 0 10px;">High Loss Quantity Detected</h3>
      <p style="font-size:14px;color:var(--text-secondary,#94a3b8);margin:0 0 20px;line-height:1.6;">
        Loss quantity is higher than expected <strong style="color:#f97316;">(>10%)</strong>.<br>
        <strong style="color:var(--text-primary,#f8fafc);">Comments / Notes are mandatory to proceed.</strong>
      </p>
      <p style="font-size:12.5px;color:var(--text-muted,#64748b);margin:0 0 24px;">
        Please fill in the Notes/Comments field explaining the reason before submitting.
      </p>
      <button id="_loss-warn-ok" style="background:#f97316;border:none;color:#fff;font-weight:700;
              font-size:14px;padding:10px 36px;border-radius:8px;cursor:pointer;
              transition:background 0.2s;width:100%;max-width:200px;">
        OK, Got It
      </button>
    </div>
    <style>
      @keyframes fadeInScale {
        from { opacity:0; transform:scale(0.85); }
        to   { opacity:1; transform:scale(1); }
      }
    </style>`;
  document.body.appendChild(overlay);
  const btn = overlay.querySelector('#_loss-warn-ok');
  const close = () => { overlay.remove(); if (typeof onOk === 'function') onOk(); };
  btn.addEventListener('click', close);
  overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
}


function showModal(id) {
  const el = document.getElementById(id);
  if (el) { el.classList.remove('hidden'); el.classList.add('modal-overlay'); }
}
function hideModal(id) {
  const el = document.getElementById(id);
  if (el) { el.classList.add('hidden'); }
}
function closeAllModals() {
  document.querySelectorAll('.modal-overlay:not(.hidden)').forEach(m => m.classList.add('hidden'));
}

function formatDate(iso) {
  if (!iso) return '—';
  try {
    const d = new Date(iso);
    return d.toLocaleDateString('en-IN', { day:'2-digit', month:'short', year:'numeric' });
  } catch { return iso.slice(0,10); }
}
function formatNum(n) { return n == null ? '0' : Number(n).toLocaleString('en-IN'); }
function today() { return new Date().toISOString().slice(0,10); }
function nowISO() { return new Date().toISOString(); }

var STAGE_LABELS = window.STAGE_LABELS = window.STAGE_LABELS || {
  production: 'Production',
  cryogenic: 'Cryogenic',
  deflashing: 'Manual DE Flashing',
  'waiting-trimming': 'Waiting for Trimming',
  trimming: 'Trimming',
  'post-curing': 'Post Curing',
  'waiting-visual': 'Waiting for Visual',
  visual: 'Visual Inspection',
  gauge: 'Gauge Inspection',
  quality: 'QC Final',
  store: 'Store'
};

function generateQRCodeDataUri(text, size = 240) {
  if (!text) return '';
  const cleanText = String(text).trim();
  const QRCodeLib = window.QRCode || (window.opener && window.opener.QRCode);
  if (!QRCodeLib) return '';
  try {
    const div = document.createElement('div');
    const level = (QRCodeLib.CorrectLevel && (QRCodeLib.CorrectLevel.L !== undefined)) ? QRCodeLib.CorrectLevel.L : 1;
    new QRCodeLib(div, {
      text: cleanText,
      width: size,
      height: size,
      correctLevel: level
    });
    const canvas = div.querySelector('canvas');
    if (canvas && canvas.toDataURL) {
      return canvas.toDataURL('image/png');
    }
    const img = div.querySelector('img');
    if (img && img.src && img.src.startsWith('data:')) {
      return img.src;
    }
  } catch (err) {
    console.warn('generateQRCodeDataUri error for:', cleanText, err);
  }
  return '';
}

function printBarcode(batchId, isDuplicate = false) {
  const batch = DB.Batches.find(batchId);
  if (!batch) { showToast('Batch not found', 'error'); return; }

  const printWindow = window.open('', '_blank', 'width=600,height=800');
  if (!printWindow) {
    showToast('Popup blocked! Please allow popups for printing.', 'warning');
    return;
  }

  const isReprocess = !!(batch.isReprocess || batch.isLossReprocess || (batch.batchNo && (batch.batchNo.includes('REP') || batch.batchNo.includes('LREP'))));
  const parent = batch.parentBatchId ? (DB.Batches.find(batch.parentBatchId) || {}) : {};
  const effectiveMouldNo = batch.mouldNo != null ? batch.mouldNo : (parent.mouldNo != null ? parent.mouldNo : null);
  const effectiveInternalBatchNo = batch.internalBatchNo || parent.internalBatchNo || '—';
  const effectiveProdDate = batch.productionDate || parent.productionDate || batch.createdAt;
  const formattedDate = effectiveProdDate ? formatDate(effectiveProdDate) : formatDate(batch.createdAt);

  const part = DB.Master.find(batch.partId) || (parent.partId ? DB.Master.find(parent.partId) : null) || DB.Master.all().find(p => p.partNo === batch.partNo || p.jmrefNo === batch.jmrefNo || p.partNo === parent.partNo || p.jmrefNo === parent.jmrefNo) || {};
  let mouldType = '—';
  let processFlow = '—';
  if (effectiveMouldNo != null && part.moulds) {
    const m = part.moulds.find(x => Number(x.mouldNo) === Number(effectiveMouldNo));
    if (m) {
      mouldType = m.mouldType || '—';
      processFlow = m.processFlow || '—';
    }
  }

  const reprocessTarget = batch.reprocessDestination || batch.currentStage || 'cryogenic';
  const targetStageName = STAGE_LABELS[reprocessTarget] || (reprocessTarget ? (reprocessTarget.charAt(0).toUpperCase() + reprocessTarget.slice(1)) : 'Cryogenic');
  const reprocessBannerHtml = isReprocess
    ? `<div class="duplicate-tag reprocess-tag" style="font-size: 4pt !important; line-height: 1.1; font-weight: 900; letter-spacing: 0.2px; border: 1px solid #000; background: #fff; color: #000; padding: 0.5px 1px; width: 100%; box-sizing: border-box; text-align: center; margin: 0.5px 0;">****Reprocess(${targetStageName})***</div>`
    : '';

  const qrDataUri = generateQRCodeDataUri(batch.batchNo, 240);

  const detailRowsHtml = batch.isStockUpload ? `
    <div class="detail-row">
      <span class="label">JMREF:</span>
      <span class="value">${batch.jmrefNo || '—'}</span>
    </div>
    <div class="detail-row">
      <span class="label">Part No:</span>
      <span class="value">${batch.partNo || '—'}</span>
    </div>
    <div class="detail-row">
      <span class="label">Stage:</span>
      <span class="value">${STAGE_LABELS[batch.currentStage] || batch.currentStage} (Stock)</span>
    </div>
    <div class="detail-row">
      <span class="label">Qty:</span>
      <span class="value">${Number(batch.initialQty).toLocaleString('en-IN')}</span>
    </div>
    <div class="detail-row">
      <span class="label">Date:</span>
      <span class="value">${formattedDate}</span>
    </div>
  ` : isReprocess ? `
    <div class="detail-row">
      <span class="label">JMREF:</span>
      <span class="value">${batch.jmrefNo || parent.jmrefNo || '—'}</span>
    </div>
    <div class="detail-row">
      <span class="label">Part No:</span>
      <span class="value">${batch.partNo || parent.partNo || '—'}</span>
    </div>
    <div class="detail-row">
      <span class="label">Reprocess Qty:</span>
      <span class="value">${formatNum(batch.initialQty || batch.currentQty || 0)} pcs</span>
    </div>
    <div class="detail-row">
      <span class="label">Mould No:</span>
      <span class="value">${effectiveMouldNo != null ? effectiveMouldNo : '—'} (${mouldType})</span>
    </div>
  ` : `
    <div class="detail-row">
      <span class="label">JMREF:</span>
      <span class="value">${batch.jmrefNo || '—'}</span>
    </div>
    <div class="detail-row">
      <span class="label">Part No:</span>
      <span class="value">${batch.partNo || '—'}</span>
    </div>
    <div class="detail-row">
      <span class="label">Prod Date:</span>
      <span class="value">${formattedDate}</span>
    </div>
    <div class="detail-row">
      <span class="label">Mould No:</span>
      <span class="value">${batch.mouldNo != null ? batch.mouldNo : '—'}</span>
    </div>
    <div class="detail-row">
      <span class="label">Mould Type:</span>
      <span class="value">${mouldType}</span>
    </div>
  `;

  printWindow.document.write(`
    <html>
    <head>
      <title>Print Label - ${batch.batchNo}${isDuplicate ? ' (DUPLICATE)' : ''}</title>
      <style>
        @page {
          size: 40mm 60mm;
          margin: 0;
        }
        body {
          margin: 0;
          padding: 0;
          font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
          background: #fff;
          color: #000;
          -webkit-print-color-adjust: exact;
          print-color-adjust: exact;
          display: flex;
          align-items: center;
          justify-content: center;
          height: 60mm;
          width: 40mm;
          box-sizing: border-box;
        }
        .label-container {
          width: 40mm;
          height: 60mm;
          padding: 1.5mm;
          border: 1.5px solid #000;
          box-sizing: border-box;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: space-between;
          overflow: hidden;
        }
        .company-title {
          font-size: 8px;
          font-weight: bold;
          letter-spacing: 0.2px;
          border-bottom: 1.5px solid #000;
          padding-bottom: 1.5px;
          width: 100%;
          text-align: center;
          text-transform: uppercase;
          white-space: nowrap;
          margin-bottom: 1px;
        }
        .duplicate-tag {
          font-size: 7.5px;
          font-weight: 900;
          letter-spacing: 0.8px;
          color: #000;
          border: 1.5px solid #000;
          background: #fff;
          padding: 0.5px 2px;
          text-align: center;
          text-transform: uppercase;
          width: 100%;
          box-sizing: border-box;
          margin-top: 1px;
          margin-bottom: 1px;
        }
        .qr-wrapper {
          position: relative;
          display: flex;
          align-items: center;
          justify-content: center;
          width: 100%;
          height: 20mm;
          margin: 1mm 0;
        }
        #qrcode-box {
          width: 19mm !important;
          height: 19mm !important;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        #qrcode-box canvas, #qrcode-box img, .qr-image {
          width: 19mm !important;
          height: 19mm !important;
          image-rendering: pixelated;
          image-rendering: -moz-crisp-edges;
          display: block;
        }
        .flow-text-left {
          position: absolute;
          left: 0;
          top: 50%;
          transform: translateY(-50%);
          writing-mode: vertical-rl;
          font-size: 6.5px;
          font-weight: bold;
          text-transform: uppercase;
          color: #000;
          letter-spacing: 0.2px;
          white-space: nowrap;
          height: 18mm;
          display: flex;
          align-items: center;
          justify-content: center;
          text-align: center;
          border-right: 0.5px dashed #000;
          padding-right: 2px;
        }
        .flow-text-right {
          position: absolute;
          right: 0;
          top: 50%;
          transform: translateY(-50%);
          writing-mode: vertical-rl;
          font-size: 6.5px;
          font-weight: bold;
          text-transform: uppercase;
          color: #000;
          letter-spacing: 0.2px;
          white-space: nowrap;
          height: 18mm;
          display: flex;
          align-items: center;
          justify-content: center;
          text-align: center;
          border-left: 0.5px dashed #000;
          padding-left: 2px;
        }
        .batch-no-display {
          font-size: 7.5px;
          font-weight: bold;
          letter-spacing: 0.2px;
          margin-bottom: 1.5px;
          border: 1px solid #000;
          padding: 1px 3px;
          border-radius: 2px;
          background: #f3f4f6;
          text-align: center;
          white-space: nowrap;
          max-width: 100%;
          box-sizing: border-box;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .details {
          width: 100%;
          border-top: 1.5px solid #000;
          padding-top: 2px;
          font-size: 7px;
          display: flex;
          flex-direction: column;
          gap: 1px;
        }
        .detail-row {
          display: flex;
          justify-content: space-between;
          line-height: 1.25;
          border-bottom: 0.5px dashed #ccc;
          padding-bottom: 0.5px;
          margin-bottom: 0.5px;
        }
        .detail-row:last-child {
          border-bottom: none;
          padding-bottom: 0;
          margin-bottom: 0;
        }
        .label {
          font-weight: bold;
          text-transform: uppercase;
          font-size: 7px;
          color: #333;
        }
        .value {
          font-weight: bold;
          font-size: 7.5px;
          white-space: nowrap;
          overflow: hidden;
          text-overflow: ellipsis;
          color: #000;
        }
      </style>
    </head>
    <body>
      <div class="label-container">
        <div class="company-title">JANANI MOULDINGS PVT. LTD.</div>
        ${isDuplicate ? `<div class="duplicate-tag">*** DUPLICATE ***</div>` : ''}
        ${reprocessBannerHtml}
        <div class="qr-wrapper">
          <div class="flow-text-left">${processFlow}</div>
          <div id="qrcode-box" data-batch="${batch.batchNo}" style="width: 19mm; height: 19mm; display: flex; align-items: center; justify-content: center;">
            ${qrDataUri ? `<img src="${qrDataUri}" class="qr-image" style="width: 19mm; height: 19mm; display: block; image-rendering: pixelated;" />` : ''}
          </div>
          <div class="flow-text-right">IB: ${effectiveInternalBatchNo}</div>
        </div>
        <div class="batch-no-display" style="font-size: 7.5px; font-weight: bold; letter-spacing: 0.2px; margin-bottom: 1.5px; border: 1px solid #000; padding: 1px 2px; border-radius: 2px; background: #f3f4f6; text-align: center; white-space: nowrap; max-width: 100%; box-sizing: border-box; overflow: hidden;">${batch.batchNo}</div>
        <div class="details">
          ${detailRowsHtml}
        </div>
      </div>
      <script src="qrcode.min.js"></script>
      <script>
        let printed = false;
        function autoFitBatchNumbers() {
          document.querySelectorAll('.batch-no-display').forEach(function(el) {
            var maxW = el.clientWidth || el.offsetWidth;
            if (!maxW && el.parentElement) {
              maxW = el.parentElement.clientWidth - 4;
            }
            if (!maxW) return;
            var computed = window.getComputedStyle(el);
            var fs = parseFloat(computed.fontSize) || 7.5;
            while (el.scrollWidth > maxW && fs > 3.0) {
              fs -= 0.2;
              el.style.fontSize = fs.toFixed(1) + 'px';
              el.style.letterSpacing = '-0.15px';
            }
          });
        }
        function triggerPrint() {
          if (printed) return;
          printed = true;
          autoFitBatchNumbers();
          setTimeout(function() {
            window.focus();
            window.print();
          }, 150);
        }
        window.onafterprint = function() {
          try { window.close(); } catch(e) {}
        };
        function renderQR() {
          autoFitBatchNumbers();
          const box = document.getElementById('qrcode-box');
          if (!box) { triggerPrint(); return; }
          const existingImg = box.querySelector('img.qr-image');
          if (existingImg && existingImg.complete && existingImg.naturalWidth > 0) {
            setTimeout(triggerPrint, 100);
            return;
          }
          const batchNo = box.getAttribute('data-batch');
          const QRCodeLib = window.QRCode || (window.opener && window.opener.QRCode);
          if (QRCodeLib && batchNo) {
            try {
              box.innerHTML = '';
              new QRCodeLib(box, {
                text: batchNo,
                width: 240,
                height: 240,
                correctLevel: (QRCodeLib.CorrectLevel && QRCodeLib.CorrectLevel.L !== undefined) ? QRCodeLib.CorrectLevel.L : 1
              });
              setTimeout(triggerPrint, 200);
              return;
            } catch (e) {
              console.warn("Local QRCode render failed", e);
            }
          }
          setTimeout(triggerPrint, 250);
        }
        if (document.readyState === 'complete') {
          renderQR();
        } else {
          window.addEventListener('load', renderQR);
        }
      </script>
    </body>
    </html>
  `);
  printWindow.document.close();
}
window.printBarcode = printBarcode;

function bulkPrintBarcodes(ids) {
  if (!ids || !ids.length) {
    showToast('Please select at least one batch to print', 'warning');
    return;
  }

  const printWindow = window.open('', '_blank', 'width=600,height=800');
  if (!printWindow) {
    showToast('Popup blocked! Please allow popups for printing.', 'warning');
    return;
  }

  let labelsHtml = '';
  ids.forEach((batchId, idx) => {
    const batch = DB.Batches.find(batchId);
    if (!batch) return;

    const isReprocess = !!(batch.isReprocess || batch.isLossReprocess || (batch.batchNo && (batch.batchNo.includes('REP') || batch.batchNo.includes('LREP'))));
    const parent = batch.parentBatchId ? (DB.Batches.find(batch.parentBatchId) || {}) : {};
    const effectiveMouldNo = batch.mouldNo != null ? batch.mouldNo : (parent.mouldNo != null ? parent.mouldNo : null);
    const effectiveInternalBatchNo = batch.internalBatchNo || parent.internalBatchNo || '—';
    const effectiveProdDate = batch.productionDate || parent.productionDate || batch.createdAt;
    const formattedDate = effectiveProdDate ? formatDate(effectiveProdDate) : formatDate(batch.createdAt);

    const part = DB.Master.find(batch.partId) || (parent.partId ? DB.Master.find(parent.partId) : null) || DB.Master.all().find(p => p.partNo === batch.partNo || p.jmrefNo === batch.jmrefNo || p.partNo === parent.partNo || p.jmrefNo === parent.jmrefNo) || {};
    let mouldType = '—';
    let processFlow = '—';
    if (effectiveMouldNo != null && part.moulds) {
      const m = part.moulds.find(x => Number(x.mouldNo) === Number(effectiveMouldNo));
      if (m) {
        mouldType = m.mouldType || '—';
        processFlow = m.processFlow || '—';
      }
    }

    const reprocessTarget = batch.reprocessDestination || batch.currentStage || 'cryogenic';
    const targetStageName = STAGE_LABELS[reprocessTarget] || (reprocessTarget ? (reprocessTarget.charAt(0).toUpperCase() + reprocessTarget.slice(1)) : 'Cryogenic');
    const reprocessBannerHtml = isReprocess
      ? `<div class="duplicate-tag reprocess-tag" style="font-size: 4pt !important; line-height: 1.1; font-weight: 900; letter-spacing: 0.2px; border: 1px solid #000; background: #fff; color: #000; padding: 0.5px 1px; width: 100%; box-sizing: border-box; text-align: center; margin: 0.5px 0;">****Reprocess(${targetStageName})***</div>`
      : '';

    const qrDataUri = generateQRCodeDataUri(batch.batchNo, 240);

    const detailRowsHtml = batch.isStockUpload ? `
      <div class="detail-row" style="display: flex; justify-content: space-between; align-items: center; font-size: 7px; line-height: 1.25; border-bottom: 0.5px dashed #ccc; padding-bottom: 0.5px; margin-bottom: 0.5px;">
        <span class="label" style="font-weight: bold; text-transform: uppercase; font-size: 7px; color: #333;">JMREF:</span>
        <span class="value" style="font-weight: bold; font-size: 7.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #000;">${batch.jmrefNo || '—'}</span>
      </div>
      <div class="detail-row" style="display: flex; justify-content: space-between; align-items: center; font-size: 7px; line-height: 1.25; border-bottom: 0.5px dashed #ccc; padding-bottom: 0.5px; margin-bottom: 0.5px;">
        <span class="label" style="font-weight: bold; text-transform: uppercase; font-size: 7px; color: #333;">Part No:</span>
        <span class="value" style="font-weight: bold; font-size: 7.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #000;">${batch.partNo || '—'}</span>
      </div>
      <div class="detail-row" style="display: flex; justify-content: space-between; align-items: center; font-size: 7px; line-height: 1.25; border-bottom: 0.5px dashed #ccc; padding-bottom: 0.5px; margin-bottom: 0.5px;">
        <span class="label" style="font-weight: bold; text-transform: uppercase; font-size: 7px; color: #333;">Stage:</span>
        <span class="value" style="font-weight: bold; font-size: 7.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #000;">${STAGE_LABELS[batch.currentStage] || batch.currentStage} (Stock)</span>
      </div>
      <div class="detail-row" style="display: flex; justify-content: space-between; align-items: center; font-size: 7px; line-height: 1.25; border-bottom: 0.5px dashed #ccc; padding-bottom: 0.5px; margin-bottom: 0.5px;">
        <span class="label" style="font-weight: bold; text-transform: uppercase; font-size: 7px; color: #333;">Qty:</span>
        <span class="value" style="font-weight: bold; font-size: 7.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #000;">${Number(batch.initialQty).toLocaleString('en-IN')}</span>
      </div>
      <div class="detail-row" style="display: flex; justify-content: space-between; align-items: center; font-size: 7px; line-height: 1.25; border-bottom: none; padding-bottom: 0; margin-bottom: 0;">
        <span class="label" style="font-weight: bold; text-transform: uppercase; font-size: 7px; color: #333;">Date:</span>
        <span class="value" style="font-weight: bold; font-size: 7.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #000;">${formattedDate}</span>
      </div>
    ` : isReprocess ? `
      <div class="detail-row" style="display: flex; justify-content: space-between; align-items: center; font-size: 7px; line-height: 1.25; border-bottom: 0.5px dashed #ccc; padding-bottom: 0.5px; margin-bottom: 0.5px;">
        <span class="label" style="font-weight: bold; text-transform: uppercase; font-size: 7px; color: #333;">JMREF:</span>
        <span class="value" style="font-weight: bold; font-size: 7.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #000;">${batch.jmrefNo || parent.jmrefNo || '—'}</span>
      </div>
      <div class="detail-row" style="display: flex; justify-content: space-between; align-items: center; font-size: 7px; line-height: 1.25; border-bottom: 0.5px dashed #ccc; padding-bottom: 0.5px; margin-bottom: 0.5px;">
        <span class="label" style="font-weight: bold; text-transform: uppercase; font-size: 7px; color: #333;">Part No:</span>
        <span class="value" style="font-weight: bold; font-size: 7.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #000;">${batch.partNo || parent.partNo || '—'}</span>
      </div>
      <div class="detail-row" style="display: flex; justify-content: space-between; align-items: center; font-size: 7px; line-height: 1.25; border-bottom: 0.5px dashed #ccc; padding-bottom: 0.5px; margin-bottom: 0.5px;">
        <span class="label" style="font-weight: bold; text-transform: uppercase; font-size: 7px; color: #333;">Reprocess Qty:</span>
        <span class="value" style="font-weight: bold; font-size: 7.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #000;">${formatNum(batch.initialQty || batch.currentQty || 0)} pcs</span>
      </div>
      <div class="detail-row" style="display: flex; justify-content: space-between; align-items: center; font-size: 7px; line-height: 1.25; border-bottom: none; padding-bottom: 0; margin-bottom: 0;">
        <span class="label" style="font-weight: bold; text-transform: uppercase; font-size: 7px; color: #333;">Mould No:</span>
        <span class="value" style="font-weight: bold; font-size: 7.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #000;">${effectiveMouldNo != null ? effectiveMouldNo : '—'} (${mouldType})</span>
      </div>
    ` : `
      <div class="detail-row" style="display: flex; justify-content: space-between; align-items: center; font-size: 7px; line-height: 1.25; border-bottom: 0.5px dashed #ccc; padding-bottom: 0.5px; margin-bottom: 0.5px;">
        <span class="label" style="font-weight: bold; text-transform: uppercase; font-size: 7px; color: #333;">JMREF:</span>
        <span class="value" style="font-weight: bold; font-size: 7.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #000;">${batch.jmrefNo || '—'}</span>
      </div>
      <div class="detail-row" style="display: flex; justify-content: space-between; align-items: center; font-size: 7px; line-height: 1.25; border-bottom: 0.5px dashed #ccc; padding-bottom: 0.5px; margin-bottom: 0.5px;">
        <span class="label" style="font-weight: bold; text-transform: uppercase; font-size: 7px; color: #333;">Part No:</span>
        <span class="value" style="font-weight: bold; font-size: 7.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #000;">${batch.partNo || '—'}</span>
      </div>
      <div class="detail-row" style="display: flex; justify-content: space-between; align-items: center; font-size: 7px; line-height: 1.25; border-bottom: 0.5px dashed #ccc; padding-bottom: 0.5px; margin-bottom: 0.5px;">
        <span class="label" style="font-weight: bold; text-transform: uppercase; font-size: 7px; color: #333;">Date:</span>
        <span class="value" style="font-weight: bold; font-size: 7.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #000;">${formattedDate}</span>
      </div>
      <div class="detail-row" style="display: flex; justify-content: space-between; align-items: center; font-size: 7px; line-height: 1.25; border-bottom: 0.5px dashed #ccc; padding-bottom: 0.5px; margin-bottom: 0.5px;">
        <span class="label" style="font-weight: bold; text-transform: uppercase; font-size: 7px; color: #333;">Mould:</span>
        <span class="value" style="font-weight: bold; font-size: 7.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #000;">M#${batch.mouldNo || '—'} (${mouldType})</span>
      </div>
      <div class="detail-row" style="display: flex; justify-content: space-between; align-items: center; font-size: 7px; line-height: 1.25; border-bottom: none; padding-bottom: 0; margin-bottom: 0;">
        <span class="label" style="font-weight: bold; text-transform: uppercase; font-size: 7px; color: #333;">Mould Type:</span>
        <span class="value" style="font-weight: bold; font-size: 7.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #000;">${mouldType}</span>
      </div>
    `;

    labelsHtml += `
      <div class="label-container" style="${idx > 0 ? 'page-break-before: always;' : ''} width: 40mm; height: 60mm; padding: 1.5mm; border: 1.5px solid #000; box-sizing: border-box; display: flex; flex-direction: column; align-items: center; justify-content: space-between; overflow: hidden; background: #fff; color: #000;">
        <div class="company-title" style="font-size: 8px; font-weight: bold; letter-spacing: 0.2px; border-bottom: 1.5px solid #000; padding-bottom: 1.5px; width: 100%; text-align: center; text-transform: uppercase; white-space: nowrap; margin-bottom: 1px;">JANANI MOULDINGS PVT. LTD.</div>
        ${reprocessBannerHtml}
        <div class="qr-wrapper" style="position: relative; display: flex; align-items: center; justify-content: center; width: 100%; height: 20mm; margin: 1mm 0;">
          <div class="flow-text-left" style="position: absolute; left: 0; top: 50%; transform: translateY(-50%); writing-mode: vertical-rl; font-size: 6.5px; font-weight: bold; text-transform: uppercase; color: #000; letter-spacing: 0.2px; white-space: nowrap; height: 18mm; display: flex; align-items: center; justify-content: center; text-align: center; border-right: 0.5px dashed #000; padding-right: 2px;">${processFlow}</div>
          <div class="qr-box" data-batch="${batch.batchNo}" style="width: 19mm; height: 19mm; display: flex; align-items: center; justify-content: center;">
            ${qrDataUri ? `<img src="${qrDataUri}" class="qr-image" style="width: 19mm; height: 19mm; display: block; image-rendering: pixelated;" />` : ''}
          </div>
          <div class="flow-text-right" style="position: absolute; right: 0; top: 50%; transform: translateY(-50%); writing-mode: vertical-rl; font-size: 6.5px; font-weight: bold; text-transform: uppercase; color: #000; letter-spacing: 0.2px; white-space: nowrap; height: 18mm; display: flex; align-items: center; justify-content: center; text-align: center; border-left: 0.5px dashed #000; padding-left: 2px;">IB: ${effectiveInternalBatchNo}</div>
        </div>
        <div class="batch-no-display" style="font-size: 7.5px; font-weight: bold; letter-spacing: 0.2px; margin-bottom: 1.5px; border: 1px solid #000; padding: 1px 2px; border-radius: 2px; background: #f3f4f6; text-align: center; white-space: nowrap; max-width: 100%; box-sizing: border-box; overflow: hidden;">${batch.batchNo}</div>
        <div class="details" style="width: 100%; border-top: 1.5px solid #000; padding-top: 2px; font-size: 7px; display: flex; flex-direction: column; gap: 1px;">
          ${detailRowsHtml}
        </div>
      </div>
    `;
  });

  printWindow.document.write(`
    <html>
    <head>
      <title>Bulk Print Labels</title>
      <base href="${window.location.origin}${window.location.pathname.substring(0, window.location.pathname.lastIndexOf('/') + 1)}">
      <style>
        @page { size: 40mm 60mm; margin: 0; }
        body { margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; background: #fff; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        .qr-box { width: 19mm !important; height: 19mm !important; display: flex; align-items: center; justify-content: center; }
        .qr-box canvas, .qr-box img, .qr-image { width: 19mm !important; height: 19mm !important; image-rendering: pixelated; image-rendering: -moz-crisp-edges; display: block; }
      </style>
    </head>
    <body>
      ${labelsHtml}
      <script src="qrcode.min.js"></script>
      <script>
        let printed = false;
        function autoFitBatchNumbers() {
          document.querySelectorAll('.batch-no-display').forEach(function(el) {
            var maxW = el.clientWidth || el.offsetWidth;
            if (!maxW && el.parentElement) {
              maxW = el.parentElement.clientWidth - 4;
            }
            if (!maxW) return;
            var computed = window.getComputedStyle(el);
            var fs = parseFloat(computed.fontSize) || 7.5;
            while (el.scrollWidth > maxW && fs > 3.0) {
              fs -= 0.2;
              el.style.fontSize = fs.toFixed(1) + 'px';
              el.style.letterSpacing = '-0.15px';
            }
          });
        }
        function triggerPrint() {
          if (printed) return;
          printed = true;
          autoFitBatchNumbers();
          setTimeout(function() {
            window.focus();
            window.print();
          }, 150);
        }
        window.onafterprint = function() {
          try { window.close(); } catch(e) {}
        };
        function renderAllQRs() {
          autoFitBatchNumbers();
          const boxes = document.querySelectorAll('.qr-box');
          let pendingRender = false;
          const QRCodeLib = window.QRCode || (window.opener && window.opener.QRCode);
          boxes.forEach(function(box) {
            const existingImg = box.querySelector('img.qr-image');
            if (existingImg && existingImg.complete && existingImg.naturalWidth > 0) {
              return;
            }
            const batchNo = box.getAttribute('data-batch');
            if (!batchNo) return;
            if (QRCodeLib) {
              try {
                box.innerHTML = '';
                new QRCodeLib(box, {
                  text: batchNo,
                  width: 240,
                  height: 240,
                  correctLevel: (QRCodeLib.CorrectLevel && QRCodeLib.CorrectLevel.L !== undefined) ? QRCodeLib.CorrectLevel.L : 1
                });
                pendingRender = true;
                return;
              } catch(e) {
                console.warn("QRCodeLib failed for " + batchNo, e);
              }
            }
          });
          setTimeout(triggerPrint, pendingRender ? 250 : 100);
        }
        if (document.readyState === 'complete') {
          renderAllQRs();
        } else {
          window.addEventListener('load', renderAllQRs);
        }
      </script>
    </body>
    </html>
  `);
  printWindow.document.close();
}
window.bulkPrintBarcodes = bulkPrintBarcodes;

// Close modal on overlay click
document.addEventListener('click', e => {
  if (e.target.classList.contains('modal-overlay')) closeAllModals();
});
// Close modal on ESC
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') closeAllModals();
});

// ── Report Functional Groups ──────────────────────────────
const REPORT_GROUPS = [
  { id:'inv_stock',      label:'Inventory & Stock',         icon:'📦', color:'#10b981', desc:'WIP, Store, Aging, SLOB, and Valuation' },
  { id:'prod_ops',       label:'Production & Operations',   icon:'🏭', color:'#3b82f6', desc:'Output, Cycle Times, Moulds & Efficiency' },
  { id:'quality_loss',   label:'Quality & Process Loss',    icon:'⭐', color:'#f59e0b', desc:'QC, Inspections, Rejection & Stage Scrap' },
  { id:'subcontractor',  label:'Subcontractors & Vendors',  icon:'🏢', color:'#8b5cf6', desc:'Pending Batches, Comparison & Scorecards' },
  { id:'raw_material',   label:'Raw Material (RM)',         icon:'🧪', color:'#ec4899', desc:'3-State Stock, DC Balances, GRN & Ledger' },
  { id:'stock_audit',    label:'Physical Stock Audit',      icon:'🛡️', color:'#ef4444', desc:'Audit Discrepancies & Missing Batches' },
  { id:'sales_analytics',label:'Sales & Analytics',         icon:'📈', color:'#06b6d4', desc:'Sales Register & Visual BI Dashboards' },
];

// ── Navigation Config ──────────────────────────────────────
const NAV = [
  { id:'dashboard',  label:'Dashboard',           icon:'🏠', module:'dashboard', section:'main' },
  { id:'master',     label:'Inventory Master',    icon:'📋', module:'master',    section:'main', perm:'master' },
  { id:'rm-master',  label:'RM Master',           icon:'🧪', module:'rm-master', section:'main', perm:'rm-master' },
  { id:'suppliers',  label:'Suppliers & Vendors', icon:'🏢', module:'suppliers', section:'main', perm:'suppliers' },
  { id:'mould-tracking', label:'Mould Tracking',   icon:'🛠️', module:'mould-tracking', section:'main', perm:'mould-tracking' },
  // Departments
  { id:'raw-material', label:'Raw Material (GRN)', icon:'🧪', module:'raw-material', section:'dept', perm:'raw-material' },
  { id:'production', label:'Production',          icon:'🏭', module:'production',section:'dept', perm:'production' },
  { id:'cryogenic',  label:'Cryogenic',           icon:'❄️', module:'cryogenic', section:'dept', perm:'cryogenic' },
  { id:'deflashing', label:'Flash Removal',       icon:'🔧', module:'deflashing',section:'dept', perm:'deflashing' },
  { id:'waiting-trimming', label:'Waiting for Trimming', icon:'⏳', module:'waiting-trimming', section:'dept', perm:'waiting-trimming' },
  { id:'trimming',   label:'Trimming',            icon:'✂️', module:'trimming',  section:'dept', perm:'trimming' },
  { id:'post-curing', label:'Post Curing',          icon:'🔥', module:'post-curing',section:'dept', perm:'post-curing' },
  { id:'waiting-visual', label:'Waiting for Visual inspection', icon:'⏳', module:'waiting-visual',section:'dept', perm:'waiting-visual' },
  { id:'visual',     label:'Visual Inspection',   icon:'👁️', module:'visual',    section:'dept', perm:'visual' },
  { id:'visual-loss-reprocess', label:'Visual Loss Reprocess', icon:'♻️', module:'visual-loss-reprocess', section:'dept', perm:'visual' },
  { id:'gauge',      label:'Gauge Inspection',    icon:'📏', module:'gauge',     section:'dept', perm:'gauge' },
  { id:'quality',    label:'Quality Final',       icon:'⭐', module:'quality',   section:'dept', perm:'quality' },
  { id:'store',      label:'Store & Sales',       icon:'🏪', module:'store',     section:'dept', perm:'store' },
  // Tools
  { id:'stock',      label:'Stock Upload',        icon:'📤', module:'stock',     section:'tools', perm:'stock' },
  { id:'daily-analysis', label:'Daily Feasibility', icon:'📈', module:'daily-analysis', section:'tools', perm:'daily-analysis' },
  { id:'monthly-plan', label:'Monthly Plan',      icon:'📅', module:'monthly-plan',section:'tools', perm:'monthly-plan' },
  { id:'prod-sched',  label:'Production Schedule', icon:'📝', module:'prod-sched',  section:'tools', perm:'prod-sched' },
  { id:'replenishment',label:'Replenishment Planner',icon:'🎯', module:'replenishment',section:'tools', perm:'replenishment' },
  { id:'task-tracking',label:'Task Tracking',     icon:'📋', module:'task-tracking',section:'tools', perm:'task-tracking' },
  { id:'stock-audit',  label:'Monthly Stock Taking', icon:'📋', module:'stock-audit',  section:'tools', perm:'stock-audit' },
  { id:'delivery-challan', label:'Delivery Challan', icon:'🚚', module:'delivery-challan', section:'tools', perm:'delivery-challan' },
  { id:'dc-jobwork',   label:'Job Work (Batches)',   icon:'📦', module:'dc-jobwork',       section:'tools', parent:'delivery-challan', perm:'delivery-challan' },
  { id:'dc-rm-processing', label:'RM Processing / Reprocess', icon:'🧪', module:'dc-rm-processing', section:'tools', parent:'delivery-challan', perm:'delivery-challan' },
  { id:'reports',    label:'Reports',             icon:'📊', module:'reports',   section:'tools' },
  // ── Functional Group: Inventory & Stock (8) ──
  { id:'rpt-inventory', label:'Inventory Report',  icon:'📦', module:'report_inventory', section:'tools', parent:'reports', reportGroup:'inv_stock', perm:'report_inventory' },
  { id:'rpt-store-stock', label:'Store Stock Report', icon:'🏪', module:'report_store_stock', section:'tools', parent:'reports', reportGroup:'inv_stock', perm:'report_store_stock' },
  { id:'rpt-store-aging', label:'Store FIFO Aging Report', icon:'⏳', module:'report_store_aging', section:'tools', parent:'reports', reportGroup:'inv_stock', perm:'report_store_aging' },
  { id:'rpt-wip-valuation', label:'WIP Inventory Valuation', icon:'💰', module:'report_wip_valuation', section:'tools', parent:'reports', reportGroup:'inv_stock', perm:'report_wip_valuation' },
  { id:'rpt-aging',     label:'Aging WIP Report',  icon:'⏳', module:'report_aging',     section:'tools', parent:'reports', reportGroup:'inv_stock', perm:'report_aging' },
  { id:'rpt-pending-batches', label:'Pending Batches', icon:'⏳', module:'report_pending_batches', section:'tools', parent:'reports', reportGroup:'inv_stock', perm:'report_pending_batches' },
  { id:'rpt-waiting-visual', label:'Waiting for Visual Report', icon:'⏳', module:'report_waiting_visual', section:'tools', parent:'reports', reportGroup:'inv_stock', perm:'report_waiting_visual' },
  { id:'rpt-slob',      label:'SLOB Report',       icon:'📉', module:'report_slob',      section:'tools', parent:'reports', reportGroup:'inv_stock', perm:'report_slob' },

  // ── Functional Group: Production & Operations (7) ──
  { id:'rpt-production',label:'Production Report', icon:'🏭', module:'report_production',section:'tools', parent:'reports', reportGroup:'prod_ops', perm:'report_production' },
  { id:'rpt-daily-summary', label:'Daily Production & Scrap', icon:'📊', module:'report_daily_summary', section:'tools', parent:'reports', reportGroup:'prod_ops', perm:'report_daily_summary' },
  { id:'rpt-cycle-time', label:'Production Cycle Time & Bottlenecks', icon:'⏳', module:'report_cycle_time', section:'tools', parent:'reports', reportGroup:'prod_ops', perm:'report_cycle_time' },
  { id:'rpt-op-efficiency', label:'Operator & Inspector Efficiency', icon:'👷', module:'report_op_efficiency', section:'tools', parent:'reports', reportGroup:'prod_ops', perm:'report_op_efficiency' },
  { id:'rpt-mould-lifecycle', label:'Mould Lifecycle & Performance', icon:'⚙️', module:'report_mould_lifecycle', section:'tools', parent:'reports', reportGroup:'prod_ops', perm:'report_mould_lifecycle' },
  { id:'rpt-cryo-deflash-trim', label:'Cryo, De-Flash & Trim JMREFs', icon:'❄️', module:'report_cryo_deflash_trim', section:'tools', parent:'reports', reportGroup:'prod_ops', perm:'report_cryo_deflash_trim' },
  { id:'rpt-process-leakage', label:'JMREF Process Leakage & Route Deviation', icon:'🔀', module:'report_process_leakage', section:'tools', parent:'reports', reportGroup:'prod_ops', perm:'report_process_leakage' },
  { id:'rpt-batch-genealogy', label:'Batch Genealogy & Traceability', icon:'🧬', module:'report_batch_genealogy', section:'tools', parent:'reports', reportGroup:'prod_ops', perm:'report_production' },

  // ── Functional Group: Quality, Inspection & Stage Losses (12) ──
  { id:'rpt-quality',   label:'Quality Final Report', icon:'⭐', module:'report_quality', section:'tools', parent:'reports', reportGroup:'quality_loss', perm:'report_quality' },
  { id:'rpt-visual',    label:'Visual Inspection', icon:'👁️', module:'report_visual',    section:'tools', parent:'reports', reportGroup:'quality_loss', perm:'report_visual' },
  { id:'rpt-gauge',     label:'Gauge Inspection',  icon:'📏', module:'report_gauge',     section:'tools', parent:'reports', reportGroup:'quality_loss', perm:'report_gauge' },
  { id:'rpt-rejected',  label:'Rejected Batches',  icon:'🚫', module:'report_rejected',  section:'tools', parent:'reports', reportGroup:'quality_loss', perm:'report_rejected' },
  { id:'rpt-recheck',   label:'QF Recheck Report', icon:'🔄', module:'report_recheck',   section:'tools', parent:'reports', reportGroup:'quality_loss', perm:'report_recheck' },
  { id:'rpt-reprocess', label:'Reprocessed Items', icon:'🔄', module:'report_reprocess', section:'tools', parent:'reports', reportGroup:'quality_loss', perm:'report_reprocess' },
  { id:'rpt-qty-loss',  label:'Qty Loss Report',   icon:'📉', module:'report_qty_loss',  section:'tools', parent:'reports', reportGroup:'quality_loss', perm:'report_qty_loss' },
  { id:'rpt-qty-gain',  label:'Qty Gain Report',   icon:'📈', module:'report_qty_gain',  section:'tools', parent:'reports', reportGroup:'quality_loss', perm:'report_qty_gain' },
  { id:'rpt-cryogenic', label:'Cryogenic Loss',    icon:'❄️', module:'report_cryogenic', section:'tools', parent:'reports', reportGroup:'quality_loss', perm:'report_cryogenic' },
  { id:'rpt-deflashing',label:'Flash Removal Loss',icon:'🔧', module:'report_deflashing',section:'tools', parent:'reports', reportGroup:'quality_loss', perm:'report_deflashing' },
  { id:'rpt-trimming',  label:'Trimming Loss',     icon:'✂️', module:'report_trimming',  section:'tools', parent:'reports', reportGroup:'quality_loss', perm:'report_trimming' },
  { id:'rpt-post-curing', label:'Post Curing Loss', icon:'🔥', module:'report_post_curing', section:'tools', parent:'reports', reportGroup:'quality_loss', perm:'report_post_curing' },

  // ── Functional Group: Subcontractors & Vendors (4) ──
  { id:'rpt-sub-vs-inhouse', label:'Subcontractor vs. In-House Comparison', icon:'🏢', module:'report_sub_vs_inhouse', section:'tools', parent:'reports', reportGroup:'subcontractor', perm:'report_sub_vs_inhouse' },
  { id:'rpt-sub-pending', label:'Subcontractor Pending Batches', icon:'🏢', module:'report_sub_pending', section:'tools', parent:'reports', reportGroup:'subcontractor', perm:'report_sub_pending' },
  { id:'rpt-sub-batches', label:'Subcontractor Batches (by Prod. Date)', icon:'🏢', module:'report_sub_batches', section:'tools', parent:'reports', reportGroup:'subcontractor', perm:'report_sub_batches' },
  { id:'rpt-sub-performance', label:'Subcontractor & Vendor Scorecard', icon:'🏢', module:'report_sub_performance', section:'tools', parent:'reports', reportGroup:'subcontractor', perm:'report_sub_performance' },

  // ── Functional Group: Raw Material (RM) Tracking (5) ──
  { id:'rpt-rm-inventory', label:'RM Inventory & Stock Tracking', icon:'🧪', module:'report_rm_inventory', section:'tools', parent:'reports', reportGroup:'raw_material', perm:'report_rm_inventory' },
  { id:'rpt-rm-sub-balance', label:'Subcontractor RM Balance', icon:'🏢', module:'report_rm_sub_balance', section:'tools', parent:'reports', reportGroup:'raw_material', perm:'report_rm_sub_balance' },
  { id:'rpt-rm-consumption', label:'RM Consumption & Traceability', icon:'🔥', module:'report_rm_consumption', section:'tools', parent:'reports', reportGroup:'raw_material', perm:'report_rm_consumption' },
  { id:'rpt-rm-inward-register', label:'RM GRN Inward Register', icon:'📥', module:'report_rm_inward_register', section:'tools', parent:'reports', reportGroup:'raw_material', perm:'report_rm_inward_register' },
  { id:'rpt-rm-stock-ledger', label:'RM Stock Movement Ledger', icon:'🔄', module:'report_rm_stock_ledger', section:'tools', parent:'reports', reportGroup:'raw_material', perm:'report_rm_stock_ledger' },

  // ── Functional Group: Physical Stock Taking & Audit (2) ──
  { id:'rpt-stock-audit', label:'Stock Audit Discrepancy & Reconciliation', icon:'📊', module:'report_stock_audit', section:'tools', parent:'reports', reportGroup:'stock_audit' },
  { id:'rpt-audit-missing', label:'Missing Batches Cross-Session Audit', icon:'🚨', module:'report_audit_missing', section:'tools', parent:'reports', reportGroup:'stock_audit' },

  // ── Functional Group: Sales & Executive Analytics (2) ──
  { id:'rpt-sales',     label:'Sales Report',      icon:'💰', module:'report_sales',     section:'tools', parent:'reports', reportGroup:'sales_analytics', perm:'report_sales' },
  { id:'rpt-analytics', label:'Production & Quality Analytics', icon:'📈', module:'report_analytics', section:'tools', parent:'reports', reportGroup:'sales_analytics', perm:'report_analytics' },

  { id:'print-batch',  label:'Print Label',        icon:'🖨️', module:'print-batch',  section:'tools', perm:'print-batch' },
  { id:'ai-agent',   label:'AI Assistant',        icon:'🤖', module:'ai-agent',  section:'tools', perm:'ai-agent' },
  // Admin
  { id:'admin',      label:'Admin Panel',         icon:'⚙️', module:'admin',     section:'admin', adminOnly:true },
];

const SECTION_LABELS = { main:'OVERVIEW', dept:'DEPARTMENTS', tools:'TOOLS', admin:'ADMINISTRATION' };

let dashboardMonth = new Date().toISOString().slice(0, 7);

// ── App State ──────────────────────────────────────────────
const App = (() => {
  let currentModule = null;
  let reportsExpanded = localStorage.getItem('jmpl_reports_expanded') === 'true';



  const MODULE_MAP = {
    dashboard:  () => renderDashboard(),
    master:     () => MasterModule?.render(),
    'rm-master': () => RmMasterModule?.render(),
    suppliers:  () => SuppliersModule?.render(),
    'raw-material': () => RawMaterialModule?.render(),
    'mould-tracking': () => MouldTrackingModule?.render(),
    production: (opt) => ProductionModule?.render(opt),
    cryogenic:  () => CryogenicModule?.render(),
    deflashing: () => DeflashingModule?.render(),
    'waiting-trimming': () => WaitingTrimmingModule?.render(),
    trimming:   () => TrimmingModule?.render(),
    'post-curing': () => PostCuringModule?.render(),
    'waiting-visual': () => WaitingVisualModule?.render(),
    visual:     () => VisualModule?.render(),
    'visual-loss-reprocess': () => VisualLossReprocessModule?.render(),
    gauge:      () => GaugeModule?.render(),
    quality:    () => QualityModule?.render(),
    store:      () => StoreModule?.render(),
    stock:      () => StockModule?.render(),
    'daily-analysis': () => DailyAnalysisModule?.render(),
    'monthly-plan': () => MonthlyPlanModule?.render(),
    'prod-sched':   () => ProductionScheduleModule?.render(),
    replenishment:  () => ReplenishmentModule?.render(),
    'task-tracking': () => TaskTrackingModule?.render(),
    'stock-audit':   () => StockAuditModule?.render(),
    'delivery-challan': () => DeliveryChallanModule?.render('jobwork'),
    'dc-jobwork':       () => DeliveryChallanModule?.render('jobwork'),
    'dc-rm-processing': () => DeliveryChallanModule?.render('rm-processing'),
    reports:    () => ReportsModule?.render('hub'),
    admin:      () => AdminModule?.render(),
    'ai-agent': () => AIAgentModule?.render(),
    report_inventory:  () => ReportsModule?.render('inventory'),
    report_store_stock:() => ReportsModule?.render('store-stock'),
    report_sales:      () => ReportsModule?.render('sales'),
    report_production: () => ReportsModule?.render('production'),
    report_cryogenic:  () => ReportsModule?.render('cryogenic'),
    report_deflashing: () => ReportsModule?.render('deflashing'),
    report_trimming:   () => ReportsModule?.render('trimming'),
    report_post_curing: () => ReportsModule?.render('post-curing'),
    report_waiting_visual: () => ReportsModule?.render('waiting-visual'),
    report_visual:     () => ReportsModule?.render('visual'),
    report_gauge:      () => ReportsModule?.render('gauge'),
    report_quality:    () => ReportsModule?.render('quality'),
    report_rejected:   () => ReportsModule?.render('rejected'),
    report_recheck:    () => ReportsModule?.render('recheck'),
    report_slob:       () => ReportsModule?.render('slob'),
    report_aging:      () => ReportsModule?.render('aging'),
    report_pending_batches: () => ReportsModule?.render('pending-batches'),
    report_reprocess:  () => ReportsModule?.render('reprocess'),
    report_qty_gain:   () => ReportsModule?.render('qty-gain'),
    report_qty_loss:   () => ReportsModule?.render('qty-loss'),
    report_op_efficiency:  () => ReportsModule?.render('op-efficiency'),
    report_mould_lifecycle:() => ReportsModule?.render('mould-lifecycle'),
    report_cycle_time:     () => ReportsModule?.render('cycle-time'),
    report_wip_valuation:  () => ReportsModule?.render('wip-valuation'),
    report_sub_vs_inhouse: () => ReportsModule?.render('sub-vs-inhouse'),
    report_sub_pending:    () => ReportsModule?.render('sub-pending'),
    report_sub_batches:    () => ReportsModule?.render('sub-batches'),
    report_sub_performance:() => ReportsModule?.render('sub-performance'),
    report_store_aging: () => ReportsModule?.render('store-aging'),
    report_daily_summary: () => ReportsModule?.render('daily-summary'),
    report_analytics:  () => ReportsModule?.render('analytics'),
    report_stock_audit:() => ReportsModule?.render('stock-audit'),
    report_audit_missing:() => ReportsModule?.render('audit-missing-batches'),
    report_cryo_deflash_trim: () => ReportsModule?.render('cryo-deflash-trim'),
    report_process_leakage: () => ReportsModule?.render('process-leakage'),
    report_rm_inventory:    () => ReportsModule?.render('rm-inventory'),
    report_rm_sub_balance:  () => ReportsModule?.render('rm-sub-balance'),
    report_rm_consumption:  () => ReportsModule?.render('rm-consumption'),
    report_rm_inward_register: () => ReportsModule?.render('rm-inward-register'),
    report_rm_stock_ledger: () => ReportsModule?.render('rm-stock-ledger'),
    report_batch_genealogy: () => ReportsModule?.render('batch-genealogy'),
    report_loss:       () => ReportsModule?.render('qty-loss'),
    'print-batch':     () => PrintBatchModule?.render(),
  };

  const PAGE_TITLES = {
    dashboard:'Dashboard', master:'Inventory Master', 'rm-master':'Raw Material Master', suppliers:'Suppliers & Vendors', 'raw-material':'Raw Material (GRN)', 'mould-tracking':'Mould Tracking', production:'Production',
    cryogenic:'Cryogenic', deflashing:'Flash Removal', 'waiting-trimming':'Waiting for Trimming', trimming:'Trimming',
    visual:'Visual Inspection', 'visual-loss-reprocess':'Visual Loss to Reprocess', gauge:'Gauge Inspection', quality:'Quality Final',
    'post-curing':'Post Curing',
    'waiting-visual':'Waiting for Visual inspection',
    store:'Store & Sales', stock:'Stock Upload', 'daily-analysis':'Daily Requirement Feasibility', reports:'Reports Hub & Functional Catalog', admin:'Admin Panel',
    'print-batch':'Print Label',
    'ai-agent':'AI Assistant',
    'monthly-plan':'Monthly Plan',
    'prod-sched':'Production Schedule',
    replenishment:'Replenishment Planner',
    'delivery-challan': 'Delivery Challan',
    'dc-jobwork': 'Job Work Delivery Challan',
    'dc-rm-processing': 'RM Processing & Reprocessing Delivery Challan',
    'task-tracking':'Task Tracking',
    'stock-audit':'Monthly Physical Stock Taking & Audit',
    report_inventory:'Inventory Report',
    report_store_stock:'Store Stock Report',
    report_sales:'Sales Report',
    report_production:'Production Report',
    report_cryogenic:'Cryogenic Loss Report',
    report_deflashing:'Flash Removal Loss Report',
    report_trimming:'Trimming Loss Report',
    report_post_curing:'Post Curing Loss Report',
    report_waiting_visual:'Waiting for Visual Report',
    report_visual:'Visual Inspection Report',
    report_gauge:'Gauge Inspection Report',
    report_quality:'Quality Final Report',
    report_rejected:'Rejected Batch Report',
    report_recheck:'Quality Final Recheck',
    report_slob:'SLOB Report',
    report_aging:'Aging WIP Report',
    report_pending_batches:'Pending Batch Report',
    report_reprocess:'Reprocessed Items Report',
    report_qty_gain:'Quantity Gain Report',
    report_qty_loss:'Quality Loss Report',
    report_op_efficiency:  'Operator & Inspector Efficiency',
    report_mould_lifecycle:'Mould Lifecycle & Performance',
    report_cycle_time:     'Production Cycle Time & Bottlenecks',
    report_wip_valuation:  'WIP Inventory Valuation',
    report_sub_vs_inhouse: 'Subcontractor vs. In-House Comparison',
    report_sub_pending:    'Subcontractor Pending Batches',
    report_sub_batches:    'Subcontractor Batches Report (by Production Date)',
    report_sub_performance:'Subcontractor & Vendor Scorecard',
    report_store_aging:'Finished-Goods FIFO Aging Report',
    report_daily_summary:'Daily Production & Scrap Summary',
    report_analytics:'Production & Quality Visual Analytics Dashboard',
    report_stock_audit:'Stock Audit Discrepancy & Reconciliation Report',
    report_audit_missing:'Missing Batches Cross-Session Audit Report',
    report_cryo_deflash_trim:'Cryo, De-Flash & Trim JMREFs Report',
    report_rm_inventory:'RM Inventory & 3-State Stock Tracking',
    report_rm_sub_balance:'Subcontractor RM Balance & Holding Report',
    report_rm_consumption:'RM Consumption & Batch Traceability Report',
    report_rm_inward_register:'RM GRN Inward & Supplier Receipt Register',
    report_rm_stock_ledger:'RM Stock Ledger & Movement Audit Trail',
    report_batch_genealogy:'Batch Genealogy & Traceability Report',
    report_loss:'Stage Loss Analysis & Scrap Valuation Report',
  };

  let dataChangeTimer = null;

  function refreshCurrentModulePreserveFocus() {
    const activeModal = document.querySelector('.modal-overlay:not(.hidden), .modal:not(.hidden)');
    if (activeModal) return;
    const activeEl = document.activeElement;
    const activeInput = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'SELECT');

    if (currentModule === 'dashboard') {
      if (typeof renderDashboard === 'function') renderDashboard();
      return;
    }
    if (currentModule === 'admin') {
      if (typeof AdminModule !== 'undefined' && typeof AdminModule.refreshBatchTable === 'function') {
        AdminModule.refreshBatchTable();
      }
      return;
    }
    if (typeof MODULE_MAP[currentModule] !== 'function') return;

    if (currentModule === 'stock-audit' && typeof StockAuditModule !== 'undefined' && typeof StockAuditModule.invalidateSessionCache === 'function') {
      StockAuditModule.invalidateSessionCache();
    }
    const savedFocus = activeInput && activeEl.id ? {
      id: activeEl.id,
      val: activeEl.value,
      selStart: activeEl.selectionStart,
      selEnd: activeEl.selectionEnd
    } : null;
    try {
      MODULE_MAP[currentModule]();
      if (typeof applyBatchTagsToContainer === 'function') {
        applyBatchTagsToContainer(document.getElementById('content'));
      }
      if (savedFocus) {
        const restored = document.getElementById(savedFocus.id);
        if (restored) {
          restored.focus();
          if (restored.tagName === 'INPUT' && restored.value !== savedFocus.val) {
            restored.value = savedFocus.val;
            restored.dispatchEvent(new Event('input', { bubbles: true }));
          }
          try {
            if (typeof savedFocus.selStart === 'number') {
              restored.setSelectionRange(savedFocus.selStart, savedFocus.selEnd);
            }
          } catch (_) {}
        }
      }
    } catch (e) {
      console.warn('Realtime sync module render warning:', e);
    }
  }

  function navigate(moduleId, opt = null) {
    const nav = NAV.find(n => n.module === moduleId);
    if (!nav) return;

    // Permission check
    const currentSession = Auth.getSession();
    if (!currentSession) {
      showLoginPage();
      return;
    }
    if (nav.adminOnly && !Auth.isAdmin()) { showToast('Admin access required', 'error'); return; }
    if (nav.perm && !Auth.hasPermission(nav.perm) && !Auth.isAdmin()) {
      showToast('You do not have permission to access this module', 'error'); return;
    }

    const prevModule = currentModule;
    currentModule = moduleId;

    // Teardown module-specific listeners if leaving
    if (prevModule === 'stock-audit' && moduleId !== 'stock-audit') {
      if (typeof DB !== 'undefined' && DB.AuditRecords && typeof DB.AuditRecords.stopSessionListener === 'function') {
        DB.AuditRecords.stopSessionListener();
      }
    }

    const isDeptModule = nav.section === 'dept';
    const justCommittedLocally = (
      moduleId === prevModule &&
      typeof DB !== 'undefined' &&
      typeof DB.getLastLocalCommitAt === 'function' &&
      (Date.now() - DB.getLastLocalCommitAt()) < 1500
    );
    if (justCommittedLocally && dataChangeTimer) {
      clearTimeout(dataChangeTimer);
      dataChangeTimer = null;
    }

    // Trigger on-demand background fetch for module-specific data (skip redundant re-fetch right after local commit)
    if (!justCommittedLocally && typeof DB !== 'undefined' && typeof DB.ensureModuleLoaded === 'function') {
      const forceModuleSync = isDeptModule || moduleId === 'task-tracking' || moduleId === 'stock-audit' || moduleId === 'delivery-challan' || moduleId === 'dc-jobwork' || moduleId === 'dc-rm-processing';
      DB.ensureModuleLoaded(moduleId, forceModuleSync).then(() => {
        if (currentModule !== moduleId) return;
        if (moduleId === 'stock-audit' && typeof StockAuditModule !== 'undefined' && typeof StockAuditModule.render === 'function') {
          StockAuditModule.render();
        } else if (moduleId === 'task-tracking' && typeof TaskTrackingModule !== 'undefined' && typeof TaskTrackingModule.render === 'function') {
          const activeModal = document.querySelector('.modal-overlay:not(.hidden), .modal:not(.hidden)');
          if (!activeModal) TaskTrackingModule.render();
        } else if (moduleId === 'raw-material' && typeof RawMaterialModule !== 'undefined' && typeof RawMaterialModule.render === 'function') {
          const activeModal = document.querySelector('.modal-overlay:not(.hidden), .modal:not(.hidden)');
          if (!activeModal) RawMaterialModule.render();
        }
      }).catch(console.warn);
    }

    // Refresh remote batch/stage changes immediately on Department clicks & operational navigation
    const BATCH_SYNC_MODULES = new Set([
      'dashboard', 'production', 'cryogenic', 'deflashing', 'waiting-trimming',
      'trimming', 'post-curing', 'waiting-visual', 'visual', 'visual-loss-reprocess',
      'gauge', 'quality', 'store', 'quick-movement', 'delivery-challan',
      'dc-jobwork', 'stock', 'stock-audit', 'daily-analysis', 'admin', 'reports'
    ]);
    if (!justCommittedLocally && typeof DB !== 'undefined' && typeof DB.syncBatchesDeltaAsync === 'function' && (isDeptModule || BATCH_SYNC_MODULES.has(moduleId) || moduleId.startsWith('report'))) {
      DB.syncBatchesDeltaAsync(isDeptModule, { moduleId }).then(res => {
        if (res && res.updated > 0 && currentModule === moduleId) {
          if (dataChangeTimer) {
            clearTimeout(dataChangeTimer);
            dataChangeTimer = null;
          }
          refreshCurrentModulePreserveFocus();
        }
      }).catch(() => {});
    }

    // If navigating to delivery-challan or its branches, expand the DC branch menu
    if (moduleId === 'delivery-challan' || moduleId === 'dc-jobwork' || moduleId === 'dc-rm-processing') {
      const subDc = document.querySelectorAll('.sub-nav-dc');
      subDc.forEach(el => el.style.display = 'flex');
      localStorage.setItem('jmpl_dc_expanded', 'true');
      const arrow = document.getElementById('dc-menu-arrow');
      if (arrow) arrow.textContent = '▼';
    }

    // If navigating to reports or any sub-report, auto-expand reports menu and the report's functional category
    if (moduleId === 'reports' || (nav && nav.parent === 'reports')) {
      reportsExpanded = true;
      localStorage.setItem('jmpl_reports_expanded', 'true');
      const rptArrow = document.getElementById('reports-menu-arrow');
      if (rptArrow) rptArrow.textContent = '▼';
      document.querySelectorAll('.sub-nav-group-header, #nav-rpt-hub').forEach(el => {
        el.style.display = 'flex';
      });

      if (nav && nav.reportGroup) {
        const grpId = nav.reportGroup;
        localStorage.setItem('jmpl_rpt_grp_' + grpId, 'true');
        const itemsEl = document.getElementById('rpt-grp-items-' + grpId);
        if (itemsEl) itemsEl.style.display = 'block';
        const arrowEl = document.getElementById('rpt-grp-arrow-' + grpId);
        if (arrowEl) arrowEl.textContent = '▾';
      }

      // Highlight active group header
      document.querySelectorAll('.sub-nav-group-header').forEach(el => {
        el.classList.toggle('active-group', nav && el.dataset.group === nav.reportGroup);
      });
    }

    // Update active nav
    document.querySelectorAll('.nav-item[data-module]').forEach(el => {
      const isTarget = el.dataset.module === moduleId || (moduleId === 'delivery-challan' && el.dataset.module === 'dc-jobwork');
      el.classList.toggle('active', isTarget);
    });

    // Update top bar title
    const topTitle = document.getElementById('top-bar-title');
    if (topTitle) {
      topTitle.textContent = PAGE_TITLES[moduleId] || moduleId;
      if (localStorage.getItem('jmpl_db_is_local_backup') === 'true') {
        const badge = document.createElement('span');
        badge.className = 'badge badge-amber animate-pulse';
        badge.style.cssText = 'margin-left: 12px; font-size: 11px; padding: 4px 8px; border: 1px solid rgba(245, 158, 11, 0.4); display: inline-flex; align-items: center; gap: 4px; border-radius: 4px; vertical-align: middle;';
        badge.innerHTML = '⚠️ LOCAL BACKUP MODE (READ-ONLY)';
        topTitle.appendChild(badge);
      }
    }

    // Close mobile sidebar if open
    document.getElementById('sidebar')?.classList.remove('open');

    // Render module
    const fn = MODULE_MAP[moduleId];
    if (fn) {
      try { 
        fn(opt); 
        applyBatchTagsToContainer(document.getElementById('content'));
      }
      catch(e) {
        console.error('Module render error:', e);
        const content = document.getElementById('content');
        if (content) content.innerHTML = `<div class="card card-body text-danger">⚠️ Error loading module: ${e.message}</div>`;
      }
    }

    // Update URL hash
    location.hash = moduleId;
  }

  async function init() {
    // 1. Immediately initialize local cache & defaults (< 5ms) without blocking
    if (typeof DB !== 'undefined' && typeof DB.initLocal === 'function') {
      DB.initLocal();
    } else if (typeof DB !== 'undefined' && typeof DB.seedDefaults === 'function') {
      DB.seedDefaults();
    }

    const session = Auth.getSession();
    if (!session) {
      showLoginPage();
      // Connect to cloud in background
      if (typeof DB !== 'undefined' && typeof DB.init === 'function') {
        DB.init().catch(e => console.warn("Background DB init:", e));
      }
      return;
    }

    showAppShell(session);
    setupInternalBatchNoObserver();

    // Configure sync status badge listener
    DB.onSyncStateChange((table, hasPendingWrites) => {
      updateTableSyncState(table, hasPendingWrites);
    });

    // Update active screen when cloud database changes arrive
    DB.onDataChange((table) => {
      if (table === 'master') {
        if (dataChangeTimer) clearTimeout(dataChangeTimer);
        dataChangeTimer = setTimeout(() => {
          if (currentModule === 'master') {
            if (typeof MasterModule !== 'undefined') {
              if (typeof MasterModule.renderStats === 'function') MasterModule.renderStats();
              if (typeof MasterModule.renderTable === 'function') MasterModule.renderTable();
            }
          } else if (currentModule === 'dashboard') {
            const activeModal = document.querySelector('.modal-overlay:not(.hidden)');
            if (!activeModal && typeof renderDashboard === 'function') {
              renderDashboard();
            }
          }
        }, 50);
      } else if (['batches', 'stageRecords', 'lossTracker', 'recheckTracker', 'rejectionTracker', 'productionRecords', 'sales'].includes(table)) {
        if (dataChangeTimer) clearTimeout(dataChangeTimer);
        dataChangeTimer = setTimeout(() => {
          dataChangeTimer = null;
          refreshCurrentModulePreserveFocus();
        }, 16);
      } else if (table === 'deliveryChallans' && (currentModule === 'delivery-challan' || currentModule === 'dc-jobwork' || currentModule === 'dc-rm-processing')) {
        const activeModal = document.querySelector('.modal-overlay:not(.hidden), .modal:not(.hidden)');
        if (!activeModal && typeof DeliveryChallanModule !== 'undefined' && typeof DeliveryChallanModule.render === 'function') {
          DeliveryChallanModule.render(currentModule === 'dc-rm-processing' ? 'rm-processing' : 'jobwork');
        }
      } else if ((table === 'rawMaterials' || table === 'grnRecords') && currentModule === 'raw-material') {
        const activeModal = document.querySelector('.modal-overlay:not(.hidden), .modal:not(.hidden)');
        if (!activeModal && typeof RawMaterialModule !== 'undefined' && typeof RawMaterialModule.render === 'function') {
          RawMaterialModule.render();
        }
      } else if (table === 'rawMaterials' && currentModule === 'rm-master') {
        if (typeof RmMasterModule !== 'undefined' && typeof RmMasterModule.render === 'function') {
          RmMasterModule.render();
        }
      } else if (table === 'moulds' && currentModule === 'mould-tracking') {
        if (typeof MouldTrackingModule !== 'undefined' && typeof MouldTrackingModule.render === 'function') {
          MouldTrackingModule.render();
        }
      } else if ((table === 'auditSessions' || table === 'auditRecords') && currentModule === 'stock-audit') {
        if (typeof StockAuditModule !== 'undefined' && typeof StockAuditModule.invalidateSessionCache === 'function') {
          StockAuditModule.invalidateSessionCache();
        }
        const activeModal = document.querySelector('.modal-overlay:not(.hidden), .modal:not(.hidden)');
        if (!activeModal && typeof StockAuditModule !== 'undefined' && typeof StockAuditModule.render === 'function') {
          StockAuditModule.render();
        }
      } else if (table === 'tasks' && currentModule === 'task-tracking') {
        const activeModal = document.querySelector('.modal-overlay:not(.hidden), .modal:not(.hidden)');
        if (!activeModal && typeof TaskTrackingModule !== 'undefined' && typeof TaskTrackingModule.render === 'function') {
          TaskTrackingModule.render();
        }
      }
    });

    let offlineDebounceTimer = null;
    window.addEventListener('online', () => {
      if (offlineDebounceTimer) {
        clearTimeout(offlineDebounceTimer);
        offlineDebounceTimer = null;
      }
      if (typeof DB !== 'undefined' && typeof DB.ping === 'function') {
        DB.ping(4000).catch(() => {});
      }
      triggerSyncStatusUpdate();
    });

    window.addEventListener('offline', () => {
      // Debounce transient network hiccups (e.g. Wi-Fi AP handover / DHCP renewal) for 3 seconds
      if (offlineDebounceTimer) clearTimeout(offlineDebounceTimer);
      offlineDebounceTimer = setTimeout(() => {
        if (typeof navigator !== 'undefined' && !navigator.onLine) {
          triggerSyncStatusUpdate();
        }
      }, 3000);
    });
    window.triggerSyncStatusUpdate = triggerSyncStatusUpdate;
    triggerSyncStatusUpdate(); // initial call

    // Route to module from hash or default IMMEDIATELY
    const hash = location.hash.replace('#', '');
    navigate(hash && MODULE_MAP[hash] ? hash : 'dashboard');

    // Connect to cloud in background without blocking UI render, and immediately pull deltas on login/init
    if (typeof DB !== 'undefined' && typeof DB.init === 'function') {
      DB.init().then(() => {
        if (currentModule && typeof DB.ensureModuleLoaded === 'function') {
          const nav = NAV.find(n => n.module === currentModule);
          DB.ensureModuleLoaded(currentModule, !!(nav && nav.section === 'dept')).catch(() => {});
        }
        if (typeof DB.syncBatchesDeltaAsync === 'function') {
          DB.syncBatchesDeltaAsync(true, { moduleId: currentModule }).then(res => {
            if (res && res.updated > 0) {
              refreshCurrentModulePreserveFocus();
            }
          }).catch(() => {});
        }
      }).catch(e => console.error("Database initialization failed:", e));
    }

    // Preload heavy XLSX library in idle background without blocking UI render
    const idlePreloadLibs = () => {
      if (typeof XLSX === 'undefined') {
        ensureXLSX().catch(() => {});
      }
    };
    if (typeof requestIdleCallback === 'function') {
      requestIdleCallback(idlePreloadLibs, { timeout: 3000 });
    } else {
      setTimeout(idlePreloadLibs, 1500);
    }
  }

  function toggleReportsMenu() {
    reportsExpanded = !reportsExpanded;
    localStorage.setItem('jmpl_reports_expanded', reportsExpanded);

    const arrow = document.getElementById('reports-menu-arrow');
    if (arrow) arrow.textContent = reportsExpanded ? '▼' : '▶';

    // Toggle hub link and group headers
    document.querySelectorAll('.sub-nav-group-header, #nav-rpt-hub').forEach(el => {
      el.style.display = reportsExpanded ? 'flex' : 'none';
    });

    // For group items containers, only show if reportsExpanded AND the group is open
    REPORT_GROUPS.forEach(grp => {
      const itemsEl = document.getElementById('rpt-grp-items-' + grp.id);
      if (itemsEl) {
        const isGroupOpen = localStorage.getItem('jmpl_rpt_grp_' + grp.id) === 'true';
        itemsEl.style.display = (reportsExpanded && isGroupOpen) ? 'block' : 'none';
      }
    });
  }

  function toggleReportGroup(groupId) {
    const itemsEl = document.getElementById('rpt-grp-items-' + groupId);
    const arrowEl = document.getElementById('rpt-grp-arrow-' + groupId);
    if (!itemsEl) return;

    const isCurrentlyOpen = itemsEl.style.display !== 'none';
    const willOpen = !isCurrentlyOpen;

    itemsEl.style.display = willOpen ? 'block' : 'none';
    if (arrowEl) arrowEl.textContent = willOpen ? '▾' : '▸';
    localStorage.setItem('jmpl_rpt_grp_' + groupId, willOpen ? 'true' : 'false');
  }

  function toggleDcMenu() {
    const subItems = document.querySelectorAll('.sub-nav-dc');
    if (subItems.length === 0) return;
    const isHidden = subItems[0].style.display === 'none';
    subItems.forEach(el => {
      el.style.display = isHidden ? 'flex' : 'none';
    });
    const dcExpanded = isHidden;
    localStorage.setItem('jmpl_dc_expanded', dcExpanded);
    const arrow = document.getElementById('dc-menu-arrow');
    if (arrow) arrow.textContent = isHidden ? '▼' : '▶';
    if (isHidden && currentModule !== 'dc-jobwork' && currentModule !== 'dc-rm-processing') {
      navigate('dc-jobwork');
    }
  }

  function openChangePasswordModal() {
    document.getElementById('change-pwd-current').value = '';
    document.getElementById('change-pwd-new').value = '';
    document.getElementById('change-pwd-confirm').value = '';
    document.getElementById('change-pwd-modal').classList.remove('hidden');
  }

  async function changePassword() {
    const session = Auth.getSession();
    if (!session) return;
    const user = DB.Users.find(session.userId);
    if (!user) return;
    
    const currentPwd = document.getElementById('change-pwd-current').value;
    const newPwd = document.getElementById('change-pwd-new').value;
    const confirmPwd = document.getElementById('change-pwd-confirm').value;
    
    if (!currentPwd) {
      showToast('Current password is required', 'error');
      return;
    }

    const currentHash = await Auth.hashPassword(currentPwd);
    const isCurrentCorrect = (user.password === currentHash) || (user.password === currentPwd);

    if (!isCurrentCorrect) {
      showToast('Current password is incorrect', 'error');
      return;
    }
    if (!newPwd) {
      showToast('New password cannot be empty', 'error');
      return;
    }
    if (newPwd !== confirmPwd) {
      showToast('New passwords do not match', 'error');
      return;
    }
    
    const hashedNew = await Auth.hashPassword(newPwd);
    DB.Users.update(user.id, { password: hashedNew });
    showToast('Password updated successfully', 'success');
    document.getElementById('change-pwd-modal').classList.add('hidden');
  }

  function formatBatchCell(b) {
    if (!b) return '—';
    const batchNo = typeof b === 'string' ? b.trim() : String(b.batchNo || '').trim();
    if (!batchNo) return '—';
    let ib = typeof b === 'object' ? b.internalBatchNo : null;
    if (ib == null && typeof DB !== 'undefined' && DB.Batches) {
      const found = DB.Batches.all().find(x => x.batchNo === batchNo);
      if (found && found.internalBatchNo) ib = found.internalBatchNo;
    }
    const ibText = ib ? ` <span style="font-size:10.5px;color:var(--accent-teal);font-weight:600;">(IB: ${ib})</span>` : '';
    return `<span class="clickable-batch font-semibold text-blue" style="cursor:pointer;text-decoration:underline;" onclick="event.stopPropagation(); App.showBatchGenealogy('${batchNo}')" title="Click to view Batch Genealogy & Details">${batchNo}</span>${ibText}`;
  }

  let tagDebounceTimer = null;
  function setupInternalBatchNoObserver() {
    const content = document.getElementById('content');
    if (!content) return;
    
    if (window._batchTagObserver) {
      window._batchTagObserver.disconnect();
    }

    applyBatchTagsToContainer(content);

    window._batchTagObserver = new MutationObserver(() => {
      clearTimeout(tagDebounceTimer);
      tagDebounceTimer = setTimeout(() => {
        applyBatchTagsToContainer(document.getElementById('content'));
      }, 40);
    });

    window._batchTagObserver.observe(content, { childList: true, subtree: true });
  }

  function applyBatchTagsToContainer(rootNode) {
    if (!rootNode || typeof DB === 'undefined' || !DB.Batches || typeof DB.Batches.find !== 'function') return;
    const tdElements = rootNode.querySelectorAll ? rootNode.querySelectorAll('td, .batch-cell') : [];
    for (let i = 0; i < tdElements.length; i++) {
      const td = tdElements[i];
      if (td.firstElementChild && (td.querySelector('.clickable-batch') || td.querySelector('button, input, select, textarea'))) continue;
      const text = td.textContent ? td.textContent.trim() : '';
      if (text.length < 4 || text.length > 50 || text.indexOf('-') === -1) continue;
      const b = DB.Batches.find(text);
      if (b && b.batchNo && b.batchNo.trim() === text) {
        const ib = b.internalBatchNo || null;
        const ibText = ib ? ` <span style="font-size:10.5px;color:var(--accent-teal);font-weight:600;">(IB: ${ib})</span>` : '';
        const missingTag = b.status === 'missing' ? ` <span class="badge badge-red" style="font-size:10px;margin-left:5px;vertical-align:middle;" title="Marked Missing in Stock Audit — transact to reactivate">🚨 Missing</span>` : '';
        td.innerHTML = `<span class="clickable-batch font-semibold text-blue" style="cursor:pointer;text-decoration:underline;" onclick="event.stopPropagation(); App.showBatchGenealogy('${text}')" title="Click to view Batch Genealogy & Details">${text}</span>${ibText}${missingTag}`;
      }
    }
  }

  let pendingSyncCollections = new Set();
  let syncTimeoutMap = {};
  function updateTableSyncState(table, hasPendingWrites) {
    if (table === 'connection') {
      triggerSyncStatusUpdate();
      return;
    }
    if (hasPendingWrites) {
      pendingSyncCollections.add(table);
      if (syncTimeoutMap[table]) clearTimeout(syncTimeoutMap[table]);
      syncTimeoutMap[table] = setTimeout(() => {
        pendingSyncCollections.delete(table);
        triggerSyncStatusUpdate();
      }, 1200);
    } else {
      if (syncTimeoutMap[table]) clearTimeout(syncTimeoutMap[table]);
      pendingSyncCollections.delete(table);
    }
    triggerSyncStatusUpdate();
  }

  function triggerSyncStatusUpdate() {
    const dot = document.getElementById('sync-status-dot');
    const text = document.getElementById('sync-status-text');
    const topBadge = document.getElementById('top-cloud-status-badge');
    const topDot = document.getElementById('top-cloud-dot');

    if (dot) dot.classList.remove('pulse-green', 'pulse-amber');
    if (topDot) topDot.classList.remove('pulse-green', 'pulse-amber');

    const isConnected = typeof DB !== 'undefined' && typeof DB.isOnline === 'function' ? DB.isOnline() : (typeof DB !== 'undefined' && typeof DB.isConnected === 'function' ? DB.isConnected() : true);

    if (!navigator.onLine || !isConnected) {
      const statusLabel = !navigator.onLine ? 'OFFLINE' : 'RECONNECTING...';
      if (dot) dot.style.background = '#ef4444'; // Red
      if (text) {
        text.innerText = statusLabel;
        text.style.color = '#ef4444';
      }
      if (topBadge) {
        topBadge.style.background = 'rgba(239, 68, 68, 0.15)';
        topBadge.style.borderColor = 'rgba(239, 68, 68, 0.4)';
        topBadge.title = statusLabel + ' (Click to test/refresh)';
      }
      if (topDot) topDot.style.background = '#ef4444';
    } else if (pendingSyncCollections.size > 0) {
      if (dot) {
        dot.style.background = '#f59e0b'; // Amber
        dot.classList.add('pulse-amber');
      }
      if (text) {
        text.innerText = 'SYNCING...';
        text.style.color = '#f59e0b';
      }
      if (topBadge) {
        topBadge.style.background = 'rgba(245, 158, 11, 0.15)';
        topBadge.style.borderColor = 'rgba(245, 158, 11, 0.4)';
        topBadge.title = 'Cloud Syncing...';
      }
      if (topDot) {
        topDot.style.background = '#f59e0b';
        topDot.classList.add('pulse-amber');
      }
    } else {
      if (dot) {
        dot.style.background = '#10b981'; // Green
        dot.classList.add('pulse-green');
      }
      if (text) {
        text.innerText = 'ONLINE';
        text.style.color = '#10b981';
      }
      if (topBadge) {
        topBadge.style.background = 'rgba(16, 185, 129, 0.12)';
        topBadge.style.borderColor = 'rgba(16, 185, 129, 0.3)';
        topBadge.title = 'Cloud Online (Click to test/refresh)';
      }
      if (topDot) {
        topDot.style.background = '#10b981';
        topDot.classList.add('pulse-green');
      }
    }
  }

  function escapeHtml(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  window.escapeHtml = escapeHtml;

  function onGlobalSearchFocus() {
    const input = document.getElementById('global-search-input');
    if (input && input.value.trim()) {
      onGlobalSearchInput(input.value);
    }
  }

  let cloudSearchTimer = null;
  function triggerBackgroundSearch(query, callback) {
    const q = (query || '').trim();
    if (q.length >= 2 && typeof DB !== 'undefined' && DB.Batches && DB.Batches.searchCloud) {
      if (cloudSearchTimer) clearTimeout(cloudSearchTimer);
      cloudSearchTimer = setTimeout(async () => {
        const results = await DB.Batches.searchCloud(q);
        if (results && results.length && typeof callback === 'function') {
          try { callback(results); } catch(e) {}
        }
      }, 250);
    }
  }
  window.triggerBackgroundSearch = triggerBackgroundSearch;

  function onGlobalSearchInput(query) {
    const dropdown = document.getElementById('global-search-dropdown');
    if (!dropdown) return;

    try {
      const q = (query || '').trim().toLowerCase();
      if (!q) {
        dropdown.classList.add('hidden');
        dropdown.innerHTML = '';
        return;
      }

      const qNorm = q.replace(/[\s\-_]/g, '');

      // Trigger asynchronous remote search on Firestore for archived/completed batches
      triggerBackgroundSearch(q, () => {
        const activeInput = document.getElementById('global-search-input');
        if (activeInput && activeInput.value.trim().toLowerCase() === q) {
          onGlobalSearchInput(activeInput.value);
        }
      });

      // 1. Search Batches (including completed & archived)
      const allBatches = (typeof DB !== 'undefined' && DB.Batches && DB.Batches.allIncludeArchived) 
        ? DB.Batches.allIncludeArchived() 
        : ((typeof DB !== 'undefined' && DB.Batches && DB.Batches.all) ? DB.Batches.all() : []);
      const ops = (typeof DB !== 'undefined' && DB.Operators && DB.Operators.all) ? DB.Operators.all() : [];
      const subs = (typeof DB !== 'undefined' && DB.Subcontractors && DB.Subcontractors.all) ? DB.Subcontractors.all() : [];
      const opMap = {};
      ops.forEach(o => { opMap[o.id] = (o.name || '').toLowerCase(); });
      const subMap = {};
      subs.forEach(s => { subMap[s.id] = (s.name || '').toLowerCase(); });

      const matchedBatches = allBatches.filter(b => {
        const batchNo = (b.batchNo || '').toLowerCase();
        const batchNoNorm = batchNo.replace(/[\s\-_]/g, '');
        const internalNo = b.internalBatchNo != null ? String(b.internalBatchNo).toLowerCase() : '';
        const trNo = (b.trNo || '').toLowerCase();
        const jmrefNo = (b.jmrefNo || '').toLowerCase();
        const jmrefNoNorm = jmrefNo.replace(/[\s\-_]/g, '');
        const partNo = (b.partNo || '').toLowerCase();
        const partNoNorm = partNo.replace(/[\s\-_]/g, '');
        const opName = (b.operatorName || opMap[b.operatorId] || '').toLowerCase();
        const subName = (subMap[b.subcontractorId] || '').toLowerCase();

        return batchNo.includes(q) ||
               (qNorm && batchNoNorm.includes(qNorm)) ||
               internalNo === q ||
               internalNo.includes(q) ||
               trNo.includes(q) ||
               jmrefNo.includes(q) ||
               (qNorm && jmrefNoNorm.includes(qNorm)) ||
               partNo.includes(q) ||
               (qNorm && partNoNorm.includes(qNorm)) ||
               opName.includes(q) ||
               subName.includes(q);
      }).slice(0, 8);

      // 2. Search Master Parts
      const allMaster = (typeof DB !== 'undefined' && DB.Master && DB.Master.all) ? DB.Master.all() : [];
      const matchedParts = allMaster.filter(m => {
        const partNo = (m.partNo || '').toLowerCase();
        const partNoNorm = partNo.replace(/[\s\-_]/g, '');
        const jmrefNo = (m.jmrefNo || '').toLowerCase();
        const jmrefNoNorm = jmrefNo.replace(/[\s\-_]/g, '');
        const desc = (m.description || '').toLowerCase();

        return partNo.includes(q) ||
               (qNorm && partNoNorm.includes(qNorm)) ||
               jmrefNo.includes(q) ||
               (qNorm && jmrefNoNorm.includes(qNorm)) ||
               desc.includes(q);
      }).slice(0, 4);

      // 3. Search Moulds
      const allMoulds = (typeof DB !== 'undefined' && DB.Moulds && DB.Moulds.all) ? DB.Moulds.all() : [];
      const matchedMoulds = allMoulds.filter(m => {
        const mouldNo = String(m.mouldNo || '');
        const mouldId = (m.mouldId || '').toLowerCase();
        const mouldType = (m.mouldType || '').toLowerCase();
        const jmrefNo = (m.jmrefNo || '').toLowerCase();

        return mouldNo === q ||
               mouldNo.includes(q) ||
               mouldId.includes(q) ||
               mouldType.includes(q) ||
               jmrefNo.includes(q);
      }).slice(0, 3);

      if (!matchedBatches.length && !matchedParts.length && !matchedMoulds.length) {
        dropdown.innerHTML = `
          <div style="padding:16px; text-align:center; color:var(--text-muted); font-size:13px;">
            <div style="font-size:24px; margin-bottom:4px;">🔍</div>
            No matching batches, parts, or moulds found for "<strong>${escapeHtml(query)}</strong>"
          </div>`;
        dropdown.classList.remove('hidden');
        return;
      }

      let html = '';

      // Render Batches
      if (matchedBatches.length) {
        html += `
          <div style="font-size:11px; font-weight:700; text-transform:uppercase; color:var(--text-muted); padding:6px 10px; display:flex; justify-content:space-between;">
            <span>📦 Batches (${matchedBatches.length})</span>
            <span style="font-size:10px; opacity:0.8;">Click to Open</span>
          </div>`;
        
        matchedBatches.forEach(b => {
          const stageLabel = (typeof STAGE_LABELS !== 'undefined' && STAGE_LABELS[b.currentStage]) ? STAGE_LABELS[b.currentStage] : (b.currentStage || 'Unknown');
          const statusBadge = b.status === 'missing'
            ? `<span class="badge badge-red">🚨 Missing</span> <span class="stage-chip ${b.currentStage}">${stageLabel}</span>`
            : (b.status === 'completed'
              ? '<span class="badge badge-green">Completed</span>'
              : (b.status === 'rejected'
                ? '<span class="badge badge-red">Rejected</span>'
                : `<span class="stage-chip ${b.currentStage}">${stageLabel}</span>`));
          const qty = b.initialQty || 0;

          html += `
            <div class="search-result-item" style="padding:8px 10px; border-radius:8px; display:flex; align-items:center; justify-content:space-between; gap:8px; cursor:pointer; margin-bottom:4px; transition:background 0.15s;" 
              onmouseover="this.style.background='var(--bg-glass-hover)'" onmouseout="this.style.background='transparent'" onclick="App.selectBatchFromSearch('${b.id}')">
              <div style="flex:1; min-width:0;">
                <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                  <span class="font-bold text-blue" style="font-size:13px;">${b.batchNo}</span>
                  <span class="badge badge-teal" style="font-size:10px;">${b.jmrefNo || '—'}</span>
                  ${b.internalBatchNo != null ? `<span style="font-size:10.5px; color:var(--accent-teal); font-weight:600;">IB: ${b.internalBatchNo}</span>` : ''}
                  ${statusBadge}
                </div>
                <div style="font-size:11.5px; color:var(--text-muted); margin-top:2px; display:flex; gap:12px;">
                  <span>Part: <strong style="color:var(--text-main);">${b.partNo || '—'}</strong></span>
                  <span>Qty: <strong style="color:var(--text-main);">${formatNum(qty)}</strong></span>
                  ${b.trNo ? `<span>TR: <strong>${b.trNo}</strong></span>` : ''}
                </div>
              </div>
              <div style="display:flex; gap:4px; flex-shrink:0;" onclick="event.stopPropagation()">
                <button class="btn btn-ghost btn-xs" onclick="App.showBatchGenealogy('${b.id}'); App.closeGlobalSearch();" title="View Genealogy" style="padding:3px 6px;">🧬</button>
                <button class="btn btn-primary btn-xs" onclick="App.selectBatchFromSearch('${b.id}')" style="padding:3px 8px; font-size:11px;">Open →</button>
              </div>
            </div>`;
        });
      }

      // Render Parts
      if (matchedParts.length) {
        html += `
          <div style="font-size:11px; font-weight:700; text-transform:uppercase; color:var(--text-muted); padding:8px 10px 4px 10px; border-top:1px solid var(--border); margin-top:4px;">
            <span>📋 Master Parts (${matchedParts.length})</span>
          </div>`;
        
        matchedParts.forEach(p => {
          html += `
            <div class="search-result-item" style="padding:8px 10px; border-radius:8px; display:flex; align-items:center; justify-content:space-between; gap:8px; cursor:pointer; margin-bottom:4px; transition:background 0.15s;" 
              onmouseover="this.style.background='var(--bg-glass-hover)'" onmouseout="this.style.background='transparent'" onclick="App.navigate('master'); App.closeGlobalSearch();">
              <div>
                <div style="display:flex; align-items:center; gap:6px;">
                  <span class="font-bold" style="font-size:13px; color:var(--primary);">${p.partNo}</span>
                  <span class="badge badge-teal" style="font-size:10px;">${p.jmrefNo}</span>
                </div>
                <div style="font-size:11.5px; color:var(--text-muted); margin-top:2px;">
                  ${escapeHtml(p.description || 'Rubber Component')}
                </div>
              </div>
              <span class="text-xs text-muted">Master →</span>
            </div>`;
        });
      }

      // Render Moulds
      if (matchedMoulds.length) {
        html += `
          <div style="font-size:11px; font-weight:700; text-transform:uppercase; color:var(--text-muted); padding:8px 10px 4px 10px; border-top:1px solid var(--border); margin-top:4px;">
            <span>⚙️ Moulds (${matchedMoulds.length})</span>
          </div>`;
        
        matchedMoulds.forEach(m => {
          html += `
            <div class="search-result-item" style="padding:8px 10px; border-radius:8px; display:flex; align-items:center; justify-content:space-between; gap:8px; cursor:pointer; margin-bottom:4px; transition:background 0.15s;" 
              onmouseover="this.style.background='var(--bg-glass-hover)'" onmouseout="this.style.background='transparent'" onclick="App.navigate('mould-tracking'); App.closeGlobalSearch();">
              <div>
                <div style="display:flex; align-items:center; gap:6px;">
                  <span class="font-bold" style="font-size:13px; color:var(--accent-amber);">Mould ${m.mouldNo}</span>
                  <span class="badge badge-teal" style="font-size:10px;">${m.jmrefNo || '—'}</span>
                </div>
                <div style="font-size:11.5px; color:var(--text-muted); margin-top:2px;">
                  ${escapeHtml(m.mouldType || 'Yet to be assigned')} • Cavities: ${m.cavity || '—'}
                </div>
              </div>
              <span class="text-xs text-muted">Tracking →</span>
            </div>`;
        });
      }

      dropdown.innerHTML = html;
      dropdown.classList.remove('hidden');
    } catch (err) {
      console.error("Global search error:", err);
      dropdown.innerHTML = `<div style="padding:12px; color:var(--accent-red); font-size:12px;">Search error: ${escapeHtml(err.message)}</div>`;
      dropdown.classList.remove('hidden');
    }
  }

  async function selectBatchFromSearch(batchId) {
    closeGlobalSearch();
    let batch = DB.Batches.find(batchId);
    if (!batch && DB.Batches.fetchRemoteByNo) {
      batch = await DB.Batches.fetchRemoteByNo(batchId);
    }
    if (!batch) return;
    navigateToBatch(batch);
  }

  function closeGlobalSearch() {
    const dropdown = document.getElementById('global-search-dropdown');
    if (dropdown) dropdown.classList.add('hidden');
    const input = document.getElementById('global-search-input');
    if (input) input.blur();
  }

  function runQuickScan() {
    if (typeof Scanner === 'undefined') {
      showToast('Scanner module not loaded', 'error');
      return;
    }
    Scanner.start(null, (scannedText) => {
      routeScannedBatch(scannedText);
    });
  }

  function filterStageScreenForBatch(stage, batchNo) {
    if (!stage || !batchNo) return;

    const applyFilter = () => {
      switch (stage) {
        case 'production':
          if (typeof ProductionModule !== 'undefined' && typeof ProductionModule.filterPending === 'function') {
            ProductionModule.filterPending(batchNo, true);
            const inp = document.getElementById('prod-pending-search');
            if (inp) inp.value = batchNo;
          }
          break;
        case 'cryogenic':
          if (typeof CryogenicModule !== 'undefined' && typeof CryogenicModule.filterPending === 'function') {
            CryogenicModule.filterPending(batchNo, true);
            const inp = document.getElementById('cryo-pending-search');
            if (inp) inp.value = batchNo;
          }
          break;
        case 'deflashing':
          if (typeof DeflashingModule !== 'undefined' && typeof DeflashingModule.filterPending === 'function') {
            DeflashingModule.filterPending(batchNo, true);
            const inp = document.getElementById('de-pending-search');
            if (inp) inp.value = batchNo;
          }
          break;
        case 'trimming':
          if (typeof TrimmingModule !== 'undefined' && typeof TrimmingModule.filterPending === 'function') {
            TrimmingModule.filterPending(batchNo, true);
            const inp = document.getElementById('trim-pending-search');
            if (inp) inp.value = batchNo;
          }
          break;
        case 'waiting-trimming':
          if (typeof WaitingTrimmingModule !== 'undefined' && typeof WaitingTrimmingModule.filterPending === 'function') {
            WaitingTrimmingModule.filterPending(batchNo, true);
            const inp = document.getElementById('wt-pending-search');
            if (inp) inp.value = batchNo;
          }
          break;
        case 'post-curing':
          if (typeof PostCuringModule !== 'undefined' && typeof PostCuringModule.filterPending === 'function') {
            PostCuringModule.filterPending(batchNo, true);
            const inp = document.getElementById('pc-pending-search');
            if (inp) inp.value = batchNo;
          }
          break;
        case 'waiting-visual':
          if (typeof WaitingVisualModule !== 'undefined' && typeof WaitingVisualModule.filterPending === 'function') {
            WaitingVisualModule.filterPending(batchNo, true);
            const inp = document.getElementById('wv-pending-search');
            if (inp) inp.value = batchNo;
          }
          break;
        case 'visual':
          if (typeof VisualModule !== 'undefined' && typeof VisualModule.filterPending === 'function') {
            VisualModule.filterPending(batchNo, true);
            const inp = document.getElementById('vis-pending-search');
            if (inp) inp.value = batchNo;
          }
          break;
        case 'gauge':
          if (typeof GaugeModule !== 'undefined' && typeof GaugeModule.filterPending === 'function') {
            GaugeModule.filterPending(batchNo, true);
            const inp = document.getElementById('gauge-pending-search');
            if (inp) inp.value = batchNo;
          }
          break;
        case 'quality':
          if (typeof QualityModule !== 'undefined' && typeof QualityModule.filterPending === 'function') {
            QualityModule.filterPending(batchNo, true);
            const inp = document.getElementById('qf-pending-search');
            if (inp) inp.value = batchNo;
          }
          break;
        case 'store':
          if (typeof StoreModule !== 'undefined' && typeof StoreModule.filterCompletedBatches === 'function') {
            StoreModule.filterCompletedBatches(batchNo, true);
            const inp = document.getElementById('store-batch-search');
            if (inp) inp.value = batchNo;
          }
          break;
      }
    };

    applyFilter();
    setTimeout(applyFilter, 50);
  }

  function navigateToBatch(batch) {
    if (!batch) return;
    const batchNo = batch.batchNo || '';

    if (batch.status === 'missing') {
      const targetStage = batch.currentStage || 'production';
      if (targetStage === 'store') {
        showToast(`🚨 Missing batch "${batchNo}" located in Store — ready to reactivate`, 'warning');
        navigate('store');
        filterStageScreenForBatch('store', batchNo);
        return;
      }
      const stageName = (typeof STAGE_LABELS !== 'undefined' && STAGE_LABELS[targetStage]) ? STAGE_LABELS[targetStage] : targetStage;
      showToast(`🚨 Missing batch "${batchNo}" located in ${stageName} — transact to reactivate!`, 'warning');
      navigate(targetStage);
      filterStageScreenForBatch(targetStage, batchNo);
      return;
    }

    if (batch.status === 'completed') {
      showToast(`Batch "${batchNo}" is in Store`, 'success');
      navigate('store');
      filterStageScreenForBatch('store', batchNo);
      return;
    }

    if (batch.status === 'rejected') {
      showToast(`Batch "${batchNo}" is rejected`, 'error');
      navigate('reports');
      return;
    }

    navigate(batch.currentStage);
    filterStageScreenForBatch(batch.currentStage, batchNo);
  }

  async function routeScannedBatch(batchNo) {
    if (!batchNo) return;
    const clean = String(batchNo).trim();
    const q = clean.toLowerCase();
    const qNorm = q.replace(/[\s\-_]/g, '');

    const searchList = () => (typeof DB !== 'undefined' && DB.Batches && DB.Batches.allIncludeArchived)
      ? DB.Batches.allIncludeArchived()
      : ((typeof DB !== 'undefined' && DB.Batches && DB.Batches.all) ? DB.Batches.all() : []);

    const findExact = (list) => list.find(b => {
      if (!b) return false;
      const bNo = (b.batchNo || '').trim().toLowerCase();
      const ib = b.internalBatchNo != null ? String(b.internalBatchNo).trim().toLowerCase() : '';
      const firstPart = bNo.split(' ')[0];
      return bNo === q || ib === q || (firstPart && firstPart === q);
    });

    let batch = findExact(searchList());

    if (!batch && typeof DB !== 'undefined' && DB.Batches && DB.Batches.fetchRemoteByNo) {
      try { batch = await DB.Batches.fetchRemoteByNo(clean); } catch(e) {}
    }

    if (batch) {
      navigateToBatch(batch);
      return;
    }

    // Fallback to partial / normalized search (local + cloud) so manual Quick Scan search finds missing batches too
    if (clean.length >= 2 && typeof DB !== 'undefined' && DB.Batches && DB.Batches.searchCloud) {
      try { await DB.Batches.searchCloud(clean); } catch(e) {}
    }

    const partialMatches = searchList().filter(b => {
      if (!b) return false;
      const bNo = (b.batchNo || '').toLowerCase();
      const bNoNorm = bNo.replace(/[\s\-_]/g, '');
      const ib = b.internalBatchNo != null ? String(b.internalBatchNo).toLowerCase() : '';
      return bNo.includes(q) || (qNorm && bNoNorm.includes(qNorm)) || ib.includes(q);
    });

    if (partialMatches.length === 1) {
      navigateToBatch(partialMatches[0]);
      return;
    }

    if (partialMatches.length > 1) {
      const inp = document.getElementById('global-search-input');
      if (inp) {
        inp.value = clean;
        inp.focus();
        onGlobalSearchInput(clean);
        showToast(`Found ${partialMatches.length} matching batches for "${clean}" — select one to open`, 'info');
        return;
      }
    }

    showToast(`Batch "${batchNo}" not found in system`, 'error');
  }

  function getBatchCurrentQty(batchId) {
    const batch = DB.Batches.find(batchId);
    if (!batch) return 0;
    const recs = DB.StageRecords.byBatch(batchId);
    if (!recs.length) {
      return Number(batch.remainingQty != null && !isNaN(Number(batch.remainingQty)) && Number(batch.remainingQty) > 0 ? batch.remainingQty : (batch.initialQty || 0));
    }
    
    recs.sort((a,b) => {
      const tA = new Date(a.createdAt || a.date || 0).getTime();
      const tB = new Date(b.createdAt || b.date || 0).getTime();
      return tA - tB;
    });

    for (let i = recs.length - 1; i >= 0; i--) {
      const r = recs[i];
      const q = r.isRecheck ? Number(r.recheckQty) : Number(r.outputQty);
      if (!isNaN(q) && q > 0) return q;
    }
    
    return Number(batch.remainingQty != null && !isNaN(Number(batch.remainingQty)) && Number(batch.remainingQty) > 0 ? batch.remainingQty : (batch.initialQty || 0));
  }

  function withTimeout(promise, ms = 2500, fallback = null) {
    if (!promise || typeof promise.then !== 'function') return Promise.resolve(fallback);
    return Promise.race([
      promise,
      new Promise(resolve => setTimeout(() => resolve(fallback), ms))
    ]).catch(err => {
      console.warn('[Genealogy] Async operation timed out or failed:', err);
      return fallback;
    });
  }

  function getParentBatchSync(b) {
    if (!b || typeof DB === 'undefined' || !DB.Batches) return null;
    const allBatches = DB.Batches.allIncludeArchived ? DB.Batches.allIncludeArchived() : DB.Batches.all();

    // 1. Explicit parentBatchId
    if (b.parentBatchId) {
      const p = allBatches.find(x => x.id === b.parentBatchId);
      if (p) return p;
    }

    // 2. Explicit parentBatchNo
    if (b.parentBatchNo) {
      const pNo = String(b.parentBatchNo).trim().toUpperCase();
      const p = allBatches.find(x => x.batchNo && x.batchNo.trim().toUpperCase() === pNo);
      if (p) return p;
    }

    // 3. Notes regex
    if (b.notes) {
      const regexes = [
        /pool batch:\s*([^\s\.,;]+)/i,
        /created from batch\s*([^\s\.,;]+)/i,
        /stock upload batch\s*([^\s\.,;]+)/i,
        /parent batch:\s*([^\s\.,;]+)/i,
        /reprocessed from\s*([^\s\.,;]+)/i,
        /split from\s*([^\s\.,;]+)/i
      ];
      for (const regex of regexes) {
        const match = b.notes.match(regex);
        if (match) {
          const parentNo = match[1].trim().toUpperCase();
          const p = allBatches.find(x => x.batchNo && x.batchNo.trim().toUpperCase() === parentNo);
          if (p) return p;
        }
      }
    }

    // 4. BatchNo naming pattern (e.g. BATCH-REP-1 or BATCH-LREP or BATCH-REP)
    if (b.batchNo && (b.batchNo.includes('-REP') || b.batchNo.includes('-LREP'))) {
      const baseNo = b.batchNo.split(/-REP|-LREP/)[0].trim().toUpperCase();
      if (baseNo && baseNo !== b.batchNo.trim().toUpperCase()) {
        const p = allBatches.find(x => x.batchNo && x.batchNo.trim().toUpperCase() === baseNo);
        if (p) return p;
      }
    }

    return null;
  }

  function getChildBatchesSync(parent) {
    if (!parent || typeof DB === 'undefined' || !DB.Batches) return [];
    const allBatches = DB.Batches.allIncludeArchived ? DB.Batches.allIncludeArchived() : DB.Batches.all();
    const childMap = new Map();
    const parentNoUpper = parent.batchNo ? String(parent.batchNo).trim().toUpperCase() : '';

    allBatches.forEach(cb => {
      if (!cb || cb.id === parent.id) return;
      if (cb.parentBatchId === parent.id || (parent.batchNo && cb.parentBatchNo === parent.batchNo)) {
        childMap.set(cb.id, cb);
        return;
      }
      if (parentNoUpper && cb.batchNo) {
        const cbUpper = String(cb.batchNo).trim().toUpperCase();
        if (cbUpper.startsWith(parentNoUpper + '-REP') || cbUpper.startsWith(parentNoUpper + '-LREP') || cbUpper.startsWith(parentNoUpper + '-')) {
          childMap.set(cb.id, cb);
          return;
        }
      }
      if (cb.notes && parentNoUpper) {
        const regexes = [
          /pool batch:\s*([^\s\.,;]+)/i,
          /created from batch\s*([^\s\.,;]+)/i,
          /stock upload batch\s*([^\s\.,;]+)/i,
          /parent batch:\s*([^\s\.,;]+)/i,
          /reprocessed from\s*([^\s\.,;]+)/i,
          /split from\s*([^\s\.,;]+)/i
        ];
        for (const regex of regexes) {
          const match = cb.notes.match(regex);
          if (match && match[1].trim().toUpperCase() === parentNoUpper) {
            childMap.set(cb.id, cb);
            break;
          }
        }
      }
    });

    return Array.from(childMap.values());
  }

  async function getParentBatch(b) {
    if (!b) return null;
    const localParent = getParentBatchSync(b);
    if (localParent) return localParent;

    if (DB.Batches && DB.Batches.fetchRemoteByNo) {
      if (b.parentBatchId) {
        const p = await withTimeout(DB.Batches.fetchRemoteByNo(b.parentBatchId), 2000);
        if (p) return p;
      }
      if (b.parentBatchNo) {
        const p = await withTimeout(DB.Batches.fetchRemoteByNo(String(b.parentBatchNo).trim()), 2000);
        if (p) return p;
      }
      if (b.batchNo && (b.batchNo.includes('-REP') || b.batchNo.includes('-LREP'))) {
        const baseNo = b.batchNo.split(/-REP|-LREP/)[0].trim();
        if (baseNo && baseNo !== b.batchNo) {
          const p = await withTimeout(DB.Batches.fetchRemoteByNo(baseNo), 2000);
          if (p) return p;
        }
      }
    }

    return null;
  }

  async function getChildBatches(parent) {
    if (!parent) return [];

    // Query Firestore for remote children if firebase is available (with timeout)
    if (typeof firebase !== 'undefined' && firebase.firestore) {
      try {
        const firestore = firebase.firestore();
        const promises = [
          firestore.collection('batches').where('parentBatchId', '==', parent.id).get()
        ];
        if (parent.batchNo) {
          promises.push(firestore.collection('batches').where('parentBatchNo', '==', parent.batchNo).get());
        }
        const snapshots = await withTimeout(Promise.all(promises), 2500, []);
        if (Array.isArray(snapshots)) {
          snapshots.forEach(snap => {
            if (snap && snap.forEach) {
              snap.forEach(doc => {
                const data = { id: doc.id, ...doc.data() };
                if (DB.cache && DB.cache.batches) {
                  const existingIdx = DB.cache.batches.findIndex(x => x.id === data.id);
                  if (existingIdx === -1) {
                    DB.cache.batches.push(data);
                  } else {
                    DB.cache.batches[existingIdx] = data;
                  }
                }
              });
            }
          });
        }
      } catch (err) {
        console.warn("getChildBatches cloud query error:", err);
      }
    }

    return getChildBatchesSync(parent);
  }

  function renderGenealogyModalContent(b, parent, children) {
    let modal = document.getElementById('genealogy-modal-overlay');
    if (!modal) {
      modal = document.createElement('div');
      modal.className = 'modal-overlay hidden';
      modal.id = 'genealogy-modal-overlay';
      document.body.appendChild(modal);
    }
    modal.style.zIndex = '3000';

    const allBatchRecs = (DB.StageRecords?.byBatch ? DB.StageRecords.byBatch(b.id) : []).slice();
    const prodRecord = allBatchRecs.find(sr => sr.stage === 'production');
    const originalBatchQty = prodRecord && (Number(prodRecord.inputQty) || Number(prodRecord.outputQty))
      ? (Number(prodRecord.inputQty) || Number(prodRecord.outputQty))
      : (allBatchRecs.length ? (Number(allBatchRecs[0].inputQty) || Number(allBatchRecs[0].outputQty) || 0) : 0);
    const totalBatchReprocess = allBatchRecs.reduce((sum, sr) => sum + (Number(sr.reprocessQty) || 0), 0);

    let currentQtyDisplay = 'Qty: ' + formatNum(b.initialQty);
    if (b.initialQty === 0 && originalBatchQty > 0) {
      if (totalBatchReprocess > 0) {
        currentQtyDisplay = 'Current Qty: 0 | Initial: ' + formatNum(originalBatchQty) + ' (Moved to Reprocess: ' + formatNum(totalBatchReprocess) + ')';
      } else {
        currentQtyDisplay = 'Current Qty: 0 | Initial: ' + formatNum(originalBatchQty);
      }
    }

    const safeChildren = Array.isArray(children) ? children : [];
    let lineageHtml = '';
    if (!parent && !safeChildren.length) {
      lineageHtml = `<p class="text-sm text-muted">No lineage tracing available (this batch was not split or reprocessed).</p>`;
    } else {
      lineageHtml += `<div class="genealogy-tree" style="background:var(--bg-input); padding:16px; border-radius:12px; border:1px solid var(--border);">`;
      
      if (parent) {
        lineageHtml += `
          <div class="tree-node parent" style="margin-bottom:12px;">
            <span style="font-size:12px;color:var(--text-muted);font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Parent Batch</span>
            <div style="display:flex;align-items:center;gap:8px;margin-top:4px;">
              <span style="font-size:16px;">🌳</span>
              <button class="btn btn-ghost btn-xs text-blue" onclick="App.showBatchGenealogy('${parent.id}')" style="font-weight:700;padding:2px 6px;">
                ${parent.batchNo} ${parent.internalBatchNo != null ? `(IB: ${parent.internalBatchNo})` : ''}
              </button>
              <span class="stage-chip ${parent.currentStage}">${(parent.currentStage||'').toUpperCase()}</span>
            </div>
          </div>
          <div style="padding-left:12px; border-left:2px dashed var(--border); margin:4px 0 12px 10px; height:16px;"></div>
        `;
      }

      lineageHtml += `
        <div class="tree-node active-node" style="padding:8px 12px; background:var(--accent-blue-light); border-left:4px solid var(--accent-blue); border-radius:4px;">
          <span style="font-size:11px;color:var(--accent-blue);font-weight:700;text-transform:uppercase;">Current Batch</span>
          <div style="font-weight:700;margin-top:2px;">${b.batchNo} ${b.internalBatchNo != null ? `(IB: ${b.internalBatchNo})` : ''}</div>
          <div class="text-sm text-muted">${currentQtyDisplay} | Stage: ${(b.currentStage||'').toUpperCase()} | Status: ${b.status}</div>
        </div>
      `;

      if (safeChildren.length) {
        lineageHtml += `
          <div style="padding-left:12px; border-left:2px dashed var(--border); margin:4px 0 4px 10px; height:16px;"></div>
          <div class="tree-node children" style="margin-top:8px; padding-left:12px;">
            <span style="font-size:12px;color:var(--text-muted);font-weight:600;text-transform:uppercase;letter-spacing:0.5px;">Split Sub-Batches / Reprocessed (${safeChildren.length})</span>
            <div style="display:flex; flex-direction:column; gap:8px; margin-top:6px;">
              ${safeChildren.map(child => `
                <div style="display:flex;align-items:center;gap:8px;">
                  <span style="font-size:14px;">🌱</span>
                  <button class="btn btn-ghost btn-xs text-blue" onclick="App.showBatchGenealogy('${child.id}')" style="font-weight:600;padding:2px 6px;">
                    ${child.batchNo} ${child.internalBatchNo != null ? `(IB: ${child.internalBatchNo})` : ''}
                  </button>
                  <span class="text-sm text-muted">Qty: ${formatNum(child.initialQty)}</span>
                  <span class="stage-chip ${child.currentStage}">${(child.currentStage||'').toUpperCase()}</span>
                  <span class="badge badge-${child.status==='active'?'amber':child.status==='completed'?'green':'red'}">${child.status}</span>
                </div>
              `).join('')}
            </div>
          </div>
        `;
      }

      lineageHtml += `</div>`;
    }

    const operator = b.operatorId && DB.Operators ? DB.Operators.find(b.operatorId) : null;
    const subcontractor = b.subcontractorId && DB.Subcontractors ? DB.Subcontractors.find(b.subcontractorId) : null;
    const operatorName = operator ? operator.name : (b.operatorName || '—');
    const subcontractorName = subcontractor ? subcontractor.name : '—';
    const visualStageRec = allBatchRecs.find(sr => (sr.stage === 'visual' || sr.movedFrom === 'visual') && sr.inspectorName);
    const visualInspectorName = visualStageRec ? visualStageRec.inspectorName : (b.inspectorName || '—');

    // Stage Records list sorted chronologically
    const rawRecs = allBatchRecs.slice().sort((x, y) => {
      const tX = x.createdAt || (x.date ? (x.time ? `${x.date}T${x.time}` : x.date) : '');
      const tY = y.createdAt || (y.date ? (y.time ? `${y.date}T${y.time}` : y.date) : '');
      return tX.localeCompare(tY);
    });

    const filteredRecs = [];
    rawRecs.forEach(r => {
      if (filteredRecs.length > 0) {
        const prev = filteredRecs[filteredRecs.length - 1];
        if (prev.stage === r.stage && prev.movedTo === r.movedTo && prev.movedFrom === r.movedFrom && (prev.createdAt === r.createdAt || prev.date === r.date)) {
          filteredRecs[filteredRecs.length - 1] = r;
          return;
        }
      }
      filteredRecs.push(r);
    });

    const allUsers = (typeof DB !== 'undefined' && DB.Users) ? DB.Users.all() : [];
    const stageRowsHtml = filteredRecs.map(r => {
      const repQty = Number(r.reprocessQty || 0);
      const displayLoss = (r.stage === 'store') 
        ? 0 
        : (r.lossQty !== undefined && r.lossQty !== null 
            ? Number(r.lossQty) 
            : Math.max(0, (Number(r.inputQty) || 0) - (Number(r.outputQty) || 0) - repQty));
      const stageNames = {
        production: 'Production',
        cryogenic: 'Cryogenic',
        deflashing: 'DE Flashing',
        'waiting-trimming': 'Waiting for Trimming',
        trimming: 'Trimming',
        'post-curing': 'Post Curing',
        'waiting-visual': 'Waiting for Visual',
        visual: 'Visual',
        gauge: 'Gauge',
        quality: 'QC Final',
        store: 'Store',
        'Stock Upload': 'Stock Upload'
      };
      const fromLabel = stageNames[r.movedFrom] || r.movedFrom || stageNames[r.stage] || r.stage;
      const toLabel = stageNames[r.movedTo] || r.movedTo || stageNames[r.stage] || r.stage;
      let routeText = '';
      if (r.stage === 'store') {
        routeText = `Received in Store (from ${fromLabel})`;
      } else {
        routeText = (fromLabel === toLabel) ? fromLabel : `${fromLabel} ➔ ${toLabel}`;
      }

      // Detect if this record or batch is part of Quick Movement
      const isQuickMoveRecord = !!(
        (r.actionType && r.actionType.toLowerCase().includes('quick')) ||
        (r.notes && r.notes.toLowerCase().includes('quick')) ||
        (r.remarks && r.remarks.toLowerCase().includes('quick')) ||
        r.lossPercent !== undefined
      );

      const part = (DB.Master?.find ? DB.Master.find(b.partId) : null) || (DB.Master?.all ? DB.Master.all().find(p => p.jmrefNo === b.jmrefNo) : {}) || {};
      const isQuickMoveBatch = isQuickMoveRecord || !!(
        part.quickMovementEnabled ||
        (window.QuickMovementHandler && typeof QuickMovementHandler.isQuickMoveConfigured === 'function' && QuickMovementHandler.isQuickMoveConfigured(b))
      );

      let changedBy = '—';
      const uid = r.recordedBy || r.userId || r.createdBy || r.movedBy || r.uploadedBy;
      if (uid && uid !== 'unknown' && uid !== '—' && uid !== '-') {
        const u = (DB.Users?.find ? DB.Users.find(uid) : null) || allUsers.find(usr => usr.id === uid || usr.username === uid || usr.name === uid);
        if (u) {
          changedBy = u.name || u.username || uid;
        } else {
          changedBy = uid;
        }
      } else if (r.recordedByName || r.userName) {
        changedBy = r.recordedByName || r.userName;
      } else if (r.inspectorName) {
        changedBy = r.inspectorName;
      } else if (r.operatorName) {
        changedBy = r.operatorName;
      }

      if (changedBy === '—' || changedBy === 'unknown') {
        if (isQuickMoveRecord || (isQuickMoveBatch && r.stage !== 'production')) {
          const otherRecWithUser = allBatchRecs.find(sr => sr.recordedBy && sr.recordedBy !== 'unknown' && sr.recordedBy !== '—');
          if (otherRecWithUser) {
            const u = (DB.Users?.find ? DB.Users.find(otherRecWithUser.recordedBy) : null) || allUsers.find(usr => usr.id === otherRecWithUser.recordedBy || usr.username === otherRecWithUser.recordedBy || usr.name === otherRecWithUser.recordedBy);
            changedBy = u ? (u.name || u.username) : otherRecWithUser.recordedBy;
          } else if (operatorName && operatorName !== '—') {
            changedBy = operatorName;
          } else {
            const activeSession = (typeof Auth !== 'undefined' && Auth.getSession) ? Auth.getSession() : null;
            changedBy = activeSession ? (activeSession.name || activeSession.username) : 'Admin';
          }
        } else if (operatorName && operatorName !== '—') {
          changedBy = operatorName;
        }
      }

      let changedByDisplay = changedBy;
      if (isQuickMoveRecord || (isQuickMoveBatch && r.stage !== 'production')) {
        changedByDisplay = `
          <div style="font-weight:600; color:var(--text-main);">${changedBy}</div>
          <div style="font-size:10px; font-weight:700; color:#d97706; display:flex; align-items:center; gap:2px; margin-top:1px;">
            <span>⚡ Quick Move</span>
          </div>
        `;
      }

      let inspectorOrOpDisplay = '—';
      if (r.stage === 'visual' || r.movedFrom === 'visual' || r.inspectorName) {
        const insp = r.inspectorName || (visualInspectorName !== '—' ? visualInspectorName : null);
        if (insp) {
          inspectorOrOpDisplay = `
            <div style="font-weight:600; color:var(--accent-teal);">🔍 ${insp} <span class="badge badge-teal" style="font-size:10px; font-weight:normal;">Inspector</span></div>
            ${(operatorName && operatorName !== '—') ? `<div class="text-xs text-muted" style="margin-top:2px;">⚙️ Op: ${operatorName}</div>` : ''}
          `;
        } else if (operatorName && operatorName !== '—') {
          inspectorOrOpDisplay = `<div class="text-xs text-muted">⚙️ Op: ${operatorName}</div>`;
        }
      } else if (r.stage === 'production') {
        const op = r.operatorName || (operatorName !== '—' ? operatorName : null);
        if (op) {
          inspectorOrOpDisplay = `
            <div style="font-weight:600; color:var(--primary);">⚙️ ${op} <span class="badge badge-blue" style="font-size:10px; font-weight:normal;">Operator</span></div>
          `;
        }
      } else if (r.vendorId) {
        const v = DB.Vendors?.find ? DB.Vendors.find(r.vendorId) : null;
        const vName = v ? v.name : r.vendorId;
        inspectorOrOpDisplay = `
          <div style="font-weight:600; color:var(--accent-amber);">🏢 ${vName} <span class="badge badge-amber" style="font-size:10px; font-weight:normal;">Vendor</span></div>
          ${(operatorName && operatorName !== '—') ? `<div class="text-xs text-muted" style="margin-top:2px;">⚙️ Op: ${operatorName}</div>` : ''}
        `;
      } else if (r.operatorName || r.operatorId) {
        const op = r.operatorName || (DB.Operators?.find ? DB.Operators.find(r.operatorId)?.name : null);
        if (op) {
          inspectorOrOpDisplay = `
            <div style="font-weight:600; color:var(--primary);">⚙️ ${op} <span class="badge badge-blue" style="font-size:10px; font-weight:normal;">Operator</span></div>
          `;
        }
      } else if (operatorName && operatorName !== '—') {
        inspectorOrOpDisplay = `<div class="text-xs text-muted">⚙️ Op: ${operatorName}</div>`;
      }

      let dateTimeDisplay = r.date || '—';
      const timeRef = r.createdAt || r.recordedAt || r.timestamp;
      if (dateTimeDisplay && dateTimeDisplay.includes('T') && dateTimeDisplay.length >= 16) {
        dateTimeDisplay = dateTimeDisplay.slice(0, 16).replace('T', ' ');
      } else if (r.time) {
        dateTimeDisplay = `${r.date} ${r.time}`;
      } else if (timeRef) {
        try {
          const d = new Date(timeRef);
          if (!isNaN(d.getTime())) {
            const timePart = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
            dateTimeDisplay = `${r.date || d.toISOString().slice(0,10)} ${timePart}`;
          }
        } catch (e) {
          if (typeof timeRef === 'string' && timeRef.includes('T')) {
            dateTimeDisplay = `${r.date || timeRef.slice(0,10)} ${timeRef.slice(11,16)}`;
          }
        }
      }

      return `
        <tr>
          <td class="font-semibold" style="white-space: nowrap; color: var(--primary);">${routeText}</td>
          <td>${formatNum(r.inputQty)}</td>
          <td>${formatNum(r.outputQty)}</td>
          <td class="${displayLoss > 0 ? 'text-danger font-semibold' : 'text-muted'}">${displayLoss > 0 ? formatNum(displayLoss) : '0'}</td>
          <td class="${repQty > 0 ? 'text-warning font-semibold' : 'text-muted'}">${repQty > 0 ? formatNum(repQty) : '—'}</td>
          <td style="white-space: nowrap;">${inspectorOrOpDisplay}</td>
          <td class="font-medium" style="white-space: nowrap; color: var(--text-main);">${changedByDisplay}</td>
          <td style="white-space: nowrap;">${dateTimeDisplay}</td>
          <td class="text-muted" style="max-width:160px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${r.notes || r.remarks || ''}">${r.notes || r.remarks || (isQuickMoveRecord ? '⚡ Quick Movement' : '—')}</td>
        </tr>`;
    }).join('') || '<tr><td colspan="9" class="text-center text-muted">No stage history recorded</td></tr>';

    // Loss Tracker Records breakdown
    const lossRecs = DB.LossTracker?.byBatch ? DB.LossTracker.byBatch(b.id) : [];
    let lossSectionHtml = '';
    if (lossRecs.length > 0) {
      lossSectionHtml = `
        <div style="border-top:1px solid var(--border); margin-top:20px; padding-top:16px;">
          <h4 style="font-size:14px; font-weight:700; margin-bottom:12px; color:var(--accent-red);">📉 Loss &amp; Scrap Records (${lossRecs.length})</h4>
          <div class="table-wrap">
            <table class="data-table" style="font-size:12px;">
              <thead>
                <tr>
                  <th>Stage</th>
                  <th>Loss Qty</th>
                  <th>Defect / Reason</th>
                  <th>Recorded By / Inspector</th>
                  <th>Date &amp; Time</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                ${lossRecs.map(l => {
                  const stageName = l.stage ? l.stage.toUpperCase() : '—';
                  const reason = l.reason || l.defectType || l.defectReason || 'Scrap / Loss';
                  const lUid = l.recordedBy || l.userId;
                  let recorder = l.inspectorName || l.operatorName || '—';
                  if (lUid && lUid !== 'unknown' && lUid !== '—' && lUid !== '-') {
                    const u = (DB.Users?.find ? DB.Users.find(lUid) : null) || allUsers.find(usr => usr.id === lUid || usr.username === lUid || usr.name === lUid);
                    recorder = u ? (u.name || u.username) : lUid;
                  } else if (l.recordedByName || l.userName) {
                    recorder = l.recordedByName || l.userName;
                  } else if (recorder === '—') {
                    const otherRecWithUser = allBatchRecs.find(sr => sr.recordedBy && sr.recordedBy !== 'unknown' && sr.recordedBy !== '—');
                    const u = otherRecWithUser ? ((DB.Users?.find ? DB.Users.find(otherRecWithUser.recordedBy) : null) || allUsers.find(usr => usr.id === otherRecWithUser.recordedBy)) : null;
                    const resolved = u ? (u.name || u.username) : (operatorName !== '—' ? operatorName : 'Admin');
                    recorder = `${resolved} (⚡ Quick Move)`;
                  }
                  const lDate = (l.date || l.createdAt || '—').slice(0, 16).replace('T', ' ');
                  return `
                    <tr>
                      <td><span class="stage-chip ${l.stage}">${stageName}</span></td>
                      <td class="text-danger font-semibold">${formatNum(l.lossQty)}</td>
                      <td>${reason}</td>
                      <td>${recorder}</td>
                      <td style="white-space:nowrap;">${lDate}</td>
                      <td class="text-muted">${l.notes || l.remarks || '—'}</td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
    }

    // Recheck Tracker Records
    const recheckRecs = DB.RecheckTracker?.byBatch ? DB.RecheckTracker.byBatch(b.id) : [];
    let recheckSectionHtml = '';
    if (recheckRecs.length > 0) {
      recheckSectionHtml = `
        <div style="border-top:1px solid var(--border); margin-top:20px; padding-top:16px;">
          <h4 style="font-size:14px; font-weight:700; margin-bottom:12px; color:var(--accent-amber);">🔄 Recheck &amp; Rework Iterations (${recheckRecs.length})</h4>
          <div class="table-wrap">
            <table class="data-table" style="font-size:12px;">
              <thead>
                <tr>
                  <th>Iteration</th>
                  <th>Route</th>
                  <th>Recheck Qty</th>
                  <th>Loss Qty</th>
                  <th>Date &amp; Time</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody>
                ${recheckRecs.map(rc => {
                  const iter = rc.recheckNo || rc.iterationNo || 1;
                  const route = `${(rc.fromStage||'').toUpperCase()} ➔ ${(rc.toStage||'').toUpperCase()}`;
                  const rcDate = (rc.date || rc.createdAt || '—').slice(0, 16).replace('T', ' ');
                  return `
                    <tr>
                      <td class="font-semibold">Iter #${iter}</td>
                      <td class="font-medium">${route}</td>
                      <td class="text-warning font-semibold">${formatNum(rc.qty)}</td>
                      <td class="text-danger">${rc.lossQty ? formatNum(rc.lossQty) : '0'}</td>
                      <td style="white-space:nowrap;">${rcDate}</td>
                      <td class="text-muted">${rc.notes || '—'}</td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;
    }

    const bQc = b.qcParams || (filteredRecs.find(r => r.qcParams)?.qcParams);
    let idBadge = '—';
    if (bQc) {
      const idVal = bQc.id_status || (bQc.id_d1 != null ? String(bQc.id_d1) : '');
      if (idVal === 'Ok' || idVal === 'OK') {
        idBadge = '<span class="badge badge-green" style="font-size:11px;">Ok</span>';
      } else if (idVal === 'Not Ok' || idVal === 'NOT OK') {
        idBadge = '<span class="badge badge-red" style="font-size:11px;">Not Ok</span>';
      } else if (idVal) {
        idBadge = `<span class="font-bold">${idVal}${!isNaN(idVal) ? ' mm' : ''}</span>`;
      }
    }
    const qcSectionHtml = bQc ? `
      <div style="background:var(--bg-glass-hover); border:1px solid var(--border); border-radius:10px; padding:14px; margin-bottom:20px;">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px; flex-wrap:wrap; gap:6px;">
          <h4 style="font-size:13px; font-weight:700; color:var(--primary); margin:0; display:flex; align-items:center; gap:6px;">
            <span>🔬 Quality Final Inspection Parameters (QA Verified)</span>
          </h4>
          ${bQc.inspectorName ? `<span class="badge badge-teal text-xs">Inspector: ${bQc.inspectorName}</span>` : ''}
        </div>
        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap:10px; font-size:12px;">
          <div style="background:var(--bg-card); padding:8px 10px; border-radius:6px; border:1px solid var(--border);">
            <div class="text-xs text-muted">ID</div>
            <div style="margin-top:2px;">${idBadge}</div>
          </div>
          <div style="background:var(--bg-card); padding:8px 10px; border-radius:6px; border:1px solid var(--border);">
            <div class="text-xs text-muted">CSD A (Axial)</div>
            <div class="font-bold">${bQc.csd_a != null ? bQc.csd_a + ' mm' : '—'}</div>
          </div>
          <div style="background:var(--bg-card); padding:8px 10px; border-radius:6px; border:1px solid var(--border);">
            <div class="text-xs text-muted">CSD R (Radial)</div>
            <div class="font-bold">${bQc.csd_r != null ? bQc.csd_r + ' mm' : '—'}</div>
          </div>
          <div style="background:var(--bg-card); padding:8px 10px; border-radius:6px; border:1px solid var(--border);">
            <div class="text-xs text-muted">Profile</div>
            <div class="font-bold">${(bQc.profile != null || bQc.profile_delta != null) ? (bQc.profile ?? bQc.profile_delta) + (!isNaN(bQc.profile ?? bQc.profile_delta) ? ' mm' : '') : '—'}</div>
          </div>
          <div style="background:var(--bg-card); padding:8px 10px; border-radius:6px; border:1px solid var(--border);">
            <div class="text-xs text-muted">Shift (Offset)</div>
            <div class="font-bold">${bQc.shift_offset != null ? bQc.shift_offset + ' mm' : '—'}</div>
          </div>
          <div style="background:var(--bg-card); padding:8px 10px; border-radius:6px; border:1px solid var(--border);">
            <div class="text-xs text-muted">Flash (ID/OD)</div>
            <div class="font-bold">${bQc.flash_projection || '—'}</div>
          </div>
          <div style="background:var(--bg-card); padding:8px 10px; border-radius:6px; border:1px solid var(--border);">
            <div class="text-xs text-muted">Visual Defect</div>
            <div><span class="badge ${bQc.visual_defect === 'OK' ? 'badge-green' : 'badge-amber'}" style="font-size:11px;">${bQc.visual_defect || 'OK'}</span></div>
          </div>
        </div>
      </div>
    ` : '';

    modal.innerHTML = `
      <div class="modal modal-md" style="max-width: 960px; border-radius:16px;">
        <div class="modal-header">
          <h3>🔍 Batch Genealogy & Details</h3>
          <button class="modal-close" onclick="document.getElementById('genealogy-modal-overlay').classList.add('hidden')">&#x2715;</button>
        </div>
        <div class="modal-body" style="padding:20px; max-height:80vh; overflow-y:auto;">
          ${b.status === 'missing' ? `
            <div style="background:rgba(239,68,68,0.1); border:1px solid rgba(239,68,68,0.35); border-radius:10px; padding:12px 14px; margin-bottom:16px; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px;">
              <div>
                <div style="font-size:13px; font-weight:700; color:#dc2626;">🚨 This batch is currently marked as Missing (Stock Audit Discrepancy)</div>
                <div style="font-size:11.5px; color:var(--text-secondary); margin-top:2px;">Performing any stage transaction on this batch will automatically reactivate it.</div>
              </div>
              <button class="btn btn-primary btn-sm" onclick="document.getElementById('genealogy-modal-overlay').classList.add('hidden'); App.routeScannedBatch('${escapeHtml(b.batchNo).replace(/'/g, '&#39;')}');">⚡ Open in ${escapeHtml((STAGE_LABELS[b.currentStage] || b.currentStage || 'Stage'))} to Transact →</button>
            </div>
          ` : ''}
          <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap:16px; margin-bottom:20px;">
            <div>
              <span class="text-xs text-muted" style="text-transform:uppercase;font-weight:600;">Batch Number</span>
              <div style="font-weight:700;font-size:16px;color:var(--primary);">${b.batchNo}</div>
            </div>
            <div>
              <span class="text-xs text-muted" style="text-transform:uppercase;font-weight:600;">Internal Batch No</span>
              <div style="font-weight:700;font-size:16px;color:var(--accent-teal);">IB: ${b.internalBatchNo != null ? b.internalBatchNo : '—'}</div>
            </div>
            <div>
              <span class="text-xs text-muted" style="text-transform:uppercase;font-weight:600;">Part Number / JMREF</span>
              <div>${b.partNo || '—'} / <span class="badge badge-teal">${b.jmrefNo || '—'}</span></div>
            </div>
            <div>
              <span class="text-xs text-muted" style="text-transform:uppercase;font-weight:600;">Description</span>
              <div>${b.description || '—'}</div>
            </div>
            <div>
              <span class="text-xs text-muted" style="text-transform:uppercase;font-weight:600;">Current Stage / Status</span>
              <div><span class="stage-chip ${b.currentStage}">${(b.currentStage||'').toUpperCase()}</span> / <span class="badge badge-${b.status==='active'?'amber':b.status==='completed'?'green':'red'}">${b.status}</span></div>
            </div>
            <div>
              <span class="text-xs text-muted" style="text-transform:uppercase;font-weight:600;">Quantity</span>
              <div class="font-semibold">${b.initialQty > 0 ? `${formatNum(b.initialQty)} units` : (originalBatchQty > 0 ? `0 units (Initial: ${formatNum(originalBatchQty)}${totalBatchReprocess > 0 ? `, Reprocessed: ${formatNum(totalBatchReprocess)}` : ''})` : '0 units')}</div>
            </div>
            <div>
              <span class="text-xs text-muted" style="text-transform:uppercase;font-weight:600;">Operator / Subcontractor</span>
              <div class="font-semibold">${operatorName} ${subcontractorName !== '—' ? `<span class="badge badge-amber" style="margin-left:4px;">Sub: ${subcontractorName}</span>` : ''}</div>
            </div>
            <div>
              <span class="text-xs text-muted" style="text-transform:uppercase;font-weight:600;">Visual Inspector</span>
              <div class="font-semibold">${visualInspectorName !== '—' ? `<span class="badge badge-teal" style="font-size:12.5px;">🔍 ${visualInspectorName}</span>` : '<span class="text-muted">—</span>'}</div>
            </div>
            <div>
              <span class="text-xs text-muted" style="text-transform:uppercase;font-weight:600;">Created / Completed</span>
              <div class="text-sm text-muted">${(b.createdAt || '').slice(0,16).replace('T', ' ')} ${b.completedAt ? `/ ${(b.completedAt || '').slice(0,16).replace('T', ' ')}` : ''}</div>
            </div>
          </div>

          ${(b.sourceRmDcNo || b.sourceRmCode) ? `
            <div style="background:rgba(139,92,246,0.06); border:1px solid rgba(139,92,246,0.25); border-radius:10px; padding:12px 16px; margin-bottom:20px; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px;">
              <div>
                <div style="font-size:11px; font-weight:700; text-transform:uppercase; color:var(--accent-purple); display:flex; align-items:center; gap:6px;">
                  <span>🧪 Raw Material &amp; Delivery Challan Origin</span>
                  <span class="badge badge-purple" style="font-size:10px;">BOM Traced</span>
                </div>
                <div style="font-size:13px; font-weight:700; color:var(--text-main); margin-top:4px;">
                  Source RM DC: <strong style="color:var(--primary);">${b.sourceRmDcNo || '—'}</strong> &bull; RM Code: <strong style="color:var(--accent-teal);">${b.sourceRmCode || '—'}</strong> ${b.rmConsumedQty ? `&bull; Material Consumed: <strong>${b.rmConsumedQty} ${b.sourceRmUom || 'Kg'}</strong>` : ''}
                </div>
              </div>
              <div class="text-xs text-muted">
                Deducted from Subcontractor "Under Process" balance
              </div>
            </div>
          ` : ''}

          <div style="border-top:1px solid var(--border); margin-bottom:20px; padding-top:16px;">
            <h4 style="font-size:14px; font-weight:700; margin-bottom:12px;">🌳 Family Lineage Tree</h4>
            ${lineageHtml}
          </div>

          <div style="border-top:1px solid var(--border); padding-top:16px;">
            <h4 style="font-size:14px; font-weight:700; margin-bottom:12px;">⏳ Stage History Records (${filteredRecs.length})</h4>
            <div class="table-wrap">
              <table class="data-table" style="font-size:12px;">
                <thead>
                  <tr>
                    <th>Activity / Route</th>
                    <th>Input</th>
                    <th>Output</th>
                    <th>Loss</th>
                    <th>Reprocess</th>
                    <th>Visual Inspector &amp; Operator Name</th>
                    <th>Changed By</th>
                    <th>Date &amp; Time</th>
                    <th>Notes</th>
                  </tr>
                </thead>
                <tbody>
                  ${stageRowsHtml}
                </tbody>
              </table>
            </div>
          </div>

          ${qcSectionHtml}
          ${lossSectionHtml}
          ${recheckSectionHtml}
        </div>
        <div class="modal-footer">
          <button class="btn btn-secondary" onclick="document.getElementById('genealogy-modal-overlay').classList.add('hidden')">Close</button>
        </div>
      </div>
    `;

    modal.classList.remove('hidden');
  }

  async function showBatchGenealogy(batchIdOrNo) {
    if (!batchIdOrNo) return;

    let modal = document.getElementById('genealogy-modal-overlay');
    if (!modal) {
      modal = document.createElement('div');
      modal.className = 'modal-overlay hidden';
      modal.id = 'genealogy-modal-overlay';
      document.body.appendChild(modal);
    }
    modal.style.zIndex = '3000';

    try {
      const cleanIdOrNo = String(batchIdOrNo).trim();
      let b = DB.Batches ? DB.Batches.find(cleanIdOrNo) : null;
      if (!b && DB.Batches && DB.Batches.allIncludeArchived) {
        const cleanUpper = cleanIdOrNo.toUpperCase();
        b = DB.Batches.allIncludeArchived().find(x => 
          x && (x.id === cleanIdOrNo || 
               (x.batchNo && x.batchNo.trim().toUpperCase() === cleanUpper) ||
               (x.batchNo && x.batchNo.trim().toUpperCase().split(' ')[0] === cleanUpper))
        );
      }

      // ── If batch is cached locally, render IMMEDIATELY in < 5ms ──
      if (b) {
        const localParent = getParentBatchSync(b);
        const localChildren = getChildBatchesSync(b);
        renderGenealogyModalContent(b, localParent, localChildren);

        // Background asynchronous cloud sync with short timeout to catch latest batch stage & records
        if (typeof DB !== 'undefined') {
          Promise.all([
            withTimeout(DB.Batches?.refreshFromCloud ? DB.Batches.refreshFromCloud(b.id) : null, 2500),
            withTimeout(DB.StageRecords?.fetchByBatch ? DB.StageRecords.fetchByBatch(b.id) : null, 2500),
            withTimeout(DB.LossTracker?.fetchByBatch ? DB.LossTracker.fetchByBatch(b.id) : null, 2500),
            withTimeout(DB.RecheckTracker?.fetchByBatch ? DB.RecheckTracker.fetchByBatch(b.id) : null, 2500),
            withTimeout(DB.RejectionTracker?.fetchByBatch ? DB.RejectionTracker.fetchByBatch(b.id) : null, 2500),
            withTimeout(getParentBatch(b), 2500),
            withTimeout(getChildBatches(b), 2500)
          ]).then(([remoteBatch, sRecs, lRecs, rcRecs, rjRecs, remoteParent, remoteChildren]) => {
            if (modal && !modal.classList.contains('hidden')) {
              const updatedBatch = remoteBatch || (DB.Batches?.find ? DB.Batches.find(b.id) : null) || b;
              const updatedParent = remoteParent || localParent;
              const updatedChildren = (remoteChildren && remoteChildren.length) ? remoteChildren : localChildren;
              renderGenealogyModalContent(updatedBatch, updatedParent, updatedChildren);
            }
          }).catch(console.warn);
        }
        return;
      }

      // ── If NOT in local cache, show spinner and fetch from remote with timeout ──
      modal.innerHTML = `
        <div class="modal modal-md" style="max-width: 940px; border-radius:16px;">
          <div class="modal-header">
            <h3>🔍 Batch Genealogy & Details</h3>
            <button class="modal-close" onclick="document.getElementById('genealogy-modal-overlay').classList.add('hidden')">&#x2715;</button>
          </div>
          <div class="modal-body" style="padding:40px; text-align:center;">
            <div class="spinner" style="margin: 0 auto 16px auto; width:36px; height:36px; border:3px solid rgba(0,0,0,0.1); border-top-color:var(--primary); border-radius:50%; animation: spin 1s linear infinite;"></div>
            <div style="font-size:15px; font-weight:600; color:var(--text-main);">Loading full genealogy & stage history for ${cleanIdOrNo}...</div>
            <div class="text-xs text-muted" style="margin-top:6px;">Fetching complete stage trail, loss tracking, and family lineage</div>
          </div>
        </div>
      `;
      modal.classList.remove('hidden');

      if (DB.Batches && DB.Batches.fetchRemoteByNo) {
        b = await withTimeout(DB.Batches.fetchRemoteByNo(cleanIdOrNo), 3000);
      }

      if (!b) {
        modal.innerHTML = `
          <div class="modal modal-md" style="max-width: 500px; border-radius:16px;">
            <div class="modal-header">
              <h3>Batch Not Found</h3>
              <button class="modal-close" onclick="document.getElementById('genealogy-modal-overlay').classList.add('hidden')">&#x2715;</button>
            </div>
            <div class="modal-body" style="padding:24px; text-align:center;">
              <p>Could not locate batch <b>${cleanIdOrNo}</b> in local records or cloud database.</p>
            </div>
            <div class="modal-footer">
              <button class="btn btn-secondary" onclick="document.getElementById('genealogy-modal-overlay').classList.add('hidden')">Close</button>
            </div>
          </div>
        `;
        return;
      }

      const [sRecs, lRecs, rcRecs, rjRecs, parent, children] = await Promise.all([
        withTimeout(DB.StageRecords?.fetchByBatch ? DB.StageRecords.fetchByBatch(b.id) : null, 2500),
        withTimeout(DB.LossTracker?.fetchByBatch ? DB.LossTracker.fetchByBatch(b.id) : null, 2500),
        withTimeout(DB.RecheckTracker?.fetchByBatch ? DB.RecheckTracker.fetchByBatch(b.id) : null, 2500),
        withTimeout(DB.RejectionTracker?.fetchByBatch ? DB.RejectionTracker.fetchByBatch(b.id) : null, 2500),
        withTimeout(getParentBatch(b), 2500),
        withTimeout(getChildBatches(b), 2500)
      ]);

      renderGenealogyModalContent(b, parent, children || []);
    } catch (err) {
      console.error("showBatchGenealogy error:", err);
      modal.innerHTML = `
        <div class="modal modal-md" style="max-width: 540px; border-radius:16px;">
          <div class="modal-header">
            <h3>⚠️ Error Loading Batch Genealogy</h3>
            <button class="modal-close" onclick="document.getElementById('genealogy-modal-overlay').classList.add('hidden')">&#x2715;</button>
          </div>
          <div class="modal-body" style="padding:24px;">
            <p style="color:var(--text-main);">An unexpected error occurred while loading genealogy for <b>${batchIdOrNo}</b>:</p>
            <div style="background:rgba(239,68,68,0.08); color:#b91c1c; padding:12px; border-radius:8px; font-family:monospace; font-size:12px; margin-top:8px;">
              ${err?.message || String(err)}
            </div>
          </div>
          <div class="modal-footer">
            <button class="btn btn-secondary" onclick="document.getElementById('genealogy-modal-overlay').classList.add('hidden')">Close</button>
          </div>
        </div>
      `;
    }
  }

  function toggleAllStageChecks(chk) {
    const list = document.querySelectorAll('.bulk-stage-check');
    list.forEach(el => {
      if (!el.disabled) el.checked = chk.checked;
    });
  }

  function bulkPrintStageSelected() {
    const checked = Array.from(document.querySelectorAll('.bulk-stage-check:checked')).map(el => el.value);
    if (!checked.length) {
      showToast('Please select at least one batch to print', 'warning');
      return;
    }
    window.bulkPrintBarcodes(checked);
  }

  document.addEventListener('click', (e) => {
    const searchContainer = document.getElementById('global-search-container');
    if (searchContainer && !searchContainer.contains(e.target)) {
      closeGlobalSearch();
    }
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      const input = document.getElementById('global-search-input');
      if (input) {
        input.focus();
        input.select();
        onGlobalSearchFocus();
      }
    } else if (e.key === 'Escape') {
      closeGlobalSearch();
    }
  });

  // ── Stage Aging Calculation & Visual Chip ─────────────────
  function getStageAgingChip(b, stageKey, stageRecord = null) {
    if (!b) return '';
    const currentStage = stageKey || b.currentStage || 'production';

    let entryMs = null;

    // 1. Check if caller passed a stage record
    if (stageRecord) {
      if (stageRecord.createdAt) {
        const t = new Date(stageRecord.createdAt).getTime();
        if (!isNaN(t)) entryMs = t;
      }
      if (!entryMs && stageRecord.date) {
        const timeStr = stageRecord.time || '00:00:00';
        const t = new Date(`${stageRecord.date}T${timeStr}`).getTime();
        if (!isNaN(t)) entryMs = t;
        else {
          const t2 = new Date(stageRecord.date).getTime();
          if (!isNaN(t2)) entryMs = t2;
        }
      }
    }

    // 2. Query DB.StageRecords for this batch if not provided
    if (!entryMs && typeof DB !== 'undefined' && DB.StageRecords && typeof DB.StageRecords.byBatch === 'function') {
      const recs = DB.StageRecords.byBatch(b.id);
      for (let i = recs.length - 1; i >= 0; i--) {
        const r = recs[i];
        if (r.movedTo === currentStage || r.toStage === currentStage) {
          if (r.createdAt) {
            const t = new Date(r.createdAt).getTime();
            if (!isNaN(t)) { entryMs = t; break; }
          }
          if (r.date) {
            const timeStr = r.time || '00:00:00';
            const t = new Date(`${r.date}T${timeStr}`).getTime();
            if (!isNaN(t)) { entryMs = t; break; }
            const t2 = new Date(r.date).getTime();
            if (!isNaN(t2)) { entryMs = t2; break; }
          }
        }
      }
      if (!entryMs) {
        for (let i = recs.length - 1; i >= 0; i--) {
          const r = recs[i];
          if (r.stage === currentStage) {
            if (r.createdAt) {
              const t = new Date(r.createdAt).getTime();
              if (!isNaN(t)) { entryMs = t; break; }
            }
            if (r.date) {
              const timeStr = r.time || '00:00:00';
              const t = new Date(`${r.date}T${timeStr}`).getTime();
              if (!isNaN(t)) { entryMs = t; break; }
              const t2 = new Date(r.date).getTime();
              if (!isNaN(t2)) { entryMs = t2; break; }
            }
          }
        }
      }
    }

    // 3. Fallback to batch timestamps
    if (!entryMs) {
      if (b.stageMovementDate) {
        const t = new Date(b.stageMovementDate).getTime();
        if (!isNaN(t)) entryMs = t;
      } else if (b.createdAt) {
        const t = new Date(b.createdAt).getTime();
        if (!isNaN(t)) entryMs = t;
      } else if (b.productionDate) {
        const t = new Date(b.productionDate).getTime();
        if (!isNaN(t)) entryMs = t;
      }
    }

    if (!entryMs) {
      entryMs = Date.now();
    }

    const elapsedMs = Math.max(0, Date.now() - entryMs);
    const elapsedHours = elapsedMs / (1000 * 60 * 60);
    const elapsedDays = Math.floor(elapsedHours / 24);

    if (elapsedHours < 24) {
      const h = Math.max(1, Math.round(elapsedHours));
      return `<span class="stage-aging-chip stage-aging-fresh" title="🟢 Fresh (< 24 hrs): Normal WIP flow — in this stage for ${h} hr(s)">🟢 Fresh (${h}h)</span>`;
    } else if (elapsedHours <= 72) {
      const displayTime = elapsedDays >= 1 ? `${elapsedDays}d ${Math.round(elapsedHours % 24)}h` : `${Math.round(elapsedHours)}h`;
      return `<span class="stage-aging-chip stage-aging-warning" title="🟡 Warning (24–72 hrs): Approaching bottleneck — in stage for ${Math.round(elapsedHours)} hrs (${elapsedDays} days)">🟡 Warning (${displayTime})</span>`;
    } else {
      const displayTime = `${elapsedDays}d`;
      return `<span class="stage-aging-chip stage-aging-overdue" title="🔴 Overdue (> 72 hrs): Flashing alert indicating stagnant material requiring immediate floor attention! (${elapsedDays} days in stage)">🔴 Overdue (${displayTime})</span>`;
    }
  }

  function clearPendingRefresh() {
    if (dataChangeTimer) {
      clearTimeout(dataChangeTimer);
      dataChangeTimer = null;
    }
  }

  async function withButtonLoading(btnOrSelector, loadingText, asyncFn) {
    const btn = typeof btnOrSelector === 'string'
      ? document.querySelector(btnOrSelector)
      : btnOrSelector;
    if (btn && btn.disabled) return;
    const origHtml = btn ? btn.innerHTML : null;
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = loadingText || '⏳ Saving...';
    }
    try {
      return await asyncFn();
    } finally {
      if (btn && btn.isConnected) {
        btn.disabled = false;
        if (origHtml !== null) btn.innerHTML = origHtml;
      }
    }
  }

  return { navigate, init, toggleReportsMenu, toggleDcMenu, toggleReportGroup, REPORT_GROUPS, openChangePasswordModal, changePassword, runQuickScan, routeScannedBatch, showBatchGenealogy, openBatchDetailsModal: showBatchGenealogy, formatBatchCell, applyBatchTagsToContainer, getStageAgingChip, clearPendingRefresh, withButtonLoading, get current() { return currentModule; }, changeDashboardMonth: (val) => { dashboardMonth = val; renderDashboard(); }, toggleAllStageChecks, bulkPrintStageSelected, onGlobalSearchFocus, onGlobalSearchInput, selectBatchFromSearch, closeGlobalSearch, debounce };
})();
window.App = App;
window.getStageAgingChip = App.getStageAgingChip;
window.GenealogyModule = {
  openBatchModal: (batchIdOrNo) => App.showBatchGenealogy(batchIdOrNo),
  showBatchGenealogy: (batchIdOrNo) => App.showBatchGenealogy(batchIdOrNo)
};

// ── Login Page ─────────────────────────────────────────────
function showLoginPage() {
  document.body.removeAttribute('style');
  document.body.className = "landing-body";
  document.body.innerHTML = `
    <div id="landing-site" class="animate-in">
      <!-- Header Navigation -->
      <header class="landing-header">
        <div class="landing-brand">
          <img src="./logo.png" alt="JMPL Logo">
          <div class="landing-brand-text"><span>Janani Mouldings</span> Private Limited</div>
        </div>
        <nav class="landing-nav">
          <a class="landing-nav-link" onclick="showLandingInfo('about')">About Us</a>
          <a class="landing-nav-link" onclick="showLandingInfo('capabilities')">Capabilities</a>
          <a class="landing-nav-link" onclick="showLandingInfo('infrastructure')">Infrastructure &amp; R&amp;D</a>
          <a class="landing-nav-link" onclick="showLandingInfo('industries')">Industries</a>
          <a class="landing-nav-link" onclick="showLandingInfo('contact')">Contact</a>
          <button class="btn btn-primary btn-sm" onclick="scrollToLogin()" style="padding: 6px 14px; font-weight:700; background: var(--jmpl-green); border-color: var(--jmpl-green);">Login Portal</button>
        </nav>
      </header>

      <!-- Hero Section (Split Layout) -->
      <section class="landing-hero">
        <div class="landing-hero-content">
          <div class="cert-pill">IATF 16949 Certified Company</div>
          <h1 class="landing-title">Manufacturer of <span>Moulded Rubber</span> Products</h1>
          <p class="landing-desc">
            Janani Mouldings Private Limited is a trusted name in the manufacturing of precision moulded rubber products. With a strong focus on quality, innovation, and customer satisfaction, we serve a wide range of industries including automotive, defense, medical, and engineering fields.
          </p>
          
          <div class="landing-stats-grid">
            <div class="landing-stat-item">
              <div class="landing-stat-val">1996</div>
              <div class="landing-stat-lbl">Established</div>
            </div>
            <div class="landing-stat-item">
              <div class="landing-stat-val">IATF</div>
              <div class="landing-stat-lbl">16949:2016 Certified</div>
            </div>
            <div class="landing-stat-item">
              <div class="landing-stat-val">100%</div>
              <div class="landing-stat-lbl">Quality Inspected</div>
            </div>
          </div>

          <div class="landing-hero-banner">
            <img src="./jmpl_industrial_banner.jpg" alt="Automated Moulding Facility" width="1376" height="768" loading="lazy" decoding="async">
          </div>
        </div>

        <!-- Sleek Glassmorphic Login Form -->
        <div class="landing-login-panel" id="login-section">
          <div class="landing-login-title">Inventory Control Portal</div>
          <div class="landing-login-desc">Authorized personnel access only. Please sign in with your credentials.</div>
          
          <div id="login-error" class="login-error"></div>
          
          <form id="login-form">
            <div class="form-group">
              <label class="form-label">Username</label>
              <input type="text" id="login-username" class="form-control" placeholder="Enter your username" required autocomplete="username">
            </div>
            <div class="form-group">
              <label class="form-label">Password</label>
              <div style="position:relative;">
                <input type="password" id="login-password" class="form-control" placeholder="Enter your password" required autocomplete="current-password">
                <button type="button" id="toggle-pwd" style="position:absolute;right:12px;top:50%;transform:translateY(-50%);background:none;border:none;color:var(--text-muted);cursor:pointer;font-size:16px;">👁️</button>
              </div>
            </div>
            <button type="submit" class="btn btn-primary w-full" style="margin-top:16px;justify-content:center;padding:12px; font-weight:700; background: var(--jmpl-green); border-color: var(--jmpl-green);">
              Sign In to System →
            </button>
          </form>
          <p style="text-align:center;margin-top:20px;font-size:11px;color:var(--text-muted);">Secure SSL Encrypted Connection</p>
        </div>
      </section>

      <!-- Products Section (Brochure Page 1 List) -->
      <section class="landing-section alt">
        <h2 class="landing-section-title">Our <span>Moulded Rubber</span> Products</h2>
        <div class="landing-prod-list">
          <div class="landing-prod-item">🟢 Rubber Bellows</div>
          <div class="landing-prod-item">🟢 Diaphragms</div>
          <div class="landing-prod-item">🟢 Metal / Fabric Reinforced</div>
          <div class="landing-prod-item">🟢 Seals</div>
          <div class="landing-prod-item">🟢 Dust Covers</div>
          <div class="landing-prod-item">🟢 O - Rings</div>
          <div class="landing-prod-item">🟢 Gaskets</div>
          <div class="landing-prod-item">🟢 Washers</div>
        </div>
      </section>

      <!-- Capabilities Section (Brochure Page 2) -->
      <section class="landing-section" id="capabilities-section">
        <h2 class="landing-section-title">Our Core <span>Capabilities</span></h2>
        <div class="landing-grid-3">
          <div class="landing-card-info">
            <h3>⚙️ Advanced Infrastructure</h3>
            <p>Equipped with state-of-the-art machinery and automated systems to maintain high precision, efficiency, and high-volume production output.</p>
          </div>
          <div class="landing-card-info">
            <h3>🎯 High Precision &amp; Consistency</h3>
            <p>Delivering dimensionally accurate moulded parts matching strict customer technical drawing parameters and chemical specs, consistently.</p>
          </div>
          <div class="landing-card-info">
            <h3>🔬 Stringent Quality Control</h3>
            <p>Strict QA testing from raw material compounding to final curing, certified to international IATF 16949:2016 standards.</p>
          </div>
          <div class="landing-card-info">
            <h3>👥 Skilled &amp; Experienced Workforce</h3>
            <p>Managed by qualified polymer engineers and skilled technicians dedicated to quality manufacturing and rubber compounding excellence.</p>
          </div>
          <div class="landing-card-info">
            <h3>🚚 Timely Delivery &amp; Support</h3>
            <p>Customer-centric approach focused on meeting strict lead times and offering responsive engineering support for new component developments.</p>
          </div>
          <div class="landing-card-info">
            <h3>🌱 Continuous Improvement</h3>
            <p>Driven by manufacturing innovation, lean manufacturing principles, and regular training programs to meet evolving industry needs.</p>
          </div>
        </div>
      </section>

      <!-- Infrastructure & R&D Section (Brochure Page 1 List) -->
      <section class="landing-section alt" id="infra-section">
        <h2 class="landing-section-title">Infrastructure &amp; <span>R&amp;D Facilities</span></h2>
        <div class="landing-grid-3">
          <div class="landing-card-info">
            <h3>🏭 Infrastructure Facilities</h3>
            <ul class="landing-dot-list">
              <li>Automatic Chemical Weighing System</li>
              <li>Automatic Hydraulic Press</li>
              <li>Mixing Mill &amp; Kneader</li>
              <li>Blank &amp; Bale Cutting Machine</li>
              <li>Cryogenic Deflashing Machine</li>
              <li>Optical Sorting Machine</li>
            </ul>
          </div>
          <div class="landing-card-info">
            <h3>🔬 Technology Center R&amp;D</h3>
            <ul class="landing-dot-list">
              <li>Rheometer (Compound cure analysis)</li>
              <li>Micro Hardness Tester (Wallace dead load)</li>
              <li>Tensile Testing Machine (Elongation check)</li>
              <li>Profile Projector (Micro-dimensional check)</li>
              <li>Densimeter (Specific gravity test)</li>
            </ul>
          </div>
          <div class="landing-card-info">
            <h3>🤝 Our Commitment</h3>
            <p style="font-size:13.5px; line-height: 1.7; color: var(--text-secondary); font-style: italic;">
              "We are committed to delivering high quality rubber products that meet global standards and exceed customer expectations through innovation, integrity and continuous improvement."
            </p>
          </div>
        </div>
      </section>

      <!-- Industries We Serve Section (Brochure Page 2 List) -->
      <section class="landing-section">
        <h2 class="landing-section-title">Industries <span>We Serve</span></h2>
        <div class="industry-grid">
          <div class="industry-card">
            <div class="industry-icon">🚗</div>
            <div class="industry-name">Automotive</div>
          </div>
          <div class="industry-card">
            <div class="industry-icon">🏭</div>
            <div class="industry-name">Industrial Machinery</div>
          </div>
          <div class="industry-card">
            <div class="industry-icon">🔌</div>
            <div class="industry-name">Electrical &amp; Electronics</div>
          </div>
          <div class="industry-card">
            <div class="industry-icon">📐</div>
            <div class="industry-name">Engineering</div>
          </div>
          <div class="industry-card">
            <div class="industry-icon">🎖️</div>
            <div class="industry-name">Defense</div>
          </div>
          <div class="industry-card">
            <div class="industry-icon">🏥</div>
            <div class="industry-name">Medical Equipment</div>
          </div>
        </div>
      </section>

      <!-- Footer Section (Brochure Contact & Location Details) -->
      <footer class="landing-footer">
        <div class="landing-footer-grid">
          <div class="landing-footer-col">
            <h4 style="color:var(--jmpl-green);">Janani Mouldings Pvt. Ltd.</h4>
            <p style="margin-bottom: 12px;">ISO/IATF 16949:2016 Certified Manufacturer of Moulded Rubber Components since 1996.</p>
            <p><strong>Factory Address:</strong><br>📍 36/2b, New No. 9/222, Kelambakkam - Vandalur Road, Pudupakkam, Kancheepuram District - 603 103, Tamil Nadu, India.</p>
          </div>
          <div class="landing-footer-col">
            <h4 style="color:var(--jmpl-green);">Contact Details</h4>
            <p>📞 Phone: 044 2954 5799</p>
            <p>📱 Mobiles: +91 99401 53651 / 98402 98375</p>
            <p style="margin-top: 10px;">📧 Email: jananimouldingspvtltd@gmail.com</p>
          </div>
          <div class="landing-footer-col">
            <h4 style="color:var(--jmpl-green);">Navigation Links</h4>
            <ul>
              <li><a onclick="scrollToLogin()" style="color:#cbd5e1;text-decoration:none;cursor:pointer;">Inventory login portal</a></li>
              <li><a href="https://www.jananimouldings.com" target="_blank" style="color:#cbd5e1;text-decoration:none;cursor:pointer;">Official Corporate Site ↗</a></li>
            </ul>
          </div>
        </div>
        <div class="landing-footer-copy">
          Janani Mouldings Private Limited © 2026 — Pudupakkam, Tamil Nadu, India. All Rights Reserved.
        </div>
      </footer>
    </div>
    
    <!-- Info Modal Overlay -->
    <div id="landing-info-modal" class="landing-modal hidden">
      <div class="landing-modal-content">
        <button class="landing-modal-close" onclick="closeLandingInfo()">✕</button>
        <h3 id="landing-info-title" style="margin-bottom:16px;font-size:22px;font-weight:800;color:var(--jmpl-green);">Info</h3>
        <div id="landing-info-body" style="font-size:14px;color:var(--text-secondary);line-height:1.7;max-height:60vh;overflow-y:auto;"></div>
      </div>
    </div>

    <div id="toast-container"></div>
  `;

  // Attach helper scripts globally
  window.scrollToLogin = function() {
    const el = document.getElementById('login-section');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const usernameInput = document.getElementById('login-username');
      if (usernameInput) usernameInput.focus();
    }
  };

  window.showLandingInfo = function(type) {
    const modal = document.getElementById('landing-info-modal');
    const titleEl = document.getElementById('landing-info-title');
    const bodyEl = document.getElementById('landing-info-body');
    if (!modal || !titleEl || !bodyEl) return;

    let title = '';
    let body = '';

    if (type === 'about') {
      title = 'About Janani Mouldings';
      body = `
        <p style="margin-bottom:14px;"><strong>Janani Mouldings Private Limited</strong> is a trusted name in the manufacturing of precision moulded rubber products. With a strong focus on quality, innovation and customer satisfaction, we serve a wide range of industries including automotive, industrial, engineering and more.</p>
        <p style="margin-bottom:14px;">Our commitment to excellence is backed by advanced infrastructure, skilled professionals and a robust quality management system certified to <strong>IATF 16949:2016</strong>.</p>
        <p>Operating a state-of-the-art facility in Pudupakkam, Chennai, we supply products to top tier automotive OEMs and engineering companies domestically and globally.</p>
      `;
    } else if (type === 'infrastructure') {
      title = 'Manufacturing Infrastructure & R&D';
      body = `
        <p style="margin-bottom:14px;">JMPL features high-precision machinery and sophisticated testing equipments to guarantee excellent product standards:</p>
        <h4 style="margin: 10px 0 6px; font-weight:700; color:var(--jmpl-blue);">Infrastructure Facilities:</h4>
        <ul style="margin-left:20px; margin-bottom:14px; display:flex; flex-direction:column; gap:6px;">
          <li>⚖️ Automatic Chemical Weighing System</li>
          <li>🔥 Automatic Hydraulic Press</li>
          <li>🌀 Mixing Mill &amp; Kneader</li>
          <li>✂️ Blank &amp; Bale Cutting Machine</li>
          <li>❄️ Cryogenic Deflashing Machine</li>
          <li>🤖 Optical Sorting Machine</li>
        </ul>
        <h4 style="margin: 10px 0 6px; font-weight:700; color:var(--jmpl-blue);">R&amp;D Instruments:</h4>
        <ul style="margin-left:20px; display:flex; flex-direction:column; gap:6px;">
          <li>🔬 Rheometer (Cure characteristics analyzer)</li>
          <li>📊 Tensile Testing Machine (Elongation check)</li>
          <li>📐 Profile Projector (Micro-dimension verification)</li>
          <li>📏 Micro Hardness Tester &amp; Wallace Dead Load tester</li>
          <li>⚖️ Densimeter (Specific gravity verification)</li>
        </ul>
      `;
    } else if (type === 'capabilities') {
      title = 'Our Core Capabilities';
      body = `
        <p style="margin-bottom:14px;">JMPL operates with a strong commitment to quality and technical accuracy:</p>
        <ul style="margin-left:20px; margin-bottom:14px; display:flex; flex-direction:column; gap:8px;">
          <li><strong>⚙️ Advanced Infrastructure:</strong> State-of-the-art automated machinery for high-volume consistent output.</li>
          <li><strong>🎯 High Precision:</strong> Dimensional control matching exact customer specs and raw compounding properties.</li>
          <li><strong>🛡️ Stringent Quality:</strong> Strict checks at every stage, validated to IATF 16949 quality guidelines.</li>
          <li><strong>👥 Skilled Workforce:</strong> Supported by qualified polymer engineers and technicians.</li>
          <li><strong>🚚 Timely Delivery:</strong> Driven to meet strict production dispatch dates and timelines.</li>
        </ul>
      `;
    } else if (type === 'industries') {
      title = 'Industries We Serve';
      body = `
        <p style="margin-bottom:14px;">JMPL is a premier engineering partner supplying custom rubber parts to critical sectors:</p>
        <ul style="margin-left:20px; display:flex; flex-direction:column; gap:8px;">
          <li>🚗 <strong>Automotive:</strong> O-Rings, dust boots, and dampers for Tier-1 OEMs.</li>
          <li>🏭 <strong>Industrial Machinery:</strong> Heavy-duty gaskets and custom rubber washers.</li>
          <li>🔌 <strong>Electrical &amp; Electronics:</strong> Flame-retardant silicone seals and grommets.</li>
          <li>📐 <strong>Engineering:</strong> Tailored diaphragms and metal-bonded dampening components.</li>
          <li>🎖️ <strong>Defense:</strong> High-specification parts engineered for defense equipments.</li>
          <li>🏥 <strong>Medical Equipment:</strong> Sterile grade seals and medical device profiles.</li>
        </ul>
      `;
    } else if (type === 'contact') {
      title = 'Contact & Location';
      body = `
        <p style="margin-bottom:14px;">📍 <strong>Factory Office:</strong><br>36/2b, New No. 9/222, Kelambakkam - Vandalur Road,<br>Pudupakkam, Kancheepuram District - 603 103,<br>Tamil Nadu, India</p>
        <p style="margin-bottom:14px;">📞 <strong>Landline:</strong> 044 2954 5799</p>
        <p style="margin-bottom:14px;">📱 <strong>Mobile Support:</strong> +91 99401 53651 / 98402 98375</p>
        <p>📧 <strong>Corporate Email:</strong> jananimouldingspvtltd@gmail.com</p>
      `;
    }

    titleEl.textContent = title;
    bodyEl.innerHTML = body;
    modal.classList.remove('hidden');
  };

  window.closeLandingInfo = function() {
    const modal = document.getElementById('landing-info-modal');
    if (modal) modal.classList.add('hidden');
  };

  document.getElementById('login-form').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    const originalText = btn ? btn.innerHTML : 'Sign In →';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = 'Verifying...';
    }
    
    const err = document.getElementById('login-error');
    if (err) {
      err.textContent = '';
      err.classList.remove('show');
    }

    const username = document.getElementById('login-username').value.trim();
    const password = document.getElementById('login-password').value;
    
    try {
      const loginPromise = Auth.login(username, password);
      const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Login verification timed out. Please check your network connection.')), 15000));
      const result = await Promise.race([loginPromise, timeoutPromise]);
      if (result.ok) {
        App.init();
      } else {
        if (err) {
          if (result.error && result.error.includes('Account locked')) {
            err.innerHTML = `${escHtml(result.error)} <br><button type="button" onclick="Auth.clearLockout(); document.getElementById('login-error').classList.remove('show'); showToast('Lockout cleared. Please try logging in again.', 'success');" style="margin-top:8px;background:#ef4444;color:#fff;border:none;padding:4px 12px;border-radius:4px;cursor:pointer;font-size:12px;font-weight:700;">🔓 Unlock Now</button>`;
          } else {
            err.textContent = result.error;
          }
          err.classList.add('show');
        }
      }
    } catch (loginErr) {
      if (err) {
        err.textContent = 'Login error: ' + (loginErr.message || loginErr);
        err.classList.add('show');
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = originalText;
      }
    }
  });

  document.getElementById('toggle-pwd').addEventListener('click', function() {
    const inp = document.getElementById('login-password');
    inp.type = inp.type === 'password' ? 'text' : 'password';
  });
}

// ── App Shell ──────────────────────────────────────────────
function showAppShell(session) {
  const reportsExpanded = localStorage.getItem('jmpl_reports_expanded') === 'true';
  const displayStyle = reportsExpanded ? 'flex' : 'none';
  const dcExpanded = localStorage.getItem('jmpl_dc_expanded') !== 'false';
  const dcDisplayStyle = dcExpanded ? 'flex' : 'none';

  // Build sidebar nav
  let lastSection = '';
  const navHtml = NAV.filter(n => {
    if (n.adminOnly && !Auth.isAdmin()) return false;
    if (n.perm && !Auth.hasPermission(n.perm) && !Auth.isAdmin()) return false;
    
    // Parent 'reports' menu item: hide if user is not admin and has access to zero sub-reports
    if (n.module === 'reports' && !Auth.isAdmin()) {
      const hasAnyReportPerm = NAV.some(item => item.parent === 'reports' && (!item.perm || Auth.hasPermission(item.perm)));
      if (!hasAnyReportPerm) return false;
    }

    // Skip individual sub-reports in top-level loop; they are rendered grouped under 'reports'
    if (n.parent === 'reports') return false;

    return true;
  }).map(n => {
    let html = '';
    if (n.section !== lastSection) {
      html += `<div class="nav-section-label">${SECTION_LABELS[n.section]}</div>`;
      lastSection = n.section;
    }
    
    if (n.parent === 'delivery-challan') {
      html += `<button class="nav-item sub-nav-item sub-nav-dc" data-module="${n.module}" id="nav-${n.id}" onclick="App.navigate('${n.module}')" style="padding-left: 36px; font-size: 12.5px; display: ${dcDisplayStyle};">
        <span class="nav-icon">${n.icon}</span>${n.label}
      </button>`;
    } else if (n.module === 'reports') {
      const rptArrowIcon = reportsExpanded ? '▼' : '▶';
      const permittedSubReports = NAV.filter(item => item.parent === 'reports' && (!item.perm || Auth.hasPermission(item.perm) || Auth.isAdmin()));

      html += `<button class="nav-item" data-module="${n.module}" id="nav-${n.id}" onclick="App.toggleReportsMenu()">
        <span class="nav-icon">${n.icon}</span>${n.label} <span id="reports-menu-arrow" style="margin-left: auto; font-size: 10px; opacity: 0.7;">${rptArrowIcon}</span>
      </button>`;

      // All Reports Hub link
      html += `<button class="nav-item sub-nav-item sub-nav-reports" data-module="reports" id="nav-rpt-hub" onclick="App.navigate('reports')" style="padding-left: 26px; font-size: 12px; font-weight: 600; display: ${displayStyle};">
        <span class="nav-icon" style="font-size:12px; width:16px;">🧭</span>All Reports Hub <span class="report-group-count" style="margin-left:auto; font-size:9.5px;">${permittedSubReports.length}</span>
      </button>`;

      // Render Functional Groups
      REPORT_GROUPS.forEach(grp => {
        const reportsInGroup = permittedSubReports.filter(item => item.reportGroup === grp.id);
        if (reportsInGroup.length === 0) return;

        const isGroupOpen = localStorage.getItem('jmpl_rpt_grp_' + grp.id) === 'true';
        const grpArrow = isGroupOpen ? '▾' : '▸';
        const grpItemsDisplay = (reportsExpanded && isGroupOpen) ? 'block' : 'none';
        const activeMod = typeof App !== 'undefined' ? App.current : null;
        const hasActiveItem = reportsInGroup.some(item => item.module === activeMod);

        html += `
          <div class="sub-nav-group-header sub-nav-reports ${hasActiveItem ? 'active-group' : ''}" data-group="${grp.id}" onclick="App.toggleReportGroup('${grp.id}')" style="display: ${displayStyle};">
            <div style="display:flex; align-items:center; gap:6px; min-width:0; overflow:hidden;">
              <span class="report-group-icon" style="font-size:12px;">${grp.icon}</span>
              <span class="report-group-title" style="white-space:nowrap; text-overflow:ellipsis; overflow:hidden;">${grp.label}</span>
            </div>
            <div style="display:flex; align-items:center; gap:4px; margin-left:auto; flex-shrink:0;">
              <span class="report-group-count">${reportsInGroup.length}</span>
              <span class="report-group-arrow" id="rpt-grp-arrow-${grp.id}">${grpArrow}</span>
            </div>
          </div>
          <div class="report-group-items sub-nav-reports" id="rpt-grp-items-${grp.id}" style="display: ${grpItemsDisplay};">
            ${reportsInGroup.map(item => `
              <button class="nav-item sub-nav-item sub-nav-reports sub-nav-report-item" data-group="${grp.id}" data-module="${item.module}" id="nav-${item.id}" onclick="App.navigate('${item.module}')" style="padding-left: 36px; font-size: 12px;">
                <span class="nav-icon" style="font-size:12px; width:16px;">${item.icon}</span><span class="nav-label-text">${item.label}</span>
              </button>
            `).join('')}
          </div>
        `;
      });
    } else if (n.module === 'delivery-challan') {
      const arrowIcon = dcExpanded ? '▼' : '▶';
      html += `<button class="nav-item" data-module="${n.module}" id="nav-${n.id}" onclick="App.toggleDcMenu()">
        <span class="nav-icon">${n.icon}</span>${n.label} <span id="dc-menu-arrow" style="margin-left: auto; font-size: 10px; opacity: 0.7;">${arrowIcon}</span>
      </button>`;
    } else {
      html += `<button class="nav-item" data-module="${n.module}" id="nav-${n.id}" onclick="App.navigate('${n.module}')">
        <span class="nav-icon">${n.icon}</span>${n.label}
      </button>`;
    }
    return html;
  }).join('');

  const initials = (session.name || 'U').split(' ').map(w=>w[0]).join('').toUpperCase().slice(0,2);

  document.body.removeAttribute('style');
  document.body.className = "";
  document.body.innerHTML = `
    <div id="app">
      <!-- Sidebar -->
      <nav id="sidebar">
        <div class="sidebar-header" style="padding:20px 16px 16px; display:flex; flex-direction:column; align-items:center; text-align:center;">
          <div class="sidebar-brand" style="display:flex; flex-direction:column; align-items:center; justify-content:center; width:100%;">
            <img src="./logo.png" alt="JMPL Logo" style="width:88px; height:88px; object-fit:contain; border-radius:12px; background:white; padding:6px; box-shadow:0 4px 12px rgba(0,0,0,0.08); flex-shrink:0;">
            <div class="brand-text" style="display:flex; flex-direction:column; align-items:center; margin-top:10px;">
              <h2 style="font-size:10.5px; font-weight:800; margin:0; line-height:1.2; white-space:nowrap; text-align:center; letter-spacing:-0.2px;">
                <span style="color:var(--jmpl-green, #1b7a43);">Janani Mouldings</span> <span style="color:#f97316; font-weight:700;">Private Limited</span>
              </h2>
              <div style="display:flex; align-items:center; justify-content:center; gap:5px; margin-top:6px; cursor:pointer; padding:2px 8px; border-radius:12px; background:rgba(0,0,0,0.04);" onclick="if(typeof DB !== 'undefined' && DB.reconnect) DB.reconnect();" title="Online DB Connected (Click to sync & refresh master catalogue)">
                <span id="sync-status-dot" style="width:8px; height:8px; border-radius:50%; background:#10b981; display:inline-block; transition:background 0.3s ease;"></span>
                <span id="sync-status-text" style="font-size:10px; color:#10b981; font-weight:700; letter-spacing:0.3px; transition:color 0.3s ease;">SYNCED</span>
              </div>
            </div>
          </div>
          <button class="btn btn-teal" onclick="App.runQuickScan()" style="display:flex; align-items:center; justify-content:center; gap:6px; font-weight:700; font-size:12.5px; width:100%; margin-top:14px; border-radius:8px; padding:8px 0; letter-spacing:0.3px;">⚡ Quick Scan</button>
        </div>
        <div class="sidebar-nav">${navHtml}</div>
        <div class="sidebar-footer">
          <div class="user-info">
            <div class="user-avatar">${initials}</div>
            <div class="user-details">
              <h4>${session.name}</h4>
              <p>${session.role === 'admin' ? '🔑 Administrator' : '👤 Operator'}</p>
            </div>
          </div>
          <div class="flex flex-col gap-2 mt-3 w-full">
            <button class="btn btn-ghost w-full btn-sm" style="text-align: left; padding: 6px 12px; font-size: 13px;" onclick="App.openChangePasswordModal()">🔑 Change Password</button>
            <button class="btn btn-ghost w-full btn-sm" style="text-align: left; padding: 6px 12px; font-size: 13px; color: var(--accent-red);" onclick="Auth.logout()">🚪 Sign Out</button>
          </div>
        </div>
      </nav>

      <!-- Main Content -->
      <main id="main">
        <header id="top-bar">
          <button id="sidebar-toggle" class="btn btn-ghost btn-sm no-print" style="margin-right:12px; display:none; align-items:center; justify-content:center; width:36px; height:36px; font-size:18px;">☰</button>
          <h2 id="top-bar-title" style="flex-shrink:0;">Dashboard</h2>

          <!-- Global Quick Search Container -->
          <div id="global-search-container" style="position:relative; flex:1; max-width:440px; margin:0 12px;">
            <div style="position:relative; display:flex; align-items:center;">
              <span style="position:absolute; left:12px; color:var(--text-muted); font-size:13px; pointer-events:none;">🔍</span>
              <input type="text" id="global-search-input" class="form-control" placeholder="Search batch, part, JMREF, mould... (Ctrl+K)" 
                style="padding-left:36px; padding-right:75px; height:36px; font-size:12.5px; border-radius:20px; background:var(--card-bg); border:1px solid var(--border);"
                onfocus="App.onGlobalSearchFocus()" oninput="App.onGlobalSearchInput(this.value)" autocomplete="off">
              <div style="position:absolute; right:8px; display:flex; align-items:center; gap:4px;">
                <kbd class="search-kbd" style="font-size:10px; font-family:inherit; padding:1px 5px; border-radius:4px; background:var(--bg-input); color:var(--text-muted); border:1px solid var(--border); line-height:1.2;">Ctrl K</kbd>
                <button type="button" class="btn btn-ghost btn-xs" onclick="App.runQuickScan()" title="Scan QR Code" style="padding:2px 5px; height:24px; font-size:12px; color:var(--accent-teal);">📷</button>
              </div>
            </div>
            <div id="global-search-dropdown" class="hidden" style="position:absolute; top:calc(100% + 6px); left:0; right:0; max-height:420px; overflow-y:auto; background:var(--card-bg); border:1px solid var(--border); border-radius:12px; box-shadow:0 12px 30px rgba(0,0,0,0.4); z-index:1000; padding:8px;">
            </div>
          </div>

          <div id="top-cloud-status-badge" style="display:inline-flex; align-items:center; justify-content:center; width:28px; height:28px; border-radius:50%; background:rgba(16,185,129,0.12); border:1px solid rgba(16,185,129,0.3); cursor:pointer; transition:all 0.3s ease; margin-right:8px;" onclick="if(typeof DB !== 'undefined' && DB.reconnect) DB.reconnect();" title="Online DB Connected (Click to sync & refresh master catalogue)">
            <span id="top-cloud-dot" style="width:10px; height:10px; border-radius:50%; background:#10b981; display:inline-block; transition:all 0.3s ease;"></span>
          </div>
          <span class="top-badge" id="top-badge-date">${new Date().toLocaleDateString('en-IN', {weekday:'short',day:'numeric',month:'short',year:'numeric'})}</span>
        </header>
        <div id="content" style="padding:28px;"></div>
      </main>
    </div>

    <div class="modal-overlay hidden" id="change-pwd-modal">
      <div class="modal modal-sm">
        <div class="modal-header">
          <h3>🔑 Change Password</h3>
          <button class="modal-close" onclick="document.getElementById('change-pwd-modal').classList.add('hidden')">&#x2715;</button>
        </div>
        <div class="modal-body">
          <div class="form-group">
            <label class="form-label">Current Password <span class="required">*</span></label>
            <input type="password" id="change-pwd-current" class="form-control" placeholder="Current password">
          </div>
          <div class="form-group">
            <label class="form-label">New Password <span class="required">*</span></label>
            <input type="password" id="change-pwd-new" class="form-control" placeholder="New password">
          </div>
          <div class="form-group">
            <label class="form-label">Confirm New Password <span class="required">*</span></label>
            <input type="password" id="change-pwd-confirm" class="form-control" placeholder="Confirm new password">
          </div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-secondary" onclick="document.getElementById('change-pwd-modal').classList.add('hidden')">Cancel</button>
          <button class="btn btn-primary" onclick="App.changePassword()">Update Password</button>
        </div>
      </div>
    </div>
    
    <div id="toast-container"></div>`;

  // Register mobile sidebar toggling
  const sidebar = document.getElementById('sidebar');
  const toggleBtn = document.getElementById('sidebar-toggle');
  if (toggleBtn && sidebar) {
    toggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      sidebar.classList.toggle('open');
    });

    // Close sidebar when clicking anywhere outside
    document.addEventListener('click', (e) => {
      if (sidebar.classList.contains('open')) {
        if (!e.target.closest('#sidebar') && !e.target.closest('#sidebar-toggle')) {
          sidebar.classList.remove('open');
        }
      }
    });
  }
}

// ── Dashboard ──────────────────────────────────────────────
function renderDashboard() {
  const el = document.getElementById('content');
  if (!el) return;

  const thisMonth = dashboardMonth;

  const batches   = DB.Batches.all();
  const master    = DB.Master.all();
  const sales     = DB.Sales.all();
  const losses    = DB.LossTracker.all();
  const rejected  = DB.RejectionTracker.all();
  const rechecks  = DB.RecheckTracker.all();

  // Build quick batch lookups map and single-pass metrics
  const batchMap = new Map();
  let active = 0;
  let completed = 0;
  let rejectedCount = 0;
  let producedQtyThisMonth = 0;
  const uniqueMonths = new Set();
  uniqueMonths.add(new Date().toISOString().slice(0, 7)); // always include current month

  for (let i = 0; i < batches.length; i++) {
    const b = batches[i];
    if (!b) continue;
    batchMap.set(b.id, b);

    const d = b.productionDate || b.createdAt;
    if (d) uniqueMonths.add(d.slice(0, 7));

    const isRec = b.batchNo && (b.batchNo.includes('-REC-') || b.batchNo.includes('REC'));
    if (b.status === 'active' && !b.isArchived && !isRec) {
      active++;
    } else if (b.status === 'completed') {
      if ((b.completedAt || b.createdAt || '').slice(0, 7) === thisMonth) {
        completed++;
      }
    } else if (b.status === 'rejected') {
      if ((b.updatedAt || b.createdAt || '').slice(0, 7) === thisMonth) {
        rejectedCount++;
      }
    }

    const bd = (b.productionDate || b.createdAt || '').slice(0, 7);
    if (bd === thisMonth && 
        !b.isReprocess && 
        !b.isStockUpload && 
        !(b.batchNo && (b.batchNo.includes('-REP') || b.batchNo.includes('-REC-')))) {
      producedQtyThisMonth += (b.initialQty || 0);
    }
  }

  let totalLoss = 0;
  let totalLossValue = 0;
  const partPriceMap = new Map();
  master.forEach(p => {
    const pr = Number(p.salePrice !== undefined && p.salePrice !== null ? p.salePrice : (p.standardCost || 0));
    if (p.jmrefNo) partPriceMap.set(String(p.jmrefNo).trim().toLowerCase(), pr);
    if (p.partNo) partPriceMap.set(String(p.partNo).trim().toLowerCase(), pr);
    if (p.id) partPriceMap.set(String(p.id), pr);
  });
  const batchPriceMap = new Map();
  batches.forEach(b => {
    let pr = 0;
    if (b.partId && partPriceMap.has(String(b.partId))) pr = partPriceMap.get(String(b.partId));
    else if (b.jmrefNo && partPriceMap.has(String(b.jmrefNo).trim().toLowerCase())) pr = partPriceMap.get(String(b.jmrefNo).trim().toLowerCase());
    else if (b.partNo && partPriceMap.has(String(b.partNo).trim().toLowerCase())) pr = partPriceMap.get(String(b.partNo).trim().toLowerCase());
    if (pr) batchPriceMap.set(String(b.id), pr);
  });

  for (let i = 0; i < losses.length; i++) {
    const l = losses[i];
    if ((l.date || l.createdAt || '').slice(0, 7) === thisMonth) {
      const q = (l.lossQty || 0);
      totalLoss += q;
      let unitPrice = 0;
      if (l.jmrefNo && partPriceMap.has(String(l.jmrefNo).trim().toLowerCase())) {
        unitPrice = partPriceMap.get(String(l.jmrefNo).trim().toLowerCase());
      } else if (l.partNo && partPriceMap.has(String(l.partNo).trim().toLowerCase())) {
        unitPrice = partPriceMap.get(String(l.partNo).trim().toLowerCase());
      } else if (l.batchId && batchPriceMap.has(String(l.batchId))) {
        unitPrice = batchPriceMap.get(String(l.batchId));
      }
      totalLossValue += q * unitPrice;
    }
  }

  const storeInv  = DB.StoreInventory.allParts();
  const totalStock = storeInv.reduce((s, p) => s + (p.available || 0), 0);

  // Monthly stats
  let salesThisMonth = 0;
  for (let i = 0; i < sales.length; i++) {
    const s = sales[i];
    const n = String(s.notes || '').toLowerCase();
    if (n.includes('direct store stock reconciliation') || n.includes('stock reconciliation')) continue;
    if ((s.saleDate || '').startsWith(thisMonth)) {
      salesThisMonth += (s.qty || 0);
    }
  }

  const sortedMonths = Array.from(uniqueMonths).sort().reverse();
  const monthOptions = sortedMonths.map(m => {
    const [y, mm] = m.split('-');
    const dateStr = new Date(Number(y), Number(mm) - 1, 1).toLocaleString('default', { month: 'long', year: 'numeric' });
    return `<option value="${m}" ${m === thisMonth ? 'selected' : ''}>${dateStr}</option>`;
  }).join('');

  const monthYearStr = (() => {
    const [y, m] = thisMonth.split('-');
    const date = new Date(Number(y), Number(m) - 1, 1);
    return date.toLocaleString('default', { month: 'long', year: 'numeric' });
  })();

  // Production plan & schedule metrics
  const monthlyPlans = DB.MonthlyPlans.all().filter(p => p.month === thisMonth);
  const planQtyThisMonth = monthlyPlans.reduce((s, p) => s + (p.qty || 0), 0);
  const scheduledQtyThisMonth = DB.ProductionSchedules.all().filter(s => s.month === thisMonth).reduce((s, sch) => s + (sch.qty || 0), 0);

  // Active WIP rechecks
  let activeRechecks = 0;
  for (let i = 0; i < rechecks.length; i++) {
    const r = rechecks[i];
    const b = batchMap.get(r.batchId);
    if (b && b.status === 'active') activeRechecks++;
  }

  // Critical replenishments (stock < 30% of target level) - Optimized O(N) indexing
  let criticalCount = 0;
  const STAGES = ['production', 'cryogenic', 'deflashing', 'waiting-trimming', 'trimming', 'post-curing', 'waiting-visual', 'visual', 'gauge', 'quality'];
  
  const allBatches = batches;

  // Pre-index active batches by partId & stage
  const activeBatchesByPartAndStage = {};
  for (let i = 0; i < allBatches.length; i++) {
    const b = allBatches[i];
    if (b && b.status === 'active' && b.partId) {
      const k = `${b.partId}_${b.currentStage}`;
      if (!activeBatchesByPartAndStage[k]) activeBatchesByPartAndStage[k] = [];
      activeBatchesByPartAndStage[k].push(b);
    }
  }

  // Pre-calculate general stage loss rates using indexed stage records
  const generalLossRates = {};
  STAGES.forEach(stage => {
    const stageRecs = DB.StageRecords.byStage ? DB.StageRecords.byStage(stage) : [];
    let totalIn = 0;
    let totalLoss = 0;
    for (let i = 0; i < stageRecs.length; i++) {
      totalIn += (stageRecs[i].inputQty || 0);
      totalLoss += (stageRecs[i].lossQty || 0);
    }
    generalLossRates[stage] = totalIn > 0 ? (totalLoss / totalIn) : 0.05;
  });

  // Pre-calculate cumulative survival rates from each stage to completion
  const stageSurvivalRates = [];
  for (let i = 0; i < STAGES.length; i++) {
    let rate = 1.0;
    for (let j = i; j < STAGES.length; j++) {
      rate *= (1.0 - (generalLossRates[STAGES[j]] || 0.05));
    }
    stageSurvivalRates[i] = rate;
  }

  // Pre-calculate available store stock map for all parts
  const storeStockByJmref = {};
  storeInv.forEach(p => {
    if (p.jmrefNo) storeStockByJmref[p.jmrefNo] = p.available || 0;
  });

  master.forEach(p => {
    const target = p.averageTargetInventory || 0;
    if (target <= 0) return;
    const storeStock = storeStockByJmref[p.jmrefNo] || 0;
    
    let wipYield = 0;
    for (let i = 0; i < STAGES.length; i++) {
      const stage = STAGES[i];
      const activeList = activeBatchesByPartAndStage[`${p.id}_${stage}`] || [];
      if (!activeList.length) continue;

      let wip = 0;
      for (let k = 0; k < activeList.length; k++) {
        const b = activeList[k];
        wip += (b.remainingQty != null ? Number(b.remainingQty) : (Number(b.initialQty) || 0));
      }

      if (wip <= 0) continue;
      wipYield += Math.round(wip * stageSurvivalRates[i]);
    }

    const netAvailable = storeStock + wipYield;
    if (netAvailable / target <= 0.3) {
      criticalCount++;
    }
  });

  // Stage pipeline
  const STAGE_ICONS = { production:'🏭', cryogenic:'❄️', deflashing:'🔧', 'waiting-trimming':'⏳', trimming:'✂️', 'post-curing':'🔥', 'waiting-visual':'⏳', visual:'👁️', gauge:'📏', quality:'⭐', store:'🏪' };
  const STAGE_NAMES = { production:'Production', cryogenic:'Cryogenic', deflashing:'DE Flashing', 'waiting-trimming':'Waiting for Trimming', trimming:'Trimming', 'post-curing':'Post Curing', 'waiting-visual':'Waiting for Visual', visual:'Visual', gauge:'Gauge', quality:'QC Final', store:'Store' };

  const pipelineHtml = STAGES.map(stage => {
    const stageBatches = DB.Batches.byStage ? DB.Batches.byStage(stage) : batches.filter(b => b.currentStage === stage && b.status === 'active');
    const count = stageBatches.length;
    return `
      <div class="stat-card ${stage==='quality'?'red':stage==='store'?'green':stage==='production'?'purple':'blue'}" style="cursor:pointer;" onclick="App.navigate('${stage}')">
        <div style="font-size:22px;margin-bottom:8px;">${STAGE_ICONS[stage]}</div>
        <div class="stat-label">${STAGE_NAMES[stage]}</div>
        <div class="stat-value ${stage==='quality'?'red':stage==='store'?'green':stage==='production'?'purple':'blue'}">${count}</div>
        <div class="stat-sub">active batches</div>
      </div>`;
  }).join('');

  // Recent batches (exclude missing batches on default Dashboard view)
  const recentBatches = [...batches].filter(b => b && b.status !== 'missing').sort((a,b) => (b.createdAt || '').localeCompare(a.createdAt || '')).slice(0,8);

  // Group stage records for thisMonth in a single O(N) pass
  const stageRecordsThisMonth = [];
  const recsByStageThisMonth = {};
  STAGES.forEach(s => recsByStageThisMonth[s] = []);

  let grandCount = 0;
  let grandIn = 0;
  let grandOut = 0;
  let grandLoss = 0;

  const allStageRecords = DB.StageRecords.all();
  for (let i = 0; i < allStageRecords.length; i++) {
    const r = allStageRecords[i];
    const recordMonth = (r.date || r.createdAt || '').slice(0, 7);
    if (recordMonth === thisMonth) {
      stageRecordsThisMonth.push(r);
      if (recsByStageThisMonth[r.stage]) {
        recsByStageThisMonth[r.stage].push(r);
        grandCount++;
        grandIn += (r.inputQty || 0);
        grandOut += (r.outputQty || 0);
        grandLoss += (r.lossQty || 0);
      }
    }
  }

  const monthlyStageStatsHtml = STAGES.map(stage => {
    const recs = recsByStageThisMonth[stage] || [];
    const count = recs.length;
    let totalIn = 0, totalOut = 0, totalLoss = 0;
    for (let i = 0; i < recs.length; i++) {
      totalIn += (recs[i].inputQty || 0);
      totalOut += (recs[i].outputQty || 0);
      totalLoss += (recs[i].lossQty || 0);
    }
    const lossPercent = totalIn > 0 ? ((totalLoss / totalIn) * 100).toFixed(1) + '%' : '0.0%';
    
    return `
      <tr>
        <td class="font-semibold"><span style="margin-right: 6px;">${STAGE_ICONS[stage] || '⚙️'}</span>${STAGE_NAMES[stage]}</td>
        <td style="text-align: right;" class="font-semibold">${formatNum(count)}</td>
        <td style="text-align: right; color: var(--text-secondary);">${formatNum(totalIn)}</td>
        <td style="text-align: right; color: var(--success); font-weight: 700;">${formatNum(totalOut)}</td>
        <td style="text-align: right; color: var(--danger); font-weight: 600;">${formatNum(totalLoss)}</td>
        <td style="text-align: right; font-weight: 600;" class="${totalLoss > 0 ? 'text-amber' : 'text-muted'}">${lossPercent}</td>
      </tr>`;
  }).join('');

  // Grand totals across all stages for the month
  const grandLossPercent = grandIn > 0 ? ((grandLoss / grandIn) * 100).toFixed(1) + '%' : '0.0%';

  // SVG Chart code
  const svgWidth = 500;
  const svgHeight = 240;
  const paddingLeft = 60;
  const paddingRight = 20;
  const paddingTop = 20;
  const paddingBottom = 60;
  
  const chartStages = STAGES.filter(stage => {
    const recs = recsByStageThisMonth[stage] || [];
    return recs.some(r => (r.outputQty || 0) > 0 || (r.lossQty || 0) > 0);
  });
  const activeStagesForChart = chartStages.length > 0 ? chartStages : STAGES.slice(0, 5);
  
  const stageData = activeStagesForChart.map(stage => {
    const recs = recsByStageThisMonth[stage] || [];
    let totalIn = 0, totalOut = 0, totalLoss = 0;
    for (let i = 0; i < recs.length; i++) {
      totalIn += (recs[i].inputQty || 0);
      totalOut += (recs[i].outputQty || 0);
      totalLoss += (recs[i].lossQty || 0);
    }
    return { name: STAGE_NAMES[stage] || stage, totalIn, totalOut, totalLoss };
  });

  const maxVal = Math.max(...stageData.map(d => Math.max(d.totalIn, 10)), 100);

  const barCount = stageData.length;
  const chartInnerWidth = svgWidth - paddingLeft - paddingRight;
  const chartInnerHeight = svgHeight - paddingTop - paddingBottom;
  const groupWidth = chartInnerWidth / barCount;
  const barWidth = groupWidth * 0.3;
  
  let gridLines = '';
  for (let i = 0; i <= 4; i++) {
    const yVal = paddingTop + (chartInnerHeight / 4) * i;
    const tickLabel = Math.round(maxVal - (maxVal / 4) * i);
    gridLines += `
      <line x1="${paddingLeft}" y1="${yVal}" x2="${svgWidth - paddingRight}" y2="${yVal}" stroke="var(--border)" stroke-width="1" stroke-dasharray="4" />
      <text x="${paddingLeft - 8}" y="${yVal + 4}" font-size="9" fill="var(--text-secondary)" text-anchor="end">${formatNum(tickLabel)}</text>
    `;
  }
  
  let barsHtml = '';
  stageData.forEach((d, idx) => {
    const xGroupCenter = paddingLeft + groupWidth * idx + groupWidth / 2;
    const xOutBar = xGroupCenter - barWidth - 1;
    const xLossBar = xGroupCenter + 1;
    
    const outHeight = (d.totalOut / maxVal) * chartInnerHeight;
    const lossHeight = (d.totalLoss / maxVal) * chartInnerHeight;
    
    const yOut = paddingTop + chartInnerHeight - outHeight;
    const yLoss = paddingTop + chartInnerHeight - lossHeight;
    
    barsHtml += `
      <rect x="${xOutBar}" y="${yOut}" width="${barWidth}" height="${outHeight}" fill="var(--accent-green)" rx="3" />
      <rect x="${xLossBar}" y="${yLoss}" width="${barWidth}" height="${lossHeight}" fill="var(--accent-red)" rx="3" />
      <text x="${xGroupCenter + 6}" y="${svgHeight - paddingBottom + 12}" font-size="8.5" fill="var(--text-primary)" text-anchor="end" font-weight="600" transform="rotate(-30, ${xGroupCenter + 6}, ${svgHeight - paddingBottom + 12})">${d.name}</text>
    `;
  });
  
  // Option 2: WIP stage chart
  const wipSvgWidth = 500;
  const wipSvgHeight = 240;
  const wipPaddingLeft = 110;
  const wipPaddingRight = 40;
  const wipPaddingTop = 15;
  const wipPaddingBottom = 20;
  
  const wipChartInnerWidth = wipSvgWidth - wipPaddingLeft - wipPaddingRight;
  const wipChartInnerHeight = wipSvgHeight - wipPaddingTop - wipPaddingBottom;
  
  const wipStageData = STAGES.filter(s => s !== 'store').map(stage => {
    const stageBatches = DB.Batches.byStage ? DB.Batches.byStage(stage) : batches.filter(b => b.currentStage === stage && b.status === 'active');
    const totalQty = stageBatches.reduce((sum, b) => {
      if (b.currentStage !== 'production') {
        const inc = DB.StageRecords.byBatch ? DB.StageRecords.byBatch(b.id) : [];
        const incoming = inc.filter(r => r.movedTo === stage);
        if (incoming.length > 0) {
          const lastRec = incoming[incoming.length - 1];
          return sum + (lastRec.isRecheck ? (lastRec.recheckQty ?? lastRec.outputQty) : lastRec.outputQty || 0);
        }
      }
      return sum + (b.initialQty || 0);
    }, 0);
    return { label: STAGE_NAMES[stage] || stage, qty: totalQty };
  });
  
  const maxWipQty = Math.max(...wipStageData.map(s => s.qty), 100);
  const wipGroupHeight = wipChartInnerHeight / wipStageData.length;
  const wipBarHeight = wipGroupHeight * 0.6;
  
  let wipBarsHtml = '';
  wipStageData.forEach((d, idx) => {
    const yPos = wipPaddingTop + wipGroupHeight * idx + (wipGroupHeight - wipBarHeight) / 2;
    const barWidth = (d.qty / maxWipQty) * wipChartInnerWidth;
    
    wipBarsHtml += `
      <text x="${wipPaddingLeft - 8}" y="${yPos + wipBarHeight / 2 + 3}" font-size="8.5" fill="var(--text-primary)" text-anchor="end">${d.label}</text>
      <rect x="${wipPaddingLeft}" y="${yPos}" width="${barWidth}" height="${wipBarHeight}" fill="var(--accent-teal)" rx="2" />
      <text x="${wipPaddingLeft + barWidth + 6}" y="${yPos + wipBarHeight / 2 + 3}" font-size="8.5" fill="var(--text-secondary)" text-anchor="start" font-weight="600">${formatNum(d.qty)}</text>
    `;
  });
  
  const wipChartHtml = `
    <div class="card" style="padding: 16px; display: flex; flex-direction: column;">
      <div class="card-header" style="padding-bottom: 8px;">
        <h3>📊 WIP Bottleneck Stage Distribution</h3>
      </div>
      <div style="display:flex; justify-content:center; align-items:center; overflow-x:auto; flex: 1;">
        <svg viewBox="0 0 ${wipSvgWidth} ${wipSvgHeight}" style="width:100%; max-width:550px; height:auto; overflow:visible;">
          ${wipBarsHtml}
          <line x1="${wipPaddingLeft}" y1="${wipPaddingTop}" x2="${wipPaddingLeft}" y2="${wipSvgHeight - wipPaddingBottom}" stroke="var(--border-strong)" stroke-width="1.5" />
        </svg>
      </div>
    </div>
  `;

  // Option 3: Weekly Production Volume & Loss Trend
  const weeksData = [
    { name: 'W1 (1-7)', startDay: 1, endDay: 7, prod: 0, loss: 0 },
    { name: 'W2 (8-14)', startDay: 8, endDay: 14, prod: 0, loss: 0 },
    { name: 'W3 (15-21)', startDay: 15, endDay: 21, prod: 0, loss: 0 },
    { name: 'W4 (22+)', startDay: 22, endDay: 31, prod: 0, loss: 0 }
  ];

  weeksData.forEach(w => {
    const recs = stageRecordsThisMonth.filter(r => {
      const dateStr = r.date || r.createdAt?.slice(0, 10);
      if (!dateStr) return false;
      const day = parseInt(dateStr.split('-')[2], 10);
      return day >= w.startDay && day <= w.endDay;
    });

    w.prod = recs.filter(r => r.stage === 'production').reduce((sum, r) => sum + (r.outputQty || 0), 0);
    w.loss = recs.reduce((sum, r) => sum + (r.lossQty || 0), 0);
  });

  const maxTrendVal = Math.max(...weeksData.map(w => Math.max(w.prod, w.loss)), 100);
  
  let trendGridLines = '';
  const trendChartInnerWidth = 500 - 60 - 20;
  const trendChartInnerHeight = 240 - 20 - 40;
  for (let i = 0; i <= 4; i++) {
    const yVal = 20 + (trendChartInnerHeight / 4) * i;
    const tickLabel = Math.round(maxTrendVal - (maxTrendVal / 4) * i);
    trendGridLines += `
      <line x1="60" y1="${yVal}" x2="480" y2="${yVal}" stroke="var(--border)" stroke-width="1" stroke-dasharray="4" />
      <text x="52" y="${yVal + 4}" font-size="9" fill="var(--text-secondary)" text-anchor="end">${formatNum(tickLabel)}</text>
    `;
  }

  const prodPoints = weeksData.map((w, idx) => {
    const x = 60 + (trendChartInnerWidth / 3) * idx;
    const y = 20 + trendChartInnerHeight - (w.prod / maxTrendVal) * trendChartInnerHeight;
    return { x, y };
  });
  const prodPathD = `M ${prodPoints.map(p => `${p.x} ${p.y}`).join(' L ')}`;
  
  let prodCircles = '';
  prodPoints.forEach(p => {
    prodCircles += `<circle cx="${p.x}" cy="${p.y}" r="4" fill="var(--accent-blue)" stroke="#fff" stroke-width="1" />`;
  });

  const lossPoints = weeksData.map((w, idx) => {
    const x = 60 + (trendChartInnerWidth / 3) * idx;
    const y = 20 + trendChartInnerHeight - (w.loss / maxTrendVal) * trendChartInnerHeight;
    return { x, y };
  });
  const lossPathD = `M ${lossPoints.map(p => `${p.x} ${p.y}`).join(' L ')}`;
  
  let lossCircles = '';
  lossPoints.forEach(p => {
    lossCircles += `<circle cx="${p.x}" cy="${p.y}" r="4" fill="var(--accent-red)" stroke="#fff" stroke-width="1" />`;
  });

  let trendXLabels = '';
  weeksData.forEach((w, idx) => {
    const x = 60 + (trendChartInnerWidth / 3) * idx;
    trendXLabels += `<text x="${x}" y="${240 - 20}" font-size="9" fill="var(--text-primary)" text-anchor="middle" font-weight="600">${w.name}</text>`;
  });

  const trendChartHtml = `
    <div class="card" style="padding: 16px; display: flex; flex-direction: column;">
      <div class="card-header" style="padding-bottom: 8px;">
        <h3>📈 Weekly Production &amp; Scrap Trend</h3>
      </div>
      <div style="display:flex; justify-content:center; align-items:center; overflow-x:auto; flex: 1;">
        <svg viewBox="0 0 500 240" style="width:100%; max-width:550px; height:auto; overflow:visible;">
          ${trendGridLines}
          <path d="${prodPathD}" fill="none" stroke="var(--accent-blue)" stroke-width="2.5" />
          <path d="${lossPathD}" fill="none" stroke="var(--accent-red)" stroke-width="2.5" />
          ${prodCircles}
          ${lossCircles}
          ${trendXLabels}
          <line x1="60" y1="${20 + trendChartInnerHeight}" x2="480" y2="${20 + trendChartInnerHeight}" stroke="var(--border-strong)" stroke-width="1.5" />
        </svg>
      </div>
      <div style="display:flex; justify-content:center; gap:20px; margin-top:12px; font-size:12px;">
        <div style="display:flex; align-items:center; gap:6px;"><span style="width:12px; height:12px; background:var(--accent-blue); border-radius:3px; display:inline-block;"></span><span class="font-semibold">Moulding Output</span></div>
        <div style="display:flex; align-items:center; gap:6px;"><span style="width:12px; height:12px; background:var(--accent-red); border-radius:3px; display:inline-block;"></span><span class="font-semibold">Total Scrap Loss</span></div>
      </div>
    </div>
  `;

  const chartsContainerHtml = `
    <div class="dashboard-charts-grid" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 24px; margin-bottom: 28px;">
      <div class="card" style="padding: 16px; display: flex; flex-direction: column;">
        <div class="card-header" style="padding-bottom: 8px;">
          <h3>📊 Monthly Stage Yield &amp; Scrap</h3>
        </div>
        <div style="display:flex; justify-content:center; align-items:center; overflow-x:auto; flex: 1;">
          <svg viewBox="0 0 ${svgWidth} ${svgHeight}" style="width:100%; max-width:550px; height:auto; overflow:visible;">
            ${gridLines}
            ${barsHtml}
            <line x1="${paddingLeft}" y1="${svgHeight - paddingBottom}" x2="${svgWidth - paddingRight}" y2="${svgHeight - paddingBottom}" stroke="var(--border-strong)" stroke-width="2" />
          </svg>
        </div>
        <div style="display:flex; justify-content:center; gap:20px; margin-top:12px; font-size:12px;">
          <div style="display:flex; align-items:center; gap:6px;"><span style="width:12px; height:12px; background:var(--accent-green); border-radius:3px; display:inline-block;"></span><span class="font-semibold">Passed</span></div>
          <div style="display:flex; align-items:center; gap:6px;"><span style="width:12px; height:12px; background:var(--accent-red); border-radius:3px; display:inline-block;"></span><span class="font-semibold">Loss (Reject)</span></div>
        </div>
      </div>
      
      ${wipChartHtml}
      
      ${trendChartHtml}
    </div>
  `;

  // ── Advanced Dashboard Analytics & KPI Calculations ──────────────
  // Target achievement & required daily run-rate
  const planAchievementPct = planQtyThisMonth > 0 ? Math.round((producedQtyThisMonth / planQtyThisMonth) * 100) : 0;
  const today = new Date();
  const [curY, curM] = thisMonth.split('-').map(Number);
  const daysInMonth = new Date(curY, curM, 0).getDate();
  const isCurrentMonth = thisMonth === today.toISOString().slice(0, 7);
  const currentDay = isCurrentMonth ? today.getDate() : daysInMonth;
  const daysRemaining = Math.max(0, daysInMonth - currentDay);
  const remainingTarget = Math.max(0, planQtyThisMonth - producedQtyThisMonth);
  const reqDailyRunRate = daysRemaining > 0 ? Math.ceil(remainingTarget / daysRemaining) : 0;
  const targetBarColor = planAchievementPct >= 80 ? 'var(--accent-green)' : (planAchievementPct >= 50 ? 'var(--accent-amber)' : 'var(--accent-red)');

  // Scrap / Loss quality rating
  const grandLossNum = grandIn > 0 ? parseFloat(((grandLoss / grandIn) * 100).toFixed(1)) : 0;
  let scrapBadgeClass = 'badge-green';
  let scrapStatusText = '🟢 Controlled (< 3%)';
  if (grandLossNum > 5.0) {
    scrapBadgeClass = 'badge-red';
    scrapStatusText = '🔴 High Scrap Alert (> 5%)';
  } else if (grandLossNum >= 3.0) {
    scrapBadgeClass = 'badge-amber';
    scrapStatusText = '🟡 Watch Threshold (3–5%)';
  }

  // Stagnant WIP batches (> 72 hours in current stage)
  let stagnantBatchesCount = 0;
  const nowMs = Date.now();
  for (let i = 0; i < batches.length; i++) {
    const b = batches[i];
    if (b && b.status === 'active' && !b.isArchived) {
      let entryMs = null;
      if (b.stageMovementDate) entryMs = new Date(b.stageMovementDate).getTime();
      else if (b.createdAt) entryMs = new Date(b.createdAt).getTime();
      else if (b.productionDate) entryMs = new Date(b.productionDate).getTime();
      if (entryMs && !isNaN(entryMs) && (nowMs - entryMs) > (72 * 60 * 60 * 1000)) {
        stagnantBatchesCount++;
      }
    }
  }

  // Tooling & Mould PM Health
  const allMoulds = (typeof DB !== 'undefined' && DB.Moulds && DB.Moulds.all) ? DB.Moulds.all() : [];
  let mouldsNeedingPm = 0;
  allMoulds.forEach(m => {
    const threshold = Number(m.pmThreshold || m.maintenanceThreshold || 5000);
    let lifts = 0;
    if (typeof MouldTrackingModule !== 'undefined' && typeof MouldTrackingModule.getMouldLiftsSinceMaintenance === 'function') {
      lifts = MouldTrackingModule.getMouldLiftsSinceMaintenance(m);
    }
    if (lifts >= threshold || m.status === 'maintenance' || m.status === 'repair') {
      mouldsNeedingPm++;
    }
  });

  // Raw Material (🧪 RM) 3-State Stock & Circulation Snapshot
  const allRms = (typeof DB !== 'undefined' && DB.RawMaterials && DB.RawMaterials.all) ? DB.RawMaterials.all() : [];
  const allGrns = (typeof DB !== 'undefined' && DB.GrnRecords && DB.GrnRecords.all) ? DB.GrnRecords.all() : [];
  const allDcs = (typeof DB !== 'undefined' && DB.DeliveryChallans && DB.DeliveryChallans.all) ? DB.DeliveryChallans.all() : [];

  const validRmCodes = new Set();
  const jmrefToRmCode = new Map();
  allRms.forEach(rm => {
    const code = (rm.code || rm.itemCode || '').trim().toUpperCase();
    if (code) {
      validRmCodes.add(code);
      if (rm.linkedJmref) jmrefToRmCode.set(rm.linkedJmref.trim().toUpperCase(), code);
    }
  });

  const rmStockMap = new Map();
  let rmInwardThisMonth = 0;
  allGrns.forEach(grn => {
    const gMonth = (grn.receivedDate || grn.date || grn.createdAt || '').slice(0, 7);
    (grn.items || []).forEach(it => {
      const code = (it.itemCode || '').trim().toUpperCase();
      if (!code || (validRmCodes.size > 0 && !validRmCodes.has(code))) return;
      let e = rmStockMap.get(code);
      if (!e) {
        e = { inward: 0, dispatched: 0, consumed: 0, uom: it.uom || 'Kg', rate: parseFloat(it.unitRate || it.rate) || 0 };
        rmStockMap.set(code, e);
      }
      const q = parseFloat(it.receivedQty) || 0;
      e.inward += q;
      if (gMonth === thisMonth) rmInwardThisMonth += q;
      if (it.unitRate || it.rate) e.rate = parseFloat(it.unitRate || it.rate);
    });
  });

  let activeRmDcsCount = 0;
  allDcs.forEach(dc => {
    let hasRm = false;
    (dc.rmItems || []).forEach(it => {
      const code = (it.itemCode || '').trim().toUpperCase();
      if (!code || (validRmCodes.size > 0 && !validRmCodes.has(code))) return;
      let e = rmStockMap.get(code);
      if (!e) {
        e = { inward: 0, dispatched: 0, consumed: 0, uom: it.uom || 'Kg', rate: parseFloat(it.rate) || 0 };
        rmStockMap.set(code, e);
      }
      e.dispatched += (parseFloat(it.qty) || 0);
      hasRm = true;
    });
    if (hasRm && dc.status !== 'cancelled' && dc.status !== 'closed') {
      activeRmDcsCount++;
    }
  });

  batches.forEach(b => {
    if (!b || !b.batchNo || b.status === 'missing' || (b.isArchived && b.status !== 'rejected')) return;
    let code = (b.sourceRmCode || '').trim().toUpperCase();
    const bJm = (b.jmrefNo || '').trim().toUpperCase();
    if (!code || !validRmCodes.has(code)) {
      if (bJm && jmrefToRmCode.has(bJm)) code = jmrefToRmCode.get(bJm);
      else return;
    }
    const consumedKg = parseFloat(b.rmConsumedQty) > 0 ? parseFloat(b.rmConsumedQty) : 0;
    if (consumedKg > 0) {
      let e = rmStockMap.get(code);
      if (!e) {
        e = { inward: 0, dispatched: 0, consumed: 0, uom: 'Kg', rate: 0 };
        rmStockMap.set(code, e);
      }
      e.consumed += consumedKg;
    }
  });

  let totalWhRmQty = 0;
  let totalWhRmVal = 0;
  let totalSubRmQty = 0;
  let totalSubRmVal = 0;
  let rmLowStockCount = 0;

  allRms.forEach(rm => {
    const code = (rm.code || rm.itemCode || '').trim().toUpperCase();
    const stk = rmStockMap.get(code) || { inward: 0, dispatched: 0, consumed: 0, rate: 0 };
    const rate = parseFloat(rm.unitPrice || rm.rate) || stk.rate || 0;
    const whBal = Math.max(0, (stk.inward || 0) - (stk.dispatched || 0));
    const subBal = Math.max(0, (stk.dispatched || 0) - (stk.consumed || 0));
    totalWhRmQty += whBal;
    totalWhRmVal += whBal * rate;
    totalSubRmQty += subBal;
    totalSubRmVal += subBal * rate;
    const reorder = parseFloat(rm.reorderLevel) || 0;
    if (whBal <= 0 || (reorder > 0 && whBal <= reorder)) {
      rmLowStockCount++;
    }
  });

  // Build Operational Alerts Ribbon HTML
  let alertsRibbonHtml = '';
  const alertChips = [];
  if (criticalCount > 0) {
    alertChips.push(`<div class="dashboard-alert-chip danger" onclick="App.navigate('replenishment')" title="Click to view critical low stock finished parts requiring production replenishment">🚨 ${formatNum(criticalCount)} Critical Stock Parts</div>`);
  }
  if (stagnantBatchesCount > 0) {
    alertChips.push(`<div class="dashboard-alert-chip warning" onclick="App.navigate('report_aging')" title="Click to view stagnant WIP batches in factory stages > 72 hours">⏳ ${formatNum(stagnantBatchesCount)} Stagnant Batches (>3 Days)</div>`);
  }
  if (mouldsNeedingPm > 0) {
    alertChips.push(`<div class="dashboard-alert-chip purple" onclick="App.navigate('mould-tracking')" title="Click to view moulds due for preventive maintenance">🛠️ ${formatNum(mouldsNeedingPm)} Moulds Due for PM</div>`);
  }
  if (activeRechecks > 0) {
    alertChips.push(`<div class="dashboard-alert-chip info" onclick="App.navigate('waiting-visual')" title="Click to inspect active rework & recheck batches">🔁 ${formatNum(activeRechecks)} Recheck Batches Pending</div>`);
  }
  if (rmLowStockCount > 0) {
    alertChips.push(`<div class="dashboard-alert-chip warning" onclick="App.navigate('report_rm_inventory')" title="Click to view Raw Materials at or below reorder level">🧪 ${formatNum(rmLowStockCount)} RM Items Low/Reorder</div>`);
  }
  if (alertChips.length > 0) {
    alertsRibbonHtml = `
      <div class="dashboard-alert-ribbon">
        <div style="font-size:12px; font-weight:800; text-transform:uppercase; letter-spacing:0.5px; color:#dc2626; display:flex; align-items:center; gap:6px;">
          <span>⚠️</span> <span>Action Needed:</span>
        </div>
        ${alertChips.join('')}
      </div>`;
  }

  // Quick Action Toolbar
  const quickActionsHtml = `
    <div class="dashboard-quick-actions">
      <span style="font-size:12px; font-weight:800; text-transform:uppercase; letter-spacing:0.5px; color:var(--text-secondary); margin-right:4px; display:flex; align-items:center; gap:4px;">
        ⚡ <span>Quick Actions:</span>
      </span>
      <button class="quick-action-btn" onclick="App.navigate('production', 'create')" title="Launch Create Batch in Production">+ 🏭 New Batch</button>
      <button class="quick-action-btn" onclick="App.navigate('raw-material')" title="Inward Raw Materials via GRN">+ 🧪 Inward RM (GRN)</button>
      <button class="quick-action-btn" onclick="App.navigate('dc-rm-processing')" title="Dispatch Raw Materials to Subcontractors">+ 🚚 Outward DC</button>
      <button class="quick-action-btn" onclick="App.runQuickScan()" title="Scan Batch QR Code via camera">🔍 Scan Batch QR</button>
      <button class="quick-action-btn" onclick="App.navigate('reports')" title="Open Analytics & Reports Hub">📊 Reports Hub</button>
      <button class="quick-action-btn" onclick="App.navigate('store')" title="Manage Store Inventory & Sales">📦 Store Dispatch</button>
    </div>`;

  // Target Progress Card
  const targetCardHtml = `
    <div class="target-progress-card">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:6px;">
        <div style="display:flex; align-items:center; gap:10px;">
          <span style="font-size:20px;">🎯</span>
          <div>
            <div style="font-size:14px; font-weight:800; color:var(--text-primary);">
              Monthly Production Target Progress (${monthYearStr})
            </div>
            <div style="font-size:11.5px; color:var(--text-secondary);">
              Monthly Target: <strong>${formatNum(planQtyThisMonth)} pcs</strong> &nbsp;|&nbsp; Actual Launched: <strong style="color:${targetBarColor}">${formatNum(producedQtyThisMonth)} pcs</strong>
            </div>
          </div>
        </div>
        <div style="display:flex; align-items:center; gap:12px;">
          <div style="text-align:right;">
            <div style="font-size:18px; font-weight:900; color:${targetBarColor};">
              ${planAchievementPct}%
            </div>
            <div style="font-size:10.5px; color:var(--text-muted);">
              ${planQtyThisMonth > 0 ? (producedQtyThisMonth >= planQtyThisMonth ? 'Target Reached 🎉' : `${formatNum(remainingTarget)} pcs remaining`) : 'No plan defined'}
            </div>
          </div>
          <button class="btn btn-secondary btn-sm" onclick="App.navigate('monthly-plan')" style="padding:4px 10px; font-size:11.5px;">
            Plan Details →
          </button>
        </div>
      </div>
      <div class="target-progress-track">
        <div class="target-progress-bar" style="width: ${Math.min(100, Math.max(2, planAchievementPct))}%; background: ${targetBarColor};"></div>
      </div>
      <div style="display:flex; justify-content:space-between; align-items:center; font-size:11px; color:var(--text-muted); margin-top:4px; flex-wrap:wrap; gap:8px;">
        <span>${isCurrentMonth && daysRemaining > 0 ? `⏳ <strong>${daysRemaining} days remaining</strong> in ${monthYearStr.split(' ')[0]}` : `🗓️ ${monthYearStr}`}</span>
        <span>${isCurrentMonth && daysRemaining > 0 && remainingTarget > 0 ? `Required Run Rate: <strong>${formatNum(reqDailyRunRate)} pcs/day</strong>` : ''}</span>
        <span class="badge ${scrapBadgeClass}" style="font-size:10.5px; padding:2px 8px;" title="Total monthly scrap rate across manufacturing stages">Scrap Rate: <strong>${grandLossPercent}</strong> (${scrapStatusText})</span>
      </div>
    </div>`;

  // Raw Material Snapshot Section
  const rmSnapshotHtml = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-top:24px; margin-bottom:12px; flex-wrap:wrap; gap:8px;">
      <h3 style="font-size:14px;font-weight:700;margin:0;text-transform:uppercase;letter-spacing:0.5px;color:var(--accent-purple); display:flex; align-items:center; gap:6px;">
        <span>🧪</span> <span>Raw Material &amp; Subcontractor Pipeline</span>
      </h3>
      <button class="btn btn-ghost btn-sm" onclick="App.navigate('report_rm_inventory')" style="font-size:12px; padding:2px 8px;">
        Open 3-State RM Tracking →
      </button>
    </div>
    <div class="dashboard-stats-grid-4" style="margin-bottom:28px;">
      <div class="stat-card green clickable" onclick="App.navigate('report_rm_inventory')" title="Click to view live warehouse raw material inventory & valuation">
        <span class="stat-card-arrow">↗</span>
        <div style="font-size:22px;margin-bottom:8px;">🧪</div>
        <div class="stat-label">In-House RM Stock</div>
        <div class="stat-value green" style="font-size:22px;">${formatNum(totalWhRmQty, 1)} <span style="font-size:13px; font-weight:600;">Kg/Units</span></div>
        <div class="stat-sub">warehouse on-hand ${totalWhRmVal > 0 ? `(₹${formatNum(Math.round(totalWhRmVal))})` : ''}</div>
      </div>
      <div class="stat-card purple clickable" onclick="App.navigate('report_rm_sub_balance')" title="Click to view subcontractor holding balances of dispatched materials">
        <span class="stat-card-arrow">↗</span>
        <div style="font-size:22px;margin-bottom:8px;">🏢</div>
        <div class="stat-label">Under-Process at Subcontractors</div>
        <div class="stat-value purple" style="font-size:22px;">${formatNum(totalSubRmQty, 1)} <span style="font-size:13px; font-weight:600;">Kg/Units</span></div>
        <div class="stat-sub">dispatched on DCs ${totalSubRmVal > 0 ? `(₹${formatNum(Math.round(totalSubRmVal))})` : ''}</div>
      </div>
      <div class="stat-card blue clickable" onclick="App.navigate('dc-rm-processing')" title="Click to manage Delivery Challans for RM processing & reprocessing">
        <span class="stat-card-arrow">↗</span>
        <div style="font-size:22px;margin-bottom:8px;">🚚</div>
        <div class="stat-label">Active RM Delivery Challans</div>
        <div class="stat-value blue" style="font-size:22px;">${formatNum(activeRmDcsCount)}</div>
        <div class="stat-sub">open challans in circulation</div>
      </div>
      <div class="stat-card teal clickable" onclick="App.navigate('raw-material')" title="Click to view RM GRN receipts & inward register">
        <span class="stat-card-arrow">↗</span>
        <div style="font-size:22px;margin-bottom:8px;">📥</div>
        <div class="stat-label">RM GRN Receipts (${monthYearStr.split(' ')[0]})</div>
        <div class="stat-value teal" style="font-size:22px;">${formatNum(rmInwardThisMonth, 1)} <span style="font-size:13px; font-weight:600;">Kg/Units</span></div>
        <div class="stat-sub">${validRmCodes.size} registered RM items</div>
      </div>
    </div>`;

  el.innerHTML = `
    <div class="animate-in">
      <!-- Welcome Header with Left-Aligned Logo & Month Selector -->
      <div style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:16px; margin-bottom:20px;">
        <div style="display:flex; align-items:center; gap:16px;">
          <img src="./logo.png" alt="JMPL Logo" style="height: 64px; width: 64px; object-fit: contain; background: white; padding: 8px; border-radius: 12px; box-shadow: var(--shadow-sm); flex-shrink: 0;">
          <div>
            <h2 style="font-size:22px;font-weight:800;margin:0;">Good ${getGreeting()}, ${Auth.getSession()?.name?.split(' ')[0]} 👋</h2>
            <p class="text-sm text-muted mt-1" style="margin:0;">Here's your JMPL manufacturing &amp; inventory overview for today</p>
          </div>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
          <label class="form-label" style="margin:0; font-size:13px; font-weight:700; white-space:nowrap; color:var(--text-secondary);">Select Month:</label>
          <select id="dashboard-month-select" class="form-control form-control-sm" style="width:160px; margin:0;" onchange="App.changeDashboardMonth(this.value)">
            ${monthOptions}
          </select>
        </div>
      </div>

      <!-- Quick Actions Toolbar -->
      ${quickActionsHtml}

      <!-- Operational Alerts Ribbon -->
      ${alertsRibbonHtml}

      <!-- Target Progress Card -->
      ${targetCardHtml}

      <!-- Top Stats Row 1: Production & Execution -->
      <h3 style="font-size:14px;font-weight:700;margin-bottom:12px;text-transform:uppercase;letter-spacing:0.5px;color:var(--accent-blue);">🏭 Production &amp; Execution</h3>
      <div class="dashboard-stats-grid-6">
        <div class="stat-card blue clickable" onclick="App.navigate('report_aging')" title="Click to view live batches in pipeline & WIP aging">
          <span class="stat-card-arrow">↗</span>
          <div style="font-size:22px;margin-bottom:8px;">🔄</div>
          <div class="stat-label">Active Batches</div>
          <div class="stat-value blue" style="font-size:22px;">${formatNum(active)}</div>
          <div class="stat-sub">batches in pipeline</div>
        </div>
        <div class="stat-card purple clickable" onclick="App.navigate('monthly-plan')" title="Click to manage Monthly Production Plan">
          <span class="stat-card-arrow">↗</span>
          <div style="font-size:22px;margin-bottom:8px;">🎯</div>
          <div class="stat-label">Planned Target</div>
          <div class="stat-value purple" style="font-size:22px;">${formatNum(planQtyThisMonth)}</div>
          <div class="stat-sub">monthly plan target</div>
        </div>
        <div class="stat-card teal clickable" onclick="App.navigate('production-schedule')" title="Click to manage Production Schedules & shifts">
          <span class="stat-card-arrow">↗</span>
          <div style="font-size:22px;margin-bottom:8px;">🗓️</div>
          <div class="stat-label">Production Schedule</div>
          <div class="stat-value teal" style="font-size:22px;">${formatNum(scheduledQtyThisMonth)}</div>
          <div class="stat-sub">scheduled target</div>
        </div>
        <div class="stat-card green clickable" onclick="App.navigate('production')" title="Click to view Production batch creation & moulding log">
          <span class="stat-card-arrow">↗</span>
          <div style="font-size:22px;margin-bottom:8px;">🏗️</div>
          <div class="stat-label">Actual Produced</div>
          <div class="stat-value green" style="font-size:22px;">${formatNum(producedQtyThisMonth)}</div>
          <div class="stat-sub">launched this month</div>
        </div>
        <div class="stat-card amber clickable" onclick="App.navigate('waiting-visual')" title="Click to view batches undergoing recheck & rework">
          <span class="stat-card-arrow">↗</span>
          <div style="font-size:22px;margin-bottom:8px;">🔁</div>
          <div class="stat-label">Rechecks Active</div>
          <div class="stat-value amber" style="font-size:22px;">${formatNum(activeRechecks)}</div>
          <div class="stat-sub">batches undergoing rework</div>
        </div>
        <div class="stat-card purple clickable" onclick="App.navigate('report_rejections')" title="Click to view Production Rejection & Scrapped Batches Report">
          <span class="stat-card-arrow">↗</span>
          <div style="font-size:22px;margin-bottom:8px;">🚫</div>
          <div class="stat-label">Rejected Batches</div>
          <div class="stat-value purple" style="font-size:22px;">${formatNum(rejectedCount)}</div>
          <div class="stat-sub">scrapped production batches</div>
        </div>
      </div>

      <!-- Top Stats Row 2: Finished Goods, Inventory & Health -->
      <h3 style="font-size:14px;font-weight:700;margin-top:20px;margin-bottom:12px;text-transform:uppercase;letter-spacing:0.5px;color:var(--accent-teal);">📦 Finished Goods, Inventory &amp; Health</h3>
      <div class="dashboard-stats-grid-6" style="margin-bottom:28px;">
        <div class="stat-card green clickable" onclick="App.navigate('store')" title="Click to view Store Inventory & Stock Management">
          <span class="stat-card-arrow">↗</span>
          <div style="font-size:22px;margin-bottom:8px;">📦</div>
          <div class="stat-label">Total Store Stock</div>
          <div class="stat-value green" style="font-size:22px;">${formatNum(totalStock)}</div>
          <div class="stat-sub">units in store</div>
        </div>
        <div class="stat-card teal clickable" onclick="App.navigate('master')" title="Click to view Finished Part Master Catalog">
          <span class="stat-card-arrow">↗</span>
          <div style="font-size:22px;margin-bottom:8px;">🗂️</div>
          <div class="stat-label">Parts in Master</div>
          <div class="stat-value teal" style="font-size:22px;">${formatNum(master.length)}</div>
          <div class="stat-sub">registered products</div>
        </div>
        <div class="stat-card amber clickable" onclick="App.navigate('store')" title="Click to view Sales & Outward Dispatches">
          <span class="stat-card-arrow">↗</span>
          <div style="font-size:22px;margin-bottom:8px;">💰</div>
          <div class="stat-label">Sales This Month</div>
          <div class="stat-value amber" style="font-size:22px;">${formatNum(salesThisMonth)}</div>
          <div class="stat-sub">units sold this month</div>
        </div>
        <div class="stat-card red clickable" onclick="App.navigate('report_loss')" title="Click to view Stage Loss Analysis & Scrap Valuation Report">
          <span class="stat-card-arrow">↗</span>
          <div style="font-size:22px;margin-bottom:8px;">📉</div>
          <div class="stat-label">Total Loss</div>
          <div class="stat-value red" style="font-size:22px;">${formatNum(totalLoss)}</div>
          <div class="stat-sub">loss across stages${totalLossValue > 0 ? ` (₹${formatNum(Math.round(totalLossValue))})` : ''}</div>
        </div>
        <div class="stat-card red clickable" onclick="App.navigate('replenishment')" title="Click to view Critical Low Stock Replenishment Priority">
          <span class="stat-card-arrow">↗</span>
          <div style="font-size:22px;margin-bottom:8px;">🚨</div>
          <div class="stat-label">Critical Alerts</div>
          <div class="stat-value red" style="font-size:22px;">${formatNum(criticalCount)}</div>
          <div class="stat-sub">replenish priority</div>
        </div>
        <div class="stat-card blue clickable" onclick="App.navigate('report_batch_genealogy')" title="Click to view Batch Genealogy & Traceability Report">
          <span class="stat-card-arrow">↗</span>
          <div style="font-size:22px;margin-bottom:8px;">✅</div>
          <div class="stat-label">Completed Batches</div>
          <div class="stat-value blue" style="font-size:22px;">${formatNum(completed)}</div>
          <div class="stat-sub">total batches completed</div>
        </div>
      </div>

      <!-- Raw Material & Subcontractor Pipeline -->
      ${rmSnapshotHtml}

      ${chartsContainerHtml}

      <!-- Monthly Stage Production (Selected Month) -->
      <div class="card" style="margin-bottom:28px;">
        <div class="card-header">
          <h3>📈 Monthly Production Summary by Stage (${monthYearStr})</h3>
        </div>
        <div class="table-wrap">
          <table class="data-table" style="font-size: 13px;">
            <thead>
              <tr>
                <th>Stage</th>
                <th style="text-align: right;">Batches Processed</th>
                <th style="text-align: right;">Total Input Qty</th>
                <th style="text-align: right;">Total Completed/Passed Qty</th>
                <th style="text-align: right;">Total Loss Qty</th>
                <th style="text-align: right;">Avg. Loss %</th>
              </tr>
            </thead>
            <tbody>
              ${monthlyStageStatsHtml}
            </tbody>
            <tfoot>
              <tr style="border-top: 2px solid var(--border); font-weight: bold; background: rgba(255,255,255,0.02);">
                <td>Total</td>
                <td style="text-align: right;">${formatNum(grandCount)}</td>
                <td style="text-align: right; color: var(--text-secondary);">${formatNum(grandIn)}</td>
                <td style="text-align: right; color: var(--success); font-weight: 700;">${formatNum(grandOut)}</td>
                <td style="text-align: right; color: var(--danger); font-weight: 600;">${formatNum(grandLoss)}</td>
                <td style="text-align: right; font-weight: 600;" class="${grandLoss > 0 ? 'text-amber' : 'text-muted'}">${grandLossPercent}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      <!-- Stage Pipeline -->
      <div style="margin-bottom:28px;">
        <h3 style="font-size:15px;font-weight:700;margin-bottom:16px;">📊 Stage Pipeline — Active Batches</h3>
        <div class="stats-grid" style="grid-template-columns:repeat(auto-fill,minmax(140px,1fr));">
          ${pipelineHtml}
        </div>
      </div>

      <!-- Dashboard Grid -->
      <div class="dashboard-grid">
        <!-- Recent Batches -->
        <div class="card">
          <div class="card-header">
            <h3>🗂️ Recent Batches</h3>
            <button class="btn btn-ghost btn-sm" onclick="App.navigate('production')">View All →</button>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Batch No</th><th>JMREF</th><th>Stage</th><th>Status</th><th>Date</th></tr></thead>
              <tbody>
                ${recentBatches.length ? recentBatches.map(b => `
                  <tr>
                    <td><a href="javascript:void(0)" onclick="App.showBatchGenealogy('${b.id}')" class="font-semibold text-blue" title="Click to view batch genealogy and trace history" style="text-decoration:none;">${b.batchNo} 🔍</a></td>
                    <td>${b.jmrefNo || '—'}</td>
                    <td><span class="stage-chip ${b.currentStage}">${STAGE_NAMES[b.currentStage]||b.currentStage}</span></td>
                    <td><span class="badge badge-${b.status==='active'?'amber':b.status==='completed'?'green':'red'}"><span class="status-dot ${b.status}"></span>${b.status}</span></td>
                    <td class="text-sm text-muted">${(b.createdAt||'').slice(0,10)}</td>
                  </tr>`).join('') : '<tr><td colspan="5" class="text-center text-muted" style="padding:24px;">No batches yet. Create your first batch in Production.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>

        <!-- Inventory Snapshot -->
        <div class="card">
          <div class="card-header">
            <h3>📦 Store Inventory</h3>
            <button class="btn btn-ghost btn-sm" onclick="App.navigate('store')">Manage →</button>
          </div>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>JMREF</th><th>Part No</th><th>Available</th></tr></thead>
              <tbody>
                ${storeInv.length ? storeInv.slice(0,10).map(p => `
                  <tr style="cursor:pointer;" onclick="App.navigate('store')" title="Click to view & manage store stock for this part">
                    <td class="font-semibold text-blue">${p.jmrefNo}</td>
                    <td class="text-muted">${p.partNo}</td>
                    <td><span class="font-bold ${p.available===0?'text-danger':p.available<10?'text-amber':'text-success'}">${formatNum(p.available)}</span></td>
                  </tr>`).join('') : '<tr><td colspan="3" class="text-center text-muted" style="padding:24px;">No inventory yet</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>`;
}

function getGreeting() {
  const h = new Date().getHours();
  if (h < 12) return 'Morning';
  if (h < 17) return 'Afternoon';
  return 'Evening';
}

// ── Boot ───────────────────────────────────────────────────
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    App.init();
  });
} else {
  App.init();
}
