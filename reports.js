// ============================================================
// reports.js — JMPL Inventory Tracking System
// All 10 reports with filtering, CSV and Excel export
// ============================================================
/* global DB, Auth, showToast, formatDate, formatNum, XLSX */

const ReportsModule = (() => {

  const MODULES = [
    'inventory','store-stock','sales','production','cryogenic','deflashing',
    'trimming','waiting-visual','visual','gauge','quality','rejected','recheck','slob','aging','reprocess','store-aging','daily-summary','analytics','batch-genealogy'
  ];

  const STAGE_LABELS = {
    production:'Production', cryogenic:'Cryogenic', deflashing:'Manual DE Flashing', 'waiting-trimming':'Waiting for Trimming',
    trimming:'Trimming', 'post-curing':'Post Curing', 'waiting-visual':'Waiting for Visual', visual:'Visual', gauge:'Gauge', quality:'Quality Final', store:'Store'
  };

  let agingSearch = '';
  let activeTopDefectsMap = {};
  let currentModalJmrefNo = '';
  let defectiveModalSearch = '';
  let activeDailySummaryMap = {};
  let currentDailySummaryModalKey = '';
  let dailySummaryModalSearch = '';

  // ── Utility ────────────────────────────────────────────────
  function td(val, cls='') { return `<td class="${cls}">${val ?? ''}</td>`; }
  function th(val) { return `<th>${val}</th>`; }

  function filterByDateRange(rows, dateField, from, to) {
    return rows.filter(r => {
      const d = (r[dateField] || r.productionDate || r.createdAt || r.date || '').slice(0,10);
      if (from && d < from) return false;
      if (to   && d > to)   return false;
      return true;
    });
  }

  function isRawId(val) {
    if (!val || typeof val !== 'string') return true;
    return /^[a-z0-9]{10,}$/.test(val) && !val.includes('-') && !val.includes(' ');
  }

  const _batchFastCache = new Map();
  function findBatchFast(idOrNo) {
    if (!idOrNo) return null;
    const str = String(idOrNo).trim();
    if (_batchFastCache.has(str)) return _batchFastCache.get(str);
    const b = (typeof DB !== 'undefined' && DB.Batches) ? DB.Batches.find(str) : null;
    if (b) {
      _batchFastCache.set(str, b);
      if (b.id) _batchFastCache.set(b.id, b);
      if (b.batchNo) _batchFastCache.set(String(b.batchNo).trim(), b);
      return b;
    }
    _batchFastCache.set(str, null);
    return null;
  }

  function resolveBatchDetails(r) {
    if (!r) return { batchNo: '—', jmrefNo: '—', partNo: '—' };

    let batch = findBatchFast(r.batchId);
    
    if (!batch && r.batchId) {
      const stageRec = (typeof DB !== 'undefined' && DB.StageRecords && DB.StageRecords.find) ? DB.StageRecords.find(r.batchId) : null;
      if (stageRec && stageRec.batchId) {
        batch = findBatchFast(stageRec.batchId);
      }
    }

    let parentBatch = null;
    if (batch) {
      if (batch.parentBatchId) {
        parentBatch = findBatchFast(batch.parentBatchId);
      } else if (batch.parentBatchNo) {
        parentBatch = findBatchFast(batch.parentBatchNo);
      }
    }
    if (!parentBatch && r.parentBatchNo) {
      parentBatch = findBatchFast(r.parentBatchNo);
    }

    let batchNoText = '';
    let parentNoText = '';

    if (batch && batch.batchNo && !isRawId(batch.batchNo)) {
      batchNoText = batch.batchNo;
    } else if (r.batchNo && !isRawId(r.batchNo)) {
      batchNoText = r.batchNo;
    }

    if (parentBatch && parentBatch.batchNo && !isRawId(parentBatch.batchNo)) {
      parentNoText = parentBatch.batchNo;
    } else if (r.parentBatchNo && !isRawId(r.parentBatchNo)) {
      parentNoText = r.parentBatchNo;
    }

    let displayBatchNo = '—';
    if (batchNoText) {
      displayBatchNo = batchNoText;
    } else if (parentNoText) {
      displayBatchNo = parentNoText;
    } else {
      const anyBatch = findBatchFast(r.batchId) || (r.batchNo ? findBatchFast(r.batchNo) : null);
      if (anyBatch && anyBatch.batchNo && !isRawId(anyBatch.batchNo)) {
        displayBatchNo = anyBatch.batchNo;
      } else {
        const jm = (batch && batch.jmrefNo) || (parentBatch && parentBatch.jmrefNo) || r.jmrefNo;
        displayBatchNo = jm ? `Batch (${jm})` : '—';
      }
    }

    const jmrefNo = (batch && batch.jmrefNo) || (parentBatch && parentBatch.jmrefNo) || r.jmrefNo || '—';
    const partNo = (batch && batch.partNo) || (parentBatch && parentBatch.partNo) || r.partNo || '—';

    return { batchNo: displayBatchNo, jmrefNo, partNo, batch, parentBatch };
  }

  function emptyState(msg='No records found for the selected filters.') {
    return `<div class="empty-state"><div class="empty-icon">📊</div><p>${msg}</p></div>`;
  }

  // ── Stage Movement & Date Resolution Helpers ───────────────
  function parseLocalDate(dateStr) {
    if (!dateStr) return new Date();
    const clean = String(dateStr).slice(0, 10).trim();
    const parts = clean.split(/[-/]/);
    if (parts.length === 3) {
      if (parts[0].length === 4) {
        return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
      } else {
        return new Date(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0]));
      }
    }
    const d = new Date(clean);
    return isNaN(d.getTime()) ? new Date() : d;
  }

  function indexStageRecordsByBatch(stageRecs) {
    const byId = new Map();
    const byNo = new Map();
    if (!stageRecs || !stageRecs.length) return { byId, byNo };

    for (let i = 0; i < stageRecs.length; i++) {
      const r = stageRecs[i];
      if (r.batchId) {
        let list = byId.get(r.batchId);
        if (!list) { list = []; byId.set(r.batchId, list); }
        list.push(r);

        const cleanBId = String(r.batchId).trim().toLowerCase();
        let listClean = byNo.get(cleanBId);
        if (!listClean) { listClean = []; byNo.set(cleanBId, listClean); }
        if (listClean !== list) listClean.push(r);
      }
      if (r.batchNo) {
        const cleanNo = String(r.batchNo).trim().toLowerCase();
        let listNo = byNo.get(cleanNo);
        if (!listNo) { listNo = []; byNo.set(cleanNo, listNo); }
        listNo.push(r);
      }
    }
    return { byId, byNo };
  }

  function getBatchStageDetails(b, stageIndexOrRecs, today) {
    if (!today) {
      today = new Date();
      today.setHours(0, 0, 0, 0);
    }

    let records = [];
    if (stageIndexOrRecs && stageIndexOrRecs.byId && stageIndexOrRecs.byNo) {
      const bId = b.id || '';
      const bNo = (b.batchNo || '').trim().toLowerCase();
      const list1 = (bId && stageIndexOrRecs.byId.get(bId)) || [];
      const list2 = (bNo && stageIndexOrRecs.byNo.get(bNo)) || [];
      if (!list1.length && !list2.length) {
        records = [];
      } else if (!list1.length) {
        records = list2.slice();
      } else if (!list2.length) {
        records = list1.slice();
      } else {
        const seen = new Set();
        for (let i = 0; i < list1.length; i++) {
          seen.add(list1[i].id || list1[i]);
          records.push(list1[i]);
        }
        for (let i = 0; i < list2.length; i++) {
          if (!seen.has(list2[i].id || list2[i])) {
            seen.add(list2[i].id || list2[i]);
            records.push(list2[i]);
          }
        }
      }
    } else {
      const allRecs = Array.isArray(stageIndexOrRecs) ? stageIndexOrRecs : ((typeof DB !== 'undefined' && DB.StageRecords) ? DB.StageRecords.all() : []);
      const bId = b.id || '';
      const bNo = (b.batchNo || '').trim().toLowerCase();
      records = allRecs.filter(r => {
        if (r.batchId) {
          if (r.batchId === bId) return true;
          if (bNo && String(r.batchId).trim().toLowerCase() === bNo) return true;
        }
        if (r.batchNo) {
          if (bNo && String(r.batchNo).trim().toLowerCase() === bNo) return true;
          if (bId && String(r.batchNo).trim() === bId) return true;
        }
        return false;
      });
    }

    // Sort records chronologically
    records.sort((x, y) => {
      const tX = x.createdAt || (x.date ? (x.time ? `${x.date}T${x.time}` : `${x.date}T00:00:00`) : '');
      const tY = y.createdAt || (y.date ? (y.time ? `${y.date}T${y.time}` : `${y.date}T00:00:00`) : '');
      return tX.localeCompare(tY);
    });

    const validStages = [
      'production', 'cryogenic', 'deflashing', 'waiting-trimming',
      'trimming', 'post-curing', 'waiting-visual', 'visual',
      'gauge', 'quality', 'store'
    ];

    let effectiveStage = b.currentStage || 'production';
    let latestRecord = null;

    if (records.length > 0) {
      latestRecord = records[records.length - 1];
      const targetDest = latestRecord.movedTo || latestRecord.toStage;
      if (targetDest && validStages.includes(targetDest)) {
        if (effectiveStage !== targetDest) {
          // Read-only report override: never mutate live Firestore batches during report rendering
          effectiveStage = targetDest;
        }
      } else if (latestRecord.stage && validStages.includes(latestRecord.stage) && !latestRecord.movedTo) {
        effectiveStage = latestRecord.stage;
      }
    }

    // Determine the entry date into this effective stage
    let entryDateStr = '';

    // 1. Records where movedTo === effectiveStage
    const entryRecs = records.filter(r => (r.movedTo === effectiveStage || r.toStage === effectiveStage));
    if (entryRecs.length > 0) {
      const lastEntry = entryRecs[entryRecs.length - 1];
      entryDateStr = lastEntry.date || (lastEntry.createdAt ? lastEntry.createdAt.slice(0, 10) : '');
    }

    // 2. Records where stage === effectiveStage
    if (!entryDateStr) {
      const atStageRecs = records.filter(r => r.stage === effectiveStage);
      if (atStageRecs.length > 0) {
        const lastAt = atStageRecs[atStageRecs.length - 1];
        entryDateStr = lastAt.date || (lastAt.createdAt ? lastAt.createdAt.slice(0, 10) : '');
      }
    }

    // 3. Fallback to latest stage record date
    if (!entryDateStr && records.length > 0) {
      const lastAny = records[records.length - 1];
      entryDateStr = lastAny.date || (lastAny.createdAt ? lastAny.createdAt.slice(0, 10) : '');
    }

    // 4. Fallback to batch productionDate or createdAt
    if (!entryDateStr) {
      entryDateStr = b.productionDate || (b.createdAt ? b.createdAt.slice(0, 10) : '') || '';
    }

    // Calculate days pending from respective stage movement
    const entryDate = parseLocalDate(entryDateStr);
    entryDate.setHours(0, 0, 0, 0);
    const diffMs = today.getTime() - entryDate.getTime();
    const daysPending = Math.max(0, Math.round(diffMs / (1000 * 60 * 60 * 24)));

    // Calculate quantity
    let qty = b.initialQty || 0;
    if (effectiveStage === 'store' || b.status === 'completed') {
      qty = b.remainingQty != null ? Number(b.remainingQty) : (b.currentQty != null ? Number(b.currentQty) : b.initialQty || 0);
    } else if (effectiveStage !== 'production') {
      const incoming = records.filter(r => r.movedTo === effectiveStage || r.toStage === effectiveStage);
      if (incoming.length > 0) {
        const lastRec = incoming[incoming.length - 1];
        qty = Number(lastRec.isRecheck ? lastRec.recheckQty : (lastRec.outputQty != null ? lastRec.outputQty : lastRec.inputQty)) || b.initialQty || 0;
      } else if (b.currentQty != null) {
        qty = Number(b.currentQty);
      }
    }

    return {
      effectiveStage,
      entryDateStr: entryDateStr.slice(0, 10),
      daysPending,
      qty,
      latestRecord,
      records
    };
  }

  // ── Export Helpers ─────────────────────────────────────────
  function formatFilters(filters) {
    if (!filters) return '';
    const formatted = [];
    if (filters.from) formatted.push(`From: ${filters.from}`);
    if (filters.to) formatted.push(`To: ${filters.to}`);
    if (filters.jmref) formatted.push(`JMRef/Part: ${filters.jmref}`);
    if (filters.partNo && filters.partNo !== filters.jmref) formatted.push(`Part: ${filters.partNo}`);
    
    if (filters.operatorId && typeof DB !== 'undefined') {
      const op = DB.Operators.find(filters.operatorId);
      formatted.push(`Operator: ${op ? op.name : filters.operatorId}`);
    }
    if (filters.subcontractorId && typeof DB !== 'undefined') {
      const sub = DB.Subcontractors.find(filters.subcontractorId);
      formatted.push(`Subcontractor: ${sub ? sub.name : filters.subcontractorId}`);
    }
    if (filters.vendorId && typeof DB !== 'undefined') {
      const v = DB.Vendors.find(filters.vendorId);
      formatted.push(`Vendor: ${v ? v.name : filters.vendorId}`);
    }
    if (filters.prodType) {
      formatted.push(`Type: ${filters.prodType === 'inhouse' ? 'In-House' : 'Subcontractor'}`);
    }
    if (filters.pendingStage) {
      formatted.push(`Stage: ${filters.pendingStage}`);
    }
    if (filters.pendingTimeframe) {
      formatted.push(`Timeframe: ${filters.pendingTimeframe}d`);
    }
    if (filters.reprocessDestination) {
      formatted.push(`Reprocess Stage: ${filters.reprocessDestination}`);
    }
    if (filters.status) {
      formatted.push(`Status: ${filters.status}`);
    }
    
    return formatted.join(' | ');
  }

  function exportCSV(headers, rows, filename, title, filters) {
    const escape = v => {
      const s = String(v ?? '').replace(/"/g, '""');
      return /[",\n]/.test(s) ? `"${s}"` : s;
    };
    
    const lines = [];
    lines.push([`Janani Mouldings Private Limited`].map(escape).join(','));
    lines.push([title || 'Report'].map(escape).join(','));
    const filterText = formatFilters(filters);
    if (filterText) {
      lines.push([`Filters: ${filterText}`].map(escape).join(','));
    }
    lines.push([`Generated Date: ${new Date().toLocaleString()}`].map(escape).join(','));
    lines.push(''); // empty separator row
    
    const dataLines = [headers, ...rows].map(r => r.map(escape).join(','));
    const csvContent = [...lines, ...dataLines].join('\n');
    
    const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename + '.csv'; a.click();
    URL.revokeObjectURL(url);
    showToast('CSV exported successfully', 'success');
  }

  async function exportExcel(headers, rows, filename, sheetName='Report', filters) {
    if (typeof XLSX === 'undefined') {
      try {
        if (typeof showToast === 'function') showToast('Loading Excel engine...', 'info');
        if (typeof ensureXLSX === 'function') {
          await ensureXLSX();
        } else if (typeof loadScriptAsync === 'function') {
          await loadScriptAsync('./xlsx.full.min.js');
        }
      } catch (err) {
        showToast('Excel library not loaded', 'error');
        return;
      }
    }
    
    const filterText = formatFilters(filters);
    const metaRows = [
      ['Janani Mouldings Private Limited'],
      [sheetName || 'Report'],
      [filterText ? `Filters: ${filterText}` : ''],
      [`Generated Date: ${new Date().toLocaleString()}`],
      [] // empty row separator
    ];
    
    const ws = XLSX.utils.aoa_to_sheet([...metaRows, headers, ...rows]);
    
    // Style header row (which is at index 5 because metaRows has 5 elements)
    const range = XLSX.utils.decode_range(ws['!ref']);
    for (let C = range.s.c; C <= range.e.c; C++) {
      const addr = XLSX.utils.encode_cell({ r: 5, c: C });
      if (!ws[addr]) continue;
      ws[addr].s = { font: { bold: true }, fill: { fgColor: { rgb: '1E3A5F' } } };
    }
    // Auto column width (based on headers/rows data to ignore wide title strings)
    ws['!cols'] = headers.map((h, i) => ({
      wch: Math.max(h.length, ...rows.map(r => String(r[i] ?? '').length), 10)
    }));
    
    const wb = XLSX.utils.book_new();
    
    // Excel sheet name length limit is 31 chars, and cannot contain special chars: \ / ? * [ ]
    const cleanSheetName = String(sheetName || 'Report')
      .replace(/[\\\/\?\*\[\]]/g, '')
      .replace(/[\u2700-\u27BF]|[\uE000-\uF8FF]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|[\u2011-\u26FF]|\uD83E[\uDD00-\uDFFF]/g, '')
      .trim()
      .slice(0, 30);
      
    XLSX.utils.book_append_sheet(wb, ws, cleanSheetName);
    XLSX.writeFile(wb, filename + '.xlsx');
    showToast('Excel exported successfully', 'success');
  }

  async function exportPDF(headers, rows, filename, title, filters) {
    if (typeof html2pdf === 'undefined') {
      try {
        if (typeof showToast === 'function') showToast('Loading PDF engine...', 'info');
        if (typeof loadScriptAsync === 'function') {
          await loadScriptAsync('https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js');
        } else {
          await new Promise((res, rej) => {
            const s = document.createElement('script');
            s.src = 'https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js';
            s.onload = res;
            s.onerror = rej;
            document.head.appendChild(s);
          });
        }
      } catch (err) {
        if (typeof showToast === 'function') showToast('PDF library not loaded', 'error');
        return;
      }
    }
    
    // Clean title (remove emojis)
    const cleanTitle = (title || 'Report').replace(/[\u2700-\u27BF]|[\uE000-\uF8FF]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|[\u2011-\u26FF]|\uD83E[\uDD00-\uDFFF]/g, '').trim();
    const filterText = formatFilters(filters);
    const filterHeader = filterText ? `<p style="color: #475569; margin: 4px 0 0 0; font-size: 10px; font-style: italic;">Filters: ${filterText}</p>` : '';
    const generatedDateStr = new Date().toLocaleString();

    // Paginate rows into bounded page chunks so no row is sliced horizontally across pages
    const page1Capacity = 17; // safe capacity for first page with main corporate header
    const otherCapacity = 22; // safe capacity for subsequent pages

    // Separate total / summary row if present at the end
    let totalRow = null;
    let dataRows = (rows || []).slice();
    if (dataRows.length > 0) {
      const lastRow = dataRows[dataRows.length - 1];
      const isTotal = Array.isArray(lastRow) && lastRow.some(cell => String(cell).includes('TOTAL'));
      if (isTotal) {
        totalRow = dataRows.pop();
      }
    }

    const pages = [];
    let currentRows = [];
    let currentCapacity = page1Capacity;

    for (let i = 0; i < dataRows.length; i++) {
      const row = dataRows[i];
      const isTall = Array.isArray(row) && row.some(cell => String(cell).length > 32);
      const weight = isTall ? 1.4 : 1.0;

      if (currentRows.reduce((sum, r) => sum + r.weight, 0) + weight > currentCapacity) {
        pages.push(currentRows.map(r => r.data));
        currentRows = [];
        currentCapacity = otherCapacity;
      }
      currentRows.push({ data: row, weight });
    }

    if (currentRows.length > 0) {
      pages.push(currentRows.map(r => r.data));
    }

    // Attach total row to the last page (or roll back rows if last page is packed full)
    if (totalRow) {
      if (pages.length === 0) {
        pages.push([totalRow]);
      } else {
        const lastPage = pages[pages.length - 1];
        if (lastPage.length >= otherCapacity) {
          const moved = lastPage.splice(Math.max(1, lastPage.length - 2), 2);
          pages.push([...moved, totalRow]);
        } else {
          lastPage.push(totalRow);
        }
      }
    }

    if (pages.length === 0) {
      pages.push([]);
    }

    const totalPages = pages.length;

    // Helper to render each page table block cleanly
    const renderPageHtml = (pageRows, pageIndex) => {
      const isFirstPage = pageIndex === 0;
      const pageNum = pageIndex + 1;

      const pageHeaderHtml = isFirstPage ? `
        <div style="margin-bottom: 14px; border-bottom: 2px solid #004976; padding-bottom: 8px;">
          <div style="display: flex; justify-content: space-between; align-items: flex-start;">
            <div>
              <h2 style="color: #004976; margin: 0 0 4px 0; font-size: 20px; font-weight: 800; letter-spacing: -0.2px;">Janani Mouldings Private Limited</h2>
              <p style="color: #0f172a; margin: 0; font-size: 13px; font-weight: 700;">${cleanTitle}</p>
              ${filterHeader}
            </div>
            <div style="text-align: right;">
              <p style="color: #64748b; margin: 0; font-size: 9px;">Generated: ${generatedDateStr}</p>
              <span style="display: inline-block; margin-top: 4px; padding: 2px 8px; background: #e2e8f0; color: #334155; border-radius: 4px; font-size: 9px; font-weight: 700;">Page ${pageNum} of ${totalPages}</span>
            </div>
          </div>
        </div>
      ` : `
        <div style="margin-bottom: 10px; border-bottom: 1.5px solid #004976; padding-bottom: 6px; display: flex; justify-content: space-between; align-items: center;">
          <span style="font-weight: 700; color: #004976; font-size: 11px;">Janani Mouldings Private Limited — ${cleanTitle}</span>
          <span style="padding: 2px 8px; background: #e2e8f0; color: #334155; border-radius: 4px; font-size: 9px; font-weight: 700;">Page ${pageNum} of ${totalPages}</span>
        </div>
      `;

      const tableRowsHtml = pageRows.map((r, i) => {
        const isTotalRow = Array.isArray(r) && (r.includes('TOTAL:') || r.includes('TOTAL') || (r[6] === 'TOTAL:') || (r[6] === 'TOTAL') || r.some(c => String(c).startsWith('TOTAL')));
        const rowBg = isTotalRow 
          ? 'background-color: #fef2f2; font-weight: 800; color: #b91c1c;' 
          : (i % 2 === 0 ? 'background-color: #f8fafc;' : 'background-color: #ffffff;');
        return `
          <tr style="${rowBg}; page-break-inside: avoid !important; break-inside: avoid !important;">
            ${(r || []).map(v => `<td style="border: 1px solid #cbd5e1; padding: 5.5px 7px; text-align: left; page-break-inside: avoid !important; break-inside: avoid !important; vertical-align: middle;">${v ?? ''}</td>`).join('')}
          </tr>
        `;
      }).join('');

      return `
        <div class="pdf-page-block" style="box-sizing: border-box; width: 100%;">
          ${pageHeaderHtml}
          <table style="width: 100%; border-collapse: collapse; font-size: 9px; line-height: 1.35; table-layout: auto;">
            <thead>
              <tr style="background-color: #004976; color: #ffffff; page-break-inside: avoid !important; break-inside: avoid !important;">
                ${(headers || []).map(h => `<th style="border: 1px solid #003657; padding: 6px 7px; text-align: left; font-weight: 700; font-size: 9px;">${h}</th>`).join('')}
              </tr>
            </thead>
            <tbody>
              ${tableRowsHtml}
            </tbody>
          </table>
        </div>
      `;
    };

    const tempDiv = document.createElement('div');
    tempDiv.style.padding = '0';
    tempDiv.style.margin = '0';
    tempDiv.style.fontFamily = 'system-ui, -apple-system, sans-serif';
    tempDiv.style.color = '#1e293b';

    // Build pages with explicit page-break dividers between blocks
    const pagesHtml = pages.map((pageRows, pageIdx) => {
      const pageHtml = renderPageHtml(pageRows, pageIdx);
      const isLastPage = pageIdx === pages.length - 1;
      return `
        ${pageHtml}
        ${!isLastPage ? '<div class="html2pdf__page-break" style="height: 0; page-break-after: always; break-after: page;"></div>' : ''}
      `;
    }).join('');

    tempDiv.innerHTML = pagesHtml;

    const opt = {
      margin: [10, 10, 10, 10], // top, left, bottom, right in mm
      filename: filename + '.pdf',
      image: { type: 'jpeg', quality: 0.98 },
      html2canvas: { 
        scale: 2, 
        useCORS: true, 
        logging: false,
        scrollY: 0
      },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'landscape' },
      pagebreak: { 
        mode: ['css', 'legacy'],
        after: '.html2pdf__page-break',
        avoid: ['tr', 'td', 'th', '.pdf-page-block']
      }
    };

    // Execute export
    html2pdf().from(tempDiv).set(opt).save().then(() => {
      if (typeof showToast === 'function') showToast('PDF exported successfully', 'success');
    }).catch(err => {
      console.error(err);
      if (typeof showToast === 'function') showToast('Failed to export PDF: ' + (err.message || err), 'error');
    });
  }

  // ── Render Report 1: Inventory ─────────────────────────────
  function renderInventory(filters) {
    const { jmref, partNo } = filters;
    const master = DB.Master.all();
    const batches = DB.Batches.all();
    const stageRecords = DB.StageRecords.all();
    const wipStages = ['production','cryogenic','deflashing','waiting-trimming','trimming','post-curing','waiting-visual','visual','gauge','quality'];

    let parts = master.filter(p => {
      if (jmref) {
        const q = jmref.toLowerCase();
        const matchJmref = p.jmrefNo && p.jmrefNo.toLowerCase().includes(q);
        const matchPartNo = p.partNo && p.partNo.toLowerCase().includes(q);
        if (!matchJmref && !matchPartNo) return false;
      }
      return true;
    });

    if (!parts.length) return emptyState('No parts found. Add parts in Inventory Master first.');

    const wipHeaders = wipStages.map(s => STAGE_LABELS[s]);
    const headers = ['Part No', 'JMREF No', 'Description', ...wipHeaders, 'Total WIP', 'Store (Available)'];

    // Pre-index active batches by partId and currentStage for O(1) retrieval
    const batchesByPartAndStage = new Map();
    for (let i = 0; i < batches.length; i++) {
      const b = batches[i];
      if (b.status !== 'active' || !b.partId || !b.currentStage) continue;
      const key = b.partId + '___' + b.currentStage;
      let list = batchesByPartAndStage.get(key);
      if (!list) {
        list = [];
        batchesByPartAndStage.set(key, list);
      }
      list.push(b);
    }

    // Pre-index latest incoming stage movement records by batchId and movedTo
    const latestIncomingByBatchAndStage = new Map();
    for (let i = 0; i < stageRecords.length; i++) {
      const r = stageRecords[i];
      if (!r.batchId || !r.movedTo) continue;
      const key = r.batchId + '___' + r.movedTo;
      latestIncomingByBatchAndStage.set(key, r);
    }

    const dataRows = parts.map(p => {
      const stageCounts = wipStages.map(stage => {
        const activeBatches = batchesByPartAndStage.get(p.id + '___' + stage);
        if (!activeBatches || !activeBatches.length) return 0;
        let sum = 0;
        for (let j = 0; j < activeBatches.length; j++) {
          const b = activeBatches[j];
          const incoming = latestIncomingByBatchAndStage.get(b.id + '___' + stage);
          if (incoming) {
            sum += (incoming.outputQty || 0);
          } else {
            sum += (b.initialQty || 0);
          }
        }
        return sum;
      });

      // Total WIP = sum of all WIP stages
      const totalWip = stageCounts.reduce((s, v) => s + v, 0);
      const storeAvail = DB.StoreInventory.availableByJmref(p.jmrefNo, p.id);

      return [p.partNo, p.jmrefNo, p.description, ...stageCounts, totalWip, storeAvail];
    }).filter(r => {
      const totalWip = r[3 + wipStages.length];
      const storeAvail = r[3 + wipStages.length + 1];
      return totalWip > 0 || storeAvail > 0;
    });

    if (!dataRows.length) return emptyState('No inventory found. All parts have 0 WIP and Store stock.');

    const wipLen = wipStages.length;
    const theadCols = headers.map((h, i) => {
      let color = '';
      if (i >= 3 && i < 3 + wipLen) color = 'var(--accent-blue)';   // WIP stages
      if (i === 3 + wipLen)         color = 'var(--accent-teal)';   // Total WIP
      if (i === 3 + wipLen + 1)     color = 'var(--accent-green)';  // Store avail
      return `<th${color ? ' style="color:' + color + ';"' : ''}>${h}</th>`;
    }).join('');

    let tbodyRows = dataRows.map(r => {
      const infoCols = `
        <td class="font-semibold text-blue">${r[0]}</td>
        <td><span class="badge badge-teal" style="cursor:pointer;" title="Click to view batches" onclick="ReportsModule.showPartBatches('${r[1]}', '${r[0]}')">${r[1]}</span></td>
        <td class="text-muted">${r[2]}</td>`;

      const stageCols = r.slice(3, 3 + wipLen).map((v) => {
        const cls = v > 0 ? 'font-semibold text-blue' : 'text-muted';
        return `<td class="${cls}">${v > 0 ? formatNum(v) : '—'}</td>`;
      }).join('');

      const totalWip   = r[3 + wipLen];
      const storeAvail = r[3 + wipLen + 1];
      const summaryCols = `
        <td class="font-bold" style="color:var(--accent-teal);">${totalWip > 0 ? formatNum(totalWip) : '—'}</td>
        <td class="font-bold text-success">${storeAvail > 0 ? formatNum(storeAvail) : '—'}</td>`;

      return `<tr>${infoCols}${stageCols}${summaryCols}</tr>`;
    }).join('');

    const totals = Array(wipLen + 2).fill(0);
    dataRows.forEach(r => {
      for (let i = 3; i < r.length; i++) {
        totals[i - 3] += (r[i] || 0);
      }
    });

    const totalRowHtml = `
      <tr class="font-bold text-danger">
        <td colspan="3" style="text-align:right;">TOTAL:</td>
        ${totals.map((t, idx) => {
          let style = '';
          const isTotalWip = idx === wipLen;
          const isStoreAvail = idx === wipLen + 1;
          if (isStoreAvail) style = ' style="color:var(--accent-green);"';
          else if (isTotalWip) style = ' style="color:var(--accent-teal);"';
          return `<td${style}>${t > 0 ? formatNum(t) : '0'}</td>`;
        }).join('')}
      </tr>
    `;
    tbodyRows += totalRowHtml;
    dataRows.push(['', '', 'TOTAL:', ...totals]);

    const html = `
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr>${theadCols}</tr></thead>
          <tbody>${tbodyRows}</tbody>
        </table>
      </div>`;

    return { html, headers, dataRows };
  }

  // ── Render Store Stock Report ──────────────────────────────
  function renderStoreStock(filters) {
    const { jmref } = filters;
    const master = DB.Master.all();
    const batches = DB.Batches.all();
    const parts = DB.StoreInventory.allParts();

    let filtered = parts;
    if (jmref) {
      const q = jmref.toLowerCase();
      filtered = filtered.filter(p => 
        (p.jmrefNo && p.jmrefNo.toLowerCase().includes(q)) ||
        (p.partNo && p.partNo.toLowerCase().includes(q)) ||
        (p.tenDigitNo && p.tenDigitNo.toLowerCase().includes(q)) ||
        (p.description && p.description.toLowerCase().includes(q))
      );
    }

    if (!filtered.length) return emptyState('No store stock records found matching filters.');

    // Calculate summary statistics
    const totalSKUs = filtered.length;
    const totalStock = filtered.reduce((s, p) => s + (p.available || 0), 0);
    const totalValuation = filtered.reduce((s, p) => s + ((p.available || 0) * (p.salePrice || 0)), 0);
    const lowStockCount = filtered.filter(p => (p.available || 0) < 10 && (p.available || 0) > 0).length;
    const outOfStockCount = filtered.filter(p => (p.available || 0) === 0).length;

    // Helper to get FIFO batches for a part (leveraging single-pass precomputation)
    let fifoPrecomputed = null;
    if (typeof StoreModule !== 'undefined' && typeof StoreModule.buildFifoPrecomputed === 'function') {
      try { fifoPrecomputed = StoreModule.buildFifoPrecomputed(); } catch(e) {}
    }

    function getPartStoreBatches(p) {
      if (typeof StoreModule !== 'undefined' && typeof StoreModule.fifoBatches === 'function') {
        return StoreModule.fifoBatches(p.jmrefNo, p.id, fifoPrecomputed);
      }
      const normTarget = String(p.jmrefNo || '').trim().replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
      return batches.filter(b => {
        if (b.status !== 'completed' || b.status === 'missing' || b.isArchived) return false;
        if (b.batchNo && (b.batchNo.includes('-REC-') || b.batchNo.includes('REC'))) return false;
        if (p.id && b.partId === p.id) return true;
        if (b.jmrefNo) {
          const bNorm = String(b.jmrefNo).trim().replace(/^JMREF[\s\-_]*/i, '').replace(/^JM[\s\-_]*/i, '').toUpperCase();
          if (normTarget && (bNorm === normTarget || String(b.jmrefNo).trim().toUpperCase() === String(p.jmrefNo).trim().toUpperCase())) return true;
        }
        return false;
      }).sort((a, b) => (a.completedAt || a.createdAt || '').localeCompare(b.completedAt || b.createdAt || ''));
    }

    const headers = ['#', 'Part No', 'JMREF No', '10 Digit No', 'Description', 'Sale Price (₹)', 'Available Qty (pcs)', 'Valuation (₹)', 'FIFO Batches Breakdown', 'Status'];
    
    const dataRows = [];
    const tableRows = filtered.map((p, idx) => {
      const available = p.available || 0;
      const price = p.salePrice || 0;
      const valuation = available * price;
      const partBatches = getPartStoreBatches(p);
      const batchListStr = partBatches.map(b => {
        const rem = b.remaining !== undefined ? Number(b.remaining) : (b.remainingQty !== undefined ? Number(b.remainingQty) : Number(b.initialQty || 0));
        return `${b.batchNo} (${formatNum(rem)})`;
      }).join(', ');

      const statusText = available === 0 ? 'Out of Stock' : (available < 10 ? 'Low Stock' : 'In Stock');
      let statusBadge = '<span class="badge badge-green">🟢 In Stock</span>';
      if (available === 0) statusBadge = '<span class="badge badge-red">🔴 Out of Stock</span>';
      else if (available < 10) statusBadge = '<span class="badge badge-amber">🟡 Low Stock</span>';

      dataRows.push([
        idx + 1,
        p.partNo || '—',
        p.jmrefNo || '—',
        p.tenDigitNo || '—',
        p.description || '—',
        price,
        available,
        valuation,
        batchListStr || '—',
        statusText
      ]);

      const batchBadges = partBatches.map(b => {
        const rem = b.remaining !== undefined ? Number(b.remaining) : (b.remainingQty !== undefined ? Number(b.remainingQty) : Number(b.initialQty || b.batchQty || 0));
        return `<span class="badge badge-gray" style="font-size:11px; margin:2px 3px 2px 0;"><strong>${b.batchNo}</strong>: <span style="color:var(--accent-green);font-weight:700;">${formatNum(rem)}</span></span>`;
      }).join('') || '<span class="text-muted text-xs">—</span>';

      return `
        <tr>
          <td class="text-muted">${idx + 1}</td>
          <td class="font-semibold text-blue">${p.partNo || '—'}</td>
          <td><span class="badge badge-teal font-semibold">${p.jmrefNo || '—'}</span></td>
          <td class="text-muted text-xs">${p.tenDigitNo || '—'}</td>
          <td class="text-muted text-sm" style="max-width:200px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${p.description || ''}">${p.description || '—'}</td>
          <td style="text-align:right;">₹${price.toFixed(2)}</td>
          <td style="text-align:right; font-weight:700;" class="${available === 0 ? 'text-danger' : (available < 10 ? 'text-amber' : 'text-success')}">${formatNum(available)}</td>
          <td style="text-align:right; font-weight:700; color:var(--accent-teal);">₹${Number(valuation).toLocaleString('en-IN', {maximumFractionDigits:2})}</td>
          <td><div style="display:flex; flex-wrap:wrap; max-width:350px;">${batchBadges}</div></td>
          <td>${statusBadge}</td>
        </tr>`;
    }).join('');

    dataRows.push(['', '', 'TOTAL', '', '', '', totalStock, totalValuation, '', '']);

    const html = `
      <!-- Store Stock KPI Cards -->
      <div class="stats-grid mb-6" style="grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 14px;">
        <div class="stat-card blue">
          <div class="stat-label">Total SKUs in Store</div>
          <div class="stat-value blue">${formatNum(totalSKUs)}</div>
          <div class="text-xs text-muted mt-1">Finished Goods Catalog</div>
        </div>
        <div class="stat-card green">
          <div class="stat-label">Total Available Stock</div>
          <div class="stat-value green">${formatNum(totalStock)}</div>
          <div class="text-xs text-success font-semibold mt-1">Ready for Dispatch</div>
        </div>
        <div class="stat-card teal">
          <div class="stat-label">Total Store Valuation</div>
          <div class="stat-value teal" style="font-size:20px;">₹${Number(totalValuation).toLocaleString('en-IN', {maximumFractionDigits:2})}</div>
          <div class="text-xs text-muted mt-1">Based on Master Sale Prices</div>
        </div>
        <div class="stat-card amber">
          <div class="stat-label">Low Stock SKUs (&lt; 10)</div>
          <div class="stat-value amber">${formatNum(lowStockCount)}</div>
          <div class="text-xs font-semibold mt-1" style="color:var(--accent-amber);">Replenishment Alert</div>
        </div>
        <div class="stat-card red">
          <div class="stat-label">Out of Stock SKUs</div>
          <div class="stat-value red">${formatNum(outOfStockCount)}</div>
          <div class="text-xs text-danger font-semibold mt-1">Zero Store Balance</div>
        </div>
      </div>

      <!-- Store Stock Table -->
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Part No</th>
              <th>JMREF No</th>
              <th>10 Digit No</th>
              <th>Description</th>
              <th style="text-align:right;">Sale Price</th>
              <th style="text-align:right;">Available Qty</th>
              <th style="text-align:right;">Total Valuation (₹)</th>
              <th>FIFO Batches in Store</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${tableRows}
            <tr class="font-bold text-success" style="background:rgba(16,185,129,0.06); border-top:2px solid var(--border);">
              <td colspan="5" style="text-align:right; font-weight:800;">GRAND TOTAL:</td>
              <td></td>
              <td style="text-align:right; font-weight:800; font-size:14px;">${formatNum(totalStock)} pcs</td>
              <td style="text-align:right; font-weight:800; font-size:14px; color:var(--accent-teal);">₹${Number(totalValuation).toLocaleString('en-IN', {maximumFractionDigits:2})}</td>
              <td colspan="2"></td>
            </tr>
          </tbody>
        </table>
      </div>`;

    return { html, headers, dataRows };
  }

  // ── Render Report 2: Sales ─────────────────────────────────
  function renderSales(filters) {
    const { from, to, jmref } = filters;
    let sales = DB.Sales.all().filter(s => {
      const n = String(s.notes || '').toLowerCase();
      return !n.includes('direct store stock reconciliation') && !n.includes('stock reconciliation');
    });
    if (jmref) sales = sales.filter(s => s.jmrefNo?.toLowerCase().includes(jmref.toLowerCase()));
    sales = filterByDateRange(sales, 'saleDate', from, to);
    if (!sales.length) return emptyState();

    const master = DB.Master.all();
    const headers = ['#', 'JMREF No', 'Part No', 'Description', 'Qty Sold', 'Sale Price', 'Total Value', 'Sale Date', 'Notes'];
    
    const dataRows = sales.sort((a,b)=>b.saleDate.localeCompare(a.saleDate)).map((s, i) => {
      const part = master.find(m => m.jmrefNo === s.jmrefNo) || {};
      const price = s.salePrice !== undefined && s.salePrice !== null ? s.salePrice : (part.salePrice || 0);
      const totalVal = price * s.qty;
      return [
        i+1, 
        s.jmrefNo, 
        part.partNo||'', 
        part.description||'', 
        s.qty, 
        price, 
        totalVal, 
        s.saleDate, 
        s.notes||''
      ];
    });

    const totalQty = dataRows.reduce((sum, r) => sum + (r[4]||0), 0);
    const totalValAll = dataRows.reduce((sum, r) => sum + (r[6]||0), 0);
    dataRows.push(['', '', '', 'TOTAL', totalQty, '', totalValAll, '', '']);

    const htmlRows = dataRows.map((r, i) => {
      const isTotal = i === dataRows.length - 1;
      const rowCls = isTotal ? 'font-bold' : '';
      if (isTotal) {
        return `<tr class="${rowCls}">
          <td></td><td></td><td></td><td>TOTAL</td>
          <td class="font-bold">${formatNum(r[4])}</td>
          <td></td>
          <td class="font-bold text-success">₹${formatNum(r[6])}</td>
          <td></td><td></td>
        </tr>`;
      }
      return `<tr class="${rowCls}">
        <td class="text-muted">${r[0]}</td>
        <td><span class="badge badge-teal">${r[1]}</span></td>
        <td class="font-semibold text-blue">${r[2]}</td>
        <td class="text-muted">${r[3]}</td>
        <td class="font-semibold">${formatNum(r[4])}</td>
        <td>₹${formatNum(r[5])}</td>
        <td class="font-bold text-success">₹${formatNum(r[6])}</td>
        <td>${r[7]}</td>
        <td class="text-muted text-sm">${r[8]}</td>
      </tr>`;
    }).join('');

    const html = `<div class="table-wrap"><table class="data-table">
      <thead><tr>${headers.map(th).join('')}</tr></thead>
      <tbody>${htmlRows}</tbody>
    </table></div>`;
    
    return { html, headers, dataRows };
  }

  // ── Render Report 3: Production ────────────────────────────
  function renderProduction(filters) {
    const { from, to, jmref, operatorId, prodType } = filters;
    const allBatches = (typeof DB !== 'undefined' && DB.Batches ? DB.Batches.all() : []);
    const prodRecs = (typeof DB !== 'undefined' && DB.ProductionRecords ? DB.ProductionRecords.all() : []);
    const stageRecs = (typeof DB !== 'undefined' && DB.StageRecords ? DB.StageRecords.all() : []);

    const seenBatchIds = new Set();
    let records = [];

    prodRecs.forEach(r => {
      const batch = allBatches.find(b => b.id === r.batchId) || {};
      if (batch.isArchived) return;
      if (batch.id) seenBatchIds.add(batch.id);

      const prodDate = (r.productionDate || r.date || batch.productionDate || r.createdAt || batch.createdAt || '').slice(0, 10);
      let qty = Number(batch.initialQty !== undefined && batch.initialQty !== null ? batch.initialQty : (r.quantity || r.qty || 0));
      if (!qty && batch.id) {
        const sr = stageRecs.find(s => s.batchId === batch.id && s.stage === 'production');
        if (sr) qty = Number(sr.outputQty || sr.inputQty || 0);
      }

      records.push({
        ...r,
        _batch: batch,
        _prodDate: prodDate,
        _qty: qty,
        _lifts: Number(r.noOfLifts !== undefined && r.noOfLifts !== null ? r.noOfLifts : (batch.lifts || 0))
      });
    });

    // Include batches without separate production records (e.g. subcontractor batches)
    allBatches.forEach(b => {
      if (b.isArchived || seenBatchIds.has(b.id)) return;
      if (b.isReprocess || b.isStockUpload || (b.batchNo && (b.batchNo.includes('-REP') || b.batchNo.includes('-LREP') || b.batchNo.includes('-REC-')))) return;

      const prodDate = (b.productionDate || b.createdAt || '').slice(0, 10);
      let qty = Number(b.initialQty || 0);
      if (!qty) {
        const sr = stageRecs.find(s => s.batchId === b.id && s.stage === 'production');
        if (sr) qty = Number(sr.outputQty || sr.inputQty || 0);
      }

      records.push({
        id: b.id,
        batchId: b.id,
        operatorId: b.operatorId || null,
        operatorName: b.operatorName || '',
        pressNo: b.pressNo || '',
        noOfLifts: b.lifts || 0,
        _batch: b,
        _prodDate: prodDate,
        _qty: qty,
        _lifts: Number(b.lifts || 0)
      });
    });

    // Filter by jmref / partNo / batchNo
    if (jmref) {
      const q = jmref.toLowerCase();
      records = records.filter(r =>
        (r._batch.jmrefNo || '').toLowerCase().includes(q) ||
        (r._batch.partNo || '').toLowerCase().includes(q) ||
        (r._batch.batchNo || '').toLowerCase().includes(q)
      );
    }

    // Filter by production date range
    if (from) records = records.filter(r => r._prodDate >= from);
    if (to)   records = records.filter(r => r._prodDate <= to);

    if (operatorId) records = records.filter(r => r.operatorId === operatorId || r._batch.operatorId === operatorId);

    // Filter by production type (In House vs Subcontractor)
    if (prodType) {
      records = records.filter(r => {
        const bType = r._batch.productionType || (r._batch.subcontractorId ? 'subcontractor' : 'inhouse');
        return bType === prodType;
      });
    }

    if (!records.length) return emptyState('No production records found matching the selected filters.');

    // Sort by production date ascending (oldest first)
    records.sort((a, b) => (a._prodDate || '').localeCompare(b._prodDate || ''));

    const operators = (typeof DB !== 'undefined' && DB.Operators ? DB.Operators.all() : []);
    const subcontractors = (typeof DB !== 'undefined' && DB.Subcontractors ? DB.Subcontractors.all() : []);
    const users = (typeof DB !== 'undefined' && DB.Users ? DB.Users.all() : []);

    const headers = ['#', 'Production Date', 'Batch No', 'JMREF', 'Part No', 'Operator', 'Subcontractor Name', 'Press No', 'No. of Lifts', 'Quantity (Pcs)', 'Prod Type'];

    const totalLifts = records.reduce((s, r) => s + (r._lifts || 0), 0);
    const totalQty = records.reduce((s, r) => s + (r._qty || 0), 0);

    const dataRows = records.map((r, i) => {
      const batch = r._batch || {};
      const op = operators.find(o => o.id === (r.operatorId || batch.operatorId)) ||
                 users.find(u => u.id === (r.operatorId || batch.operatorId)) || {};
      const sub = subcontractors.find(s => s.id === batch.subcontractorId) || {};
      const isSub = (batch.productionType === 'subcontractor' || !!batch.subcontractorId);
      const typeStr = isSub ? 'Subcontractor' : 'In House';
      const subName = (sub.name && sub.name !== '-') ? sub.name : (isSub ? 'Subcontractor' : '—');
      const opName = op.name || r.operatorName || (isSub ? '—' : '-');

      return [
        i + 1,
        r._prodDate || '—',
        batch.batchNo || '—',
        batch.jmrefNo || '—',
        batch.partNo || '—',
        opName,
        subName,
        r.pressNo || batch.pressNo || '—',
        r._lifts || 0,
        r._qty || 0,
        typeStr
      ];
    });

    const summaryRow = ['', '', '', '', '', '', '', 'TOTAL:', totalLifts, totalQty, ''];
    dataRows.push(summaryRow);

    const statCards = `
      <div style="display:flex; gap:16px; margin-bottom: 20px; flex-wrap:wrap;">
        <div class="stat-card blue" style="flex:1; min-width: 140px;">
          <div class="stat-label">Total Batches</div>
          <div class="stat-value blue">${formatNum(records.length)}</div>
        </div>
        <div class="stat-card green" style="flex:1.2; min-width: 180px; border-color: rgba(16, 185, 129, 0.4); background: rgba(16, 185, 129, 0.05);">
          <div class="stat-label" style="color:var(--accent-green); font-weight:700;">Total Production Quantity</div>
          <div class="stat-value text-success" style="font-size:24px;">${formatNum(totalQty)} pcs</div>
        </div>
        <div class="stat-card teal" style="flex:1; min-width: 140px;">
          <div class="stat-label">Total Lifts</div>
          <div class="stat-value teal">${formatNum(totalLifts)}</div>
        </div>
      </div>
    `;

    const htmlRows = records.map((r, i) => {
      const batch = r._batch || {};
      const op = operators.find(o => o.id === (r.operatorId || batch.operatorId)) ||
                 users.find(u => u.id === (r.operatorId || batch.operatorId)) || {};
      const sub = subcontractors.find(s => s.id === batch.subcontractorId) || {};
      const isSub = (batch.productionType === 'subcontractor' || !!batch.subcontractorId);
      const typeStr = isSub ? 'Subcontractor' : 'In House';
      const subName = (sub.name && sub.name !== '-') ? sub.name : (isSub ? 'Subcontractor' : '—');
      const opName = op.name || r.operatorName || (isSub ? '—' : '-');

      return `
        <tr>
          <td>${i + 1}</td>
          <td>${r._prodDate || '—'}</td>
          <td class="font-semibold text-blue">${batch.batchNo || '—'}</td>
          <td><span class="badge badge-teal">${batch.jmrefNo || '—'}</span></td>
          <td>${batch.partNo || '—'}</td>
          <td>${opName}</td>
          <td>${subName}</td>
          <td>${r.pressNo || batch.pressNo || '—'}</td>
          <td>${formatNum(r._lifts || 0)}</td>
          <td class="font-bold text-success">${formatNum(r._qty || 0)}</td>
          <td><span class="badge ${isSub ? 'badge-amber' : 'badge-blue'}">${typeStr}</span></td>
        </tr>`;
    }).join('');

    const totalRowHtml = `
      <tr class="font-bold text-primary" style="border-top: 2px solid var(--border); background: rgba(255,255,255,0.02);">
        <td colspan="8" style="text-align: right; font-weight: bold;">TOTAL:</td>
        <td style="font-weight: bold;">${formatNum(totalLifts)}</td>
        <td class="text-success font-bold" style="font-size: 14px;">${formatNum(totalQty)}</td>
        <td></td>
      </tr>`;

    const html = `
      ${statCards}
      <div class="table-wrap"><table class="data-table">
        <thead><tr>${headers.map(th).join('')}</tr></thead>
        <tbody>${htmlRows}${totalRowHtml}</tbody>
      </table></div>`;

    return { html, headers, dataRows };
  }

  function renderWaitingVisualReport(filters) {
    const { from, to, jmref } = filters;
    const batches = DB.Batches.all();
    const stageRecords = DB.StageRecords.all();
    
    // Find all batches currently in waiting-visual OR that historically have a stage record for it.
    const targetBatchIds = new Set(
      batches.filter(b => b.currentStage === 'waiting-visual' && b.status !== 'missing' && !b.isArchived).map(b => b.id)
    );
    stageRecords.filter(r => r.stage === 'waiting-visual').forEach(r => targetBatchIds.add(r.batchId));
    
    let filtered = Array.from(targetBatchIds).map(id => DB.Batches.find(id)).filter(b => b && b.status !== 'missing' && !b.isArchived);
    
    if (jmref) {
      const q = jmref.toLowerCase();
      filtered = filtered.filter(b => 
        (b.batchNo || '').toLowerCase().includes(q) || 
        (b.jmrefNo || '').toLowerCase().includes(q) ||
        (b.partNo || '').toLowerCase().includes(q)
      );
    }
    
    // Filter by date range (using production date)
    filtered = filtered.filter(b => {
      const dateStr = b.productionDate || b.createdAt || '';
      const d = dateStr.slice(0, 10);
      if (from && d < from) return false;
      if (to && d > to) return false;
      return true;
    });
    
    if (!filtered.length) return emptyState();
    
    const headers = ['#', 'Batch No', 'JMREF No', 'Part No', 'Allocated Qty', 'Rack No', 'Location', 'Box No', 'Additional Details', 'Production Date', 'Stage Entry Date', 'Current Stage'];
    
    const dataRows = filtered.map((b, i) => {
      const recs = stageRecords.filter(r => r.batchId === b.id && r.movedTo === 'waiting-visual');
      const qty = recs.length ? (recs[recs.length - 1].outputQty || 0) : (b.initialQty || 0);
      const entryDateStr = recs.length ? (recs[recs.length - 1].date || recs[recs.length - 1].createdAt || '') : (b.createdAt || '');
      const prodDateStr = b.productionDate || b.createdAt || '';
      
      return [
        i + 1,
        b.batchNo || '',
        b.jmrefNo || '',
        b.partNo || '',
        qty,
        b.rackNo || '—',
        b.rackLocation || '—',
        b.boxNo || '—',
        b.rackNotes || '—',
        prodDateStr.slice(0, 10),
        entryDateStr.slice(0, 10),
        STAGE_LABELS[b.currentStage] || b.currentStage
      ];
    });
    
    const htmlRows = filtered.map((b, i) => {
      const recs = stageRecords.filter(r => r.batchId === b.id && r.movedTo === 'waiting-visual');
      const qty = recs.length ? (recs[recs.length - 1].outputQty || 0) : (b.initialQty || 0);
      const entryDateStr = recs.length ? (recs[recs.length - 1].date || recs[recs.length - 1].createdAt || '') : (b.createdAt || '');
      const prodDateStr = b.productionDate || b.createdAt || '';
      
      return `
        <tr>
          <td>${i + 1}</td>
          <td class="font-semibold text-blue">${b.batchNo}</td>
          <td><span class="badge badge-teal">${b.jmrefNo}</span></td>
          <td class="font-semibold">${b.partNo}</td>
          <td class="font-bold">${formatNum(qty)}</td>
          <td><span class="badge badge-blue">${b.rackNo || '—'}</span></td>
          <td><strong>${b.rackLocation || '—'}</strong></td>
          <td>${b.boxNo || '—'}</td>
          <td class="text-sm text-muted">${b.rackNotes || '—'}</td>
          <td>${formatDate(prodDateStr.slice(0,10))}</td>
          <td>${formatDate(entryDateStr.slice(0,10))}</td>
          <td><span class="stage-chip ${b.currentStage}">${STAGE_LABELS[b.currentStage] || b.currentStage}</span></td>
        </tr>`;
    }).join('');

    const totalAllocated = filtered.reduce((sum, b) => {
      const recs = stageRecords.filter(r => r.batchId === b.id && r.movedTo === 'waiting-visual');
      const qty = recs.length ? (recs[recs.length - 1].outputQty || 0) : (b.initialQty || 0);
      return sum + qty;
    }, 0);

    const totalRowHtml = `
      <tr class="font-bold text-danger">
        <td colspan="4" style="text-align:right;">TOTAL:</td>
        <td>${formatNum(totalAllocated)}</td>
        <td colspan="7"></td>
      </tr>
    `;
    const finalHtmlRows = htmlRows + totalRowHtml;
    dataRows.push(['', '', '', 'TOTAL:', totalAllocated, '', '', '', '', '', '', '']);
    
    const html = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Batch No</th>
              <th>JMREF No</th>
              <th>Part No</th>
              <th>Allocated Qty</th>
              <th>Rack No</th>
              <th>Location</th>
              <th>Box No</th>
              <th>Additional Details</th>
              <th>Production Date</th>
              <th>Stage Entry Date</th>
              <th>Current Stage</th>
            </tr>
          </thead>
          <tbody>
            ${finalHtmlRows}
          </tbody>
        </table>
      </div>`;
      
    return { html, headers, dataRows };
  }

  function resolveStageRecordVendorId(r, stageOverride, dcBatchDeptMap = null) {
    if (!r) return '';
    if (r.vendorId) return r.vendorId;
    const targetStage = stageOverride || r.stage;
    if (!targetStage || !r.batchId) return '';

    const rTime = r.createdAt || r.date || '';
    const batchRecs = (typeof DB !== 'undefined' && DB.StageRecords && typeof DB.StageRecords.byBatch === 'function')
      ? [...DB.StageRecords.byBatch(r.batchId)]
      : (typeof DB !== 'undefined' && DB.StageRecords ? DB.StageRecords.all().filter(sr => sr && sr.batchId === r.batchId) : []);

    if (batchRecs.length > 0) {
      batchRecs.sort((a, b) => ((a.createdAt || a.date || '').localeCompare(b.createdAt || b.date || '')) || (a.id || '').localeCompare(b.id || ''));
      let matchedVendorId = '';
      for (let i = 0; i < batchRecs.length; i++) {
        const sr = batchRecs[i];
        if (!sr || sr.id === r.id) continue;
        const srTime = sr.createdAt || sr.date || '';
        if (rTime && srTime && srTime.localeCompare(rTime) > 0) break;
        if (sr.movedTo === targetStage && sr.vendorId) {
          matchedVendorId = sr.vendorId;
        }
      }
      if (matchedVendorId) return matchedVendorId;
    }

    if (dcBatchDeptMap) {
      const dcVendorId = dcBatchDeptMap.get(`${r.batchId}|${targetStage}`);
      if (dcVendorId) return dcVendorId;
    }

    const batch = (typeof DB !== 'undefined' && DB.Batches) ? DB.Batches.find(r.batchId) : null;
    if (batch && batch.currentStage === targetStage && batch.vendorId) {
      return batch.vendorId;
    }
    return '';
  }

  function buildDcBatchDeptVendorMap() {
    const map = new Map();
    if (typeof DB === 'undefined' || !DB.DeliveryChallans) return map;
    const dcs = DB.DeliveryChallans.all();
    for (let i = 0; i < dcs.length; i++) {
      const dc = dcs[i];
      if (!dc || !dc.vendorId || !dc.department || !Array.isArray(dc.batches)) continue;
      for (let j = 0; j < dc.batches.length; j++) {
        const item = dc.batches[j];
        const bid = item && (item.batchId || item.id);
        if (bid) map.set(`${bid}|${dc.department}`, dc.vendorId);
      }
    }
    return map;
  }

  // ── Generic Stage Loss Report ──────────────────────────────
  function renderStageLoss(stage, filters, extraCols=[]) {
    const { from, to, jmref, vendorId, rejectionRate, prodType } = filters;
    let records = DB.StageRecords.all().filter(r => r.stage === stage);
    if (stage === 'visual') {
      records = records.filter(r => r.inspectorName);
    }
    const dcBatchDeptMap = extraCols.includes('Vendor') || vendorId ? buildDcBatchDeptVendorMap() : null;
    
    if (prodType) {
      records = records.filter(r => {
        const batch = DB.Batches.find(r.batchId) || {};
        const bType = batch.productionType || (batch.subcontractorId ? 'subcontractor' : 'inhouse');
        if (prodType === 'inhouse') return bType === 'inhouse';
        if (prodType === 'subcontractor') return bType === 'subcontractor';
        return true;
      });
    }

    if (vendorId) {
      records = records.filter(r => resolveStageRecordVendorId(r, stage, dcBatchDeptMap) === vendorId);
    }
    
    if (jmref) {
      const q = jmref.toLowerCase();
      records = records.filter(r => {
        const batch = DB.Batches.find(r.batchId) || {};
        return (batch.jmrefNo || '').toLowerCase().includes(q) ||
               (batch.batchNo || '').toLowerCase().includes(q) ||
               (batch.partNo || '').toLowerCase().includes(q);
      });
    }

    if (rejectionRate) {
      records = records.filter(r => {
        const input = Number(r.inputQty || 0);
        const loss = Number(r.lossQty || 0);
        const reprocess = Number(r.reprocessQty || 0);
        const output = Number(r.outputQty || 0);

        // Total non-conforming defect units (either scrapped loss or sent for reprocessing)
        const totalDefects = Math.max(loss + reprocess, Math.max(0, input - output));
        const pct = input > 0 ? (totalDefects / input) * 100 : 0;

        if (rejectionRate === 'zero') {
          // Strict 0% rejection: zero loss, zero reprocessed, output equals input, and input > 0
          return totalDefects === 0 && loss === 0 && reprocess === 0 && output >= input && input > 0;
        } else if (rejectionRate === '10') {
          return pct >= 10;
        } else if (rejectionRate === '20') {
          return pct >= 20;
        } else if (rejectionRate === '30') {
          return pct >= 30;
        } else if (rejectionRate === '50') {
          return pct >= 50;
        }
        return true;
      });
    }
    
    records = filterByDateRange(records, 'date', from, to);
    if (!records.length) return emptyState('No records found for the selected rejection and date filters.');

    // Deduplicate by batch: if a batch has duplicate stage movement records, show the latest movement alone
    records.sort((a, b) => {
      const timeA = a.createdAt ? new Date(a.createdAt).getTime() : (a.date ? new Date(a.date).getTime() : 0);
      const timeB = b.createdAt ? new Date(b.createdAt).getTime() : (b.date ? new Date(b.date).getTime() : 0);
      if (timeA !== timeB && !isNaN(timeA) && !isNaN(timeB)) return timeA - timeB;
      const strA = a.createdAt || a.date || '';
      const strB = b.createdAt || b.date || '';
      return strA.localeCompare(strB) || (a.id || '').localeCompare(b.id || '');
    });

    const latestByBatch = new Map();
    const nonBatchRecords = [];
    records.forEach(r => {
      let key = r.batchId || (r.batchNo && !isRawId(r.batchNo) ? String(r.batchNo).trim() : null);
      if (!key) {
        const details = resolveBatchDetails(r);
        if (details && details.batch && details.batch.id) {
          key = details.batch.id;
        } else if (details && details.batchNo && details.batchNo !== '—') {
          key = details.batchNo;
        }
      }
      if (key) {
        latestByBatch.set(key, r);
      } else {
        nonBatchRecords.push(r);
      }
    });
    records = [...latestByBatch.values(), ...nonBatchRecords];

    // Re-sort chronologically (oldest to newest) so that cumulative data reads naturally
    records.sort((a, b) => {
      const dateA = a.createdAt || a.date || '';
      const dateB = b.createdAt || b.date || '';
      return dateA.localeCompare(dateB);
    });

    const master = (typeof DB !== 'undefined' && DB.Master ? DB.Master.all() : []);
    const headers = ['#','Batch No','JMREF','Part No','Input Qty','Output Qty','Loss Qty','Loss Value (₹)','% Loss / Defect','Date', ...extraCols];
    let totalLossValue = 0;

    const dataRows = records.map((r, i) => {
      const details = resolveBatchDetails(r);
      const displayBatchNo = details.batchNo.replace(/<[^>]*>/g, ''); // Plain text for export
      const displayJmref = details.jmrefNo;
      const displayPartNo = details.partNo;

      const part = master.find(m => 
        (details.batch && details.batch.partId && m.id === details.batch.partId) ||
        (details.jmrefNo && m.jmrefNo && m.jmrefNo.toLowerCase() === details.jmrefNo.toLowerCase()) ||
        (details.partNo && m.partNo && m.partNo.toLowerCase() === details.partNo.toLowerCase())
      ) || {};
      const unitPrice = Number(part.salePrice !== undefined && part.salePrice !== null ? part.salePrice : (part.standardCost || 0));

      const extra = extraCols.map(col => {
        if (col === 'Inspector') return r.inspectorName || '-';
        if (col === 'Reprocess Qty') return r.reprocessQty || 0;
        if (col === 'Recheck #') return r.iterationNo || '-';
        if (col === 'Vendor') {
          const effVendorId = resolveStageRecordVendorId(r, stage, dcBatchDeptMap);
          if (effVendorId) {
            const v = DB.Vendors.find(effVendorId);
            return v ? v.name : '—';
          }
          return 'In House';
        }
        return '-';
      });
      const input = r.inputQty || 0;
      const loss = r.lossQty || 0;
      const lossVal = loss * unitPrice;
      totalLossValue += lossVal;
      const reprocess = r.reprocessQty || 0;
      const totalDefects = Math.max(loss + reprocess, Math.max(0, input - (r.outputQty || 0)));
      const pct = input ? ((totalDefects / input) * 100).toFixed(1) + '%' : '0.0%';
      return [i+1, displayBatchNo, displayJmref, displayPartNo, input, r.outputQty||'', loss, Math.round(lossVal), pct, (r.date||'').slice(0,10), ...extra];
    });

    const totalLoss = records.reduce((s, r) => s + (r.lossQty||0), 0);
    const totalReprocess = records.reduce((s, r) => s + (r.reprocessQty||0), 0);
    const totalInput = records.reduce((s, r) => s + (r.inputQty || 0), 0);
    const totalOutput = records.reduce((s, r) => s + (r.outputQty || 0), 0);
    const totalDefects = Math.max(totalLoss + totalReprocess, Math.max(0, totalInput - totalOutput));
    const totalPct = totalInput ? ((totalDefects / totalInput) * 100).toFixed(1) + '%' : '0.0%';
    
    const summaryExtra = extraCols.map(col => {
      if (col === 'Reprocess Qty') return totalReprocess;
      return '';
    });
    const summaryRow = ['', '', '', 'TOTAL:', totalInput, totalOutput, totalLoss, Math.round(totalLossValue), totalPct, '', ...summaryExtra];
    dataRows.push(summaryRow);

    const htmlRows = records.map((r, i) => {
      const details = resolveBatchDetails(r);
      const displayBatchNo = details.batchNo;
      const displayJmref = details.jmrefNo;
      const displayPartNo = details.partNo;

      const part = master.find(m => 
        (details.batch && details.batch.partId && m.id === details.batch.partId) ||
        (details.jmrefNo && m.jmrefNo && m.jmrefNo.toLowerCase() === details.jmrefNo.toLowerCase()) ||
        (details.partNo && m.partNo && m.partNo.toLowerCase() === details.partNo.toLowerCase())
      ) || {};
      const unitPrice = Number(part.salePrice !== undefined && part.salePrice !== null ? part.salePrice : (part.standardCost || 0));

      const input = r.inputQty || 0;
      const loss = r.lossQty || 0;
      const lossVal = loss * unitPrice;
      const reprocess = r.reprocessQty || 0;
      const totalDefects = Math.max(loss + reprocess, Math.max(0, input - (r.outputQty || 0)));
      const pctNum = input ? (totalDefects / input) * 100 : 0;
      const pctStr = pctNum.toFixed(1) + '%';
      
      let badgeClass = 'badge-green';
      if (pctNum >= 50) badgeClass = 'badge-red font-bold';
      else if (pctNum >= 30) badgeClass = 'badge-red';
      else if (pctNum >= 20) badgeClass = 'badge-amber';
      else if (pctNum >= 10) badgeClass = 'badge-amber';
      else if (pctNum > 0) badgeClass = 'badge-blue';

      const extraTd = extraCols.map(col => {
        if (col === 'Inspector') return `<td>${r.inspectorName || '-'}</td>`;
        if (col === 'Reprocess Qty') return `<td class="${(r.reprocessQty || 0) > 0 ? 'text-warning font-semibold' : 'text-muted'}">${formatNum(r.reprocessQty || 0)}</td>`;
        if (col === 'Recheck #') return `<td>${r.iterationNo || '-'}</td>`;
        if (col === 'Vendor') {
          const effVendorId = resolveStageRecordVendorId(r, stage, dcBatchDeptMap);
          if (effVendorId) {
            const v = DB.Vendors.find(effVendorId);
            return `<td>${v ? v.name : '—'}</td>`;
          }
          return `<td>In House</td>`;
        }
        return `<td>-</td>`;
      }).join('');

      return `
        <tr>
          <td>${i + 1}</td>
          <td class="font-semibold text-blue">${displayBatchNo}</td>
          <td><span class="badge badge-teal">${displayJmref}</span></td>
          <td>${displayPartNo}</td>
          <td>${formatNum(input)}</td>
          <td class="font-semibold text-success">${formatNum(r.outputQty || 0)}</td>
          <td class="${loss > 0 ? 'text-danger font-semibold' : 'text-muted'}">${formatNum(loss)}</td>
          <td class="${lossVal > 0 ? 'text-danger font-semibold' : 'text-muted'}">${lossVal > 0 ? '₹' + formatNum(Math.round(lossVal)) : '—'}</td>
          <td><span class="badge ${badgeClass}">${pctStr}</span></td>
          <td class="text-sm text-muted">${(r.date || '').slice(0, 10)}</td>
          ${extraTd}
        </tr>`;
    }).join('');

    const totalRowHtml = `
      <tr class="font-bold text-danger">
        <td colspan="4" style="text-align:right;">TOTAL:</td>
        <td>${formatNum(totalInput)}</td>
        <td>${formatNum(totalOutput)}</td>
        <td>${formatNum(totalLoss)}</td>
        <td>₹${formatNum(Math.round(totalLossValue))}</td>
        <td>${totalPct}</td>
        <td></td>
        ${extraCols.map(col => col === 'Reprocess Qty' ? `<td class="text-warning font-bold">${formatNum(totalReprocess)}</td>` : '<td></td>').join('')}
      </tr>`;

    const html = `<div class="table-wrap"><table class="data-table">
      <thead><tr>${headers.map(th).join('')}</tr></thead>
      <tbody>${htmlRows}${totalRowHtml}</tbody>
    </table></div>`;
    return { html, headers, dataRows };
  }

  // ── Render Report: Reprocessed Items ─────────────────────
  function renderReprocess(filters) {
    const { from, to, jmref, reprocessDestination, childStatus } = filters;
    let recs = DB.StageRecords.all().filter(r => (r.reprocessQty || 0) > 0);
    
    if (reprocessDestination) {
      recs = recs.filter(r => r.reprocessDestination === reprocessDestination);
    }

    if (childStatus) {
      recs = recs.filter(r => {
        const parentBatch = DB.Batches.find(r.batchId) || {};
        let childBatch = DB.Batches.all().find(b => b.parentBatchId === r.batchId);
        if (!childBatch && parentBatch.batchNo) {
          childBatch = DB.Batches.all().find(b => b.batchNo && b.batchNo.startsWith(parentBatch.batchNo + '-REP'));
        }
        return childBatch && childBatch.status === childStatus;
      });
    }
    
    if (jmref) {
      const q = jmref.toLowerCase();
      recs = recs.filter(r => {
        const b = DB.Batches.find(r.batchId) || {};
        return (b.batchNo || '').toLowerCase().includes(q) || 
               (b.jmrefNo || '').toLowerCase().includes(q) ||
               (b.partNo || '').toLowerCase().includes(q);
      });
    }

    recs = filterByDateRange(recs, 'date', from, to);
    if (!recs.length) return emptyState('No reprocessed items found matching the selected filters.');

    // Sort chronologically (oldest to newest)
    recs.sort((a, b) => {
      const dateA = a.createdAt || a.date || '';
      const dateB = b.createdAt || b.date || '';
      return dateA.localeCompare(dateB);
    });

    const headers = ['#', 'Parent Batch No', 'Child Batch No', 'Child Status', 'Child Current Stage', 'JMREF No', 'Part No', 'Reprocess Qty', 'Reprocess Destination', 'Processed By', 'Date'];
    const users = DB.Users.all();
    const stageLabelMap = {
      cryogenic: 'Cryogenic',
      trimming: 'Trimming',
      deflashing: 'Manual DE Flashing (Flash Removal)'
    };
    
    const dataRows = recs.map((r, i) => {
      const parentBatch = DB.Batches.find(r.batchId) || {};
      const parentBatchNo = parentBatch.batchNo || '—';
      
      let childBatch = DB.Batches.all().find(b => b.parentBatchId === r.batchId);
      if (!childBatch && parentBatch.batchNo) {
        childBatch = DB.Batches.all().find(b => b.batchNo && b.batchNo.startsWith(parentBatch.batchNo + '-REP'));
      }
      const childBatchNo = childBatch ? childBatch.batchNo : '—';
      const childStatusLabel = childBatch ? (childBatch.status.charAt(0).toUpperCase() + childBatch.status.slice(1)) : '—';
      const childStageLabel = childBatch ? (STAGE_LABELS[childBatch.currentStage] || childBatch.currentStage) : '—';

      const user = users.find(u => u.id === r.recordedBy) || {};
      const destLabel = stageLabelMap[r.reprocessDestination] || r.reprocessDestination || '—';
      const dateStr = r.date ? formatDate(r.date) : '—';
      return [
        i + 1,
        parentBatchNo,
        childBatchNo,
        childStatusLabel,
        childStageLabel,
        parentBatch.jmrefNo || '—',
        parentBatch.partNo || '—',
        r.reprocessQty || 0,
        destLabel,
        user.name || '—',
        dateStr
      ];
    });

    const totalReprocessQty = recs.reduce((s, r) => s + (r.reprocessQty || 0), 0);
    const summaryRow = ['', '', '', '', '', '', 'TOTAL:', totalReprocessQty, '', '', ''];
    dataRows.push(summaryRow);

    const htmlRows = recs.map((r, i) => {
      const parentBatch = DB.Batches.find(r.batchId) || {};
      const parentBatchNo = parentBatch.batchNo || '—';
      
      let childBatch = DB.Batches.all().find(b => b.parentBatchId === r.batchId);
      if (!childBatch && parentBatch.batchNo) {
        childBatch = DB.Batches.all().find(b => b.batchNo && b.batchNo.startsWith(parentBatch.batchNo + '-REP'));
      }
      const childBatchNo = childBatch ? childBatch.batchNo : '—';
      const childStatusLabel = childBatch ? (childBatch.status.charAt(0).toUpperCase() + childBatch.status.slice(1)) : '—';
      const childStageLabel = childBatch ? (STAGE_LABELS[childBatch.currentStage] || childBatch.currentStage) : '—';

      let statusBadge = 'badge-secondary';
      if (childBatch) {
        if (childBatch.status === 'active') statusBadge = 'badge-blue';
        else if (childBatch.status === 'completed') statusBadge = 'badge-success';
        else if (childBatch.status === 'rejected') statusBadge = 'badge-danger';
      }

      const user = users.find(u => u.id === r.recordedBy) || {};
      const dest = r.reprocessDestination;
      const destLabel = stageLabelMap[dest] || dest || '—';
      let destBadge = 'badge-blue';
      if (dest === 'trimming') destBadge = 'badge-amber';
      else if (dest === 'deflashing') destBadge = 'badge-purple';

      return `
        <tr>
          <td>${i + 1}</td>
          <td class="font-semibold text-blue">${parentBatchNo}</td>
          <td class="font-semibold text-teal">${childBatchNo}</td>
          <td><span class="badge ${statusBadge}">${childStatusLabel}</span></td>
          <td><span class="badge badge-teal">${childStageLabel}</span></td>
          <td><span class="badge badge-teal">${parentBatch.jmrefNo || '—'}</span></td>
          <td>${parentBatch.partNo || '—'}</td>
          <td class="font-bold text-warning">${formatNum(r.reprocessQty || 0)}</td>
          <td><span class="badge ${destBadge}">${destLabel}</span></td>
          <td>${user.name || '—'}</td>
          <td class="text-sm text-muted">${(r.date || '').slice(0, 10)}</td>
        </tr>`;
    }).join('');

    const totalRowHtml = `
      <tr class="font-bold text-danger">
        <td colspan="7" style="text-align:right;">TOTAL:</td>
        <td>${formatNum(totalReprocessQty)}</td>
        <td colspan="3"></td>
      </tr>`;

    const html = `<div class="table-wrap"><table class="data-table">
      <thead><tr>${headers.map(th).join('')}</tr></thead>
      <tbody>${htmlRows}${totalRowHtml}</tbody>
    </table></div>`;
    
    return { html, headers, dataRows };
  }

  // ── Render Report 9: Rejected Batches ─────────────────────
  function renderRejected(filters = {}) {
    const { from, to, jmref } = filters;
    let rejections = DB.RejectionTracker.all();

    if (from || to) {
      rejections = filterByDateRange(rejections, 'date', from, to);
    }

    const allBatches = (typeof DB !== 'undefined' && DB.Batches && DB.Batches.allIncludeArchived) 
      ? DB.Batches.allIncludeArchived() 
      : ((typeof DB !== 'undefined' && DB.raw) ? DB.raw.getAll('batches') : DB.Batches.all());
    
    const batchMap = new Map();
    allBatches.forEach(b => {
      if (b.id) batchMap.set(b.id, b);
      if (b.batchNo) batchMap.set(b.batchNo, b);
    });

    if (jmref) {
      const q = jmref.toLowerCase();
      rejections = rejections.filter(r => {
        const batch = batchMap.get(r.batchId) || DB.Batches.find(r.batchId) || {};
        const bNo = batch.batchNo || r.batchNo || (typeof r.batchId === 'string' && r.batchId.includes('-') ? r.batchId : '');
        const jNo = batch.jmrefNo || r.jmrefNo || '';
        const pNo = batch.partNo || r.partNo || '';
        return bNo.toLowerCase().includes(q) ||
               jNo.toLowerCase().includes(q) ||
               pNo.toLowerCase().includes(q);
      });
    }

    if (!rejections.length) return emptyState('No rejected batches found for the selected filters.');
    const headers = ['#','Batch No','JMREF','Part No','Stage','Qty','Reason','Rejected By','Date & Time'];
    const users = DB.Users.all();
    const dataRows = rejections.map((r, i) => {
      const batch = batchMap.get(r.batchId) || DB.Batches.find(r.batchId) || {};
      const batchNo = batch.batchNo || r.batchNo || (typeof r.batchId === 'string' && r.batchId.includes('-') ? r.batchId : '—');
      const jmrefNo = batch.jmrefNo || r.jmrefNo || '—';
      const partNo = batch.partNo || r.partNo || '—';

      const user = users.find(u => u.id === r.rejectedBy) || {};
      let dateTimeStr = '—';
      if (r.date) {
        try {
          const d = new Date(r.date);
          if (isNaN(d.getTime())) {
            dateTimeStr = r.date;
          } else {
            if (r.date.length > 10) {
              const datePart = d.toLocaleDateString('en-IN', { day:'2-digit', month:'short', year:'numeric' });
              const timePart = d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true });
              dateTimeStr = `${datePart} ${timePart}`;
            } else {
              dateTimeStr = d.toLocaleDateString('en-IN', { day:'2-digit', month:'short', year:'numeric' });
            }
          }
        } catch {
          dateTimeStr = r.date;
        }
      }
      return [i+1, batchNo, jmrefNo, partNo, STAGE_LABELS[r.stage]||r.stage, r.qty||'', r.reason||'', user.name||'-', dateTimeStr];
    });
    const totalQty = rejections.reduce((s, r) => s + (r.qty||0), 0);
    const summaryRow = ['', '', '', 'TOTAL:', '', totalQty, '', '', ''];
    dataRows.push(summaryRow);

    const html = `<div class="table-wrap"><table class="data-table">
      <thead><tr>${headers.map(th).join('')}</tr></thead>
      <tbody>${dataRows.map((r,i)=>`<tr class="${i===dataRows.length-1?'font-bold text-danger':''}">${r.map(v=>td(v)).join('')}</tr>`).join('')}</tbody>
    </table></div>`;
    return { html, headers, dataRows };
  }

  // ── Render Report 10: Quality Final Recheck ───────────────
  function renderRecheck(filters) {
    const { from, to, operatorId } = filters;
    let rechecks = DB.RecheckTracker.all();
    rechecks = filterByDateRange(rechecks, 'date', from, to);

    if (!rechecks.length) return emptyState();

    const allBatches = (typeof DB !== 'undefined' && DB.Batches && DB.Batches.allIncludeArchived) 
      ? DB.Batches.allIncludeArchived() 
      : ((typeof DB !== 'undefined' && DB.raw) ? DB.raw.getAll('batches') : DB.Batches.all());
    
    const batchMap = new Map();
    allBatches.forEach(b => {
      if (b.id) batchMap.set(b.id, b);
      if (b.batchNo) batchMap.set(b.batchNo, b);
    });

    const users = DB.Users.all();
    const headers = ['#','Batch No','JMREF','Sent To Stage','Qty','Loss At QF','% Loss','Recheck #','Recorded By','Date'];
    const dataRows = rechecks.map((r, i) => {
      const batch = batchMap.get(r.batchId) || DB.Batches.find(r.batchId) || {};
      const batchNo = batch.batchNo || r.batchNo || (typeof r.batchId === 'string' && r.batchId.includes('-') ? r.batchId : '—');
      const jmrefNo = batch.jmrefNo || r.jmrefNo || '—';

      const user = users.find(u => u.id === r.recordedBy) || {};
      const totalBefore = r.qty + r.lossQty;
      const pct = totalBefore ? ((r.lossQty / totalBefore) * 100).toFixed(1) + '%' : '0.0%';
      return [i+1, batchNo, jmrefNo, STAGE_LABELS[r.toStage]||r.toStage, r.qty||0, r.lossQty||0, pct, r.recheckNo||1, user.name||'-', (r.date||'').slice(0,10)];
    });
    const totalQty = rechecks.reduce((s, r) => s + (r.qty||0), 0);
    const totalLoss = rechecks.reduce((s, r) => s + (r.lossQty||0), 0);
    const totalBefore = totalQty + totalLoss;
    const totalPct = totalBefore ? ((totalLoss / totalBefore) * 100).toFixed(1) + '%' : '0.0%';
    const summaryRow = ['', '', '', 'TOTAL:', totalQty, totalLoss, totalPct, '', '', ''];
    dataRows.push(summaryRow);

    const html = `<div class="table-wrap"><table class="data-table">
      <thead><tr>${headers.map(th).join('')}</tr></thead>
      <tbody>${dataRows.map((r,i)=>`<tr class="${i===dataRows.length-1?'font-bold text-danger':''}">${r.map(v=>td(v)).join('')}</tr>`).join('')}</tbody>
    </table></div>`;
    return { html, headers, dataRows };
  }

  // ── Render Quality Final Report ────────────────────────────
  function renderQualityFinalReport(filters) {
    const { from, to, jmref, status } = filters || {};

    function isStkAdj(bNo, notes) {
      const s = String(bNo || '').toUpperCase();
      const n = String(notes || '');
      if (s.includes('STK-ADJ') || s.includes('STK_ADJ') || s.includes('STKADJ') || s.includes('REC-')) return true;
      if (n.includes('Direct Store Stock Reconciliation') || n.includes('Stock Reconciliation') || n.includes('Closed via stock') || n.includes('Zeroed via stock') || n.includes('zeroing')) return true;
      return false;
    }

    const stageRecs = (typeof DB !== 'undefined' && DB.StageRecords)
      ? DB.StageRecords.all().filter(r => 
          ((r.stage === 'quality' && r.movedTo === 'store') || (r.stage === 'store' && r.movedFrom === 'quality')) &&
          !isStkAdj(r.batchNo, r.notes || r.remarks)
        )
      : [];
    const allBatches = (typeof DB !== 'undefined' && DB.Batches)
      ? (DB.Batches.allIncludeArchived ? DB.Batches.allIncludeArchived() : DB.Batches.all())
      : [];
    const users = (typeof DB !== 'undefined' && DB.Users) ? DB.Users.all() : [];

    const rows = [];
    const seenBatchNos = new Set();

    // Sort stageRecs so records with positive output/passed qty come first
    const sortedStageRecs = [...stageRecs].sort((a, b) => {
      const aPassed = Number(a.outputQty !== undefined ? a.outputQty : (a.inputQty || 0));
      const bPassed = Number(b.outputQty !== undefined ? b.outputQty : (b.inputQty || 0));
      return bPassed - aPassed;
    });

    // 1. Process QC Final ➔ Store movement stage records
    sortedStageRecs.forEach(r => {
      const bDetails = resolveBatchDetails(r);
      const batchNo = bDetails.batchNo || r.batchNo;
      if (!batchNo || isStkAdj(batchNo, bDetails.notes || r.notes)) return;
      if (seenBatchNos.has(batchNo)) return;

      const inputQty = Number(r.inputQty || r.qty || 0);
      const passedQty = Number(r.outputQty !== undefined ? r.outputQty : inputQty);
      if (passedQty <= 0) return;

      const lossQty = Number(r.lossQty || Math.max(0, inputQty - passedQty));
      const inspectorUser = users.find(u => u.id === (r.operatorId || r.recordedBy || r.userId)) || {};
      const inspectorName = inspectorUser.name || r.inspectorName || r.operatorName || '—';

      const rawD = r.date || r.createdAt || '';
      seenBatchNos.add(batchNo);

      rows.push({
        id: r.id,
        batchNo,
        partNo: bDetails.partNo,
        jmrefNo: bDetails.jmrefNo,
        inputQty,
        passedQty,
        lossQty,
        lossPct: inputQty > 0 ? ((lossQty / inputQty) * 100).toFixed(1) : '0.0',
        outcome: 'Passed to Store',
        outcomeBadge: '<span class="badge badge-green">🟢 Passed to Store</span>',
        inspector: inspectorName,
        remarks: r.remarks || r.notes || r.defectReason || 'Passed to Store',
        date: rawD.slice(0, 10),
        rawDate: rawD
      });
    });

    // 2. Add Completed Batches (Store Completed) if not already present
    allBatches.filter(b => b.status === 'completed' && !b.isArchived && !isStkAdj(b.batchNo, b.notes)).forEach(b => {
      const batchNo = b.batchNo;
      if (!batchNo || isRawId(batchNo) || isStkAdj(batchNo, b.notes)) return;
      if (seenBatchNos.has(batchNo)) return;

      const rawD = b.completedAt || b.createdAt || '';
      const inputQty = Number(b.initialQty || 0);
      const passedQty = Number(b.remaining !== undefined ? b.remaining : (b.remainingQty !== undefined ? b.remainingQty : inputQty));
      if (passedQty <= 0) return;

      seenBatchNos.add(batchNo);

      rows.push({
        id: 'comp_' + b.id,
        batchNo,
        partNo: b.partNo || '—',
        jmrefNo: b.jmrefNo || '—',
        inputQty,
        passedQty,
        lossQty: 0,
        lossPct: '0.0',
        outcome: 'Passed to Store',
        outcomeBadge: '<span class="badge badge-green">🟢 Passed to Store</span>',
        inspector: b.completedBy || 'System / QC',
        remarks: 'Completed & Passed to Store',
        date: rawD.slice(0, 10),
        rawDate: rawD
      });
    });

    // Filter by Date Range
    let filtered = filterByDateRange(rows, 'date', from, to);

    // Filter by JMREF / Part / Search
    if (jmref) {
      const q = jmref.toLowerCase();
      filtered = filtered.filter(r =>
        (r.batchNo || '').toLowerCase().includes(q) ||
        (r.partNo || '').toLowerCase().includes(q) ||
        (r.jmrefNo || '').toLowerCase().includes(q) ||
        (r.inspector || '').toLowerCase().includes(q)
      );
    }

    // Filter by Outcome status
    if (status) {
      const qStat = status.toLowerCase();
      filtered = filtered.filter(r => r.outcome.toLowerCase() === qStat || r.outcome.toLowerCase().replace(/\s+/g, '-') === qStat);
    }

    if (!filtered.length) return emptyState('No Quality Final ➔ Store movement records found for the selected filters.');

    // Sort newest first
    filtered.sort((a, b) => b.rawDate.localeCompare(a.rawDate));

    // Summary Metrics
    const totalPassedBatches = filtered.length;
    const totalInputQty = filtered.reduce((s, r) => s + r.inputQty, 0);
    const totalPassedQty = filtered.reduce((s, r) => s + r.passedQty, 0);
    const totalLossQty = filtered.reduce((s, r) => s + r.lossQty, 0);
    const passRate = totalInputQty > 0 ? ((totalPassedQty / totalInputQty) * 100).toFixed(1) : '0.0';

    const summaryCardsHtml = `
      <div class="stats-grid mb-6" style="grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));">
        <div class="stat-card blue">
          <div class="stat-label">Passed Batches</div>
          <div class="stat-value blue">${totalPassedBatches}</div>
          <div class="stat-desc">QC Final ➔ Store Batches</div>
        </div>
        <div class="stat-card green">
          <div class="stat-label">Passed to Store Qty</div>
          <div class="stat-value green">${formatNum(totalPassedQty)} pcs</div>
          <div class="stat-desc">Pass Rate: ${passRate}%</div>
        </div>
        <div class="stat-card teal">
          <div class="stat-label">Total QC Input Qty</div>
          <div class="stat-value teal">${formatNum(totalInputQty)} pcs</div>
          <div class="stat-desc">Received at QC Final</div>
        </div>
        <div class="stat-card red">
          <div class="stat-label">QC Final Loss</div>
          <div class="stat-value red">${formatNum(totalLossQty)} pcs</div>
          <div class="stat-desc">Trim/Inspection Loss</div>
        </div>
      </div>
    `;

    const headers = ['#', 'Batch No', 'Part No', 'JMREF', 'Input Qty', 'Passed Qty', 'Loss Qty', 'Loss %', 'Status / Outcome', 'Inspector / QC', 'Remarks / Reason', 'Inspection Date'];

    const dataRows = [];
    const tableRows = filtered.map((r, idx) => {
      dataRows.push([
        idx + 1, r.batchNo, r.partNo, r.jmrefNo, r.inputQty, r.passedQty, r.lossQty, `${r.lossPct}%`, r.outcome, r.inspector, r.remarks, r.date
      ]);

      return `<tr>
        <td class="text-muted">${idx + 1}</td>
        <td><strong class="text-blue">${r.batchNo}</strong></td>
        <td>${r.partNo}</td>
        <td><span class="badge badge-teal">${r.jmrefNo}</span></td>
        <td class="font-semibold">${formatNum(r.inputQty)}</td>
        <td class="font-semibold text-success">${r.passedQty > 0 ? formatNum(r.passedQty) : '—'}</td>
        <td class="font-semibold text-danger">${r.lossQty > 0 ? formatNum(r.lossQty) + ' pcs' : '—'}</td>
        <td>${r.lossQty > 0 ? `<span class="badge badge-red">${r.lossPct}%</span>` : '<span class="text-muted">0.0%</span>'}</td>
        <td>${r.outcomeBadge}</td>
        <td>${r.inspector}</td>
        <td class="text-sm text-muted">${r.remarks}</td>
        <td>${formatDate(r.date)}</td>
      </tr>`;
    }).join('');

    const html = `
      ${summaryCardsHtml}
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>${headers.map(th).join('')}</tr>
          </thead>
          <tbody>${tableRows}</tbody>
        </table>
      </div>
    `;

    return { html, headers, dataRows };
  }

  // ── Render Report 11: SLOB Report ────────────────────────
  function renderSlob(filters) {
    const master = DB.Master.all();
    const sales = DB.Sales.all().filter(s => {
      const n = String(s.notes || '').toLowerCase();
      return !n.includes('direct store stock reconciliation') && !n.includes('stock reconciliation');
    });
    const today = new Date();
    
    // Filter parts having available store stock > 0
    const stockParts = master.map(p => {
      const stock = DB.StoreInventory.availableByJmref(p.jmrefNo);
      return { part: p, stock };
    }).filter(item => item.stock > 0);

    if (!stockParts.length) return emptyState('No stock available in store for SLOB calculation.');

    const headers = ['#', 'JMREF No', 'Part No', 'Store Stock', 'Sale Price', 'Stock Value', 'Last Sale Date', 'Days Idle', 'SLOB Status'];
    const dataRows = stockParts.map((item, i) => {
      const p = item.part;
      const stock = item.stock;
      const partSales = sales.filter(s => s.jmrefNo === p.jmrefNo)
                            .sort((a, b) => b.saleDate.localeCompare(a.saleDate));
      
      let lastSaleDateStr = '—';
      let daysIdle = 0;
      let referenceDate = p.createdAt ? new Date(p.createdAt) : today;

      if (partSales.length > 0) {
        lastSaleDateStr = partSales[0].saleDate;
        referenceDate = new Date(lastSaleDateStr);
      }

      const diffTime = Math.abs(today - referenceDate);
      daysIdle = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

      let status = 'Active';
      if (daysIdle > 180) {
        status = 'Obsolete';
      } else if (daysIdle > 30) {
        status = 'Slow-Moving';
      }

      const val = stock * (p.salePrice || 0);

      return [
        i + 1,
        p.jmrefNo,
        p.partNo,
        stock,
        p.salePrice || 0,
        val,
        lastSaleDateStr,
        daysIdle,
        status
      ];
    });

    const totalVal = dataRows.reduce((sum, r) => sum + r[5], 0);
    const totalQty = dataRows.reduce((sum, r) => sum + r[3], 0);

    const htmlRows = dataRows.map(r => {
      const status = r[8];
      const badgeCls = status === 'Active' ? 'badge-green' : status === 'Slow-Moving' ? 'badge-amber' : 'badge-red';
      return `
        <tr>
          <td>${r[0]}</td>
          <td><span class="badge badge-teal">${r[1]}</span></td>
          <td class="font-semibold text-blue">${r[2]}</td>
          <td class="font-bold">${formatNum(r[3])}</td>
          <td>${formatNum(r[4])}</td>
          <td class="font-bold">${formatNum(r[5])}</td>
          <td>${r[6]}</td>
          <td>${formatNum(r[7])} days</td>
          <td><span class="badge ${badgeCls}">${status}</span></td>
        </tr>`;
    }).join('');

    const totalRowHtml = `
      <tr class="font-bold text-danger">
        <td colspan="3" style="text-align:right;">TOTAL:</td>
        <td>${formatNum(totalQty)}</td>
        <td></td>
        <td>${formatNum(totalVal)}</td>
        <td colspan="3"></td>
      </tr>
    `;
    const finalHtmlRows = htmlRows + totalRowHtml;
    dataRows.push(['', '', 'TOTAL:', totalQty, '', totalVal, '', '', '']);

    const html = `
      <div style="display:flex; gap:16px; margin-bottom: 20px; flex-wrap:wrap;">
        <div class="stat-card green" style="flex:1; min-width: 140px;"><div class="stat-label">Total Store Stock</div><div class="stat-value green">${formatNum(totalQty)}</div></div>
        <div class="stat-card blue" style="flex:1; min-width: 140px;"><div class="stat-label">Stock Value (Sale Price)</div><div class="stat-value blue">${formatNum(totalVal)}</div></div>
        <div class="stat-card red" style="flex:1; min-width: 140px;">
          <div class="stat-label">Obsolete Stock Value</div>
          <div class="stat-value red">
            ${formatNum(dataRows.filter(r => r[8] === 'Obsolete').reduce((s, r) => s + r[5], 0))}
          </div>
        </div>
        <div class="stat-card amber" style="flex:1; min-width: 140px;">
          <div class="stat-label">Slow-Moving Stock Value</div>
          <div class="stat-value amber">
            ${formatNum(dataRows.filter(r => r[8] === 'Slow-Moving').reduce((s, r) => s + r[5], 0))}
          </div>
        </div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>JMREF No</th>
              <th>Part No</th>
              <th>Store Stock</th>
              <th>Sale Price (INR)</th>
              <th>Stock Value</th>
              <th>Last Sale Date</th>
              <th>Days Idle</th>
              <th>SLOB Status</th>
            </tr>
          </thead>
          <tbody>
            ${finalHtmlRows}
          </tbody>
        </table>
      </div>`;

    return { html, headers, dataRows };
  }

  // ── Render Report 12: Aging WIP Report (> 1 Week) ─────────
  function renderAging(filters) {
    const batches = DB.Batches.all().filter(b => b.status === 'active' && b.status !== 'missing' && !b.isArchived);
    const stageRecs = DB.StageRecords.all();
    const stageIndex = indexStageRecordsByBatch(stageRecs);
    const master = DB.Master.all();
    const today = new Date();
    today.setHours(0,0,0,0);

    const agingBatches = [];

    batches.forEach(b => {
      const details = getBatchStageDetails(b, stageIndex, today);
      const days = details.daysPending;

      if (days > 7) {
        agingBatches.push({
          batch: b,
          stage: details.effectiveStage,
          entryDate: details.entryDateStr,
          days,
          qty: details.qty
        });
      }
    });

    const searchHtml = `
      <div style="display:flex; align-items:center; gap:8px; margin-bottom: 20px; max-width: 280px;" class="no-print">
        <div class="search-input" style="flex:1; margin:0;">
          <span class="search-icon">&#128269;</span>
          <input type="text" id="aging-search" class="form-control form-control-sm" placeholder="Search by Batch No..." value="${agingSearch}" oninput="ReportsModule.filterAging(this.value)">
        </div>
        <button class="btn btn-secondary btn-sm" onclick="Scanner.start('aging-search', (val) => ReportsModule.filterAging(val))" style="padding: 4px 8px; display: flex; align-items: center; justify-content: center; height: 32px;" title="Scan QR Code">📷</button>
      </div>`;

    if (!agingBatches.length && !agingSearch) {
      const html = `${searchHtml}${emptyState('No active batches pending in their stage for more than a week.')}`;
      return { html, headers: [], dataRows: [] };
    }

    agingBatches.sort((a, b) => b.days - a.days);

    let filteredAging = agingBatches;
    if (agingSearch) {
      const q = agingSearch.toLowerCase();
      filteredAging = agingBatches.filter(item => 
        (item.batch.batchNo || '').toLowerCase().includes(q)
      );
    }

    const headers = ['#', 'Stage', 'Batch No', 'JMREF No', 'Part No', 'Current Qty', 'Stage Entry Date', 'Days Aging'];
    
    const dataRows = filteredAging.map((item, i) => {
      const p = master.find(m => m.jmrefNo === item.batch.jmrefNo) || {};
      return [
        i + 1,
        STAGE_LABELS[item.stage] || item.stage,
        item.batch.batchNo,
        item.batch.jmrefNo,
        p.partNo || item.batch.partNo || '—',
        item.qty,
        item.entryDate,
        `${item.days} days`
      ];
    });

    const htmlRows = filteredAging.map((item, i) => {
      const p = master.find(m => m.jmrefNo === item.batch.jmrefNo) || {};
      return `
        <tr>
          <td>${i + 1}</td>
          <td><span class="badge badge-blue">${STAGE_LABELS[item.stage] || item.stage}</span></td>
          <td class="font-semibold text-blue">${item.batch.batchNo}</td>
          <td><span class="badge badge-teal">${item.batch.jmrefNo}</span></td>
          <td class="font-semibold">${p.partNo || item.batch.partNo || '—'}</td>
          <td class="font-bold">${formatNum(item.qty)}</td>
          <td>${formatDate(item.entryDate)}</td>
          <td class="font-bold text-danger">${item.days} days</td>
        </tr>`;
    }).join('');

    const totalQty = filteredAging.reduce((s, i) => s + i.qty, 0);
    const totalRowHtml = `
      <tr class="font-bold text-danger">
        <td colspan="5" style="text-align:right;">TOTAL:</td>
        <td>${formatNum(totalQty)}</td>
        <td colspan="2"></td>
      </tr>
    `;
    const finalHtmlRows = htmlRows ? (htmlRows + totalRowHtml) : '';
    dataRows.push(['', '', '', '', 'TOTAL:', totalQty, '', '']);

    const html = `
      ${searchHtml}
      <div style="display:flex; gap:16px; margin-bottom: 20px; flex-wrap:wrap;">
        <div class="stat-card red" style="flex:1; min-width: 140px;"><div class="stat-label">Aging Batches (>7 Days)</div><div class="stat-value red">${agingBatches.length}</div></div>
        <div class="stat-card amber" style="flex:1; min-width: 140px;"><div class="stat-label">Total Aging Quantity</div><div class="stat-value amber">${formatNum(agingBatches.reduce((s,i)=>s+i.qty,0))}</div></div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Current Stage</th>
              <th>Batch No</th>
              <th>JMREF No</th>
              <th>Part No</th>
              <th>Current Qty</th>
              <th>Stage Entry Date</th>
              <th>Days Aging</th>
            </tr>
          </thead>
          <tbody>
            ${finalHtmlRows || '<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--text-muted);">No matching batches found</td></tr>'}
          </tbody>
        </table>
      </div>`;

    return { html, headers, dataRows };
  }

  function renderPendingBatches(filters) {
    const { pendingStage, pendingTimeframe } = filters || {};
    let filterStage = pendingStage;
    let filterVendorId = null;
    if (pendingStage && pendingStage.includes('_')) {
      const idx = pendingStage.indexOf('_');
      filterStage = pendingStage.substring(0, idx);
      filterVendorId = pendingStage.substring(idx + 1);
    }

    const allBatches = DB.Batches.all();
    const stageRecs = DB.StageRecords.all();
    const stageIndex = indexStageRecordsByBatch(stageRecs);
    const master = DB.Master.all();
    const vendors = DB.Vendors.all();
    const today = new Date();
    today.setHours(0,0,0,0);

    const dataRows = [];
    const headers = ['#', 'Batch No', 'JMREF No', 'Part No', 'Current Stage', 'Current Qty', 'Date Received', 'Days Pending'];

    allBatches.forEach(b => {
      if (b.status === 'rejected' || b.status === 'missing' || b.isArchived) return;
      if (b.status === 'completed' && b.currentStage !== 'store') return;

      const details = getBatchStageDetails(b, stageIndex, today);

      // Filter by Stage (evaluated against true effective stage)
      if (filterStage) {
        if (filterStage === 'store') {
          if (details.effectiveStage !== 'store' || (b.status !== 'completed' && b.status !== 'active')) return;
        } else {
          if (details.effectiveStage !== filterStage || b.status !== 'active') return;
        }
      } else {
        if (b.status !== 'active' && !(b.status === 'completed' && details.effectiveStage === 'store')) return;
      }

      // Filter by Vendor
      const effectiveVendorId = b.vendorId || (details.latestRecord && details.latestRecord.vendorId);
      if (filterVendorId && effectiveVendorId !== filterVendorId) return;

      // Filter by Timeframe (based on days pending from respective stage movement!)
      const days = details.daysPending;
      if (pendingTimeframe) {
        if (pendingTimeframe === '1w' && days > 7) return;
        if (pendingTimeframe === '2w' && days > 14) return;
        if (pendingTimeframe === '3w' && days > 21) return;
        if (pendingTimeframe === '1m' && days > 30) return;
        if (pendingTimeframe === '2m' && days > 60) return;

        if (pendingTimeframe === '1w_plus' && days < 7) return;
        if (pendingTimeframe === '2w_plus' && days < 14) return;
        if (pendingTimeframe === '3w_plus' && days < 21) return;
        if (pendingTimeframe === '1m_plus' && days < 30) return;
        if (pendingTimeframe === '2m_plus' && days < 60) return;
      }

      const p = master.find(m => m.jmrefNo === b.jmrefNo) || {};
      
      let stageText = STAGE_LABELS[details.effectiveStage] || details.effectiveStage;
      const VENDOR_ELIGIBLE_STAGES = ['production', 'cryogenic', 'deflashing', 'trimming'];
      const STAGE_DEPT_MAP = {
        'production': 'production',
        'cryogenic': 'cryogenic',
        'deflashing': 'deflashing',
        'trimming': 'trimming'
      };
      if (effectiveVendorId && VENDOR_ELIGIBLE_STAGES.includes(details.effectiveStage)) {
        const v = vendors.find(vv => vv.id === effectiveVendorId);
        if (v && v.name && v.department === STAGE_DEPT_MAP[details.effectiveStage]) {
          stageText += ` → ${v.name}`;
        }
      }

      dataRows.push({
        batchNo: b.batchNo,
        internalBatchNo: b.internalBatchNo,
        jmrefNo: b.jmrefNo,
        partNo: p.partNo || b.partNo || '—',
        currentStage: stageText,
        qty: details.qty,
        dateReceived: details.entryDateStr,
        daysPending: days
      });
    });

    dataRows.sort((a, b) => ((Number(b.internalBatchNo) || 0) - (Number(a.internalBatchNo) || 0)) || (b.daysPending - a.daysPending));

    const rows = dataRows.map((r, i) => {
      return [
        i + 1,
        r.batchNo,
        r.jmrefNo,
        r.partNo,
        r.currentStage,
        r.qty,
        r.dateReceived,
        r.daysPending
      ];
    });

    const htmlRows = rows.map(r => {
      const days = r[7];
      let daysStyle = '';
      if (days >= 60) daysStyle = 'style="color:var(--accent-red); font-weight:bold;"';
      else if (days >= 30) daysStyle = 'style="color:var(--accent-amber); font-weight:bold;"';
      else if (days >= 14) daysStyle = 'style="color:var(--accent-blue); font-weight:semibold;"';
      else daysStyle = 'class="text-muted"';

      return `
        <tr>
          <td>${r[0]}</td>
          <td class="font-semibold text-blue">${r[1]}</td>
          <td><span class="badge badge-teal">${r[2]}</span></td>
          <td>${r[3]}</td>
          <td><span class="badge badge-blue">${r[4]}</span></td>
          <td class="font-semibold">${formatNum(r[5])}</td>
          <td>${formatDate(r[6])}</td>
          <td ${daysStyle}>${days} days</td>
        </tr>`;
    }).join('');

    const totalQty = dataRows.reduce((s, r) => s + r.qty, 0);
    const totalRowHtml = `
      <tr class="font-bold text-danger">
        <td colspan="5" style="text-align:right;">TOTAL:</td>
        <td>${formatNum(totalQty)}</td>
        <td colspan="2"></td>
      </tr>
    `;
    const finalHtmlRows = htmlRows ? (htmlRows + totalRowHtml) : '';
    rows.push(['', '', '', '', 'TOTAL:', totalQty, '', '']);

    const html = `
      <div class="stats-grid report-kpi-banner mb-4" style="display:flex; gap:16px; margin-bottom: 20px; flex-wrap:wrap;">
        <div class="stat-card blue" style="flex:1; min-width: 140px;"><div class="stat-label">Total Batches</div><div class="stat-value blue">${dataRows.length}</div></div>
        <div class="stat-card amber" style="flex:1; min-width: 140px;"><div class="stat-label">Total Pending Quantity</div><div class="stat-value amber">${formatNum(totalQty)}</div></div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Batch No</th>
              <th>JMREF No</th>
              <th>Part No</th>
              <th>Current Stage</th>
              <th>Current Qty</th>
              <th>Date Received</th>
              <th>Days Pending</th>
            </tr>
          </thead>
          <tbody>
            ${finalHtmlRows || '<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--text-muted);">No pending batches found matching the filters</td></tr>'}
          </tbody>
        </table>
      </div>`;

    return { html, headers, dataRows: rows };
  }

  // ── 1. Operator & Inspector Efficiency ─────────────────────
  function renderOpEfficiency(filters) {
    const { from, to } = filters;
    const operators = DB.Operators.all();
    const inspectors = DB.Inspectors.all();
    const batches = DB.Batches.all();
    const stageRecords = DB.StageRecords.all();

    // Calculate Operator rows
    const opRows = operators.map(op => {
      const opBatches = batches.filter(b => b.operatorId === op.id);
      const inRangeBatches = filterByDateRange(opBatches, 'createdAt', from, to);
      const totalBatches = inRangeBatches.length;

      const inputQty = inRangeBatches.reduce((sum, b) => sum + (b.initialQty || 0), 0);
      const batchIds = new Set(inRangeBatches.map(b => b.id));
      const opRecords = stageRecords.filter(r => r.stage === 'production' && batchIds.has(r.batchId));
      const lossQty = opRecords.reduce((sum, r) => sum + (r.lossQty || 0), 0);
      const outputQty = Math.max(0, inputQty - lossQty);
      const yieldRate = inputQty > 0 ? (outputQty / inputQty) * 100 : 100;
      let grade = 'C';
      if (yieldRate >= 98) grade = 'A';
      else if (yieldRate >= 95) grade = 'B';

      return {
        name: op.name,
        role: 'Operator',
        totalBatches,
        inputQty,
        outputQty,
        lossQty,
        yieldRate: yieldRate.toFixed(2) + '%',
        grade
      };
    });

    // Calculate Inspector rows
    const inspRows = inspectors.map(insp => {
      const allInspRecords = stageRecords.filter(r => r.stage === 'visual' && r.inspectorName && r.inspectorName.toLowerCase() === insp.name.toLowerCase());
      const inRangeRecords = filterByDateRange(allInspRecords, 'date', from, to);
      
      const batchIds = new Set(inRangeRecords.map(r => r.batchId));
      const totalBatches = batchIds.size;
      const inputQty = inRangeRecords.reduce((sum, r) => sum + (r.inputQty || 0), 0);
      const lossQty = inRangeRecords.reduce((sum, r) => sum + (r.lossQty || 0), 0);
      const reprocessQty = inRangeRecords.reduce((sum, r) => sum + (r.reprocessQty || 0), 0);
      const outputQty = Math.max(0, inputQty - lossQty - reprocessQty);
      const yieldRate = inputQty > 0 ? (outputQty / inputQty) * 100 : 100;
      let grade = 'C';
      if (yieldRate >= 98) grade = 'A';
      else if (yieldRate >= 95) grade = 'B';

      return {
        name: insp.name,
        role: 'Inspector',
        totalBatches,
        inputQty,
        outputQty,
        lossQty,
        yieldRate: yieldRate.toFixed(2) + '%',
        grade
      };
    });

    const allRows = [...opRows, ...inspRows].filter(r => r.totalBatches > 0 || r.inputQty > 0);
    const headers = ['Name', 'Role', 'Total Batches', 'Input Qty', 'Output Qty', 'Loss Qty', 'Yield Rate', 'Performance Grade'];
    const dataRows = allRows.map(r => [
      r.name, r.role, String(r.totalBatches), String(r.inputQty), String(r.outputQty), String(r.lossQty), r.yieldRate, r.grade
    ]);

    const opHtmlRows = opRows.filter(r => r.totalBatches > 0 || r.inputQty > 0).map(r => `
      <tr>
        <td class="font-semibold text-blue">${r.name}</td>
        <td><span class="badge badge-blue">Operator</span></td>
        <td>${formatNum(r.totalBatches)}</td>
        <td>${formatNum(r.inputQty)}</td>
        <td>${formatNum(r.outputQty)}</td>
        <td class="text-danger font-semibold">${formatNum(r.lossQty)}</td>
        <td class="font-bold text-success">${r.yieldRate}</td>
        <td><span class="badge ${r.grade === 'A' ? 'badge-green' : r.grade === 'B' ? 'badge-blue' : 'badge-amber'}">${r.grade}</span></td>
      </tr>`).join('');

    const inspHtmlRows = inspRows.filter(r => r.totalBatches > 0 || r.inputQty > 0).map(r => `
      <tr>
        <td class="font-semibold text-blue">${r.name}</td>
        <td><span class="badge badge-purple">Inspector</span></td>
        <td>${formatNum(r.totalBatches)}</td>
        <td>${formatNum(r.inputQty)}</td>
        <td>${formatNum(r.outputQty)}</td>
        <td class="text-danger font-semibold">${formatNum(r.lossQty)}</td>
        <td class="font-bold text-success">${r.yieldRate}</td>
        <td><span class="badge ${r.grade === 'A' ? 'badge-green' : r.grade === 'B' ? 'badge-blue' : 'badge-amber'}">${r.grade}</span></td>
      </tr>`).join('');

    const html = `
      <div style="margin-bottom: 24px;">
        <h4 style="font-weight:600; font-size:15px; margin-bottom:12px; color:var(--primary);">👷 Operator Performance</h4>
        <div class="table-wrap" style="margin-bottom: 28px;">
          <table class="data-table">
            <thead>
              <tr>
                <th>Operator Name</th>
                <th>Role</th>
                <th>Batches Created</th>
                <th>Input Qty (pcs)</th>
                <th>Output Qty (pcs)</th>
                <th>Loss Qty (pcs)</th>
                <th>Yield Rate</th>
                <th>Grade</th>
              </tr>
            </thead>
            <tbody>
              ${opHtmlRows || '<tr><td colspan="8" style="text-align:center;padding:16px;color:var(--text-muted);">No operator data for range</td></tr>'}
            </tbody>
          </table>
        </div>

        <h4 style="font-weight:600; font-size:15px; margin-bottom:12px; color:var(--primary);">🔍 Inspector Performance</h4>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>Inspector Name</th>
                <th>Role</th>
                <th>Batches Inspected</th>
                <th>Input Qty (pcs)</th>
                <th>Output Qty (pcs)</th>
                <th>Loss Qty (pcs)</th>
                <th>Yield Rate</th>
                <th>Grade</th>
              </tr>
            </thead>
            <tbody>
              ${inspHtmlRows || '<tr><td colspan="8" style="text-align:center;padding:16px;color:var(--text-muted);">No inspector data for range</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;

    return { html, headers, dataRows };
  }

  // ── 2. Mould Lifecycle & Performance ────────────────────────
  function renderMouldLifecycle(filters) {
    const { jmref } = filters;
    const moulds = DB.Moulds.all();
    const batches = DB.Batches.all();
    const stageRecords = DB.StageRecords.all();

    let filteredMoulds = jmref 
      ? moulds.filter(m => m.jmrefNo && m.jmrefNo.toLowerCase().includes(jmref.toLowerCase())) 
      : moulds;

    const headers = ['Mould ID', 'JMREF No', 'Mould Type', 'Cavities', 'Size', 'Batches Run', 'Total Curing Lifts', 'Total Produced Qty', 'Avg Yield Rate', 'Rack / Location', 'Alert Level'];
    const dataRows = filteredMoulds.map(m => {
      const matchBatches = batches.filter(b => b.jmrefNo === m.jmrefNo && parseInt(b.mouldNo, 10) === parseInt(m.mouldNo, 10));
      const totalBatches = matchBatches.length;
      const totalLifts = matchBatches.reduce((sum, b) => sum + (b.lifts || 0), 0);
      const totalProduced = matchBatches.reduce((sum, b) => sum + (b.initialQty || 0), 0);

      const batchIds = new Set(matchBatches.map(b => b.id));
      const prodRecords = stageRecords.filter(r => r.stage === 'production' && batchIds.has(r.batchId));
      const inputSum = prodRecords.reduce((sum, r) => sum + (r.inputQty || 0), 0);
      const outputSum = prodRecords.reduce((sum, r) => sum + (r.outputQty || 0), 0);
      const yieldRate = inputSum > 0 ? ((outputSum / inputSum) * 100).toFixed(2) + '%' : '100.00%';

      let alertStatus = 'Normal';
      if (totalLifts >= 10000) alertStatus = 'Service Required';
      else if (totalLifts >= 8000) alertStatus = 'Upcoming Service';

      return [
        m.id,
        m.jmrefNo || '—',
        m.mouldType || 'Yet to be assigned',
        String(m.noOfCavities || 0),
        m.mouldSize || '300*300',
        String(totalBatches),
        String(totalLifts),
        String(totalProduced),
        yieldRate,
        m.rackDetails || 'Rack A / Row 1',
        alertStatus
      ];
    });

    const htmlRows = dataRows.map(r => {
      let badgeCls = 'badge-green';
      if (r[10] === 'Service Required') badgeCls = 'badge-red';
      else if (r[10] === 'Upcoming Service') badgeCls = 'badge-amber';

      return `
        <tr>
          <td class="font-semibold text-blue">${r[0]}</td>
          <td><span class="badge badge-teal">${r[1]}</span></td>
          <td>${r[2]}</td>
          <td>${r[3]}</td>
          <td>${r[4]}</td>
          <td>${formatNum(r[5])}</td>
          <td class="font-semibold">${formatNum(r[6])}</td>
          <td>${formatNum(r[7])}</td>
          <td class="font-bold text-success">${r[8]}</td>
          <td><span class="badge badge-gray">${r[9]}</span></td>
          <td><span class="badge ${badgeCls}">${r[10]}</span></td>
        </tr>`;
    }).join('');

    const html = `
      <div class="table-wrap">
        <table class="data-table" style="min-width: 1050px;">
          <thead>
            <tr>
              <th>Mould ID</th>
              <th>JMREF No</th>
              <th>Mould Type</th>
              <th>Cavities</th>
              <th>Size</th>
              <th>Batches Run</th>
              <th>Total Lifts</th>
              <th>Total Produced</th>
              <th>Avg Yield Rate</th>
              <th>Rack Details</th>
              <th>Status Alert</th>
            </tr>
          </thead>
          <tbody>
            ${htmlRows || '<tr><td colspan="11" style="text-align:center;padding:24px;color:var(--text-muted);">No mould records found</td></tr>'}
          </tbody>
        </table>
      </div>
    `;

    return { html, headers, dataRows };
  }

  // ── 3. Cycle Time & Bottleneck Analysis ─────────────────────
  function renderCycleTime(filters) {
    const { from, to } = filters;
    const batches = DB.Batches.all();
    const stageRecords = DB.StageRecords.all();
    const stages = ['production','cryogenic','deflashing','trimming','post-curing','waiting-visual','visual','gauge','quality'];

    const batchTransitions = {};
    stageRecords.forEach(r => {
      if (!batchTransitions[r.batchId]) batchTransitions[r.batchId] = [];
      batchTransitions[r.batchId].push(r);
    });

    const inRangeBatches = filterByDateRange(batches, 'createdAt', from, to);
    const stageDurations = {};
    stages.forEach(s => stageDurations[s] = []);

    inRangeBatches.forEach(b => {
      const records = (batchTransitions[b.id] || []).sort((a,b) => a.createdAt.localeCompare(b.createdAt));
      const entryTime = new Date(b.createdAt).getTime();

      let lastTime = entryTime;
      let lastStage = 'production';

      records.forEach(r => {
        const transTime = new Date(r.createdAt).getTime();
        const durationHrs = (transTime - lastTime) / (1000 * 60 * 60);
        if (durationHrs >= 0 && stages.includes(lastStage)) {
          stageDurations[lastStage].push(durationHrs);
        }
        lastStage = r.movedTo;
        lastTime = transTime;
      });

      if (b.status === 'active' && b.currentStage && stages.includes(b.currentStage)) {
        const nowTime = new Date().getTime();
        const durationHrs = (nowTime - lastTime) / (1000 * 60 * 60);
        if (durationHrs >= 0) {
          stageDurations[b.currentStage].push(durationHrs);
        }
      }
    });

    const formatDuration = hrs => {
      if (hrs === 0) return '0 hrs';
      if (hrs < 24) return hrs.toFixed(1) + ' hrs';
      return (hrs / 24).toFixed(1) + ' days';
    };

    const headers = ['Stage Name', 'Avg Dwell Time', 'Min Dwell Time', 'Max Dwell Time', 'Total Batches Processed', 'Bottleneck Risk'];
    const dataRows = [];

    stages.forEach(stage => {
      const durs = stageDurations[stage] || [];
      const total = durs.length;
      const avg = total > 0 ? (durs.reduce((s, v) => s + v, 0) / total) : 0;
      const min = total > 0 ? Math.min(...durs) : 0;
      const max = total > 0 ? Math.max(...durs) : 0;

      let risk = 'Normal';
      if (avg > 72) risk = '🔥 High Bottleneck';
      else if (avg > 24) risk = '⚠️ Medium Bottleneck';

      dataRows.push([
        STAGE_LABELS[stage] || stage,
        formatDuration(avg),
        formatDuration(min),
        formatDuration(max),
        String(total),
        risk
      ]);
    });

    const htmlRows = dataRows.map(r => {
      let badgeCls = 'badge-green';
      if (r[5].includes('High')) badgeCls = 'badge-red';
      else if (r[5].includes('Medium')) badgeCls = 'badge-amber';

      return `
        <tr>
          <td class="font-semibold text-blue">${r[0]}</td>
          <td class="font-bold">${r[1]}</td>
          <td>${r[2]}</td>
          <td>${r[3]}</td>
          <td>${formatNum(r[4])}</td>
          <td><span class="badge ${badgeCls}">${r[5]}</span></td>
        </tr>`;
    }).join('');

    const html = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Stage Name</th>
              <th>Avg Dwell Time</th>
              <th>Min Dwell Time</th>
              <th>Max Dwell Time</th>
              <th>Total Batches Processed</th>
              <th>Bottleneck Risk</th>
            </tr>
          </thead>
          <tbody>
            ${htmlRows}
          </tbody>
        </table>
      </div>
    `;

    return { html, headers, dataRows };
  }

  // ── 4. WIP Valuation Report ────────────────────────────────
  function renderWipValuation(filters) {
    const batches = DB.Batches.all().filter(b => b.status === 'active' && b.status !== 'missing' && !b.isArchived);
    const master = DB.Master.all();
    const stageRecords = DB.StageRecords.all();

    const groups = {};
    batches.forEach(b => {
      const part = master.find(p => p.jmrefNo === b.jmrefNo);
      if (!part) return;

      const stage = b.currentStage || 'production';
      const key = `${b.jmrefNo}_${stage}`;

      let qty = b.initialQty || 0;
      const incoming = stageRecords.filter(r => r.batchId === b.id && r.movedTo === stage);
      if (incoming.length) {
        qty = incoming[incoming.length - 1].outputQty || 0;
      }

      if (!groups[key]) {
        groups[key] = {
          jmrefNo: b.jmrefNo,
          partNo: part.partNo,
          description: part.description,
          stage: stage,
          stageLabel: STAGE_LABELS[stage] || stage,
          qty: 0,
          salePrice: part.salePrice || 0
        };
      }
      groups[key].qty += qty;
    });

    const rows = Object.values(groups).filter(g => g.qty > 0);
    rows.sort((a, b) => a.stage.localeCompare(b.stage) || a.partNo.localeCompare(b.partNo));

    const totalQty = rows.reduce((s, r) => s + r.qty, 0);
    const totalValuation = rows.reduce((s, r) => s + (r.qty * r.salePrice), 0);

    const headers = ['JMREF No', 'Part No', 'Description', 'Current Stage', 'WIP Qty', 'Unit Price (INR)', 'Total Valuation (INR)'];
    const dataRows = rows.map(r => [
      r.jmrefNo,
      r.partNo,
      r.description,
      r.stageLabel,
      String(r.qty),
      String(r.salePrice),
      String(r.qty * r.salePrice)
    ]);

    const htmlRows = rows.map(r => `
      <tr>
        <td><span class="badge badge-teal">${r.jmrefNo}</span></td>
        <td class="font-semibold text-blue">${r.partNo}</td>
        <td class="text-muted text-sm">${r.description}</td>
        <td><span class="badge badge-blue">${r.stageLabel}</span></td>
        <td class="font-semibold">${formatNum(r.qty)}</td>
        <td>₹${formatNum(r.salePrice)}</td>
        <td class="font-bold text-success">₹${formatNum(r.qty * r.salePrice)}</td>
      </tr>`).join('');

    const html = `
      <div style="display:flex; gap:16px; margin-bottom: 24px; flex-wrap:wrap;">
        <div class="stat-card blue" style="flex:1; min-width: 160px;"><div class="stat-label">Total WIP Qty</div><div class="stat-value blue">${formatNum(totalQty)} pcs</div></div>
        <div class="stat-card green" style="flex:1; min-width: 160px;"><div class="stat-label">Total WIP Valuation</div><div class="stat-value green">₹${formatNum(totalValuation)}</div></div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>JMREF No</th>
              <th>Part No</th>
              <th>Description</th>
              <th>Current Stage</th>
              <th>WIP Qty</th>
              <th>Unit Price</th>
              <th>Total Valuation</th>
            </tr>
          </thead>
          <tbody>
            ${htmlRows || '<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--text-muted);">No active WIP inventory found</td></tr>'}
          </tbody>
        </table>
      </div>
    `;

    return { html, headers, dataRows };
  }

  // ── 5. Subcontractor vs In-House Yield ──────────────────────
  function renderSubVsInhouse(filters) {
    const { from, to } = filters;
    const batches = DB.Batches.all();
    const stageRecords = DB.StageRecords.all();

    const inRangeBatches = filterByDateRange(batches, 'createdAt', from, to);

    const inhouseBatches = inRangeBatches.filter(b => b.productionType === 'inhouse' || !b.productionType);
    const subBatches = inRangeBatches.filter(b => b.productionType === 'subcontractor');

    const computeMetrics = (batchList, label) => {
      const total = batchList.length;
      const inputQty = batchList.reduce((sum, b) => sum + (b.initialQty || 0), 0);

      const batchIds = new Set(batchList.map(b => b.id));
      const records = stageRecords.filter(r => batchIds.has(r.batchId));

      const lossQty = records.reduce((sum, r) => sum + (r.lossQty || 0), 0);
      const outputQty = Math.max(0, inputQty - lossQty);
      const yieldRate = inputQty > 0 ? ((outputQty / inputQty) * 100) : 100;

      let totalTimeHrs = 0;
      batchList.forEach(b => {
        const start = new Date(b.createdAt).getTime();
        const end = b.status === 'completed' && b.completedAt 
          ? new Date(b.completedAt).getTime() 
          : new Date().getTime();
        totalTimeHrs += (end - start) / (1000 * 60 * 60);
      });
      const avgLeadTimeDays = total > 0 ? (totalTimeHrs / total / 24) : 0;

      return {
        label,
        total,
        inputQty,
        outputQty,
        lossQty,
        yieldRate: yieldRate.toFixed(2) + '%',
        avgLeadTime: avgLeadTimeDays.toFixed(1) + ' days'
      };
    };

    const inhouseMetrics = computeMetrics(inhouseBatches, 'In-House');
    const subMetrics = computeMetrics(subBatches, 'Subcontractor');

    const headers = ['Manufacturing Mode', 'Total Batches', 'Total Input Qty', 'Total Output Qty', 'Total Loss Qty', 'Yield Rate', 'Avg Lead Time'];
    const dataRows = [
      [inhouseMetrics.label, String(inhouseMetrics.total), String(inhouseMetrics.inputQty), String(inhouseMetrics.outputQty), String(inhouseMetrics.lossQty), inhouseMetrics.yieldRate, inhouseMetrics.avgLeadTime],
      [subMetrics.label, String(subMetrics.total), String(subMetrics.inputQty), String(subMetrics.outputQty), String(subMetrics.lossQty), subMetrics.yieldRate, subMetrics.avgLeadTime]
    ];

    const html = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Manufacturing Mode</th>
              <th>Total Batches</th>
              <th>Total Input Qty (pcs)</th>
              <th>Total Output Qty (pcs)</th>
              <th>Total Loss Qty (pcs)</th>
              <th>Avg Yield Rate</th>
              <th>Avg Lead Time (Days)</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td class="font-semibold text-blue">🏢 In-House</td>
              <td>${formatNum(inhouseMetrics.total)}</td>
              <td>${formatNum(inhouseMetrics.inputQty)}</td>
              <td>${formatNum(inhouseMetrics.outputQty)}</td>
              <td class="text-danger font-semibold">${formatNum(inhouseMetrics.lossQty)}</td>
              <td class="font-bold text-success">${inhouseMetrics.yieldRate}</td>
              <td class="font-semibold text-blue">${inhouseMetrics.avgLeadTime}</td>
            </tr>
            <tr>
              <td class="font-semibold text-amber">🏢 Subcontractor</td>
              <td>${formatNum(subMetrics.total)}</td>
              <td>${formatNum(subMetrics.inputQty)}</td>
              <td>${formatNum(subMetrics.outputQty)}</td>
              <td class="text-danger font-semibold">${formatNum(subMetrics.lossQty)}</td>
              <td class="font-bold text-success">${subMetrics.yieldRate}</td>
              <td class="font-semibold text-blue">${subMetrics.avgLeadTime}</td>
            </tr>
          </tbody>
        </table>
      </div>
    `;

    return { html, headers, dataRows };
  }

  function renderSubPending(filters) {
    const { from, to, jmref, subcontractorId } = filters;
    const batches = DB.Batches.all().filter(b => b.productionType === 'subcontractor' && b.status === 'active' && b.currentStage !== 'store');
    const stageRecs = DB.StageRecords.all();
    const stageIndex = indexStageRecordsByBatch(stageRecs);
    const master = DB.Master.all();
    const subcontractors = DB.Subcontractors.all();
    const today = new Date();
    today.setHours(0,0,0,0);

    const dataRows = [];
    const headers = ['#', 'Batch No', 'JMREF No', 'Part No', 'Description', 'Subcontractor', 'Current Stage', 'Current Qty', 'Production Date', 'Date Created', 'Days Pending (Current Stage)'];

    batches.forEach(b => {
      // Subcontractor Filter
      if (subcontractorId && b.subcontractorId !== subcontractorId) return;

      // Part / JMREF Filter
      if (jmref) {
        const q = jmref.toLowerCase();
        const p = master.find(m => m.jmrefNo === b.jmrefNo) || {};
        const matchJm = (b.jmrefNo || '').toLowerCase().includes(q);
        const matchPart = (p.partNo || b.partNo || '').toLowerCase().includes(q);
        const matchBatch = (b.batchNo || '').toLowerCase().includes(q);
        if (!matchJm && !matchPart && !matchBatch) return;
      }

      // Date Range Filter (based on batch productionDate)
      const pDate = (b.productionDate || b.createdAt || '').slice(0, 10);
      if (from && pDate < from) return;
      if (to && pDate > to) return;

      // Find subcontractor name
      const sub = subcontractors.find(s => s.id === b.subcontractorId) || {};
      const subName = sub.name || 'Unknown / Not Assigned';

      const details = getBatchStageDetails(b, stageIndex, today);
      const p = master.find(m => m.jmrefNo === b.jmrefNo) || {};

      dataRows.push({
        batchNo: b.batchNo,
        internalBatchNo: b.internalBatchNo,
        jmrefNo: b.jmrefNo,
        partNo: p.partNo || b.partNo || '—',
        description: p.description || b.description || '—',
        subcontractor: subName,
        currentStage: STAGE_LABELS[details.effectiveStage] || details.effectiveStage,
        qty: details.qty,
        productionDate: (b.productionDate || b.createdAt || '').slice(0, 10),
        dateCreated: (b.createdAt || '').slice(0, 10),
        daysPending: details.daysPending
      });
    });

    dataRows.sort((a, b) => ((Number(b.internalBatchNo) || 0) - (Number(a.internalBatchNo) || 0)) || (b.daysPending - a.daysPending));

    const rows = dataRows.map((r, i) => {
      return [
        i + 1,
        r.batchNo,
        r.jmrefNo,
        r.partNo,
        r.description,
        r.subcontractor,
        r.currentStage,
        r.qty,
        r.productionDate,
        r.dateCreated,
        r.daysPending
      ];
    });

    const htmlRows = rows.map(r => {
      const days = r[10];
      let daysStyle = '';
      if (days >= 60) daysStyle = 'style="color:var(--accent-red); font-weight:bold;"';
      else if (days >= 30) daysStyle = 'style="color:var(--accent-amber); font-weight:bold;"';
      else if (days >= 14) daysStyle = 'style="color:var(--accent-blue); font-weight:semibold;"';
      else daysStyle = 'class="text-muted"';

      return `
        <tr>
          <td>${r[0]}</td>
          <td class="font-semibold text-blue">${r[1]}</td>
          <td><span class="badge badge-teal">${r[2]}</span></td>
          <td>${r[3]}</td>
          <td class="text-muted text-sm">${r[4]}</td>
          <td><span class="badge badge-amber">${r[5]}</span></td>
          <td><span class="badge badge-blue">${r[6]}</span></td>
          <td class="font-semibold">${formatNum(r[7])}</td>
          <td>${formatDate(r[8])}</td>
          <td>${formatDate(r[9])}</td>
          <td ${daysStyle}>${days} days</td>
        </tr>`;
    }).join('');

    const totalQty = dataRows.reduce((s, r) => s + r.qty, 0);
    const totalRowHtml = `
      <tr class="font-bold text-danger">
        <td colspan="7" style="text-align:right;">TOTAL:</td>
        <td>${formatNum(totalQty)}</td>
        <td colspan="3"></td>
      </tr>
    `;
    const finalHtmlRows = htmlRows ? (htmlRows + totalRowHtml) : '';
    rows.push(['', '', '', '', '', '', 'TOTAL:', totalQty, '', '', '']);

    const html = `
      <div class="stats-grid report-kpi-banner mb-4" style="display:flex; gap:16px; margin-bottom: 20px; flex-wrap:wrap;">
        <div class="stat-card blue" style="flex:1; min-width: 140px;"><div class="stat-label">Total Batches</div><div class="stat-value blue">${dataRows.length}</div></div>
        <div class="stat-card amber" style="flex:1; min-width: 140px;"><div class="stat-label">Total Pending Quantity</div><div class="stat-value amber">${formatNum(totalQty)}</div></div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Batch No</th>
              <th>JMREF No</th>
              <th>Part No</th>
              <th>Description</th>
              <th>Subcontractor</th>
              <th>Current Stage</th>
              <th>Current Qty</th>
              <th>Production Date</th>
              <th>Date Created</th>
              <th>Days Pending (Current Stage)</th>
            </tr>
          </thead>
          <tbody>
            ${finalHtmlRows || '<tr><td colspan="11" style="text-align:center;padding:24px;color:var(--text-muted);">No pending subcontractor batches found matching the filters</td></tr>'}
          </tbody>
        </table>
      </div>`;

    return { html, headers, dataRows: rows };
  }

  function renderSubPerformance(filters) {
    const { from, to } = filters;
    const batches = DB.Batches.all();
    const stageRecs = DB.StageRecords.all();
    const subcontractors = DB.Subcontractors.all();
    const vendors = DB.Vendors.all();

    // 1. Subcontractor Production Metrics
    const subData = subcontractors.map(sub => {
      // Find batches where productionType is subcontractor and subcontractorId matches
      let subBatches = batches.filter(b => b.productionType === 'subcontractor' && b.subcontractorId === sub.id);
      
      // Filter by date range if specified (based on b.createdAt)
      subBatches = filterByDateRange(subBatches, 'createdAt', from, to);

      const totalBatches = subBatches.length;
      const totalInput = subBatches.reduce((sum, b) => sum + (b.initialQty || 0), 0);
      
      const batchIds = new Set(subBatches.map(b => b.id));
      const subStageRecs = stageRecs.filter(r => batchIds.has(r.batchId));
      const totalLoss = subStageRecs.reduce((sum, r) => sum + (r.lossQty || 0), 0);
      const totalOutput = Math.max(0, totalInput - totalLoss);
      const yieldRate = totalInput > 0 ? ((totalOutput / totalInput) * 100) : 100;

      // Avg Lead Time for completed batches
      let totalTimeHrs = 0;
      let completedCount = 0;
      subBatches.forEach(b => {
        if (b.status === 'completed' && b.completedAt) {
          const start = new Date(b.createdAt).getTime();
          const end = new Date(b.completedAt).getTime();
          totalTimeHrs += (end - start) / (1000 * 60 * 60);
          completedCount++;
        }
      });
      const avgLeadTime = completedCount > 0 ? (totalTimeHrs / completedCount / 24).toFixed(1) + ' days' : '—';

      // Active WIP
      const activeWipBatches = batches.filter(b => b.productionType === 'subcontractor' && b.subcontractorId === sub.id && b.status === 'active' && b.currentStage !== 'store');
      const activeWipQty = activeWipBatches.reduce((sum, b) => {
        let qty = b.initialQty || 0;
        if (b.currentStage !== 'production') {
          const incoming = stageRecs.filter(r => r.batchId === b.id && r.movedTo === b.currentStage);
          if (incoming.length > 0) {
            const lastRec = incoming[incoming.length - 1];
            qty = lastRec.isRecheck ? lastRec.recheckQty : lastRec.outputQty;
          }
        }
        return sum + qty;
      }, 0);

      return {
        name: sub.name,
        totalBatches,
        totalInput,
        totalOutput,
        totalLoss,
        yieldRate: yieldRate.toFixed(2) + '%',
        avgLeadTime,
        activeWipCount: activeWipBatches.length,
        activeWipQty
      };
    });

    const dcBatchDeptMap = buildDcBatchDeptVendorMap();

    // 2. Process Vendor Metrics (Deflashing & Trimming)
    const vendorData = vendors.map(vendor => {
      // Find stage records processed by this vendor (including Quick Movement records where incoming stageRecord/DC holds the vendorId)
      let vStageRecs = stageRecs.filter(r => (r.stage === 'deflashing' || r.stage === 'trimming') && resolveStageRecordVendorId(r, r.stage, dcBatchDeptMap) === vendor.id);
      
      // Filter by date range if specified (based on r.date or r.createdAt)
      vStageRecs = filterByDateRange(vStageRecs, 'date', from, to);

      const batchIds = [...new Set(vStageRecs.map(r => r.batchId))];
      const totalBatches = batchIds.length;

      const totalInput = vStageRecs.reduce((sum, r) => sum + (r.inputQty || 0), 0);
      const totalLoss = vStageRecs.reduce((sum, r) => sum + (r.lossQty || 0), 0);
      const totalOutput = Math.max(0, totalInput - totalLoss);
      const yieldRate = totalInput > 0 ? ((totalOutput / totalInput) * 100) : 100;

      // Avg Dwell Time inside the stage for this vendor
      let totalTimeHrs = 0;
      let transitionCount = 0;
      
      vStageRecs.forEach(r => {
        // Find when the batch entered this stage
        const b = batches.find(bt => bt.id === r.batchId) || {};
        const prevRecs = stageRecs.filter(pr => pr.batchId === r.batchId && pr.createdAt.localeCompare(r.createdAt) < 0)
                                 .sort((a,b) => b.createdAt.localeCompare(a.createdAt));
        const entryTimeStr = prevRecs.length > 0 ? (prevRecs[0].createdAt || prevRecs[0].date) : b.createdAt;
        if (entryTimeStr) {
          const start = new Date(entryTimeStr).getTime();
          const end = new Date(r.createdAt || r.date).getTime();
          const hrs = (end - start) / (1000 * 60 * 60);
          if (hrs >= 0) {
            totalTimeHrs += hrs;
            transitionCount++;
          }
        }
      });
      const avgDwellTime = transitionCount > 0 ? (totalTimeHrs / transitionCount / 24).toFixed(1) + ' days' : '—';

      // Active WIP currently assigned to this vendor
      const activeWipBatches = batches.filter(b => b.status === 'active' && b.vendorId === vendor.id && b.currentStage !== 'store');
      const activeWipQty = activeWipBatches.reduce((sum, b) => {
        let qty = b.initialQty || 0;
        if (b.currentStage !== 'production') {
          const incoming = stageRecs.filter(r => r.batchId === b.id && r.movedTo === b.currentStage);
          if (incoming.length > 0) {
            const lastRec = incoming[incoming.length - 1];
            qty = lastRec.isRecheck ? lastRec.recheckQty : lastRec.outputQty;
          }
        }
        return sum + qty;
      }, 0);

      const deptLabels = (vendor.departments || []).map(d => STAGE_LABELS[d] || d).join(', ');

      return {
        name: vendor.name,
        departments: deptLabels || '—',
        totalBatches,
        totalInput,
        totalOutput,
        totalLoss,
        yieldRate: yieldRate.toFixed(2) + '%',
        avgDwellTime,
        activeWipCount: activeWipBatches.length,
        activeWipQty
      };
    });

    // Sort by yield rate descending or active WIP
    subData.sort((a,b) => b.totalBatches - a.totalBatches);
    vendorData.sort((a,b) => b.totalBatches - a.totalBatches);

    // Build Tables HTML representation
    const subRowsHtml = subData.map(r => `
      <tr>
        <td class="font-semibold text-blue">🏢 ${r.name}</td>
        <td>${formatNum(r.totalBatches)}</td>
        <td>${formatNum(r.totalInput)}</td>
        <td>${formatNum(r.totalOutput)}</td>
        <td class="text-danger font-semibold">${formatNum(r.totalLoss)}</td>
        <td class="font-bold text-success">${r.yieldRate}</td>
        <td>${r.avgLeadTime}</td>
        <td class="font-semibold text-amber">${formatNum(r.activeWipCount)} batches (${formatNum(r.activeWipQty)} pcs)</td>
      </tr>
    `).join('');

    const vendorRowsHtml = vendorData.map(r => `
      <tr>
        <td class="font-semibold text-blue">🔧 ${r.name}</td>
        <td class="text-xs text-muted">${r.departments}</td>
        <td>${formatNum(r.totalBatches)}</td>
        <td>${formatNum(r.totalInput)}</td>
        <td>${formatNum(r.totalOutput)}</td>
        <td class="text-danger font-semibold">${formatNum(r.totalLoss)}</td>
        <td class="font-bold text-success">${r.yieldRate}</td>
        <td>${r.avgDwellTime}</td>
        <td class="font-semibold text-amber">${formatNum(r.activeWipCount)} batches (${formatNum(r.activeWipQty)} pcs)</td>
      </tr>
    `).join('');

    const html = `
      <h4 class="font-bold mb-3" style="font-size: 15px; border-bottom: 2px solid var(--border); padding-bottom: 6px; margin-top: 12px;">🏢 Section 1: Subcontractor Production (Batch Creators)</h4>
      <div class="table-wrap mb-6">
        <table class="data-table">
          <thead>
            <tr>
              <th>Subcontractor</th>
              <th>Total Batches</th>
              <th>Total Input (pcs)</th>
              <th>Total Output (pcs)</th>
              <th>Total Loss (pcs)</th>
              <th>Avg Yield Rate</th>
              <th>Avg Lead Time</th>
              <th>Active WIP Load</th>
            </tr>
          </thead>
          <tbody>
            ${subRowsHtml || '<tr><td colspan="8" style="text-align:center;padding:16px;color:var(--text-muted);">No subcontractor production records found</td></tr>'}
          </tbody>
        </table>
      </div>

      <h4 class="font-bold mb-3" style="font-size: 15px; border-bottom: 2px solid var(--border); padding-bottom: 6px; margin-top: 24px;">🔧 Section 2: Process Stage Vendors (Deflashing & Trimming)</h4>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Vendor Name</th>
              <th>Departments</th>
              <th>Total Batches</th>
              <th>Total Input (pcs)</th>
              <th>Total Output (pcs)</th>
              <th>Total Loss (pcs)</th>
              <th>Avg Yield Rate</th>
              <th>Avg Dwell Time</th>
              <th>Active WIP Load</th>
            </tr>
          </thead>
          <tbody>
            ${vendorRowsHtml || '<tr><td colspan="9" style="text-align:center;padding:16px;color:var(--text-muted);">No process stage vendor records found</td></tr>'}
          </tbody>
        </table>
      </div>
    `;

    // Define export data
    const headers = ['Name', 'Type', 'Total Batches', 'Total Input Qty', 'Total Output Qty', 'Total Loss Qty', 'Yield Rate', 'Avg Time', 'Active WIP Batches', 'Active WIP Qty'];
    const dataRows = [];
    
    subData.forEach(r => {
      dataRows.push([
        r.name,
        'Subcontractor Production',
        String(r.totalBatches),
        String(r.totalInput),
        String(r.totalOutput),
        String(r.totalLoss),
        r.yieldRate,
        r.avgLeadTime,
        String(r.activeWipCount),
        String(r.activeWipQty)
      ]);
    });

    vendorData.forEach(r => {
      dataRows.push([
        r.name,
        'Process Vendor (' + r.departments + ')',
        String(r.totalBatches),
        String(r.totalInput),
        String(r.totalOutput),
        String(r.totalLoss),
        r.yieldRate,
        r.avgDwellTime,
        String(r.activeWipCount),
        String(r.activeWipQty)
      ]);
    });

    return { html, headers, dataRows };
  }

  // ── Quick Date Filter Presets ───────────────────────────────
  function applyDatePreset(presetKey, autoRun = true) {
    const fromInput = document.getElementById('rpt-from');
    const toInput   = document.getElementById('rpt-to');
    if (!fromInput || !toInput) return;

    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const toDateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

    let fromStr = '';
    let toStr = toDateStr(now);

    if (presetKey === 'today') {
      fromStr = toStr;
    } else if (presetKey === 'yesterday') {
      const y = new Date(now);
      y.setDate(y.getDate() - 1);
      fromStr = toDateStr(y);
      toStr = fromStr;
    } else if (presetKey === 'this-week') {
      const d = new Date(now);
      const day = d.getDay(); // 0 is Sun, 1 is Mon
      const diff = d.getDate() - day + (day === 0 ? -6 : 1);
      const monday = new Date(d.setDate(diff));
      fromStr = toDateStr(monday);
      toStr = toDateStr(now);
    } else if (presetKey === 'this-month') {
      const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
      fromStr = toDateStr(firstDay);
      toStr = toDateStr(now);
    } else if (presetKey === 'last-month') {
      const firstPrevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const lastPrevMonth = new Date(now.getFullYear(), now.getMonth(), 0);
      fromStr = toDateStr(firstPrevMonth);
      toStr = toDateStr(lastPrevMonth);
    } else if (presetKey === 'last-30d') {
      const d = new Date(now);
      d.setDate(d.getDate() - 30);
      fromStr = toDateStr(d);
      toStr = toDateStr(now);
    }

    fromInput.value = fromStr;
    toInput.value = toStr;
    fromInput.dispatchEvent(new Event('input', { bubbles: true }));
    toInput.dispatchEvent(new Event('input', { bubbles: true }));
    fromInput.dispatchEvent(new Event('change', { bubbles: true }));
    toInput.dispatchEvent(new Event('change', { bubbles: true }));

    document.querySelectorAll('.rpt-preset-btn').forEach(btn => {
      if (btn.getAttribute('data-preset') === presetKey) {
        btn.classList.add('btn-primary');
        btn.classList.remove('btn-ghost');
      } else {
        btn.classList.remove('btn-primary');
        btn.classList.add('btn-ghost');
      }
    });

    if (autoRun) {
      const runBtn = document.getElementById('rpt-run-btn');
      if (runBtn) runBtn.click();
    }
  }

  // ── Build Filter UI ────────────────────────────────────────
  function buildFilters(report) {
    const masterList = DB.Master.all();
    const operators  = DB.Operators.all();
    const subcontractors = DB.Subcontractors.all();
    const jmrefOpts  = masterList.map(m => `<option value="${m.jmrefNo}">${m.jmrefNo} — ${m.partNo}</option>`).join('');
    const opOpts     = operators.map(o => `<option value="${o.id}">${o.name}</option>`).join('');
    const subOpts    = subcontractors.map(s => `<option value="${s.id}">${s.name}</option>`).join('');

    const trimmingVendors = DB.Vendors.byDept ? DB.Vendors.byDept('trimming') : DB.Vendors.all().filter(v => v.department === 'trimming');
    const vendorOpts = trimmingVendors.map(v => `<option value="${v.id}">${v.name}</option>`).join('');

    const presetsBar = `
      <div class="date-presets-bar flex items-center gap-1 mb-2 no-print" style="width: 100%; flex-wrap: wrap;">
        <span class="text-xs text-muted font-semibold mr-1">⚡ Quick Dates:</span>
        <button type="button" class="btn btn-ghost btn-xs rpt-preset-btn" data-preset="today" onclick="ReportsModule.applyDatePreset('today')" style="padding: 2px 7px; font-size: 11px;">Today</button>
        <button type="button" class="btn btn-ghost btn-xs rpt-preset-btn" data-preset="yesterday" onclick="ReportsModule.applyDatePreset('yesterday')" style="padding: 2px 7px; font-size: 11px;">Yesterday</button>
        <button type="button" class="btn btn-ghost btn-xs rpt-preset-btn" data-preset="this-week" onclick="ReportsModule.applyDatePreset('this-week')" style="padding: 2px 7px; font-size: 11px;">This Week</button>
        <button type="button" class="btn btn-ghost btn-xs rpt-preset-btn" data-preset="this-month" onclick="ReportsModule.applyDatePreset('this-month')" style="padding: 2px 7px; font-size: 11px;">This Month</button>
        <button type="button" class="btn btn-ghost btn-xs rpt-preset-btn" data-preset="last-month" onclick="ReportsModule.applyDatePreset('last-month')" style="padding: 2px 7px; font-size: 11px;">Last Month</button>
        <button type="button" class="btn btn-ghost btn-xs rpt-preset-btn" data-preset="last-30d" onclick="ReportsModule.applyDatePreset('last-30d')" style="padding: 2px 7px; font-size: 11px;">Last 30 Days</button>
      </div>`;

    const dateRange = `
      ${presetsBar}
      <div class="form-group mb-0">
        <label class="form-label">From Date</label>
        <input type="date" class="form-control" id="rpt-from">
      </div>
      <div class="form-group mb-0">
        <label class="form-label">To Date</label>
        <input type="date" class="form-control" id="rpt-to">
      </div>`;

    const prodDateRange = `
      ${presetsBar}
      <div class="form-group mb-0">
        <label class="form-label">Production From Date</label>
        <input type="date" class="form-control" id="rpt-from">
      </div>
      <div class="form-group mb-0">
        <label class="form-label">Production To Date</label>
        <input type="date" class="form-control" id="rpt-to">
      </div>`;
    const jmrefFilter = `
      <div class="form-group mb-0">
        <label class="form-label">JMREF / Part No</label>
        <input type="text" class="form-control" id="rpt-jmref" placeholder="Filter by JMREF or Part No">
      </div>`;
    const partNoFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Part No</label>
        <input type="text" class="form-control" id="rpt-partno" placeholder="Filter by Part No">
      </div>`;
    const opFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Operator</label>
        <select class="form-control" id="rpt-operator">
          <option value="">All Operators</option>${opOpts}
        </select>
      </div>`;
    const prodTypeFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Production Type</label>
        <select class="form-control" id="rpt-prod-type">
          <option value="">All Types</option>
          <option value="inhouse">In House</option>
          <option value="subcontractor">Subcontractor</option>
        </select>
      </div>`;
    const subcontractorFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Subcontractor</label>
        <select class="form-control" id="rpt-subcontractor">
          <option value="">All Subcontractors</option>${subOpts}
        </select>
      </div>`;
    const vendorFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Vendor</label>
        <select class="form-control" id="rpt-vendor">
          <option value="">All Vendors</option>${vendorOpts}
        </select>
      </div>`;

    // RM Master List & Category List
    const rmList = (typeof DB !== 'undefined' && DB.RawMaterials && DB.RawMaterials.all) ? DB.RawMaterials.all() : [];
    const rmItemOptions = rmList.map(r => `<option value="${r.code}">${r.code} — ${r.name || r.code}</option>`).join('');

    // Suppliers list
    const allVendorsList = (typeof DB !== 'undefined' && DB.Vendors && DB.Vendors.all) ? DB.Vendors.all() : [];
    const grnSuppliers = Array.from(new Set(((typeof DB !== 'undefined' && DB.GrnRecords && DB.GrnRecords.all) ? DB.GrnRecords.all() : []).map(g => g.supplierName || g.supplier).filter(Boolean)));
    const mergedSuppliers = Array.from(new Set([...allVendorsList.map(v => v.name), ...grnSuppliers])).filter(Boolean).sort();
    const supplierOpts = mergedSuppliers.map(s => `<option value="${s}">${s}</option>`).join('');

    const rmSearchFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Search RM / FG</label>
        <input type="text" class="form-control" id="rpt-rm-code" placeholder="Filter RM Code, Name, or JMREF...">
      </div>`;

    const rmItemSelectFilter = `
      <div class="form-group mb-0">
        <label class="form-label">RM Material Item</label>
        <select class="form-control" id="rpt-rm-code">
          <option value="">All Raw Materials</option>
          ${rmItemOptions}
        </select>
      </div>`;

    const rmCategoryFilter = `
      <div class="form-group mb-0">
        <label class="form-label">RM Category</label>
        <select class="form-control" id="rpt-rm-category">
          <option value="">All Categories</option>
          <option value="Rubber Compound">Rubber Compound</option>
          <option value="Chemicals & Additives">Chemicals & Additives</option>
          <option value="Metal Inserts">Metal Inserts</option>
          <option value="Packaging Materials">Packaging Materials</option>
          <option value="Consumables">Consumables</option>
          <option value="Finished Goods Purchased">Finished Goods Purchased</option>
          <option value="Other">Other</option>
        </select>
      </div>`;

    const rmStockStatusFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Stock Status</label>
        <select class="form-control" id="rpt-rm-stock-status">
          <option value="">All Stock Statuses</option>
          <option value="low">⚠️ Low Stock / Reorder Alert (&le; Reorder Level)</option>
          <option value="out">🔴 Out of Stock (Zero Warehouse Stock)</option>
          <option value="warehouse">📦 In Warehouse Stock (&gt; 0)</option>
          <option value="under_process">🔄 Under Process at Subcontractors (&gt; 0)</option>
        </select>
      </div>`;

    const rmDcStatusFilter = `
      <div class="form-group mb-0">
        <label class="form-label">DC Balance Status</label>
        <select class="form-control" id="rpt-dc-status">
          <option value="">All Delivery Challans</option>
          <option value="open">🔄 Open Balance Only (&gt; 0 Holding)</option>
          <option value="closed">✅ Fully Consumed (0 Remaining)</option>
        </select>
      </div>`;

    const supplierFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Supplier / Vendor</label>
        <select class="form-control" id="rpt-supplier">
          <option value="">All Suppliers</option>
          ${supplierOpts}
        </select>
      </div>`;

    const rmTxTypeFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Transaction Type</label>
        <select class="form-control" id="rpt-tx-type">
          <option value="">All Movements</option>
          <option value="inward">📥 GRN Inward (Receipt)</option>
          <option value="outward">🚚 DC Dispatch to Subcontractor</option>
          <option value="consumed">🔥 Production Batch Consumption</option>
        </select>
      </div>`;

    const buildPendingStageOptions = () => {
      const activeBatches = DB.Batches.all();
      const vendors = DB.Vendors.all();
      const combos = [];
      const keys = new Set();
      const VENDOR_ELIGIBLE_STAGES = ['production', 'cryogenic', 'deflashing', 'trimming'];
      const STAGE_DEPT_MAP = {
        'production': 'production',
        'cryogenic': 'cryogenic',
        'deflashing': 'deflashing',
        'trimming': 'trimming'
      };
      activeBatches.forEach(b => {
        if (b.status === 'missing' || b.isArchived) return;
        const isStore = b.currentStage === 'store' && b.status === 'completed';
        const isActive = b.status === 'active';
        if ((isActive || isStore) && b.vendorId && VENDOR_ELIGIBLE_STAGES.includes(b.currentStage)) {
          const v = vendors.find(vv => vv.id === b.vendorId);
          if (v && v.name && v.department === STAGE_DEPT_MAP[b.currentStage]) {
            const key = `${b.currentStage}_${b.vendorId}`;
            if (!keys.has(key)) {
              keys.add(key);
              combos.push({ stage: b.currentStage, vendorId: b.vendorId, vendorName: v.name });
            }
          }
        }
      });
      const stages = [
        { value: 'production', label: 'Production' },
        { value: 'cryogenic', label: 'Cryogenic' },
        { value: 'deflashing', label: 'Manual DE Flashing' },
        { value: 'waiting-trimming', label: 'Waiting for Trimming' },
        { value: 'trimming', label: 'Trimming' },
        { value: 'post-curing', label: 'Post Curing' },
        { value: 'waiting-visual', label: 'Waiting for Visual' },
        { value: 'visual', label: 'Visual' },
        { value: 'gauge', label: 'Gauge' },
        { value: 'quality', label: 'Quality Final' },
        { value: 'store', label: 'Store' }
      ];
      let html = '<option value="">All Stages</option>';
      stages.forEach(st => {
        html += `<option value="${st.value}">${st.label}</option>`;
        const stageCombos = combos.filter(c => c.stage === st.value);
        if (st.value === 'deflashing') {
          if (!stageCombos.some(c => c.vendorId === 'mqz4se5hgymm8')) {
            stageCombos.push({ stage: 'deflashing', vendorId: 'mqz4se5hgymm8', vendorName: 'Shanthi Flash' });
          }
        }
        if (st.value === 'trimming') {
          if (!stageCombos.some(c => c.vendorId === 'mqz4s4ah0g64p')) {
            stageCombos.push({ stage: 'trimming', vendorId: 'mqz4s4ah0g64p', vendorName: 'Chitra Trimming' });
          }
        }
        stageCombos.forEach(c => {
          html += `<option value="${st.value}_${c.vendorId}">&nbsp;&nbsp;&nbsp;&nbsp;${st.label} → ${c.vendorName}</option>`;
        });
      });
      return html;
    };

    const pendingStageFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Stage</label>
        <select class="form-control" id="rpt-pending-stage">
          ${buildPendingStageOptions()}
        </select>
      </div>`;

    const pendingTimeframeFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Timeframe (from Date Received)</label>
        <select class="form-control" id="rpt-pending-timeframe">
          <option value="">All Pending</option>
          <option value="1w">Pending from last 1 week (<= 7 days)</option>
          <option value="2w">Pending from last 2 weeks (<= 14 days)</option>
          <option value="3w">Pending from last 3 weeks (<= 21 days)</option>
          <option value="1m">Pending from last 1 month (<= 30 days)</option>
          <option value="2m">Pending from last 2 months (<= 60 days)</option>
          <option value="1w_plus">Pending for 1 week or more (>= 7 days)</option>
          <option value="2w_plus">Pending for 2 weeks or more (>= 14 days)</option>
          <option value="3w_plus">Pending for 3 weeks or more (>= 21 days)</option>
          <option value="1m_plus">Pending for 1 month or more (>= 30 days)</option>
          <option value="2m_plus">Pending for 2 months or more (>= 60 days)</option>
        </select>
      </div>`;

    const rejectionRateFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Rejection / Loss %</label>
        <select class="form-control" id="rpt-rejection-rate">
          <option value="">All Rejection Rates</option>
          <option value="zero">0% Rejection (No Rejection / Loss)</option>
          <option value="10">Above 10% Rejection (&ge; 10%)</option>
          <option value="20">Above 20% Rejection (&ge; 20%)</option>
          <option value="30">Above 30% Rejection (&ge; 30%)</option>
          <option value="50">Above 50% Rejection (&ge; 50%)</option>
        </select>
      </div>`;

    const reprocessDestFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Reprocess Destination</label>
        <select class="form-control" id="rpt-reprocess-dest">
          <option value="">All Destinations</option>
          <option value="cryogenic">Cryogenic</option>
          <option value="trimming">Trimming</option>
          <option value="deflashing">Manual DE Flashing (Flash Removal)</option>
        </select>
      </div>`;

    const reprocessChildStatusFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Child Batch Status</label>
        <select class="form-control" id="rpt-reprocess-child-status">
          <option value="">All Statuses</option>
          <option value="active">Active</option>
          <option value="completed">Completed</option>
          <option value="rejected">Rejected</option>
        </select>
      </div>`;

    const auditSessionsList = (typeof DB !== 'undefined' && DB.AuditSessions ? DB.AuditSessions.all() : [])
      .sort((a, b) => {
        if (a.status === 'in_progress' && b.status !== 'in_progress') return -1;
        if (a.status !== 'in_progress' && b.status === 'in_progress') return 1;
        const dateA = a.startedAt || a.createdAt || a.date || a.id || '';
        const dateB = b.startedAt || b.createdAt || b.date || b.id || '';
        return dateB.localeCompare(dateA);
      });

    const inProgressAuditSessions = auditSessionsList.filter(s => s.status === 'in_progress');
    const closedAuditSessions = auditSessionsList.filter(s => s.status !== 'in_progress');

    const formatRptAuditOption = (s) => {
      const icon = s.status === 'in_progress' ? '🟢' : '🔒';
      const rawDate = s.startedAt || s.createdAt || s.date || '';
      const dateStr = rawDate ? (rawDate.length > 10 ? rawDate.slice(0, 10) : rawDate) : '';
      const auditor = s.auditorName || s.createdBy || '';
      const scopeLabel = s.stageScope === 'all' ? 'All Stages' : (STAGE_LABELS[s.stageScope] || s.stageScope || '');
      return `<option value="${s.id}">${icon} ${s.title || 'Audit #' + s.id}${scopeLabel ? ' [' + scopeLabel + ']' : ''}${dateStr ? ' • ' + dateStr : ''}${auditor ? ' (' + auditor + ')' : ''}</option>`;
    };

    let rptAuditOptionsHtml = '<option value="">All Audit Sessions</option>';
    if (inProgressAuditSessions.length > 0 && closedAuditSessions.length > 0) {
      rptAuditOptionsHtml += `
        <optgroup label="🟢 Active In-Progress Sessions (${inProgressAuditSessions.length})">
          ${inProgressAuditSessions.map(formatRptAuditOption).join('')}
        </optgroup>
        <optgroup label="🔒 Completed / Finalized Sessions (${closedAuditSessions.length})">
          ${closedAuditSessions.map(formatRptAuditOption).join('')}
        </optgroup>
      `;
    } else {
      rptAuditOptionsHtml += auditSessionsList.map(formatRptAuditOption).join('');
    }

    const auditSessionTitleFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Audit Session Title</label>
        <select class="form-control" id="rpt-audit-session">
          ${rptAuditOptionsHtml}
        </select>
      </div>`;

    const auditMissingStatusFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Audit Validation Status</label>
        <select class="form-control" id="rpt-audit-status">
          <option value="">All Missing Batches</option>
          <option value="actual_missing">🚨 Actual Missing Everywhere</option>
          <option value="validated_other">✅ Validated in Other Sessions</option>
          <option value="stage_mismatch">⚠️ Stage Location Mismatches</option>
        </select>
      </div>`;

    const auditBatchStatusFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Live Batch Status</label>
        <select class="form-control" id="rpt-audit-batch-status">
          <option value="">All Live Statuses</option>
          <option value="active">✓ Active Only</option>
          <option value="missing">⚠️ Missing Only</option>
          <option value="completed">🏪 Completed (Store)</option>
          <option value="rejected">🚫 Rejected</option>
        </select>
      </div>`;

    const batchLossStatusFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Batch Status</label>
        <select class="form-control" id="rpt-status">
          <option value="">All Statuses</option>
          <option value="completed">Completed Batches (Store)</option>
          <option value="active">Active WIP Batches</option>
          <option value="rejected">Rejected Batches</option>
        </select>
      </div>`;

    const wholeBatchLossFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Whole Batch Loss %</label>
        <select class="form-control" id="rpt-rejection-rate">
          <option value="">All Loss Rates</option>
          <option value="50">Above 50% Loss (&ge; 50%)</option>
          <option value="30">Above 30% Loss (&ge; 30%)</option>
          <option value="20">Above 20% Loss (&ge; 20%)</option>
          <option value="10">Above 10% Loss (&ge; 10%)</option>
          <option value="zero">0% Loss (Zero Defect)</option>
        </select>
      </div>`;

    const adminChangesFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Admin Adjustments</label>
        <select class="form-control" id="rpt-exclude-admin">
          <option value="">Include All Batches</option>
          <option value="exclude">Exclude Batches Changed by Admin</option>
          <option value="only">Only Batches Changed by Admin</option>
        </select>
      </div>`;

    const plDeviationFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Deviation View</label>
        <select class="form-control" id="rpt-pl-deviation">
          <option value="deviations-only">⚠️ Specific Deviated Batches Only</option>
          <option value="all">📋 All Completed Batches (Deviated + Normal)</option>
          <option value="bypassed-deflash">🚨 Bypassed De-Flashing Only</option>
          <option value="bypassed-cryo">🚨 Bypassed Cryogenic Only</option>
        </select>
      </div>`;

    const plMouldFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Mould No</label>
        <select class="form-control" id="rpt-pl-mould">
          <option value="">All Moulds</option>
          <option value="1">Mould 1</option>
          <option value="2">Mould 2</option>
          <option value="3">Mould 3</option>
          <option value="4">Mould 4</option>
          <option value="5">Mould 5</option>
        </select>
      </div>`;

    const plReprocessFilter = `
      <div class="form-group mb-0">
        <label class="form-label">Add Reprocessed Batches?</label>
        <select class="form-control" id="rpt-pl-reprocess">
          <option value="no">No (Exclude Reprocessed)</option>
          <option value="yes">Yes (Include Reprocessed)</option>
          <option value="only">Only Reprocessed Batches</option>
        </select>
      </div>`;

    const plScopeBadge = `
      <div class="form-group mb-0">
        <label class="form-label">Audit Scope</label>
        <div style="height:38px; display:flex; align-items:center;">
          <span class="badge badge-green font-bold" style="font-size:11.5px; padding:6px 12px; border:1px solid rgba(16,185,129,0.3);">
            ✅ Completed Batches Only
          </span>
        </div>
      </div>`;

    const filterMap = {
      reprocess: [jmrefFilter, reprocessDestFilter, reprocessChildStatusFilter, dateRange].join(''),
      inventory: jmrefFilter,
      'store-stock': jmrefFilter,
      sales:     [jmrefFilter, dateRange].join(''),
      production:[jmrefFilter, opFilter, prodTypeFilter, dateRange].join(''),
      cryogenic: [jmrefFilter, dateRange].join(''),
      deflashing:[jmrefFilter, dateRange].join(''),
      trimming:  [jmrefFilter, vendorFilter, dateRange].join(''),
      'post-curing':[jmrefFilter, dateRange].join(''),
      'waiting-visual':[jmrefFilter, dateRange].join(''),
      visual:    [jmrefFilter, prodTypeFilter, rejectionRateFilter, dateRange].join(''),
      gauge:     [jmrefFilter, dateRange].join(''),
      quality:   [jmrefFilter, '<div class="form-group mb-0"><label class="form-label">Outcome / Status</label><select class="form-control" id="rpt-status"><option value="">All Outcomes</option><option value="Passed to Store">Passed to Store</option><option value="Recheck Sent">Recheck Sent</option><option value="Rejected">Rejected</option></select></div>', dateRange].join(''),
      rejected:  [jmrefFilter, dateRange].join(''),
      recheck:   [opFilter, dateRange].join(''),
      'pending-batches': [pendingStageFilter, pendingTimeframeFilter].join(''),
      'sub-pending': [subcontractorFilter, jmrefFilter, prodDateRange].join(''),
      'sub-batches': [subcontractorFilter, jmrefFilter, prodDateRange].join(''),
      'sub-performance': prodDateRange,
      'sub-vs-inhouse': prodDateRange,
      'qty-gain': [jmrefFilter, dateRange].join(''),
      'qty-loss': [jmrefFilter, batchLossStatusFilter, wholeBatchLossFilter, adminChangesFilter, dateRange].join(''),
      'op-efficiency': dateRange,
      'mould-lifecycle': jmrefFilter,
      'cycle-time': dateRange,
      'wip-valuation': '',
      'sub-vs-inhouse': dateRange,
      'store-aging': jmrefFilter,
      'daily-summary': dateRange,
      'analytics': dateRange,
      'stock-audit': [auditSessionTitleFilter, dateRange, jmrefFilter].join(''),
      'audit-missing-batches': [auditSessionTitleFilter, pendingStageFilter, auditMissingStatusFilter, auditBatchStatusFilter, jmrefFilter].join(''),
      'cryo-deflash-trim': [jmrefFilter, '<div class="form-group mb-0"><label class="form-label">Flow / Status</label><select class="form-control" id="rpt-cft-wip"><option value="">All 3-Stage JMREFs</option><option value="wip">Has Active WIP on Floor</option><option value="completed">Completed Batches Only</option></select></div>', dateRange].join(''),
      'process-leakage': [jmrefFilter, plDeviationFilter, plMouldFilter, plReprocessFilter, plScopeBadge, dateRange].join(''),
      'rm-inventory': [rmSearchFilter, rmCategoryFilter, rmStockStatusFilter].join(''),
      'rm-sub-balance': [subcontractorFilter, rmSearchFilter, rmDcStatusFilter, dateRange].join(''),
      'rm-consumption': [jmrefFilter, rmSearchFilter, prodTypeFilter, subcontractorFilter, dateRange].join(''),
      'rm-inward-register': [supplierFilter, rmSearchFilter, rmCategoryFilter, dateRange].join(''),
      'rm-stock-ledger': [rmItemSelectFilter, rmTxTypeFilter, dateRange].join(''),
      'batch-genealogy': [jmrefFilter, batchLossStatusFilter, pendingStageFilter, plReprocessFilter, dateRange].join('')
    };
    return filterMap[report] || '';
  }

  function renderQtyGainReport(filters) {
    const { from, to, jmref } = filters;
    let recs = DB.StageRecords.all().filter(r => r.outputQty > r.inputQty);

    recs = filterByDateRange(recs, 'date', from, to);

    if (jmref) {
      const q = jmref.toLowerCase();
      recs = recs.filter(r => {
        const b = DB.Batches.find(r.batchId) || {};
        return (b.batchNo || '').toLowerCase().includes(q) ||
               (b.jmrefNo || '').toLowerCase().includes(q) ||
               (b.partNo || '').toLowerCase().includes(q);
      });
    }

    if (!recs.length) return emptyState('No quantity gain transactions found matching the selected filters.');

    const headers = ['Batch No', 'Part No', 'JMREF No', 'Stage Name', 'Input Qty', 'Output Qty', 'Qty Gained', 'Date', 'Recorded By'];
    const users = DB.Users.all();

    // Map to normalized transactions objects
    const transactions = recs.map(r => {
      const b = DB.Batches.find(r.batchId) || {};
      const u = users.find(usr => usr.id === r.recordedBy);
      const gain = r.outputQty - r.inputQty;
      return {
        batchNo: b.batchNo || '—',
        partNo: b.partNo || '—',
        jmrefNo: b.jmrefNo || '—',
        stage: r.stage || '—',
        stageLabel: STAGE_LABELS[r.stage] || r.stage || '—',
        inputQty: r.inputQty,
        outputQty: r.outputQty,
        gain: gain,
        date: (r.date || '').slice(0, 10),
        recordedBy: u ? u.name : '—'
      };
    });

    // Group transactions by batch number
    const groups = {};
    transactions.forEach(t => {
      if (!groups[t.batchNo]) {
        groups[t.batchNo] = {
          batchNo: t.batchNo,
          partNo: t.partNo,
          jmrefNo: t.jmrefNo,
          totalGain: 0,
          entries: []
        };
      }
      groups[t.batchNo].totalGain += t.gain;
      groups[t.batchNo].entries.push(t);
    });

    const groupList = Object.values(groups);

    // Build grouped rows HTML representation
    const rowsHtml = groupList.map(g => {
      const groupHeader = `
        <tr style="background: rgba(37, 99, 235, 0.05); font-weight: bold; border-left: 4px solid var(--accent-blue);">
          <td colspan="4" class="font-bold text-blue" style="padding: 12px 14px; font-size: 13px;">
            📦 Batch: ${g.batchNo} 
            <span class="badge badge-gray" style="margin-left: 8px;">Part: ${g.partNo}</span>
            <span class="badge badge-teal" style="margin-left: 8px;">JMREF: ${g.jmrefNo}</span>
          </td>
          <td colspan="5" class="font-bold text-success" style="padding: 12px 14px; font-size: 13px; text-align: right;">
            Total Gained: +${formatNum(g.totalGain)}
          </td>
        </tr>`;

      const entriesHtml = g.entries.map(e => `
        <tr style="border-bottom: 1px solid var(--border);">
          <td style="padding-left: 20px; color: var(--text-muted); font-size: 12px; font-style: italic;">↳ ${e.batchNo}</td>
          <td><span class="stage-chip ${e.stage.toLowerCase().replace(/\s+/g, '')}">${e.stageLabel}</span></td>
          <td>${formatNum(e.inputQty)}</td>
          <td>${formatNum(e.outputQty)}</td>
          <td class="font-bold text-success">+${formatNum(e.gain)}</td>
          <td class="text-muted text-sm">${e.date}</td>
          <td class="text-sm" colspan="3">${e.recordedBy}</td>
        </tr>
      `).join('');

      return groupHeader + entriesHtml;
    }).join('');

    const html = `
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Batch No</th>
              <th>Stage Name</th>
              <th>Input Qty</th>
              <th>Output Qty</th>
              <th>Qty Gained</th>
              <th>Date</th>
              <th colspan="3">Recorded By</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>`;

    const dataRows = transactions.map(t => [
      t.batchNo,
      t.partNo,
      t.jmrefNo,
      t.stageLabel,
      String(t.inputQty),
      String(t.outputQty),
      String(t.gain),
      t.date,
      t.recordedBy
    ]);

    return { html, headers, dataRows };
  }

  function renderQtyLossReport(filters) {
    const { from, to, jmref, status, rejectionRate, excludeAdmin } = filters;
    const allBatches = (typeof DB !== 'undefined' && DB.Batches ? DB.Batches.all() : []);
    const stageRecs = (typeof DB !== 'undefined' && DB.StageRecords ? DB.StageRecords.all() : []);
    const users = (typeof DB !== 'undefined' && DB.Users ? DB.Users.all() : []);
    const master = (typeof DB !== 'undefined' && DB.Master ? DB.Master.all() : []);

    // Index stage records by batch ID and batch No
    const recsByBatch = new Map();
    stageRecs.forEach(r => {
      const keys = [];
      if (r.batchId) keys.push(r.batchId);
      if (r.batchNo && !isRawId(r.batchNo)) keys.push(r.batchNo);
      keys.forEach(k => {
        if (!recsByBatch.has(k)) recsByBatch.set(k, []);
        recsByBatch.get(k).push(r);
      });
    });

    const batchCards = [];

    allBatches.forEach(b => {
      if (b.isDeleted || b.deleted) return;

      // Filter by Batch Status
      const isComp = b.status === 'completed' || b.currentStage === 'store';
      if (status === 'completed' && !isComp) return;
      if (status === 'active' && (b.status !== 'active' || b.currentStage === 'store')) return;
      if (status === 'rejected' && b.status !== 'rejected') return;

      // Filter by JMREF / Part / Batch
      if (jmref) {
        const q = jmref.toLowerCase();
        const match = (b.batchNo || '').toLowerCase().includes(q) ||
                      (b.jmrefNo || '').toLowerCase().includes(q) ||
                      (b.partNo || '').toLowerCase().includes(q) ||
                      (b.description || '').toLowerCase().includes(q);
        if (!match) return;
      }

      // Collect unique stage records for this batch
      const bRecsRaw = (recsByBatch.get(b.id) || []).concat(b.batchNo ? (recsByBatch.get(b.batchNo) || []) : []);
      const seenIds = new Set();
      const bRecs = [];
      bRecsRaw.forEach(r => {
        if (!seenIds.has(r.id)) {
          seenIds.add(r.id);
          bRecs.push(r);
        }
      });

      // Filter by Admin Changed option
      const isChangedByAdmin = (b.notes && b.notes.toLowerCase().includes('changed via batch by admin')) ||
        bRecs.some(r => r.notes && r.notes.toLowerCase().includes('changed via batch by admin'));

      if (excludeAdmin === 'exclude' && isChangedByAdmin) return;
      if (excludeAdmin === 'only' && !isChangedByAdmin) return;

      // Filter by Date Range (using batch completion/production date or any stage record in range)
      const bDate = (b.completedAt || b.productionDate || b.createdAt || '').slice(0, 10);
      if (from || to) {
        let inDateRange = false;
        if (bDate) {
          if ((!from || bDate >= from) && (!to || bDate <= to)) inDateRange = true;
        }
        if (!inDateRange) {
          inDateRange = bRecs.some(r => {
            const d = (r.date || r.createdAt || '').slice(0, 10);
            return (!from || d >= from) && (!to || d <= to);
          });
        }
        if (!inDateRange) return;
      }

      // Chronological sort
      bRecs.sort((r1, r2) => (r1.createdAt || r1.date || '').localeCompare(r2.createdAt || r2.date || ''));

      // Find true initial molded quantity from production stage record or earliest lifecycle record
      const prodRec = bRecs.find(r => r.stage === 'production');
      let initialQty = prodRec && (Number(prodRec.inputQty) || Number(prodRec.outputQty)) 
        ? (Number(prodRec.inputQty) || Number(prodRec.outputQty)) 
        : (bRecs.length ? (Number(bRecs[0].inputQty) || Number(bRecs[0].outputQty) || 0) : 0);
      
      if (!initialQty || initialQty < Number(b.initialQty || 0)) {
        initialQty = Math.max(initialQty, Number(b.initialQty || 0));
      }

      // Passed store quantity: check store stage record or quality stage record outputQty or b.remainingQty
      const storeRec = bRecs.find(r => r.stage === 'store' || r.movedTo === 'store');
      let completedQty = 0;
      if (isComp) {
        if (storeRec && (storeRec.inputQty || storeRec.outputQty)) {
          completedQty = Number(storeRec.inputQty || storeRec.outputQty);
        } else if (b.remainingQty !== undefined && b.remainingQty !== null) {
          completedQty = Number(b.remainingQty);
        } else {
          completedQty = Math.max(0, initialQty - stageLoss);
        }
      } else {
        completedQty = Number(b.remainingQty !== undefined ? b.remainingQty : (b.remaining !== undefined ? b.remaining : 0));
      }

      // Cumulative stage loss & reprocess
      const stageLoss = bRecs.reduce((sum, r) => sum + (Number(r.lossQty) || 0), 0);
      const stageReprocess = bRecs.reduce((sum, r) => sum + (Number(r.reprocessQty) || 0), 0);

      // Identify any child batches branched from this batch for reprocess
      const childBatches = allBatches.filter(cb => 
        (cb.parentBatchId && cb.parentBatchId === b.id) ||
        (cb.parentBatchNo && cb.parentBatchNo === b.batchNo) ||
        (b.batchNo && cb.batchNo && cb.batchNo.startsWith(b.batchNo + '-REP'))
      );
      const childReprocessQty = childBatches.reduce((sum, cb) => sum + (Number(cb.initialQty) || 0), 0);
      const totalReprocess = Math.max(stageReprocess, childReprocessQty);

      // Whole batch effective loss: Reprocess is WIP transferred to child batch, NOT actual loss!
      let effectiveLoss = stageLoss;
      if (initialQty > 0 && isComp) {
        const unaccounted = Math.max(0, initialQty - completedQty - totalReprocess);
        effectiveLoss = Math.max(stageLoss, unaccounted);
      }
      const lossPct = initialQty > 0 ? ((effectiveLoss / initialQty) * 100) : 0;

      // Filter by Rejection / Loss Rate
      if (rejectionRate === '50') {
        if (lossPct < 50) return;
      } else if (rejectionRate === '30') {
        if (lossPct < 30) return;
      } else if (rejectionRate === '20') {
        if (lossPct < 20) return;
      } else if (rejectionRate === '10') {
        if (lossPct < 10) return;
      } else if (rejectionRate === 'zero') {
        if (effectiveLoss > 0 || totalReprocess > 0) return;
      } else {
        // Default: show batches with some loss or reprocess
        if (effectiveLoss <= 0 && totalReprocess <= 0 && !status) return;
      }

      const part = master.find(m => 
        (b.partId && m.id === b.partId) ||
        (m.jmrefNo && b.jmrefNo && m.jmrefNo.toLowerCase() === b.jmrefNo.toLowerCase()) ||
        (m.partNo && b.partNo && m.partNo.toLowerCase() === b.partNo.toLowerCase())
      ) || {};
      const unitPrice = Number(part.salePrice !== undefined && part.salePrice !== null ? part.salePrice : (part.standardCost || 0));
      const lossValue = effectiveLoss * unitPrice;
      const initialValue = initialQty * unitPrice;

      batchCards.push({
        batch: b,
        batchNo: b.batchNo || '—',
        partNo: b.partNo || '—',
        jmrefNo: b.jmrefNo || '—',
        description: b.description || '—',
        status: b.status,
        currentStage: b.currentStage,
        isCompleted: isComp,
        isChangedByAdmin,
        initialQty,
        completedQty,
        effectiveLoss,
        stageReprocess: totalReprocess,
        childBatches,
        lossPct,
        unitPrice,
        lossValue,
        initialValue,
        records: bRecs,
        date: bDate
      });
    });

    if (!batchCards.length) return emptyState('No batches found matching the selected status, loss rate, and date filters.');

    // Sort batches by highest loss % first
    batchCards.sort((a, b) => b.lossPct - a.lossPct || b.effectiveLoss - a.effectiveLoss);

    // Compute Overall Totals
    const totalInitial = batchCards.reduce((s, b) => s + b.initialQty, 0);
    const totalCompleted = batchCards.reduce((s, b) => s + b.completedQty, 0);
    const totalLoss = batchCards.reduce((s, b) => s + b.effectiveLoss, 0);
    const totalLossValue = batchCards.reduce((s, b) => s + (b.lossValue || 0), 0);
    const totalReprocess = batchCards.reduce((s, b) => s + b.stageReprocess, 0);
    const overallLossPct = totalInitial > 0 ? ((totalLoss / totalInitial) * 100).toFixed(1) + '%' : '0.0%';

    const headers = ['Batch No', 'Part No', 'JMREF No', 'Batch Status', 'Admin Mod', 'Unit Price (₹)', 'Initial Qty', 'Completed Qty', 'Total Batch Loss (Pcs)', 'Loss Value (₹)', 'Reprocess Qty', '% Loss', 'Date'];
    const dataRows = [];

    // Build HTML representation
    const rowsHtml = batchCards.map((g, idx) => {
      const statusBadge = g.isCompleted 
        ? (g.completedQty === 0 && g.stageReprocess > 0 ? '<span class="badge badge-amber">🔁 Moved to Reprocess</span>' : '<span class="badge badge-green">🟢 Completed (Store)</span>') 
        : (g.status === 'rejected' ? '<span class="badge badge-red">🚫 Rejected</span>' : '<span class="badge badge-blue">⏳ Active WIP</span>');

      const adminBadge = g.isChangedByAdmin 
        ? '<span class="badge badge-amber" style="margin-left: 8px;" title="Stage changed manually by admin">⚙️ Admin Adjusted</span>' 
        : '';

      let lossBadgeClass = 'badge-green';
      if (g.lossPct >= 50) lossBadgeClass = 'badge-red font-bold';
      else if (g.lossPct >= 30) lossBadgeClass = 'badge-red';
      else if (g.lossPct >= 20) lossBadgeClass = 'badge-amber';
      else if (g.lossPct > 0) lossBadgeClass = 'badge-blue';

      const childRepNames = (g.childBatches && g.childBatches.length > 0)
        ? ` <span class="text-xs text-muted">(Child: ${g.childBatches.map(cb => cb.batchNo).join(', ')})</span>`
        : '';
      const repInfo = g.stageReprocess > 0 ? ` | Reprocessed: <strong style="color:var(--accent-amber);">${formatNum(g.stageReprocess)}</strong>${childRepNames}` : '';
      const priceText = g.unitPrice > 0 
        ? ` | Loss Value: <strong style="color:var(--accent-red); font-size:13px;">₹${formatNum(Math.round(g.lossValue))}</strong> <span class="text-xs text-muted">(@₹${formatNum(g.unitPrice)})</span>` 
        : (g.effectiveLoss > 0 ? ' | Loss Value: <span class="text-xs text-muted">—</span>' : '');

      const groupHeader = `
        <tr style="background: rgba(239, 68, 68, 0.06); font-weight: bold; border-left: 4px solid var(--accent-red); border-top: 2px solid var(--border);">
          <td colspan="4" class="font-bold text-blue" style="padding: 12px 14px; font-size: 13px;">
            📦 #${idx + 1} Batch: <strong>${g.batchNo}</strong>
            <span class="badge badge-gray" style="margin-left: 8px;">Part: ${g.partNo}</span>
            <span class="badge badge-teal" style="margin-left: 8px;">JMREF: ${g.jmrefNo}</span>
            <span style="margin-left: 8px;">${statusBadge}</span>
            ${adminBadge}
          </td>
          <td colspan="5" class="font-bold text-danger" style="padding: 12px 14px; font-size: 13px; text-align: right;">
            Initial: <strong>${formatNum(g.initialQty)}</strong> | Final: <strong>${formatNum(g.completedQty)}</strong> | Total Lost: <strong>-${formatNum(g.effectiveLoss)} pcs</strong> (<span class="badge ${lossBadgeClass}">${g.lossPct.toFixed(1)}%</span>)${priceText}${repInfo}
          </td>
        </tr>`;

      // Export row for this batch summary
      dataRows.push([
        g.batchNo,
        g.partNo,
        g.jmrefNo,
        g.isCompleted ? 'Completed' : (g.status === 'rejected' ? 'Rejected' : 'Active WIP'),
        g.isChangedByAdmin ? 'Yes' : 'No',
        String(g.unitPrice || 0),
        String(g.initialQty),
        String(g.completedQty),
        String(g.effectiveLoss),
        String(Math.round(g.lossValue)),
        String(g.stageReprocess),
        g.lossPct.toFixed(1) + '%',
        g.date
      ]);

      const entriesHtml = g.records.map(e => {
        const u = users.find(usr => usr.id === e.recordedBy || usr.username === e.recordedBy);
        const recordedByName = u ? u.name : (e.recordedByName || e.userName || (e.notes && e.notes.includes('Quick') ? 'Admin (⚡ Quick Move)' : (e.recordedBy || '—')));
        const lossQ = Number(e.lossQty || 0);
        const lossValStr = lossQ > 0 
          ? `-${formatNum(lossQ)}${g.unitPrice > 0 ? ` <span class="text-xs" style="color:var(--accent-red); font-weight:600;">(₹${formatNum(Math.round(lossQ * g.unitPrice))})</span>` : ''}` 
          : '—';
        const repVal = (e.reprocessQty || 0) > 0 ? formatNum(e.reprocessQty) : '—';
        const inQ = Number(e.inputQty || 0);
        const outQ = Number(e.isRecheck ? e.recheckQty : (e.outputQty || 0));
        const defects = Math.max((e.lossQty || 0) + (e.reprocessQty || 0), Math.max(0, inQ - outQ));
        const stagePctNum = inQ > 0 ? ((defects / inQ) * 100) : 0;

        let badgeClass = 'badge-green';
        if (stagePctNum >= 50) badgeClass = 'badge-red font-bold';
        else if (stagePctNum >= 20) badgeClass = 'badge-amber';
        else if (stagePctNum > 0) badgeClass = 'badge-blue';

        const isEntryAdmin = e.notes && e.notes.toLowerCase().includes('changed via batch by admin');
        const adminNoteTag = isEntryAdmin 
          ? '<span class="badge badge-amber" style="font-size:10px; margin-left:6px;">⚙️ Admin Changed</span>' 
          : '';

        return `
          <tr style="border-bottom: 1px solid var(--border);">
            <td style="padding-left: 24px; color: var(--text-muted); font-size: 12px;">↳ ${(e.notes ? e.notes : g.batchNo)} ${adminNoteTag}</td>
            <td><span class="stage-chip ${(e.stage || '').toLowerCase().replace(/\s+/g, '')}">${STAGE_LABELS[e.stage] || e.stage || '—'}</span></td>
            <td>${formatNum(inQ)}</td>
            <td>${formatNum(outQ)}</td>
            <td class="font-bold ${lossQ > 0 ? 'text-danger' : 'text-muted'}">${lossValStr}</td>
            <td class="font-bold ${repVal !== '—' ? 'text-warning' : 'text-muted'}">${repVal}</td>
            <td><span class="badge ${badgeClass}">${stagePctNum.toFixed(1)}%</span></td>
            <td class="text-muted text-sm">${(e.date || e.createdAt || '').slice(0, 10)}</td>
            <td class="text-sm">${recordedByName}</td>
          </tr>
        `;
      }).join('');

      return groupHeader + entriesHtml;
    }).join('');

    // Summary row for export
    dataRows.push([
      'TOTAL', '', '', '', '', '',
      String(totalInitial),
      String(totalCompleted),
      String(totalLoss),
      String(Math.round(totalLossValue)),
      String(totalReprocess),
      overallLossPct,
      ''
    ]);

    const statCards = `
      <div style="display:flex; gap:16px; margin-bottom: 24px; flex-wrap:wrap;">
        <div class="stat-card blue" style="flex:1; min-width: 140px;">
          <div class="stat-label">Total Batches</div>
          <div class="stat-value blue">${formatNum(batchCards.length)}</div>
        </div>
        <div class="stat-card green" style="flex:1; min-width: 140px;">
          <div class="stat-label">Total Molded (Initial Qty)</div>
          <div class="stat-value green">${formatNum(totalInitial)}</div>
        </div>
        <div class="stat-card teal" style="flex:1; min-width: 140px;">
          <div class="stat-label">Total Completed (Passed Qty)</div>
          <div class="stat-value teal">${formatNum(totalCompleted)}</div>
        </div>
        <div class="stat-card red" style="flex:1; min-width: 140px;">
          <div class="stat-label">Total Batch Loss (Pcs)</div>
          <div class="stat-value red">-${formatNum(totalLoss)}</div>
          <div class="text-xs text-muted mt-1">Total physical scrap count</div>
        </div>
        <div class="stat-card red" style="flex:1.2; min-width: 180px; border-color: rgba(239, 68, 68, 0.4); background: rgba(239, 68, 68, 0.06);">
          <div class="stat-label" style="color:var(--accent-red); font-weight:700;">Total Quantity Loss on Value</div>
          <div class="stat-value text-danger" style="font-size:24px;">₹${formatNum(Math.round(totalLossValue))}</div>
          <div class="text-xs text-muted mt-1">Valuation loss based on part sale price</div>
        </div>
        <div class="stat-card ${parseFloat(overallLossPct) >= 50 ? 'red' : 'amber'}" style="flex:1; min-width: 140px;">
          <div class="stat-label">Overall Cumulative Loss %</div>
          <div class="stat-value ${parseFloat(overallLossPct) >= 50 ? 'red' : 'amber'}">${overallLossPct}</div>
        </div>
      </div>
    `;

    const html = `
      ${statCards}
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Batch / Detail</th>
              <th>Stage Name</th>
              <th>Input Qty</th>
              <th>Output Qty</th>
              <th>Qty Lost (Pcs &amp; Value)</th>
              <th>Reprocess Qty</th>
              <th>% Loss</th>
              <th>Date</th>
              <th>Recorded By</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml}
          </tbody>
        </table>
      </div>`;

    return { html, headers, dataRows };
  }

  // ── Stock Audit Discrepancy & Reconciliation Report ─────────
  function renderStockAuditReport(filters) {
    if (typeof DB === 'undefined' || !DB.AuditSessions) {
      return emptyState('Stock Audit data unavailable.');
    }

    let sessions = DB.AuditSessions.all();

    if (filters && filters.auditSessionId) {
      sessions = sessions.filter(s => s.id === filters.auditSessionId);
    }
    if (filters && filters.from) {
      sessions = sessions.filter(s => (s.startedAt || '').slice(0, 10) >= filters.from);
    }
    if (filters && filters.to) {
      sessions = sessions.filter(s => (s.startedAt || '').slice(0, 10) <= filters.to);
    }

    if (!sessions || sessions.length === 0) {
      return emptyState('No stock audit sessions found matching the selected criteria.');
    }

    const masterMap = {};
    if (DB.Master) {
      DB.Master.all().forEach(m => { masterMap[m.jmrefNo] = m; });
    }

    let totalSessions = sessions.length;
    let totalVerifiedBatches = 0;
    let totalVerifiedQty = 0;
    let totalExpectedQty = 0;
    let netVarianceQty = 0;
    let netVarianceValue = 0;
    let totalExactMatches = 0;

    const dataRows = [];

    sessions.forEach(s => {
      let records = DB.AuditRecords.bySession(s.id);

      if (filters && filters.jmref) {
        const q = filters.jmref.toLowerCase();
        records = records.filter(r => 
          (r.batchNo || '').toLowerCase().includes(q) ||
          (r.jmrefNo || '').toLowerCase().includes(q) ||
          (r.partNo || '').toLowerCase().includes(q)
        );
      }

      totalVerifiedBatches += records.length;

      let sessionCounted = 0;
      let sessionExpected = 0;
      let sessionVariance = 0;
      let sessionValue = 0;

      records.forEach(r => {
        const counted = Number(r.countedQty || 0);
        const expected = Number(r.expectedQty || 0);
        const diff = Number(r.varianceQty || (counted - expected));

        sessionCounted += counted;
        sessionExpected += expected;
        sessionVariance += diff;

        const part = masterMap[r.jmrefNo] || {};
        const price = Number(part.salePrice || part.standardCost || 0);
        sessionValue += (diff * price);

        if (r.verificationStatus === 'verified_match') totalExactMatches++;
      });

      totalVerifiedQty += sessionCounted;
      totalExpectedQty += sessionExpected;
      netVarianceQty += sessionVariance;
      netVarianceValue += sessionValue;

      const stageScopeName = s.stageScope === 'all' ? 'All Factory & Store' : (STAGE_LABELS[s.stageScope] || s.stageScope);

      dataRows.push([
        s.title || s.id,
        stageScopeName,
        s.status === 'in_progress' ? 'Active' : 'Closed',
        s.auditorName || '—',
        formatDate(s.startedAt),
        records.length,
        formatNum(sessionExpected),
        formatNum(sessionCounted),
        (sessionVariance > 0 ? '+' : '') + formatNum(sessionVariance),
        (sessionValue >= 0 ? '+' : '') + '₹' + formatNum(Math.round(sessionValue))
      ]);
    });

    const headers = ['Audit Session Title', 'Stage Scope', 'Status', 'Auditor', 'Start Date', 'Batches Verified', 'Expected Pcs', 'Counted Pcs', 'Net Variance (Pcs)', 'Net Variance Value (₹)'];

    const summaryCards = `
      <div class="stats-grid mb-6" style="grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap:16px;">
        <div class="stat-card">
          <div class="stat-label">Total Audit Sessions</div>
          <div class="stat-value text-blue">${totalSessions}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Total Verified Batches</div>
          <div class="stat-value text-teal">${formatNum(totalVerifiedBatches)}</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Physical Counted Stock</div>
          <div class="stat-value text-success">${formatNum(totalVerifiedQty)} pcs</div>
        </div>
        <div class="stat-card">
          <div class="stat-label">Net Financial Discrepancy</div>
          <div class="stat-value ${netVarianceValue < 0 ? 'text-danger' : (netVarianceValue > 0 ? 'text-warning' : 'text-muted')}">
            ${netVarianceValue >= 0 ? '+' : ''}₹${formatNum(Math.round(netVarianceValue))}
          </div>
        </div>
      </div>
    `;

    const html = `
      ${summaryCards}
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr>
          </thead>
          <tbody>
            ${dataRows.map(r => `
              <tr>
                <td class="font-bold text-blue">${r[0]}</td>
                <td>${r[1]}</td>
                <td><span class="badge ${r[2] === 'Active' ? 'badge-green' : 'badge-gray'}">${r[2]}</span></td>
                <td>${r[3]}</td>
                <td class="text-xs text-muted">${r[4]}</td>
                <td class="font-semibold">${r[5]}</td>
                <td>${r[6]}</td>
                <td class="font-bold text-success">${r[7]}</td>
                <td class="${String(r[8]).startsWith('-') ? 'text-danger font-bold' : (String(r[8]).startsWith('+') ? 'text-warning font-bold' : 'text-muted')}">${r[8]}</td>
                <td class="font-semibold">${r[9]}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>
    `;

    return { html, headers, dataRows };
  }

  // ── Missing Batches Cross-Session Audit Report ────────────
  function renderAuditMissingCrossSessionReport(filters) {
    const { auditSessionId, pendingStage, auditStatus, auditBatchStatus, jmref } = filters || {};

    const allSessions = DB.AuditSessions ? DB.AuditSessions.all().sort((a, b) => {
      if (a.status === 'in_progress' && b.status !== 'in_progress') return -1;
      if (a.status !== 'in_progress' && b.status === 'in_progress') return 1;
      const dateA = a.startedAt || a.createdAt || a.date || a.id || '';
      const dateB = b.startedAt || b.createdAt || b.date || b.id || '';
      return dateB.localeCompare(dateA);
    }) : [];
    if (!allSessions || allSessions.length === 0) {
      return emptyState('No stock audit sessions found. Please create a stock taking session first.');
    }

    const sessionMap = {};
    allSessions.forEach(s => { sessionMap[s.id] = s; });

    const isAllSessions = !auditSessionId;
    let primarySession = null;
    if (!isAllSessions) {
      primarySession = sessionMap[auditSessionId] || allSessions[0];
    }

    const allAuditRecords = DB.AuditRecords ? DB.AuditRecords.all() : [];
    const allBatches = DB.Batches.all();

    // Pre-index all audit records
    const allRecordsByBatchId = new Map();
    const allRecordsByBatchNo = new Map();
    for (let i = 0; i < allAuditRecords.length; i++) {
      const r = allAuditRecords[i];
      if (r.batchId) {
        let list = allRecordsByBatchId.get(r.batchId);
        if (!list) { list = []; allRecordsByBatchId.set(r.batchId, list); }
        list.push(r);
      }
      if (r.batchNo) {
        const clean = String(r.batchNo).trim().toLowerCase();
        let list = allRecordsByBatchNo.get(clean);
        if (!list) { list = []; allRecordsByBatchNo.set(clean, list); }
        list.push(r);
      }
    }

    const masterMap = {};
    if (DB.Master) {
      DB.Master.all().forEach(m => { masterMap[m.jmrefNo] = m; });
    }

    // Index stage records for expected qty calculations
    const allStageRecs = DB.StageRecords.all();
    const stageRecsMap = {};
    for (let i = 0; i < allStageRecs.length; i++) {
      const r = allStageRecs[i];
      if (r.batchId) {
        if (!stageRecsMap[r.batchId]) stageRecsMap[r.batchId] = [];
        stageRecsMap[r.batchId].push(r);
      }
    }

    function calculateBatchQty(batch) {
      if (!batch) return 0;
      if (batch.expectedQty != null) return Number(batch.expectedQty);
      if (batch.currentStage === 'store' || batch.status === 'completed') {
        if (batch.remainingQty != null) return Number(batch.remainingQty);
        if (batch.currentQty != null) return Number(batch.currentQty);
      }
      if (batch.currentQty != null) return Number(batch.currentQty);

      const stageRecs = stageRecsMap[batch.id];
      if (!stageRecs || stageRecs.length === 0) return batch.initialQty || 0;

      if (batch.currentStage === 'store' || batch.status === 'completed') {
        const storeRecs = stageRecs.filter(r => r.movedTo === 'store');
        if (storeRecs.length > 0) return storeRecs[storeRecs.length - 1].outputQty || 0;
      }

      const incoming = stageRecs.filter(r => r.movedTo === batch.currentStage);
      if (incoming.length > 0) {
        const last = incoming[incoming.length - 1];
        return last.isRecheck ? (last.recheckQty || 0) : (last.outputQty || 0);
      }
      return batch.initialQty || 0;
    }

    function safeEscape(str) {
      if (!str) return '';
      return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function decodeSessMissingSnapshot(sess) {
      if (!sess) return [];
      if (typeof StockAuditModule !== 'undefined' && typeof StockAuditModule.getSessionSnapshotMissing === 'function') {
        return StockAuditModule.getSessionSnapshotMissing(sess);
      }
      if (typeof sess.snapshotMissingCompact === 'string' && sess.snapshotMissingCompact.trim()) {
        try {
          const arr = JSON.parse(sess.snapshotMissingCompact);
          if (Array.isArray(arr) && arr.length > 0) {
            return arr.map(row => Array.isArray(row) ? {
              id: row[0] || '', batchNo: row[1] || '', jmrefNo: row[2] || '', partNo: row[3] || '',
              currentStage: row[4] || '', status: row[5] || 'active', initialQty: Number(row[6]) || 0,
              expectedQty: Number(row[7]) || 0, productionDate: row[8] || '', internalBatchNo: row[9] != null ? row[9] : null
            } : row).filter(Boolean);
          }
        } catch (e) {}
      }
      if (typeof sess.snapshotMissingIdsCompact === 'string' && sess.snapshotMissingIdsCompact.trim() && typeof sess.snapshotExpectedCompact === 'string' && sess.snapshotExpectedCompact.trim()) {
        try {
          const idsSet = new Set(JSON.parse(sess.snapshotMissingIdsCompact));
          const expArr = JSON.parse(sess.snapshotExpectedCompact);
          if (Array.isArray(expArr)) {
            return expArr.filter(row => Array.isArray(row) && idsSet.has(row[0])).map(row => ({
              id: row[0] || '', batchNo: row[1] || '', jmrefNo: row[2] || '', partNo: row[3] || '',
              currentStage: row[4] || '', status: row[5] || 'active', initialQty: Number(row[6]) || 0,
              expectedQty: Number(row[7]) || 0, productionDate: row[8] || '', internalBatchNo: row[9] != null ? row[9] : null
            }));
          }
        } catch (e) {}
      }
      return Array.isArray(sess.snapshotMissingList) ? sess.snapshotMissingList : [];
    }

    function getSessionMissingItems(sess) {
      if (!sess) return [];
      if (sess.status === 'completed') {
        const hasRecordedSnapshot =
          typeof sess.snapshotMissingCompact === 'string' ||
          typeof sess.snapshotMissingIdsCompact === 'string' ||
          Array.isArray(sess.snapshotMissingList) ||
          (sess.metrics && sess.metrics.missingBatches != null);
        if (hasRecordedSnapshot) {
          return decodeSessMissingSnapshot(sess);
        }
      }

      const sessRecords = DB.AuditRecords ? DB.AuditRecords.bySession(sess.id) : [];
      const verifiedIds = new Set(sessRecords.map(r => r.batchId).filter(Boolean));
      const verifiedNos = new Set(sessRecords.map(r => (r.batchNo || '').trim().toLowerCase()));
      const scope = sess.stageScope || 'all';
      const cutoff = sess.completedAt || null;
      const normDate = (typeof StockAuditModule !== 'undefined' && StockAuditModule.normalizeAuditDateStr)
        ? StockAuditModule.normalizeAuditDateStr
        : (d => String(d || '').slice(0, 10));
      const cutoffDate = normDate(cutoff || sess.startedAt);

      const expected = allBatches.filter(b => {
        if (!b) return false;
        const isVer = verifiedIds.has(b.id) || verifiedNos.has((b.batchNo || '').trim().toLowerCase());
        if (typeof StockAuditModule !== 'undefined' && StockAuditModule.isExcludedAuditBatch) {
          if (StockAuditModule.isExcludedAuditBatch(b, isVer)) return false;
        } else if (!isVer) {
          if (b.isArchived || b.status === 'rejected' || b.status === 'missing') return false;
          const bNo = String(b.batchNo || '').toUpperCase();
          if (bNo.includes('STK-ADJ') || bNo.includes('STK_ADJ') || bNo.includes('STKADJ')) return false;
          if ((b.status === 'completed' || b.currentStage === 'store') && b.remainingQty != null && Number(b.remainingQty) <= 0) return false;
        }
        const prodDate = normDate(b.productionDate);
        if (!isVer && sess.status === 'completed' && cutoff) {
          if (b.createdAt && b.createdAt > cutoff) return false;
          if (prodDate && cutoffDate && prodDate > cutoffDate) return false;
        }
        if (!isVer && sess.status === 'in_progress' && sess.startedAt && cutoffDate) {
          if (prodDate && prodDate > cutoffDate) return false;
        }
        if (isVer) return true;
        if (scope === 'all') return b.status === 'active' || b.currentStage === 'store' || b.status === 'completed';
        if (scope === 'store') return b.currentStage === 'store' || b.status === 'completed';
        return b.currentStage === scope && b.status === 'active';
      });

      return expected.filter(b => !verifiedIds.has(b.id) && !verifiedNos.has((b.batchNo || '').trim().toLowerCase()));
    }

    function resolveLiveBatchStatus(liveB, fallbackB) {
      const raw = (liveB && liveB.status) || (fallbackB && fallbackB.status) || 'active';
      const stg = (liveB && liveB.currentStage) || (fallbackB && fallbackB.currentStage) || 'store';
      if (raw === 'missing') return 'missing';
      if (raw === 'rejected') return 'rejected';
      if (raw === 'completed' || stg === 'store') return 'completed';
      return 'active';
    }

    let missingList = [];
    if (isAllSessions) {
      const missingBatchMap = new Map();
      allSessions.forEach(sess => {
        const sessMissing = getSessionMissingItems(sess);
        sessMissing.forEach(b => {
          const key = b.id || (b.batchNo || '').trim().toLowerCase();
          if (!key) return;
          const sessTitle = sess.title || sess.id;
          if (!missingBatchMap.has(key)) {
            missingBatchMap.set(key, { ...b, missingInSessions: [sessTitle] });
          } else {
            const existing = missingBatchMap.get(key);
            if (!existing.missingInSessions.includes(sessTitle)) {
              existing.missingInSessions.push(sessTitle);
            }
          }
        });
      });
      missingList = Array.from(missingBatchMap.values());
    } else {
      missingList = getSessionMissingItems(primarySession).map(b => ({ ...b, missingInSessions: [primarySession.title || primarySession.id] }));
    }

    // Cross-validate missing batches and resolve live DB batch status
    let enrichedItems = missingList.map(b => {
      const bId = b.id;
      const cleanNo = String(b.batchNo || '').trim().toLowerCase();
      const liveB = (typeof DB !== 'undefined' && DB.Batches)
        ? (DB.Batches.find(bId) || (b.batchNo ? DB.Batches.find(b.batchNo) : null) || b)
        : b;
      const liveStatus = resolveLiveBatchStatus(liveB, b);
      const liveStage = liveB.currentStage || b.currentStage || 'store';

      const matchesById = (allRecordsByBatchId.get(bId) || []).filter(r => isAllSessions ? true : r.sessionId !== primarySession.id);
      const matchesByNo = (allRecordsByBatchNo.get(cleanNo) || []).filter(r => isAllSessions ? true : r.sessionId !== primarySession.id);

      const seen = new Set();
      const otherMatches = [];
      [...matchesById, ...matchesByNo].forEach(r => {
        if (!seen.has(r.id)) {
          seen.add(r.id);
          otherMatches.push(r);
        }
      });
      otherMatches.sort((x, y) => (y.scannedAt || '').localeCompare(x.scannedAt || ''));

      const isValidatedElsewhere = otherMatches.length > 0;
      const isActualMissing = !isValidatedElsewhere;
      const latestRec = isValidatedElsewhere ? otherMatches[0] : null;
      const latestSess = latestRec ? (sessionMap[latestRec.sessionId] || { title: latestRec.sessionId }) : null;
      const hasStageMismatch = Boolean(latestRec && latestRec.scannedStage && liveStage && latestRec.scannedStage !== liveStage);

      const expQty = calculateBatchQty(b);
      const part = masterMap[b.jmrefNo] || {};
      const unitPrice = Number(part.salePrice || part.standardCost || 0);
      const deficitValue = expQty * unitPrice;

      return {
        batch: b,
        liveBatch: liveB,
        liveStatus,
        liveStage,
        missingInSessions: b.missingInSessions || (primarySession ? [primarySession.title || primarySession.id] : []),
        expQty,
        unitPrice,
        deficitValue,
        isValidatedElsewhere,
        isActualMissing,
        hasStageMismatch,
        otherMatches,
        latestRec,
        latestSess
      };
    });

    // Apply Filter Criteria before aggregating cards/stage table so all counts reconcile 100%
    if (pendingStage) {
      enrichedItems = enrichedItems.filter(i => i.liveStage === pendingStage);
    }

    if (auditStatus) {
      if (auditStatus === 'actual_missing') {
        enrichedItems = enrichedItems.filter(i => i.isActualMissing);
      } else if (auditStatus === 'validated_other') {
        enrichedItems = enrichedItems.filter(i => i.isValidatedElsewhere);
      } else if (auditStatus === 'stage_mismatch') {
        enrichedItems = enrichedItems.filter(i => i.hasStageMismatch);
      }
    }

    if (auditBatchStatus) {
      enrichedItems = enrichedItems.filter(i => i.liveStatus === auditBatchStatus);
    }

    if (jmref) {
      const q = jmref.toLowerCase();
      enrichedItems = enrichedItems.filter(i => 
        (i.batch.batchNo || '').toLowerCase().includes(q) ||
        (i.batch.jmrefNo || '').toLowerCase().includes(q) ||
        (i.batch.partNo || '').toLowerCase().includes(q)
      );
    }

    // Compute Stage Breakdown on the active filtered dataset so table + stage rows + KPI cards match identically
    const STAGES_CONFIG = [
      { key: 'store', label: 'Finished Goods Store', icon: '🏪' },
      { key: 'waiting-visual', label: 'Waiting for Visual', icon: '⏳' },
      { key: 'visual', label: 'Visual Inspection', icon: '👁️' },
      { key: 'gauge', label: 'Gauge Inspection', icon: '📏' },
      { key: 'quality', label: 'Quality Final QC', icon: '⭐' },
      { key: 'production', label: 'Production / Moulding', icon: '🏭' },
      { key: 'cryogenic', label: 'Cryogenic Deflashing', icon: '❄️' },
      { key: 'deflashing', label: 'Manual DE Flashing', icon: '🔧' },
      { key: 'waiting-trimming', label: 'Waiting for Trimming', icon: '⏳' },
      { key: 'trimming', label: 'Trimming', icon: '✂️' },
      { key: 'post-curing', label: 'Post Curing', icon: '🔥' }
    ];

    const stageBreakdown = {};
    STAGES_CONFIG.forEach(st => {
      stageBreakdown[st.key] = {
        ...st,
        missingInSession: 0,
        missingQtyInSession: 0,
        liveActive: 0,
        liveMissing: 0,
        liveCompleted: 0,
        liveRejected: 0,
        validatedOther: 0,
        actualMissing: 0,
        actualMissingQty: 0,
        actualMissingVal: 0
      };
    });

    enrichedItems.forEach(item => {
      const stKey = item.liveStage || 'store';
      if (!stageBreakdown[stKey]) {
        stageBreakdown[stKey] = {
          key: stKey,
          label: STAGE_LABELS[stKey] || stKey,
          icon: '📦',
          missingInSession: 0,
          missingQtyInSession: 0,
          liveActive: 0,
          liveMissing: 0,
          liveCompleted: 0,
          liveRejected: 0,
          validatedOther: 0,
          actualMissing: 0,
          actualMissingQty: 0,
          actualMissingVal: 0
        };
      }
      const sb = stageBreakdown[stKey];
      sb.missingInSession++;
      sb.missingQtyInSession += item.expQty;
      if (item.liveStatus === 'missing') sb.liveMissing++;
      else if (item.liveStatus === 'completed') sb.liveCompleted++;
      else if (item.liveStatus === 'rejected') sb.liveRejected++;
      else sb.liveActive++;

      if (item.isValidatedElsewhere) {
        sb.validatedOther++;
      } else {
        sb.actualMissing++;
        sb.actualMissingQty += item.expQty;
        sb.actualMissingVal += item.deficitValue;
      }
    });

    // Exact summary totals matching the detailed table
    const totalMissingInSession = enrichedItems.length;
    const totalLiveActive = enrichedItems.filter(i => i.liveStatus === 'active').length;
    const totalLiveMissing = enrichedItems.filter(i => i.liveStatus === 'missing').length;
    const totalLiveCompleted = enrichedItems.filter(i => i.liveStatus === 'completed').length;
    const totalLiveRejected = enrichedItems.filter(i => i.liveStatus === 'rejected').length;
    const totalMissingQtyInSession = enrichedItems.reduce((s, i) => s + i.expQty, 0);
    const totalValidatedElsewhere = enrichedItems.filter(i => i.isValidatedElsewhere).length;
    const totalActualMissing = enrichedItems.filter(i => i.isActualMissing).length;
    const totalActualMissingQty = enrichedItems.filter(i => i.isActualMissing).reduce((s, i) => s + i.expQty, 0);
    const totalActualMissingVal = enrichedItems.filter(i => i.isActualMissing).reduce((s, i) => s + i.deficitValue, 0);

    // Sort by actual missing first, then deficit value descending
    enrichedItems.sort((a, b) => {
      if (a.isActualMissing !== b.isActualMissing) return a.isActualMissing ? -1 : 1;
      return b.deficitValue - a.deficitValue;
    });

    // Prepare table headers and data rows for display & export
    const headers = isAllSessions ? [
      '#',
      'Batch No',
      'JMREF No',
      'Part No',
      'Batch Status',
      'Expected Stage',
      'Expected Pcs',
      'Unscanned in Session(s)',
      'Cross-Session Audit Status',
      'Validated Session',
      'Scanned Stage Elsewhere',
      'Counted Pcs Elsewhere',
      'Auditor & Date',
      'Deficit Value (₹)'
    ] : [
      '#',
      'Batch No',
      'JMREF No',
      'Part No',
      'Batch Status',
      'Expected Stage',
      'Expected Pcs',
      'Cross-Session Audit Status',
      'Validated Session',
      'Scanned Stage Elsewhere',
      'Counted Pcs Elsewhere',
      'Auditor & Date',
      'Deficit Value (₹)'
    ];

    const dataRows = enrichedItems.map((item, idx) => {
      const b = item.batch;
      const liveB = item.liveBatch || b;
      const rec = item.latestRec;
      const sess = item.latestSess;

      let statusText = 'Actual Missing Everywhere';
      if (item.isValidatedElsewhere) {
        statusText = item.hasStageMismatch ? 'Stage Shift (Found Elsewhere)' : 'Validated in Other Session';
      }

      let liveStatusLabel = 'Active';
      if (item.liveStatus === 'missing') liveStatusLabel = 'Missing';
      else if (item.liveStatus === 'completed') liveStatusLabel = 'Completed (Store)';
      else if (item.liveStatus === 'rejected') liveStatusLabel = 'Rejected';
      else if (liveB.missingResolvedAt) liveStatusLabel = 'Active (Post-Audit Active)';

      const row = [
        idx + 1,
        b.batchNo || '-',
        b.jmrefNo || '-',
        b.partNo || '-',
        liveStatusLabel,
        STAGE_LABELS[item.liveStage] || item.liveStage || '-',
        formatNum(item.expQty)
      ];

      if (isAllSessions) {
        row.push((item.missingInSessions || []).join('; '));
      }

      row.push(
        statusText,
        sess ? (sess.title || sess.id) : '—',
        rec ? (STAGE_LABELS[rec.scannedStage] || rec.scannedStage) : '—',
        rec ? formatNum(rec.countedQty) : '—',
        rec ? `${rec.scannedBy || '—'} (${(rec.scannedAt || '').slice(0, 10)})` : '—',
        item.isActualMissing ? `₹${formatNum(Math.round(item.deficitValue))}` : '₹0'
      );

      return row;
    });

    // UI HTML construction
    const summaryCards = `
      <div style="background:linear-gradient(135deg, ${isAllSessions ? 'rgba(37,99,235,0.06), rgba(16,185,129,0.06)' : 'rgba(239,68,68,0.06), rgba(245,158,11,0.06)'}); border:1px solid ${isAllSessions ? 'rgba(37,99,235,0.2)' : 'rgba(239,68,68,0.2)'}; border-radius:12px; padding:16px 20px; margin-bottom:20px;">
        <div class="flex items-center justify-between" style="flex-wrap:wrap; gap:12px;">
          <div>
            <div class="flex items-center gap-2">
              <span style="font-size:20px;">${isAllSessions ? '🌐' : '🚨'}</span>
              <h3 class="font-bold" style="font-size:16px; margin:0; color:var(--text-main);">
                ${isAllSessions 
                  ? `Factory-Wide Consolidated Audit Reconciliation (Across All <span class="text-blue">${allSessions.length}</span> Monthly Sessions)` 
                  : `Audited Session: <span class="text-blue">${safeEscape(primarySession.title || primarySession.id)}</span>`}
              </h3>
              ${isAllSessions ? `
                <span class="badge badge-blue">Enterprise Master</span>
              ` : `
                <span class="badge ${primarySession.status === 'in_progress' ? 'badge-green' : 'badge-gray'}">
                  ${primarySession.status === 'in_progress' ? '🟢 Active' : '🔒 Closed'}
                </span>
              `}
            </div>
            <div class="text-xs text-muted mt-1">
              ${isAllSessions 
                ? `Cross-checking all factory stages across all recorded sessions. Live DB statuses synced: ${formatNum(totalLiveActive)} Active, ${formatNum(totalLiveMissing)} Missing${totalLiveCompleted > 0 ? `, ${formatNum(totalLiveCompleted)} Completed` : ''}${totalLiveRejected > 0 ? `, ${formatNum(totalLiveRejected)} Rejected` : ''}.`
                : `Scope: <strong>${primarySession.stageScope === 'all' ? 'All Factory & Store' : (STAGE_LABELS[primarySession.stageScope] || primarySession.stageScope)}</strong> | Auditor: <strong>${safeEscape(primarySession.auditorName || '—')}</strong> | Started: <strong>${(primarySession.startedAt || '').slice(0, 10)}</strong>`}
            </div>
          </div>
          <div class="text-xs font-semibold text-muted">
            ${isAllSessions 
              ? `Total Monthly Sessions Analyzed: <strong class="text-blue">${allSessions.length}</strong>`
              : `Cross-matched across <strong class="text-blue">${allSessions.length - 1}</strong> other audit session(s)`}
          </div>
        </div>
      </div>

      <div class="stats-grid mb-6" style="grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap:14px;">
        <div class="stat-card" style="border-left:4px solid #64748b;">
          <div class="stat-label">${isAllSessions ? 'Unscanned Batches' : 'Missing in Session'}</div>
          <div class="stat-value" style="color:var(--text-main);">${formatNum(totalMissingInSession)}</div>
          <div class="text-xs text-muted mt-1">${formatNum(totalMissingQtyInSession)} pcs total</div>
        </div>
        <div class="stat-card" style="border-left:4px solid #16a34a;">
          <div class="stat-label">✓ Live Active Batches</div>
          <div class="stat-value text-success">${formatNum(totalLiveActive)}</div>
          <div class="text-xs text-muted mt-1">${totalLiveCompleted > 0 ? `+ ${formatNum(totalLiveCompleted)} Completed (Store)` : 'Active WIP in DB'}</div>
        </div>
        <div class="stat-card" style="border-left:4px solid #dc2626;">
          <div class="stat-label">⚠️ Live Missing Batches</div>
          <div class="stat-value text-danger font-bold">${formatNum(totalLiveMissing)}</div>
          <div class="text-xs text-muted mt-1">${totalLiveRejected > 0 ? `+ ${formatNum(totalLiveRejected)} Rejected` : 'Flagged Missing in DB'}</div>
        </div>
        <div class="stat-card" style="border-left:4px solid #10b981;">
          <div class="stat-label">Validated Elsewhere</div>
          <div class="stat-value text-success">${formatNum(totalValidatedElsewhere)}</div>
          <div class="text-xs text-muted mt-1">Scanned in another session</div>
        </div>
        <div class="stat-card" style="border-left:4px solid #ef4444;">
          <div class="stat-label">🚨 Actual Missing Everywhere</div>
          <div class="stat-value text-danger font-bold">${formatNum(totalActualMissing)}</div>
          <div class="text-xs text-danger mt-1 font-semibold">Unscanned in ALL sessions</div>
        </div>
        <div class="stat-card" style="border-left:4px solid #f59e0b;">
          <div class="stat-label">Actual Deficit Pieces</div>
          <div class="stat-value text-amber">${formatNum(totalActualMissingQty)} pcs</div>
          <div class="text-xs text-muted mt-1">Est. Value: ₹${formatNum(Math.round(totalActualMissingVal))}</div>
        </div>
      </div>
    `;

    // Stage-Wise Summary Breakdown Table
    const stageBreakdownRows = Object.values(stageBreakdown).filter(sb => sb.missingInSession > 0);
    const stageTableHtml = `
      <div class="card mb-6" style="padding:16px 20px;">
        <div class="flex items-center justify-between mb-3">
          <h4 class="font-bold text-sm" style="margin:0; color:var(--text-main);">
            📊 Stage-Wise Active / Missing &amp; Cross-Session Verification Breakdown
          </h4>
          <span class="text-xs text-muted">Showing all stages matching filters</span>
        </div>
        
        <div class="table-wrap">
          <table class="data-table" style="font-size:12.5px;">
            <thead>
              <tr style="background:rgba(0,0,0,0.02);">
                <th>Stage Location</th>
                <th>Unscanned</th>
                <th>✓ Active</th>
                <th>🏪 Completed</th>
                <th>⚠️ Missing</th>
                <th>Validated Elsewhere</th>
                <th>🚨 Actual Missing</th>
                <th>Actual Deficit (Pcs)</th>
                <th>Est. Deficit (₹)</th>
                <th>Stage Status</th>
              </tr>
            </thead>
            <tbody>
              ${stageBreakdownRows.length === 0 ? `
                <tr><td colspan="10" class="text-center text-muted py-3">🎉 Zero missing batches across all stages!</td></tr>
              ` : stageBreakdownRows.map(sb => `
                <tr>
                  <td class="font-bold">${sb.icon} ${sb.label}</td>
                  <td>${sb.missingInSession} <span class="text-xs text-muted">(${formatNum(sb.missingQtyInSession)} pcs)</span></td>
                  <td><span class="badge badge-green font-bold">${sb.liveActive}</span></td>
                  <td><span class="badge badge-blue">${sb.liveCompleted}</span></td>
                  <td><span class="badge ${sb.liveMissing > 0 ? 'badge-danger font-bold' : 'badge-gray'}">${sb.liveMissing}</span></td>
                  <td><span class="badge badge-green font-bold">${sb.validatedOther}</span></td>
                  <td><span class="badge ${sb.actualMissing > 0 ? 'badge-danger font-bold' : 'badge-gray'}">${sb.actualMissing}</span></td>
                  <td class="${sb.actualMissingQty > 0 ? 'text-danger font-bold' : 'text-muted'}">${formatNum(sb.actualMissingQty)}</td>
                  <td class="${sb.actualMissingVal > 0 ? 'text-danger font-semibold' : 'text-muted'}">₹${formatNum(Math.round(sb.actualMissingVal))}</td>
                  <td>
                    ${sb.actualMissing === 0 ? '<span class="badge badge-green">100% Accounted</span>' : `<span class="badge badge-red font-bold">${Math.round((sb.actualMissing / sb.missingInSession) * 100)}% Deficit</span>`}
                  </td>
                </tr>
              `).join('')}
            </tbody>
            ${stageBreakdownRows.length > 0 ? `
              <tfoot>
                <tr class="font-bold" style="background:rgba(0,0,0,0.03);">
                  <td>TOTAL</td>
                  <td>${formatNum(totalMissingInSession)} (${formatNum(totalMissingQtyInSession)} pcs)</td>
                  <td class="text-success">${formatNum(totalLiveActive)}</td>
                  <td class="text-blue">${formatNum(totalLiveCompleted)}</td>
                  <td class="text-danger">${formatNum(totalLiveMissing)}</td>
                  <td class="text-success">${formatNum(totalValidatedElsewhere)}</td>
                  <td class="text-danger">${formatNum(totalActualMissing)}</td>
                  <td class="text-danger">${formatNum(totalActualMissingQty)}</td>
                  <td class="text-danger">₹${formatNum(Math.round(totalActualMissingVal))}</td>
                  <td>
                    <span class="badge ${totalActualMissing === 0 ? 'badge-green' : 'badge-amber'}">
                      ${totalMissingInSession > 0 ? Math.round((totalValidatedElsewhere / totalMissingInSession) * 100) : 100}% Accounted
                    </span>
                  </td>
                </tr>
              </tfoot>
            ` : ''}
          </table>
        </div>
      </div>
    `;

    // Detailed missing batches table
    const tableHtml = `
      <div class="card" style="padding:16px 20px;">
        <div class="flex items-center justify-between mb-3" style="flex-wrap:wrap; gap:10px;">
          <h4 class="font-bold text-sm" style="margin:0; color:var(--text-main);">
            📋 Missing Batches Detailed Audit Trail (${enrichedItems.length} entries &mdash; ${formatNum(totalLiveActive)} Active, ${formatNum(totalLiveMissing)} Missing${totalLiveCompleted > 0 ? `, ${formatNum(totalLiveCompleted)} Completed` : ''}${totalLiveRejected > 0 ? `, ${formatNum(totalLiveRejected)} Rejected` : ''})
          </h4>
          <div class="text-xs text-muted">
            ${auditStatus ? `Validation: <strong>${auditStatus.replace('_', ' ').toUpperCase()}</strong>` : 'All Validation Statuses'}${auditBatchStatus ? ` | Live Status: <strong>${auditBatchStatus.toUpperCase()}</strong>` : ''}
          </div>
        </div>

        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:40px;">#</th>
                <th>Batch No</th>
                <th>JMREF No</th>
                <th>Part No</th>
                <th>Batch Status</th>
                <th>Expected Stage</th>
                <th>Expected Pcs</th>
                ${isAllSessions ? '<th>Unscanned In Session(s)</th>' : ''}
                <th>Cross-Session Audit Status</th>
                <th>Validated Session</th>
                <th>Scanned Stage</th>
                <th>Counted Pcs</th>
                <th>Auditor &amp; Date</th>
                <th>Deficit (₹)</th>
              </tr>
            </thead>
            <tbody>
              ${enrichedItems.length === 0 ? `
                <tr><td colspan="${isAllSessions ? 14 : 13}" class="text-center text-muted py-4">No missing batches match the current filter criteria.</td></tr>
              ` : enrichedItems.map((item, idx) => {
                const b = item.batch;
                const liveB = item.liveBatch || b;
                const rec = item.latestRec;
                const sess = item.latestSess;

                let statusBadge = '';
                if (item.isActualMissing) {
                  statusBadge = '<span class="badge badge-danger font-bold" style="background:#fee2e2; color:#b91c1c; border:1px solid #fca5a5;">🚨 ACTUAL MISSING</span>';
                } else if (item.hasStageMismatch) {
                  statusBadge = '<span class="badge badge-purple font-bold" style="background:#ede9fe; color:#6d28d9; border:1px solid #ddd6fe;">⚠️ STAGE SHIFT</span>';
                } else {
                  statusBadge = '<span class="badge badge-green font-bold" style="background:#d1fae5; color:#065f46; border:1px solid #a7f3d0;">✅ VALIDATED ELSEWHERE</span>';
                }

                let liveBadge = '';
                if (item.liveStatus === 'missing') {
                  liveBadge = '<span class="badge badge-danger font-bold" style="background:#fee2e2; color:#b91c1c; border:1px solid #fca5a5;">⚠️ Missing</span>';
                } else if (item.liveStatus === 'completed') {
                  liveBadge = '<span class="badge badge-blue font-bold">🏪 Completed (Store)</span>';
                } else if (item.liveStatus === 'rejected') {
                  liveBadge = '<span class="badge badge-gray font-bold">🚫 Rejected</span>';
                } else {
                  liveBadge = `<span class="badge badge-green font-bold" style="background:#d1fae5; color:#065f46; border:1px solid #a7f3d0;">✓ Active</span>${liveB.missingResolvedAt ? '<div class="text-xs text-success mt-0.5" style="font-size:10px;">Post-Audit Active</div>' : ''}`;
                }

                return `
                  <tr style="${item.isActualMissing ? 'background:rgba(239,68,68,0.02);' : ''}">
                    <td>${idx + 1}</td>
                    <td>
                      <a href="javascript:void(0)" onclick="GenealogyModule?.openBatchModal('${safeEscape(b.batchNo)}')" class="font-bold text-blue hover:underline">
                        ${safeEscape(b.batchNo)}
                      </a>
                    </td>
                    <td><span class="badge badge-teal">${safeEscape(b.jmrefNo || '—')}</span></td>
                    <td class="font-semibold text-xs">${safeEscape(b.partNo || '—')}</td>
                    <td>${liveBadge}</td>
                    <td><span class="stage-chip ${item.liveStage}">${STAGE_LABELS[item.liveStage] || item.liveStage}</span></td>
                    <td class="font-bold">${formatNum(item.expQty)}</td>
                    ${isAllSessions ? `
                      <td class="text-xs">
                        ${(item.missingInSessions || []).map(s => `<span class="badge badge-gray" style="font-size:10px; display:inline-block; margin:1px 0;" title="${safeEscape(s)}">${safeEscape(s.length > 20 ? s.slice(0, 18) + '...' : s)}</span>`).join(' ')}
                      </td>
                    ` : ''}
                    <td>${statusBadge}</td>
                    <td class="text-xs">
                      ${sess ? `<span class="font-semibold text-blue" title="${safeEscape(sess.title || sess.id)}">${safeEscape((sess.title || sess.id).slice(0, 24))}</span>` : '<span class="text-muted">—</span>'}
                    </td>
                    <td>
                      ${rec ? `<span class="badge ${item.hasStageMismatch ? 'badge-amber font-bold' : 'badge-blue'}">${STAGE_LABELS[rec.scannedStage] || rec.scannedStage}</span>` : '<span class="text-muted">—</span>'}
                    </td>
                    <td>
                      ${rec ? `<span class="font-bold text-success">${formatNum(rec.countedQty)}</span>` : '<span class="text-muted">—</span>'}
                    </td>
                    <td class="text-xs text-muted">
                      ${rec ? `${safeEscape(rec.scannedBy || 'Auditor')}<br><span style="font-size:10.5px;">${(rec.scannedAt || '').slice(0, 10)}</span>` : '—'}
                    </td>
                    <td class="${item.isActualMissing ? 'text-danger font-bold' : 'text-muted'}">
                      ${item.isActualMissing ? '₹' + formatNum(Math.round(item.deficitValue)) : '—'}
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    const html = `
      ${summaryCards}
      ${stageTableHtml}
      ${tableHtml}
    `;

    return { html, headers, dataRows };
  }

  // ── Subcontractor Batches Report (by Production Date) ─────
  function renderSubBatchesReport(filters) {
    const { from, to, jmref, subcontractorId } = filters || {};
    const batches = DB.Batches.all();
    const stageRecs = DB.StageRecords.all();
    const subcontractors = DB.Subcontractors.all();
    const master = DB.Master.all();

    let subBatches = batches.filter(b => b.productionType === 'subcontractor' || b.subcontractorId);

    if (subcontractorId) {
      subBatches = subBatches.filter(b => b.subcontractorId === subcontractorId);
    }

    if (jmref) {
      const q = jmref.toLowerCase();
      subBatches = subBatches.filter(b => {
        const p = master.find(m => m.jmrefNo === b.jmrefNo) || {};
        return (b.batchNo || '').toLowerCase().includes(q) ||
               (b.jmrefNo || '').toLowerCase().includes(q) ||
               (p.partNo || b.partNo || '').toLowerCase().includes(q);
      });
    }

    subBatches = filterByDateRange(subBatches, 'productionDate', from, to);

    if (!subBatches.length) {
      return emptyState('No subcontractor batches found matching the selected Production Date and filter criteria.');
    }

    subBatches.sort((a, b) => {
      const dateA = a.productionDate || a.createdAt || a.date || '';
      const dateB = b.productionDate || b.createdAt || b.date || '';
      const dateCompare = dateB.localeCompare(dateA);
      if (dateCompare !== 0) return dateCompare;
      return (b.batchNo || '').localeCompare(a.batchNo || '', undefined, { numeric: true, sensitivity: 'base' });
    });

    let totalProductionQty = 0;
    let totalCurrentQty = 0;
    let activeWipCount = 0;
    let completedCount = 0;

    const dataRows = subBatches.map((b, idx) => {
      const sub = subcontractors.find(s => s.id === b.subcontractorId) || {};
      const subName = sub.name || 'Unknown / Unassigned';
      const p = master.find(m => m.jmrefNo === b.jmrefNo) || {};

      let currentQty = b.initialQty || 0;
      if (b.currentStage !== 'production') {
        const incoming = stageRecs.filter(r => r.batchId === b.id && r.movedTo === b.currentStage);
        if (incoming.length > 0) {
          const lastRec = incoming[incoming.length - 1];
          currentQty = lastRec.isRecheck ? lastRec.recheckQty : lastRec.outputQty;
        }
      }

      // Determine true quantity mentioned in Production stage
      const prodRecs = stageRecs.filter(r => r.batchId === b.id && (r.stage === 'production' || r.movedFrom === 'production'));
      let prodQty = 0;
      if (prodRecs.length > 0) {
        prodRecs.sort((r1, r2) => (r1.createdAt || r1.date || '').localeCompare(r2.createdAt || r2.date || ''));
        const creationRec = prodRecs.find(r => r.notes === 'Batch created' || r.notes === 'Physical Stock Intake Batch') || prodRecs[0];
        prodQty = Number(creationRec.inputQty || creationRec.outputQty || 0);
      }
      if (b.currentStage === 'production' && Number(b.initialQty || 0) > 0) {
        prodQty = Number(b.initialQty);
      } else if (!prodQty) {
        prodQty = Number(b.initialQty || 0);
        if (!prodQty) {
          const bRecs = stageRecs.filter(r => r.batchId === b.id);
          if (bRecs.length > 0) {
            bRecs.sort((r1, r2) => (r1.createdAt || r1.date || '').localeCompare(r2.createdAt || r2.date || ''));
            prodQty = Number(bRecs[0].inputQty || bRecs[0].outputQty || 0);
          }
        }
      }

      totalProductionQty += prodQty;
      totalCurrentQty += currentQty;

      if (b.status === 'completed') completedCount++;
      else if (b.status === 'active') activeWipCount++;

      const prodDate = (b.productionDate || b.createdAt || '').slice(0, 10);
      const stageLabel = STAGE_LABELS[b.currentStage] || b.currentStage || 'Production';

      return [
        String(idx + 1),
        prodDate,
        subName,
        b.batchNo,
        b.jmrefNo || '—',
        p.partNo || b.partNo || '—',
        p.description || b.description || '—',
        stageLabel,
        b.status === 'completed' ? 'Completed' : (b.status === 'rejected' ? 'Rejected' : 'Active WIP'),
        formatNum(prodQty),
        formatNum(currentQty)
      ];
    });

    const headers = ['#', 'Production Date', 'Subcontractor', 'Batch No', 'JMREF No', 'Part No', 'Description', 'Current Stage', 'Status', 'Production Stock (Pcs)', 'Current Qty (Pcs)'];

    const summaryCards = `
      <div class="stats-grid mb-6" style="grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap:16px;">
        <div class="stat-card blue">
          <div class="stat-label">Total Subcontractor Batches</div>
          <div class="stat-value text-blue">${dataRows.length}</div>
        </div>
        <div class="stat-card teal">
          <div class="stat-label">Production Stock</div>
          <div class="stat-value text-teal">${formatNum(totalProductionQty)} pcs</div>
        </div>
        <div class="stat-card amber">
          <div class="stat-label">Active WIP Batches</div>
          <div class="stat-value text-amber">${activeWipCount} (${formatNum(totalCurrentQty)} pcs)</div>
        </div>
        <div class="stat-card green">
          <div class="stat-label">Completed Batches</div>
          <div class="stat-value text-success">${completedCount}</div>
        </div>
      </div>
    `;

    const htmlRows = dataRows.map(r => `
      <tr>
        <td class="text-muted text-xs">${r[0]}</td>
        <td class="font-bold">${formatDate(r[1])}</td>
        <td><span class="badge badge-amber">🏢 ${r[2]}</span></td>
        <td class="font-semibold text-blue">${r[3]}</td>
        <td><span class="badge badge-teal">${r[4]}</span></td>
        <td class="font-semibold">${r[5]}</td>
        <td class="text-muted text-xs">${escapeHtml(r[6])}</td>
        <td><span class="badge badge-blue">${r[7]}</span></td>
        <td>
          <span class="badge ${r[8] === 'Completed' ? 'badge-green' : (r[8] === 'Rejected' ? 'badge-red' : 'badge-amber')}">${r[8]}</span>
        </td>
        <td class="font-bold">${r[9]}</td>
        <td class="font-bold text-success">${r[10]}</td>
      </tr>
    `).join('');

    const html = `
      ${summaryCards}
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>${headers.map(h => `<th>${h}</th>`).join('')}</tr>
          </thead>
          <tbody>
            ${htmlRows}
          </tbody>
        </table>
      </div>
    `;

    return { html, headers, dataRows };
  }

  // ── 3-Stage Process Report (Cryogenic, Manual De-Flashing & Trimming) ──
  function renderCryoDeflashTrimReport(filters) {
    const { from, to, jmref, cftWip } = filters || {};
    const master = (typeof DB !== 'undefined' && DB.Master) ? DB.Master.all() : [];
    const batches = (typeof DB !== 'undefined' && DB.Batches) 
      ? (DB.Batches.allIncludeArchived ? DB.Batches.allIncludeArchived() : DB.Batches.all()) 
      : [];
    const stageRecs = (typeof DB !== 'undefined' && DB.StageRecords) ? DB.StageRecords.all() : [];

    function isThreeStageFlow(pf) {
      if (!pf) return false;
      const u = String(pf).toUpperCase().replace(/\s+/g, '');
      const hasCryo = u.includes('C') || u.includes('CRYO');
      const hasFlash = u.includes('F') || u.includes('FL') || u.includes('FLASH') || u.includes('DEFLASH');
      const hasTrim = u.includes('T') || u.includes('TRIM');
      return hasCryo && hasFlash && hasTrim;
    }

    // Index Master parts by upper-case JMREF
    const masterMap = new Map();
    master.forEach(m => {
      if (m.jmrefNo) {
        masterMap.set(m.jmrefNo.trim().toUpperCase(), m);
      }
    });

    // Index stage records by batchId
    const stageRecsByBatch = new Map();
    stageRecs.forEach(r => {
      if (!r.batchId) return;
      if (!stageRecsByBatch.has(r.batchId)) stageRecsByBatch.set(r.batchId, []);
      stageRecsByBatch.get(r.batchId).push(r);
    });

    // Collect all batches that have moved through all 3 stages (Cryogenic, DE Flashing, and Trimming)
    const actualBatches = [];

    batches.forEach(b => {
      if (!b.batchNo) return;
      const jKey = (b.jmrefNo || '').trim().toUpperCase();
      const recs = stageRecsByBatch.get(b.id) || [];

      const cryoRecs = recs.filter(r => r.stage === 'cryogenic' || r.movedTo === 'cryogenic');
      const deflashRecs = recs.filter(r => r.stage === 'deflashing' || r.movedTo === 'deflashing');
      const trimRecs = recs.filter(r => r.stage === 'trimming' || r.movedTo === 'trimming' || r.stage === 'waiting-trimming');

      const hasCryo = cryoRecs.length > 0;
      const hasDeflash = deflashRecs.length > 0;
      const hasTrim = trimRecs.length > 0;

      // Filter: must have moved through all three stages Cryogenic, DE Flashing, and Trimming
      if (hasCryo && hasDeflash && hasTrim) {
        // Last recorded movement dates
        const lastCryo = cryoRecs[cryoRecs.length - 1];
        const cryoDate = (lastCryo.date || lastCryo.createdAt || '').slice(0, 10);
        const cryoIn = cryoRecs.reduce((s, r) => s + (Number(r.inputQty) || 0), 0);
        const cryoOut = cryoRecs.reduce((s, r) => s + (Number(r.outputQty) || 0), 0);
        const cryoLoss = cryoRecs.reduce((s, r) => s + (Number(r.lossQty) || 0), 0);

        const lastDeflash = deflashRecs[deflashRecs.length - 1];
        const deflashDate = (lastDeflash.date || lastDeflash.createdAt || '').slice(0, 10);
        const deflashIn = deflashRecs.reduce((s, r) => s + (Number(r.inputQty) || 0), 0);
        const deflashOut = deflashRecs.reduce((s, r) => s + (Number(r.outputQty) || 0), 0);
        const deflashLoss = deflashRecs.reduce((s, r) => s + (Number(r.lossQty) || 0), 0);

        const lastTrim = trimRecs[trimRecs.length - 1];
        const trimDate = (lastTrim.date || lastTrim.createdAt || '').slice(0, 10);
        const trimIn = trimRecs.reduce((s, r) => s + (Number(r.inputQty) || 0), 0);
        const trimOut = trimRecs.reduce((s, r) => s + (Number(r.outputQty) || 0), 0);
        const trimLoss = trimRecs.reduce((s, r) => s + (Number(r.lossQty) || 0), 0);

        const mPart = masterMap.get(jKey) || {};
        const initQty = Number(b.initialQty || deflashIn || cryoIn || 0);
        const bTotal3Loss = cryoLoss + deflashLoss + trimLoss;
        const bLossPct = initQty > 0 ? ((bTotal3Loss / initQty) * 100).toFixed(1) + '%' : '0.0%';

        actualBatches.push({
          batchId: b.id,
          batchNo: b.batchNo,
          jmrefNo: b.jmrefNo || jKey,
          partNo: mPart.partNo || b.partNo || '—',
          description: mPart.description || b.description || '—',
          prodDate: (b.productionDate || b.createdAt || '').slice(0, 10),
          cryoDate, cryoIn, cryoOut, cryoLoss,
          deflashDate, deflashIn, deflashOut, deflashLoss,
          trimDate, trimIn, trimOut, trimLoss,
          totalLoss: bTotal3Loss,
          scrapPct: bLossPct,
          currentStage: b.currentStage || 'production',
          currentQty: Number(b.remainingQty !== undefined ? b.remainingQty : b.initialQty || 0),
          status: b.status === 'completed' ? 'Completed' : (b.status === 'rejected' ? 'Rejected' : 'Active WIP'),
          batchObj: b
        });
      }
    });

    // Apply Filters
    let filteredBatches = actualBatches;

    if (from || to) {
      filteredBatches = filteredBatches.filter(b => {
        const d = b.prodDate;
        if (from && d < from) return false;
        if (to && d > to) return false;
        return true;
      });
    }

    if (jmref) {
      const q = jmref.toLowerCase();
      filteredBatches = filteredBatches.filter(b =>
        b.jmrefNo.toLowerCase().includes(q) ||
        b.partNo.toLowerCase().includes(q) ||
        b.description.toLowerCase().includes(q) ||
        b.batchNo.toLowerCase().includes(q)
      );
    }

    if (cftWip === 'wip') {
      filteredBatches = filteredBatches.filter(b => b.status === 'Active WIP');
    } else if (cftWip === 'completed') {
      filteredBatches = filteredBatches.filter(b => b.status === 'Completed');
    }

    // Sort: newest production date first, then batchNo
    filteredBatches.sort((a, b) => b.prodDate.localeCompare(a.prodDate) || b.batchNo.localeCompare(a.batchNo));

    // Calculate Summary Metrics
    const totalBatchesCount = filteredBatches.length;
    const uniqueJmrefs = new Set(filteredBatches.map(b => b.jmrefNo)).size;
    const activeWipBatches = filteredBatches.filter(b => b.status === 'Active WIP').length;
    const activeWipQty = filteredBatches.filter(b => b.status === 'Active WIP').reduce((s, b) => s + b.currentQty, 0);

    const totalCryoLoss = filteredBatches.reduce((s, b) => s + b.cryoLoss, 0);
    const totalCryoInput = filteredBatches.reduce((s, b) => s + b.cryoIn, 0);
    const cryoRate = totalCryoInput > 0 ? ((totalCryoLoss / totalCryoInput) * 100).toFixed(1) + '%' : '0.0%';

    const totalDeflashLoss = filteredBatches.reduce((s, b) => s + b.deflashLoss, 0);
    const totalDeflashInput = filteredBatches.reduce((s, b) => s + b.deflashIn, 0);
    const deflashRate = totalDeflashInput > 0 ? ((totalDeflashLoss / totalDeflashInput) * 100).toFixed(1) + '%' : '0.0%';

    const totalTrimLoss = filteredBatches.reduce((s, b) => s + b.trimLoss, 0);
    const totalTrimInput = filteredBatches.reduce((s, b) => s + b.trimIn, 0);
    const trimRate = totalTrimInput > 0 ? ((totalTrimLoss / totalTrimInput) * 100).toFixed(1) + '%' : '0.0%';

    const total3StageLoss = totalCryoLoss + totalDeflashLoss + totalTrimLoss;
    const totalInitQty = filteredBatches.reduce((s, b) => s + Number(b.batchObj?.initialQty || b.deflashIn || b.cryoIn || 0), 0);
    const combinedRate = totalInitQty > 0 ? ((total3StageLoss / totalInitQty) * 100).toFixed(1) + '%' : '0.0%';

    // KPI Banner
    const summaryCards = `
      <div class="stats-grid report-kpi-banner mb-6" style="grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 14px;">
        <div class="stat-card blue">
          <div class="stat-label">📦 Total Batches (All 3 Stages)</div>
          <div class="stat-value text-blue">${formatNum(totalBatchesCount)}</div>
        </div>
        <div class="stat-card teal">
          <div class="stat-label">🏷️ Unique JMREFs</div>
          <div class="stat-value text-teal">${formatNum(uniqueJmrefs)}</div>
        </div>
        <div class="stat-card amber">
          <div class="stat-label">⏳ Active Floor WIP</div>
          <div class="stat-value text-amber">${formatNum(activeWipQty)} pcs <span style="font-size:11px;font-weight:600;">(${activeWipBatches} b)</span></div>
        </div>
        <div class="stat-card blue">
          <div class="stat-label">❄️ Cryogenic Scrap</div>
          <div class="stat-value text-blue">${formatNum(totalCryoLoss)} <span style="font-size:11px;font-weight:600;">(${cryoRate})</span></div>
        </div>
        <div class="stat-card amber">
          <div class="stat-label">🔧 De-Flashing Scrap</div>
          <div class="stat-value text-amber">${formatNum(totalDeflashLoss)} <span style="font-size:11px;font-weight:600;">(${deflashRate})</span></div>
        </div>
        <div class="stat-card red">
          <div class="stat-label">✂️ Trimming Scrap</div>
          <div class="stat-value text-danger">${formatNum(totalTrimLoss)} <span style="font-size:11px;font-weight:600;">(${trimRate})</span></div>
        </div>
        <div class="stat-card red" style="border-left:4px solid var(--accent-red);">
          <div class="stat-label">📉 Combined 3-Stage Loss</div>
          <div class="stat-value text-danger">${formatNum(total3StageLoss)} <span style="font-size:11px;font-weight:600;">(${combinedRate})</span></div>
        </div>
      </div>
    `;

    // Export Headers & Rows
    const headers = [
      '#',
      'Batch No',
      'JMREF No',
      'Part No',
      'Description',
      'Production Date',
      'Cryogenic Date',
      'Cryo Input Qty',
      'Cryo Output Qty',
      'Cryo Loss Qty',
      'DE Flashing Date',
      'DE Flash Input Qty',
      'DE Flash Output Qty',
      'DE Flash Loss Qty',
      'Trimming Date',
      'Trimming Input Qty',
      'Trimming Output Qty',
      'Trimming Loss Qty',
      'Combined 3-Stage Loss (Pcs)',
      'Combined Scrap %',
      'Current Stage',
      'Current Qty (Pcs)',
      'Status'
    ];

    const dataRows = filteredBatches.map((r, i) => [
      i + 1,
      r.batchNo,
      r.jmrefNo,
      r.partNo,
      r.description,
      r.prodDate || '—',
      r.cryoDate || '—',
      r.cryoIn,
      r.cryoOut,
      r.cryoLoss,
      r.deflashDate || '—',
      r.deflashIn,
      r.deflashOut,
      r.deflashLoss,
      r.trimDate || '—',
      r.trimIn,
      r.trimOut,
      r.trimLoss,
      r.totalLoss,
      r.scrapPct,
      STAGE_LABELS[r.currentStage] || r.currentStage,
      r.currentQty,
      r.status
    ]);

    // Table HTML Rows
    const htmlRows = filteredBatches.map((r, i) => {
      const isRecheck = !!(r.batchObj?.recheckCount && r.batchObj.recheckCount > 0);
      return `
        <tr>
          <td class="text-muted text-xs">${i + 1}</td>
          <td>
            <a href="javascript:void(0)" onclick="App.openBatchDetailsModal ? App.openBatchDetailsModal('${escapeHtml(r.batchNo)}') : null" class="font-bold text-blue hover:underline" title="Click to view Batch History & Genealogy">
              ${escapeHtml(r.batchNo)}
            </a>
            ${isRecheck ? '<span class="badge badge-amber" style="font-size:9.5px; margin-left:4px;">RECHECK</span>' : ''}
          </td>
          <td><span class="badge badge-teal font-bold">${escapeHtml(r.jmrefNo)}</span></td>
          <td class="font-semibold text-xs">${escapeHtml(r.partNo)}</td>
          <td class="font-bold text-xs" style="white-space:nowrap;">${r.prodDate ? formatDate(r.prodDate) : '—'}</td>
          <td style="font-size:11.5px; min-width:140px;">
            <div class="font-semibold text-blue">📅 ${r.cryoDate ? formatDate(r.cryoDate) : '—'}</div>
            <div class="text-xs text-muted" style="margin-top:2px;">
              ${formatNum(r.cryoIn)} ➔ ${formatNum(r.cryoOut)}
              ${r.cryoLoss > 0 ? `<span class="text-danger font-semibold">(-${formatNum(r.cryoLoss)})</span>` : ''}
            </div>
          </td>
          <td style="font-size:11.5px; min-width:140px;">
            <div class="font-semibold text-amber">📅 ${r.deflashDate ? formatDate(r.deflashDate) : '—'}</div>
            <div class="text-xs text-muted" style="margin-top:2px;">
              ${formatNum(r.deflashIn)} ➔ ${formatNum(r.deflashOut)}
              ${r.deflashLoss > 0 ? `<span class="text-danger font-semibold">(-${formatNum(r.deflashLoss)})</span>` : ''}
            </div>
          </td>
          <td style="font-size:11.5px; min-width:140px;">
            <div class="font-semibold text-purple">📅 ${r.trimDate ? formatDate(r.trimDate) : '—'}</div>
            <div class="text-xs text-muted" style="margin-top:2px;">
              ${formatNum(r.trimIn)} ➔ ${formatNum(r.trimOut)}
              ${r.trimLoss > 0 ? `<span class="text-danger font-semibold">(-${formatNum(r.trimLoss)})</span>` : ''}
            </div>
          </td>
          <td class="font-bold text-danger" style="white-space:nowrap;">
            ${formatNum(r.totalLoss)} <span style="font-size:10.5px; font-weight:600;">(${r.scrapPct})</span>
          </td>
          <td style="white-space:nowrap;">
            <span class="stage-chip ${r.currentStage}">${STAGE_LABELS[r.currentStage] || r.currentStage}</span>
            ${(typeof App !== 'undefined' && App.getStageAgingChip && r.status === 'Active WIP') ? `<div style="margin-top:3px;">${App.getStageAgingChip(r.batchObj, r.currentStage)}</div>` : ''}
          </td>
          <td class="font-bold text-amber">${formatNum(r.currentQty)}</td>
          <td>
            <span class="badge ${r.status === 'Completed' ? 'badge-green' : (r.status === 'Rejected' ? 'badge-red' : 'badge-amber')} font-bold">${r.status}</span>
          </td>
        </tr>
      `;
    }).join('');

    const totalRowHtml = `
      <tr class="total-row font-bold text-danger" style="background:var(--bg-glass-hover); border-top:2px solid var(--border);">
        <td colspan="5" style="text-align:right;">TOTALS (${filteredBatches.length} Batches across ${uniqueJmrefs} JMREFs):</td>
        <td style="font-size:11.5px; color:var(--accent-blue);">Total Cryo Loss: ${formatNum(totalCryoLoss)} (${cryoRate})</td>
        <td style="font-size:11.5px; color:var(--accent-amber);">Total De-Flash Loss: ${formatNum(totalDeflashLoss)} (${deflashRate})</td>
        <td style="font-size:11.5px; color:var(--accent-purple);">Total Trim Loss: ${formatNum(totalTrimLoss)} (${trimRate})</td>
        <td class="text-danger">${formatNum(total3StageLoss)} (${combinedRate})</td>
        <td colspan="2" class="text-amber">Floor WIP: ${formatNum(activeWipQty)} pcs (${activeWipBatches} b)</td>
        <td></td>
      </tr>
    `;

    const html = `
      ${summaryCards}
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Batch No</th>
              <th>JMREF No</th>
              <th>Part No</th>
              <th>Production Date</th>
              <th>❄️ Cryogenic (Date &amp; Flow)</th>
              <th>🔧 DE Flashing (Date &amp; Flow)</th>
              <th>✂️ Trimming (Date &amp; Flow)</th>
              <th>📉 Combined 3-Stage Loss</th>
              <th>Current Stage</th>
              <th>WIP Qty</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${htmlRows || '<tr><td colspan="12" style="text-align:center;padding:36px;color:var(--text-muted);"><div style="font-size:26px;margin-bottom:8px;">🔍</div><div>No batches found that have moved through all three stages (Cryogenic, DE Flashing, and Trimming) matching the filter criteria.</div></td></tr>'}
            ${filteredBatches.length > 0 ? totalRowHtml : ''}
          </tbody>
        </table>
      </div>
    `;

    return { html, headers, dataRows };
  }

  // ── Global Cache for Process Leakage Mould Groups ─────────────
  let activeProcessLeakageMap = {};
  let currentDeviatedModalData = null;

  function formatRouteBadges(routeStr) {
    if (!routeStr || routeStr === 'Direct to Store') {
      return '<span class="badge badge-gray font-semibold" style="font-size:10.5px;">Direct to Store</span>';
    }
    const parts = routeStr.split(' ➔ ');
    return parts.map(s => {
      if (s === 'Cryo') return '<span class="badge badge-blue font-semibold" style="font-size:10.5px;">❄️ Cryo</span>';
      if (s === 'De-Flash') return '<span class="badge badge-amber font-semibold" style="font-size:10.5px;">🔧 De-Flash</span>';
      if (s === 'Trim') return '<span class="badge badge-purple font-semibold" style="font-size:10.5px;">✂️ Trim</span>';
      if (s === 'Post-Cure') return '<span class="badge badge-teal font-semibold" style="font-size:10.5px;">♨️ Post-Cure</span>';
      if (s === 'Vis') return '<span class="badge badge-green font-semibold" style="font-size:10.5px;">👁️ Vis</span>';
      if (s === 'QC') return '<span class="badge badge-teal font-semibold" style="font-size:10.5px;">⭐ QC</span>';
      return `<span class="badge badge-gray font-semibold" style="font-size:10.5px;">${s}</span>`;
    }).join(' <span style="color:var(--text-muted);font-weight:bold;margin:0 2px;">➔</span> ');
  }

  // ── JMREF & Mould Process Leakage & Route Deviation Report ──
  function renderProcessLeakageReport(filters) {
    const { from, to, jmref, plMould, plDeviation, plReprocess } = filters || {};
    const batches = (typeof DB !== 'undefined' && DB.Batches) 
      ? (DB.Batches.allIncludeArchived ? DB.Batches.allIncludeArchived() : DB.Batches.all()) 
      : [];
    const stageRecs = (typeof DB !== 'undefined' && DB.StageRecords) ? DB.StageRecords.all() : [];
    const master = (typeof DB !== 'undefined' && DB.Master) ? DB.Master.all() : [];

    // Helper to identify STK-ADJ (Stock adjustment / reconciliation) batches
    function isStkAdjBatch(b) {
      if (!b) return false;
      const bNo = String(b.batchNo || '').toUpperCase();
      if (bNo.includes('STK-ADJ') || bNo.includes('STK_ADJ') || bNo.includes('STKADJ') || bNo.startsWith('STK-ADJ-') || bNo.includes('-REC-')) return true;
      if (b.isStockAdjustment || b.isStockUpload) return true;
      const n = String(b.notes || '').toLowerCase();
      if (n.includes('direct store stock reconciliation') || n.includes('stock reconciliation') || n.includes('closed via stock') || n.includes('zeroed via stock') || n.includes('zeroing') || n.includes('stock adjustment') || n.includes('stock upload')) return true;
      return false;
    }

    // Helper to identify reprocessed batches
    function isReprocessBatch(b) {
      if (!b) return false;
      if (b.isReprocess === true || b.isReprocess === 'true') return true;
      if (b.batchType === 'reprocess') return true;
      if (b.batchNo && (b.batchNo.includes('-REP') || b.batchNo.includes('-LREP') || b.batchNo.includes('-REC-') || /[-_](REP|LREP)\d*$/i.test(b.batchNo))) return true;
      if (b.reprocessDestination) return true;
      if (b.notes && /reprocess/i.test(b.notes)) return true;
      return false;
    }

    // Filter strictly for completed production batches (excluding stock adjustments / reconciliations)
    let completedBatches = batches.filter(b => b.batchNo && (b.status === 'completed' || b.currentStage === 'store') && !isStkAdjBatch(b));

    // Apply Reprocessed Batches Filter Option: 'no' (default: Exclude Reprocessed), 'yes' (Include Reprocessed), 'only' (Reprocessed Batches Only)
    const reprocessMode = plReprocess || 'no';
    if (reprocessMode === 'no' || reprocessMode === 'exclude') {
      completedBatches = completedBatches.filter(b => !isReprocessBatch(b));
    } else if (reprocessMode === 'only') {
      completedBatches = completedBatches.filter(b => isReprocessBatch(b));
    }

    // Master lookup for part details
    const masterMap = new Map();
    const masterPartMap = new Map();
    master.forEach(m => {
      if (m.jmrefNo) masterMap.set(m.jmrefNo.trim().toUpperCase(), m);
      if (m.partNo) masterPartMap.set(m.partNo.trim().toUpperCase(), m);
    });

    // 1. Index all stage records by both batchId and batchNo (case-insensitive)
    const stageRecsByBatchId = new Map();
    const stageRecsByBatchNo = new Map();

    stageRecs.forEach(r => {
      if (r.batchId) {
        if (!stageRecsByBatchId.has(r.batchId)) stageRecsByBatchId.set(r.batchId, []);
        stageRecsByBatchId.get(r.batchId).push(r);
      }
      if (r.batchNo) {
        const k = String(r.batchNo).trim().toUpperCase();
        if (!stageRecsByBatchNo.has(k)) stageRecsByBatchNo.set(k, []);
        stageRecsByBatchNo.get(k).push(r);
      }
    });

    // 2. Index all batches by ID and batchNo for genealogy and parent resolution
    const batchById = new Map();
    const batchByNo = new Map();
    batches.forEach(b => {
      if (b.id) batchById.set(b.id, b);
      if (b.batchNo) batchByNo.set(String(b.batchNo).trim().toUpperCase(), b);
    });

    // Helper to resolve parent batch (e.g. 25200-360726-22-D-S for sub-batch 25200-360726-22-D-S-1)
    function getParentBatchSync(b) {
      if (!b) return null;
      if (b.parentBatchId && batchById.has(b.parentBatchId)) return batchById.get(b.parentBatchId);
      if (b.parentBatchNo) {
        const pNo = String(b.parentBatchNo).trim().toUpperCase();
        if (batchByNo.has(pNo)) return batchByNo.get(pNo);
      }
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
            const pNo = match[1].trim().toUpperCase();
            if (batchByNo.has(pNo)) return batchByNo.get(pNo);
          }
        }
      }
      if (b.batchNo) {
        const bNo = String(b.batchNo).trim();
        const baseMatch = bNo.match(/^(.+?)(?:-\d+|-REP\d*)$/i);
        if (baseMatch && baseMatch[1] && baseMatch[1].toUpperCase() !== bNo.toUpperCase()) {
          const pNo = baseMatch[1].toUpperCase();
          if (batchByNo.has(pNo)) return batchByNo.get(pNo);
        }
      }
      return null;
    }

    // Helper to get all stage records for a batch including parent stages
    function getBatchStageRecords(b) {
      const recs = [];
      const seenDocIds = new Set();

      const addRec = (r) => {
        if (!r) return;
        const key = r.id || `${r.batchId || ''}_${r.stage || ''}_${r.date || ''}_${r.movedTo || ''}_${r.movedFrom || ''}_${r.createdAt || ''}`;
        if (!seenDocIds.has(key)) {
          seenDocIds.add(key);
          recs.push(r);
        }
      };

      const bId = b.id ? String(b.id).trim() : '';
      const bKey = b.batchNo ? String(b.batchNo).trim().toUpperCase() : '';

      // 1. Records matching batchId
      if (bId && stageRecsByBatchId.has(bId)) {
        stageRecsByBatchId.get(bId).forEach(addRec);
      }
      // 2. Records matching batchNo
      if (bKey && stageRecsByBatchNo.has(bKey)) {
        stageRecsByBatchNo.get(bKey).forEach(addRec);
      }

      // 3. Direct lookup on parentBatchId and parentBatchNo if stored on b
      if (b.parentBatchId) {
        const pId = String(b.parentBatchId).trim();
        if (stageRecsByBatchId.has(pId)) {
          stageRecsByBatchId.get(pId).forEach(addRec);
        }
      }
      if (b.parentBatchNo) {
        const pKey = String(b.parentBatchNo).trim().toUpperCase();
        if (stageRecsByBatchNo.has(pKey)) {
          stageRecsByBatchNo.get(pKey).forEach(addRec);
        }
      }

      // 4. Notes regex lookup for parent / pool batch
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
            const pKey = match[1].trim().toUpperCase();
            if (stageRecsByBatchNo.has(pKey)) {
              stageRecsByBatchNo.get(pKey).forEach(addRec);
            }
          }
        }
      }

      // 5. Base batch number prefix (e.g. 25247-SAP/708/430926-30-D-S for 25247-SAP/708/430926-30-D-S-1)
      if (bKey) {
        const baseMatch = bKey.match(/^(.+?)(?:-\d+|-REP\d*)$/i);
        if (baseMatch && baseMatch[1] && baseMatch[1] !== bKey) {
          const baseKey = baseMatch[1].trim().toUpperCase();
          if (stageRecsByBatchNo.has(baseKey)) {
            stageRecsByBatchNo.get(baseKey).forEach(addRec);
          }
        }
      }

      // 6. Inherit parent batch stage records from parent object if found
      const parent = getParentBatchSync(b);
      if (parent) {
        if (parent.id && stageRecsByBatchId.has(String(parent.id).trim())) {
          stageRecsByBatchId.get(String(parent.id).trim()).forEach(addRec);
        }
        if (parent.batchNo) {
          const pKey = String(parent.batchNo).trim().toUpperCase();
          if (stageRecsByBatchNo.has(pKey)) {
            stageRecsByBatchNo.get(pKey).forEach(addRec);
          }
        }
      }

      // 7. Check child batches created from b (e.g. split sub-batches)
      if (bId || bKey) {
        batches.forEach(cb => {
          if (!cb || cb.id === b.id) return;
          const isChild = (cb.parentBatchId && cb.parentBatchId === b.id) ||
                          (cb.parentBatchNo && String(cb.parentBatchNo).trim().toUpperCase() === bKey) ||
                          (cb.notes && bKey && cb.notes.toUpperCase().includes(bKey)) ||
                          (cb.batchNo && bKey && String(cb.batchNo).trim().toUpperCase().startsWith(bKey + '-'));
          if (isChild) {
            if (cb.id && stageRecsByBatchId.has(String(cb.id).trim())) {
              stageRecsByBatchId.get(String(cb.id).trim()).forEach(addRec);
            }
            if (cb.batchNo) {
              const cbKey = String(cb.batchNo).trim().toUpperCase();
              if (stageRecsByBatchNo.has(cbKey)) {
                stageRecsByBatchNo.get(cbKey).forEach(addRec);
              }
            }
          }
        });
      }

      const getSortTime = (r) => {
        if (r.createdAt) return r.createdAt;
        if (r.date && r.time) return `${r.date}T${r.time}`;
        if (r.date) return r.date;
        return '';
      };
      recs.sort((x, y) => {
        const cmp = getSortTime(x).localeCompare(getSortTime(y));
        if (cmp !== 0) return cmp;
        return (x.id || '').localeCompare(y.id || '');
      });
      return recs;
    }

    // Analyze each completed batch's actual finishing path
    const analyzedBatches = [];

    completedBatches.forEach(b => {
      const jKey = (b.jmrefNo || '').trim().toUpperCase();
      const pKey = (b.partNo || '').trim().toUpperCase();
      const mPart = masterMap.get(jKey) || masterPartMap.get(pKey) || {};
      const mouldNo = String(b.mouldNo != null && b.mouldNo !== '' ? b.mouldNo : '1');

      const recs = getBatchStageRecords(b);

      // Check each stage activity records
      const cryoRecs = recs.filter(r => r.stage === 'cryogenic' || r.movedTo === 'cryogenic' || r.movedFrom === 'cryogenic');
      const deflashRecs = recs.filter(r => r.stage === 'deflashing' || r.movedTo === 'deflashing' || r.movedFrom === 'deflashing');
      const trimRecs = recs.filter(r => r.stage === 'trimming' || r.movedTo === 'trimming' || r.movedFrom === 'trimming' || r.stage === 'waiting-trimming' || r.movedTo === 'waiting-trimming' || r.movedFrom === 'waiting-trimming');
      const postCureRecs = recs.filter(r => r.stage === 'post-curing' || r.movedTo === 'post-curing' || r.movedFrom === 'post-curing');
      const visRecs = recs.filter(r => r.stage === 'visual' || r.movedTo === 'visual' || r.movedFrom === 'visual' || r.stage === 'waiting-visual' || r.movedTo === 'waiting-visual' || r.movedFrom === 'waiting-visual' || r.inspectorName);
      const qcRecs = recs.filter(r => r.stage === 'quality' || r.movedTo === 'quality' || r.movedFrom === 'quality');
      const gaugeRecs = recs.filter(r => r.stage === 'gauge' || r.movedTo === 'gauge' || r.movedFrom === 'gauge');

      // A batch has passed visual if it has visual records, an assigned inspector, reached Gauge/Quality, or moved from visual
      const hasInspector = !!(b.inspectorName && b.inspectorName !== '—' && b.inspectorName !== '-');
      const hasVisDetected = (visRecs.length > 0) || hasInspector || (qcRecs.length > 0) || (gaugeRecs.length > 0);

      // Track chronological sequence of finishing & inspection stages taking latest stages on reverse/duplicate movements
      function mapStageKey(s) {
        if (!s) return null;
        const str = String(s).trim().toLowerCase();
        if (str === 'production' || str === 'moulding') return 'Prod';
        if (str === 'cryogenic') return 'Cryo';
        if (str === 'deflashing') return 'De-Flash';
        if (str === 'waiting-trimming' || str === 'trimming') return 'Trim';
        if (str === 'post-curing') return 'Post-Cure';
        if (str === 'waiting-visual' || str === 'visual' || str === 'gauge') return 'Vis';
        if (str === 'quality') return 'QC';
        if (str === 'store') return 'Store';
        return null;
      }

      let visitedStages = [];
      const pushStage = (st) => {
        if (!st || st === 'Prod' || st === 'Store') return;
        const idx = visitedStages.indexOf(st);
        if (idx !== -1) {
          if (idx < visitedStages.length - 1) {
            // Ping-pong / duplicate movement: batch rolled back to this earlier stage.
            // Discard subsequent invalidated stages and restart forward progression from this latest stage.
            visitedStages = visitedStages.slice(0, idx + 1);
          }
        } else {
          if (st === 'QC' && !visitedStages.includes('Vis')) {
            visitedStages.push('Vis');
          }
          visitedStages.push(st);
        }
      };

      recs.forEach(r => {
        const from = mapStageKey(r.movedFrom);
        const to = mapStageKey(r.movedTo);
        const st = mapStageKey(r.stage);

        // If batch moved back to Production, reset active finishing stages
        if (to === 'Prod' || (st === 'Prod' && (!to || to === 'Prod'))) {
          visitedStages = [];
          return;
        }

        // If batch moves OUT of Production to a finishing stage
        if ((from === 'Prod' || st === 'Prod') && to && to !== 'Prod') {
          visitedStages = [];
          pushStage(to);
          return;
        }

        if (from && from !== 'Prod' && from !== 'Store' && !visitedStages.includes(from)) {
          pushStage(from);
        }
        if (st && st !== 'Prod' && st !== 'Store' && !visitedStages.includes(st)) {
          pushStage(st);
        }
        if (to && to !== 'Prod' && to !== 'Store') {
          pushStage(to);
        }

        if (r.inspectorName && !visitedStages.includes('Vis')) {
          pushStage('Vis');
        }
      });

      // Ensure Vis is recognized in visitedStages if hasVisDetected is true
      if (hasVisDetected && !visitedStages.includes('Vis')) {
        const qcIdx = visitedStages.indexOf('QC');
        if (qcIdx !== -1) {
          visitedStages.splice(qcIdx, 0, 'Vis');
        } else {
          visitedStages.push('Vis');
        }
      }

      const hasCryo = visitedStages.includes('Cryo');
      const hasDeflash = visitedStages.includes('De-Flash');
      const hasTrim = visitedStages.includes('Trim');
      const hasPostCure = visitedStages.includes('Post-Cure');
      const hasVis = visitedStages.includes('Vis');
      const hasQc = visitedStages.includes('QC');

      const cryoDate = hasCryo && cryoRecs.length ? (cryoRecs[cryoRecs.length - 1].date || cryoRecs[cryoRecs.length - 1].createdAt || '').slice(0, 10) : '';
      const deflashDate = hasDeflash && deflashRecs.length ? (deflashRecs[deflashRecs.length - 1].date || deflashRecs[deflashRecs.length - 1].createdAt || '').slice(0, 10) : '';
      const trimDate = hasTrim && trimRecs.length ? (trimRecs[trimRecs.length - 1].date || trimRecs[trimRecs.length - 1].createdAt || '').slice(0, 10) : '';
      const postCureDate = hasPostCure && postCureRecs.length ? (postCureRecs[postCureRecs.length - 1].date || postCureRecs[postCureRecs.length - 1].createdAt || '').slice(0, 10) : '';
      const qcDate = hasQc && qcRecs.length ? (qcRecs[qcRecs.length - 1].date || qcRecs[qcRecs.length - 1].createdAt || '').slice(0, 10) : '';
      const visDate = hasVis
        ? (visRecs.length ? (visRecs[visRecs.length - 1].date || visRecs[visRecs.length - 1].createdAt || '').slice(0, 10) : (qcDate || trimDate || (b.productionDate || b.completedAt || b.createdAt || '').slice(0, 10)))
        : '';

      const cryoLoss = cryoRecs.reduce((s, r) => s + (Number(r.lossQty) || 0), 0);
      const cryoIn = cryoRecs.length ? Number(cryoRecs[cryoRecs.length - 1].inputQty || cryoRecs[0].inputQty || 0) : 0;
      const cryoOut = cryoRecs.length ? Number(cryoRecs[cryoRecs.length - 1].outputQty || 0) : 0;

      const deflashLoss = deflashRecs.reduce((s, r) => s + (Number(r.lossQty) || 0), 0);
      const deflashIn = deflashRecs.length ? Number(deflashRecs[deflashRecs.length - 1].inputQty || deflashRecs[0].inputQty || 0) : 0;
      const deflashOut = deflashRecs.length ? Number(deflashRecs[deflashRecs.length - 1].outputQty || 0) : 0;

      const trimLoss = trimRecs.reduce((s, r) => s + (Number(r.lossQty) || 0), 0);
      const trimIn = trimRecs.length ? Number(trimRecs[trimRecs.length - 1].inputQty || trimRecs[0].inputQty || 0) : 0;
      const trimOut = trimRecs.length ? Number(trimRecs[trimRecs.length - 1].outputQty || 0) : 0;

      const visLoss = visRecs.reduce((s, r) => s + (Number(r.lossQty) || 0), 0);
      const visIn = visRecs.length ? Number(visRecs[visRecs.length - 1].inputQty || visRecs[0].inputQty || 0) : 0;
      const visOut = visRecs.length ? Number(visRecs[visRecs.length - 1].outputQty || 0) : 0;

      const totalScrap = cryoLoss + deflashLoss + trimLoss + visLoss;
      const initQty = Number(b.initialQty || b.remainingQty || cryoIn || deflashIn || trimIn || visIn || 0);
      const scrapPct = initQty > 0 ? ((totalScrap / initQty) * 100).toFixed(1) + '%' : '0.0%';

      let routeKey = '';
      if (visitedStages.length === 0) {
        routeKey = 'Direct to Store';
      } else {
        routeKey = visitedStages.join(' ➔ ');
      }

      const prodDate = (b.productionDate || b.completedAt || b.createdAt || '').slice(0, 10);
      const currentQty = Number(b.remainingQty !== undefined ? b.remainingQty : b.initialQty || 0);

      analyzedBatches.push({
        batchId: b.id,
        batchNo: b.batchNo,
        jmrefNo: b.jmrefNo || mPart.jmrefNo || '—',
        mouldNo,
        partNo: b.partNo || mPart.partNo || '—',
        description: b.description || mPart.description || '—',
        prodDate,
        visitedStages,
        routeKey,
        hasCryo, cryoDate, cryoIn, cryoOut, cryoLoss,
        hasDeflash, deflashDate, deflashIn, deflashOut, deflashLoss,
        hasTrim, trimDate, trimIn, trimOut, trimLoss,
        hasPostCure, postCureDate,
        hasVis, visDate, visIn, visOut, visLoss,
        totalScrap, scrapPct,
        currentStage: b.currentStage || 'store',
        currentQty,
        status: 'Completed',
        isReprocessBatch: isReprocessBatch(b),
        batchObj: b
      });
    });

    // Group completed batches by JMREF & Mould to establish the Major Normal Route
    const mouldGroups = new Map();
    analyzedBatches.forEach(b => {
      const gKey = `${(b.jmrefNo || '').trim().toUpperCase()}__M${b.mouldNo}`;
      if (!mouldGroups.has(gKey)) {
        mouldGroups.set(gKey, {
          groupKey: gKey,
          jmrefNo: b.jmrefNo,
          mouldNo: b.mouldNo,
          partNo: b.partNo,
          description: b.description,
          allBatches: [],
          allRoutesMap: new Map(),
          allDatesByRoute: new Map(),
        });
      }
      const grp = mouldGroups.get(gKey);
      grp.allBatches.push(b);
      grp.allRoutesMap.set(b.routeKey, (grp.allRoutesMap.get(b.routeKey) || 0) + 1);
      if (!grp.allDatesByRoute.has(b.routeKey)) grp.allDatesByRoute.set(b.routeKey, new Set());
      if (b.prodDate) grp.allDatesByRoute.get(b.routeKey).add(b.prodDate);
    });

    // Determine the Major Normal Route for each Mould across all completed batches
    mouldGroups.forEach(grp => {
      // Major completed batches route wins (prioritizing finishing stages over direct-to-store)
      const routeEntries = Array.from(grp.allRoutesMap.entries()).sort((a, b) => {
        const aIsDirect = (a[0] === 'Direct to Store');
        const bIsDirect = (b[0] === 'Direct to Store');
        if (!aIsDirect && bIsDirect) return -1;
        if (aIsDirect && !bIsDirect) return 1;
        return b[1] - a[1]; // higher batch count wins
      });

      grp.dominantRoute = routeEntries.length ? routeEntries[0][0] : 'Cryo ➔ Trim ➔ Vis';
      grp.dominantRouteDisplay = formatRouteBadges(grp.dominantRoute);

      grp.allBatches.forEach(b => {
        b.group = grp;
        b.isDominant = (b.routeKey === grp.dominantRoute);
        b.routeDisplay = formatRouteBadges(b.routeKey);

        const dominantHasDeflash = grp.dominantRoute.includes('De-Flash');
        const dominantHasCryo = grp.dominantRoute.includes('Cryo');
        const dominantHasTrim = grp.dominantRoute.includes('Trim');
        const dominantHasVis = grp.dominantRoute.includes('Vis');

        if (b.isDominant) {
          b.leakageClass = 'normal';
          b.leakageStatus = 'Major Normal Route';
          b.leakageBadge = '<span class="badge badge-teal font-semibold" style="font-size:10.5px;">🟢 Major Normal Route</span>';
        } else if (dominantHasDeflash && !b.routeKey.includes('De-Flash')) {
          b.leakageClass = 'bypassed-deflash';
          b.leakageStatus = '🚨 Bypassed: Manual DE Flashing';
          b.leakageBadge = '<span class="badge badge-red font-bold animate-pulse" style="font-size:10.5px; background:#dc2626; color:#fff;">🚨 Bypassed DE Flashing</span>';
        } else if (dominantHasCryo && !b.routeKey.includes('Cryo')) {
          b.leakageClass = 'bypassed-cryo';
          b.leakageStatus = '🚨 Bypassed: Cryogenic';
          b.leakageBadge = '<span class="badge badge-red font-bold animate-pulse" style="font-size:10.5px; background:#dc2626; color:#fff;">🚨 Bypassed Cryogenic</span>';
        } else if (dominantHasTrim && !b.routeKey.includes('Trim')) {
          b.leakageClass = 'bypassed-trim';
          b.leakageStatus = '🚨 Bypassed: Trimming';
          b.leakageBadge = '<span class="badge badge-red font-bold animate-pulse" style="font-size:10.5px; background:#dc2626; color:#fff;">🚨 Bypassed Trimming</span>';
        } else if (dominantHasVis && !b.routeKey.includes('Vis')) {
          b.leakageClass = 'bypassed-vis';
          b.leakageStatus = '🚨 Bypassed: Visual Inspection';
          b.leakageBadge = '<span class="badge badge-red font-bold animate-pulse" style="font-size:10.5px; background:#dc2626; color:#fff;">🚨 Bypassed Visual</span>';
        } else if (!dominantHasDeflash && b.routeKey.includes('De-Flash')) {
          b.leakageClass = 'added-deflash';
          b.leakageStatus = '🟡 Extra Manual DE Flashing Added';
          b.leakageBadge = '<span class="badge badge-amber font-bold" style="font-size:10.5px;">🟡 Added DE Flashing</span>';
        } else {
          b.leakageClass = 'divergent-route';
          b.leakageStatus = '⚠️ Alternate Process Route';
          b.leakageBadge = '<span class="badge badge-amber font-bold" style="font-size:10.5px;">⚠️ Route Deviation</span>';
        }
      });
    });

    // Save in global memory for instant popup modal access
    activeProcessLeakageMap = {};
    mouldGroups.forEach(grp => {
      activeProcessLeakageMap[grp.groupKey] = grp;
    });
    if (typeof window !== 'undefined') {
      window._activeProcessLeakageMap = activeProcessLeakageMap;
    }

    // Apply Filter Criteria
    let filteredGroups = Array.from(mouldGroups.values());

    if (jmref) {
      const q = jmref.toLowerCase();
      filteredGroups = filteredGroups.filter(g =>
        (g.jmrefNo || '').toLowerCase().includes(q) ||
        (g.partNo || '').toLowerCase().includes(q) ||
        (g.description || '').toLowerCase().includes(q) ||
        (`mould ${g.mouldNo}`).toLowerCase().includes(q) ||
        g.allBatches.some(b => b.batchNo.toLowerCase().includes(q))
      );
    }

    if (plMould) {
      filteredGroups = filteredGroups.filter(g => String(g.mouldNo) === String(plMould));
    }

    // Compute period-specific batches, routes, and dates strictly based on From Date and To Date
    filteredGroups.forEach(g => {
      g.periodBatches = g.allBatches.filter(b => {
        if (from && b.prodDate && b.prodDate < from) return false;
        if (to && b.prodDate && b.prodDate > to) return false;
        return true;
      });

      g.periodRoutesMap = new Map();
      g.periodDatesByRoute = new Map();

      g.periodBatches.forEach(b => {
        g.periodRoutesMap.set(b.routeKey, (g.periodRoutesMap.get(b.routeKey) || 0) + 1);
        if (!g.periodDatesByRoute.has(b.routeKey)) g.periodDatesByRoute.set(b.routeKey, new Set());
        if (b.prodDate) g.periodDatesByRoute.get(b.routeKey).add(b.prodDate);
      });

      g.periodDeviatedBatches = g.periodBatches.filter(b => !b.isDominant);
      g.hasPeriodLeakage = (g.periodRoutesMap.size > 1) || (g.periodDeviatedBatches.length > 0);
      g.periodTotalQty = g.periodBatches.reduce((s, b) => s + b.currentQty, 0);
      g.periodTotalScrap = g.periodBatches.reduce((s, b) => s + b.totalScrap, 0);

      // Display Batches for Table 2
      g.displayBatches = g.periodBatches.filter(b => {
        if (plDeviation === 'bypassed-deflash' && b.leakageClass !== 'bypassed-deflash') return false;
        if (plDeviation === 'bypassed-cryo' && b.leakageClass !== 'bypassed-cryo') return false;
        if (plDeviation === 'all') return true;
        // Default: display only the specific batches that deviated
        return !b.isDominant;
      });

      // Alias batches to periodBatches for popup modal
      g.batches = g.periodBatches;
      g.hasLeakage = g.hasPeriodLeakage;
      g.distinctRoutesCount = g.periodRoutesMap.size;
      g.deviatedBatchesCount = g.periodDeviatedBatches.length;
    });

    // Exclude groups with no batches in the filtered period
    filteredGroups = filteredGroups.filter(g => g.periodBatches.length > 0);

    // Apply deviation filter
    if (plDeviation === 'bypassed-deflash') {
      filteredGroups = filteredGroups.filter(g => g.periodBatches.some(b => b.leakageClass === 'bypassed-deflash'));
    } else if (plDeviation === 'bypassed-cryo') {
      filteredGroups = filteredGroups.filter(g => g.periodBatches.some(b => b.leakageClass === 'bypassed-cryo'));
    } else if (plDeviation === 'all') {
      // Show all groups with batches in period
    } else {
      // Default: 'deviations-only' (Show only moulds with actual route deviations in the filtered period)
      filteredGroups = filteredGroups.filter(g => g.hasPeriodLeakage && g.periodDeviatedBatches.length > 0);
    }

    // Sort groups: highest count of period deviated batches first
    filteredGroups.sort((a, b) => (b.periodDeviatedBatches.length - a.periodDeviatedBatches.length) || a.jmrefNo.localeCompare(b.jmrefNo));

    const allDisplayBatches = [];
    filteredGroups.forEach(g => {
      allDisplayBatches.push(...g.displayBatches);
    });
    allDisplayBatches.sort((a, b) => b.prodDate.localeCompare(a.prodDate) || b.batchNo.localeCompare(a.batchNo));

    // Summary Metrics strictly based on filtered period
    const totalCompletedBatches = filteredGroups.reduce((s, g) => s + g.periodBatches.length, 0);
    const uniqueJmrefsWithLeakage = new Set(filteredGroups.filter(g => g.hasPeriodLeakage).map(g => g.jmrefNo)).size;
    const mouldsWithLeakageCount = filteredGroups.filter(g => g.hasPeriodLeakage).length;
    const deviatedBatchesCount = allDisplayBatches.filter(b => !b.isDominant).length;
    const deviatedScrapQty = allDisplayBatches.filter(b => !b.isDominant).reduce((s, b) => s + b.totalScrap, 0);
    const totalCompletedQty = filteredGroups.reduce((s, g) => s + g.periodTotalQty, 0);

    // Summary Cards (Strict compliance: "Total Completed Batches", NEVER "Total Records")
    const summaryCards = `
      <div class="stats-grid report-kpi-banner mb-6" style="grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 14px;">
        <div class="stat-card blue">
          <div class="stat-label">📦 Total Completed Batches</div>
          <div class="stat-value text-blue">${formatNum(totalCompletedBatches)}</div>
        </div>
        <div class="stat-card red" style="border-left:4px solid var(--accent-red);">
          <div class="stat-label">🚨 JMREFs with Process Leakage</div>
          <div class="stat-value text-danger">${formatNum(uniqueJmrefsWithLeakage)}</div>
        </div>
        <div class="stat-card amber">
          <div class="stat-label">🛠️ Moulds with Route Deviations</div>
          <div class="stat-value text-amber">${formatNum(mouldsWithLeakageCount)}</div>
        </div>
        <div class="stat-card red">
          <div class="stat-label">⚠️ Specific Deviated Batches</div>
          <div class="stat-value text-danger">${formatNum(deviatedBatchesCount)}</div>
        </div>
        <div class="stat-card purple">
          <div class="stat-label">📉 Scrap on Deviated Batches</div>
          <div class="stat-value text-purple">${formatNum(deviatedScrapQty)} pcs</div>
        </div>
        <div class="stat-card teal">
          <div class="stat-label">🏪 Completed Qty Audited</div>
          <div class="stat-value text-teal">${formatNum(totalCompletedQty)} pcs</div>
        </div>
      </div>
    `;

    // Process Leakage Context Banner
    const noticeBanner = `
      <div class="card mb-6" style="background:rgba(239, 68, 68, 0.05); border:1px solid rgba(239, 68, 68, 0.25); padding:14px 18px; border-radius:8px;">
        <div style="display:flex; align-items:center; gap:10px;">
          <span style="font-size:20px;">🔀</span>
          <div>
            <div class="font-bold text-danger" style="font-size:13.5px;">Floor Process Leakage &amp; Actual Route Deviation Monitor (Completed Batches)</div>
            <div class="text-xs text-muted" style="margin-top:2px;">
              Highlights specific completed batches that departed from their mould's <strong>Major Normal Route</strong> (e.g. <code>Cryo ➔ Trim ➔ Vis</code>). Detected Finishing Routes and Dates are based strictly on the selected date filter. Click on any deviated flow badge to inspect all grouped batches in an internal popup modal.
            </div>
          </div>
        </div>
      </div>
    `;

    // Table 1: JMREF & Mould Route Divergence Summary Rows
    const groupRowsHtml = filteredGroups.map((g, i) => {
      const routeBreakdownHtml = Array.from(g.periodRoutesMap.entries()).map(([rKey, count]) => {
        const isDom = (rKey === g.dominantRoute);
        const datesArr = Array.from(g.periodDatesByRoute.get(rKey) || []).sort();
        const dateRangeStr = datesArr.length ? (datesArr.length === 1 ? formatDate(datesArr[0]) : `${formatDate(datesArr[0])} to ${formatDate(datesArr[datesArr.length - 1])}`) : 'No Date';
        const pct = ((count / g.periodBatches.length) * 100).toFixed(0);

        if (isDom) {
          return `
            <div style="margin-bottom:6px; font-size:12px; display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
              <span class="badge badge-teal font-bold" style="white-space:nowrap; padding:4px 9px; font-size:11.5px;">
                ${rKey} (${count} batches &bull; ${pct}%)
              </span>
              <span class="text-xs text-muted">📅 ${dateRangeStr}</span>
              <span class="badge badge-teal font-bold" style="font-size:9.5px; padding:1px 6px;">MAJOR NORMAL</span>
            </div>
          `;
        }

        // Deviated Flow with click-to-open popup
        return `
          <div style="margin-bottom:6px; font-size:12px; display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
            <button type="button" class="btn btn-xs" onclick="ReportsModule.openDeviatedBatchesModal('${escapeHtml(g.groupKey)}', '${escapeHtml(rKey)}')" style="background:rgba(239, 68, 68, 0.12); color:#dc2626; border:1px solid rgba(239, 68, 68, 0.35); font-weight:700; font-size:11.5px; padding:3px 9px; cursor:pointer; display:inline-flex; align-items:center; gap:6px; border-radius:4px;" title="Click to view all ${count} batches in this deviated flow">
              <span>⚠️ ${rKey}</span>
              <span class="badge badge-red font-bold" style="font-size:10px; padding:1px 6px; background:#dc2626; color:#fff;">${count} Batches 🔍</span>
            </button>
            <span class="text-xs text-muted">📅 ${dateRangeStr}</span>
            <span class="badge badge-red font-bold" style="font-size:9.5px; padding:1px 6px; background:#dc2626; color:#fff;">DEVIATED FLOW</span>
          </div>
        `;
      }).join('');

      return `
        <tr>
          <td class="text-muted text-xs">${i + 1}</td>
          <td>
            <div style="display:flex; align-items:center; gap:6px;">
              <span class="badge badge-teal font-bold">${escapeHtml(g.jmrefNo)}</span>
              <span class="badge badge-gray font-bold" style="font-size:10px;">M#${g.mouldNo}</span>
            </div>
          </td>
          <td>
            <div class="font-bold text-xs">${escapeHtml(g.partNo)}</div>
            <div class="text-xs text-muted" style="max-width:220px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${escapeHtml(g.description)}</div>
          </td>
          <td style="min-width:180px;">
            <div style="display:flex; align-items:center; flex-wrap:wrap; gap:2px;">
              ${g.dominantRouteDisplay}
            </div>
          </td>
          <td style="white-space:nowrap;">
            ${g.hasPeriodLeakage ? `<span class="badge badge-red font-bold animate-pulse" style="background:#dc2626; color:#fff;">🚨 ${g.periodRoutesMap.size} Conflicting Routes</span>` : '<span class="badge badge-green font-semibold">✅ 1 Consistent Route</span>'}
          </td>
          <td style="min-width:260px;">
            ${routeBreakdownHtml}
          </td>
          <td class="font-bold text-center">${g.periodBatches.length}</td>
          <td class="font-bold text-center">
            ${g.periodDeviatedBatches.length > 0 ? `
              <button type="button" class="btn btn-xs btn-danger" onclick="ReportsModule.openDeviatedBatchesModal('${escapeHtml(g.groupKey)}')" style="font-weight:700; font-size:11px; padding:3px 8px; cursor:pointer; border-radius:4px;" title="Click to inspect all ${g.periodDeviatedBatches.length} deviated batches for this mould in a popup">
                🚨 ${g.periodDeviatedBatches.length} Batches 🔍
              </button>
            ` : '<span class="text-muted">0</span>'}
          </td>
          <td class="font-bold text-teal text-right">${formatNum(g.periodTotalQty)}</td>
          <td class="font-bold text-danger text-right">${formatNum(g.periodTotalScrap)}</td>
        </tr>
      `;
    }).join('');

    // Table 2: Detailed Deviated Batches Audit Table Rows
    const batchRowsHtml = allDisplayBatches.map((b, i) => {
      const isRecheck = !!(b.batchObj?.recheckCount && b.batchObj.recheckCount > 0);
      return `
        <tr>
          <td class="text-muted text-xs">${i + 1}</td>
          <td>
            <a href="javascript:void(0)" onclick="App.showBatchGenealogy ? App.showBatchGenealogy('${escapeHtml(b.batchNo)}') : null" class="font-bold text-blue hover:underline" title="Click to view Batch History & Genealogy">
              ${escapeHtml(b.batchNo)}
            </a>
            ${isRecheck ? '<span class="badge badge-amber" style="font-size:9.5px; margin-left:4px;">RECHECK</span>' : ''}
            ${b.isReprocessBatch ? '<span class="badge badge-purple font-semibold" style="font-size:9.5px; margin-left:4px;">REPROCESS</span>' : ''}
          </td>
          <td>
            <span class="badge badge-teal font-bold">${escapeHtml(b.jmrefNo)}</span>
            <span class="badge badge-gray text-xs" style="margin-left:2px;">M#${b.mouldNo}</span>
          </td>
          <td class="font-semibold text-xs">${escapeHtml(b.partNo)}</td>
          <td class="font-bold text-xs" style="white-space:nowrap;">${b.prodDate ? formatDate(b.prodDate) : '—'}</td>
          <td style="min-width:160px; font-size:11.5px;">
            <div style="display:flex; align-items:center; flex-wrap:wrap; gap:2px;">
              ${b.group.dominantRouteDisplay}
            </div>
          </td>
          <td style="min-width:160px; font-size:11.5px; background:rgba(239, 68, 68, 0.04);">
            <div style="display:flex; align-items:center; flex-wrap:wrap; gap:2px;">
              ${b.routeDisplay}
            </div>
          </td>
          <td>${b.leakageBadge}</td>
          <td style="font-size:11.5px; min-width:125px;">
            ${b.hasCryo ? `
              <div class="font-semibold text-blue">📅 ${b.cryoDate ? formatDate(b.cryoDate) : 'Done'}</div>
              <div class="text-xs text-muted">${formatNum(b.cryoIn)} ➔ ${formatNum(b.cryoOut)} ${b.cryoLoss > 0 ? `<span class="text-danger font-semibold">(-${formatNum(b.cryoLoss)})</span>` : ''}</div>
            ` : '<span class="badge badge-red font-bold" style="font-size:10px; background:#dc2626; color:#fff;">❌ BYPASSED</span>'}
          </td>
          <td style="font-size:11.5px; min-width:125px;">
            ${b.hasDeflash ? `
              <div class="font-semibold text-amber">📅 ${b.deflashDate ? formatDate(b.deflashDate) : 'Done'}</div>
              <div class="text-xs text-muted">${formatNum(b.deflashIn)} ➔ ${formatNum(b.deflashOut)} ${b.deflashLoss > 0 ? `<span class="text-danger font-semibold">(-${formatNum(b.deflashLoss)})</span>` : ''}</div>
            ` : (b.group.hasPeriodLeakage && b.group.dominantRoute.includes('De-Flash') ? '<span class="badge badge-red font-bold" style="font-size:10px; background:#dc2626; color:#fff;">❌ BYPASSED</span>' : '<span class="text-muted text-xs">—</span>')}
          </td>
          <td style="font-size:11.5px; min-width:125px;">
            ${b.hasTrim ? `
              <div class="font-semibold text-purple">📅 ${b.trimDate ? formatDate(b.trimDate) : 'Done'}</div>
              <div class="text-xs text-muted">${formatNum(b.trimIn)} ➔ ${formatNum(b.trimOut)} ${b.trimLoss > 0 ? `<span class="text-danger font-semibold">(-${formatNum(b.trimLoss)})</span>` : ''}</div>
            ` : (b.group.hasPeriodLeakage && b.group.dominantRoute.includes('Trim') ? '<span class="badge badge-red font-bold" style="font-size:10px; background:#dc2626; color:#fff;">❌ BYPASSED</span>' : '<span class="text-muted text-xs">—</span>')}
          </td>
          <td style="font-size:11.5px; min-width:125px;">
            ${b.hasVis ? `
              <div class="font-semibold text-green">📅 ${b.visDate ? formatDate(b.visDate) : 'Done'}</div>
              <div class="text-xs text-muted">${formatNum(b.visIn)} ➔ ${formatNum(b.visOut)} ${b.visLoss > 0 ? `<span class="text-danger font-semibold">(-${formatNum(b.visLoss)})</span>` : ''}</div>
            ` : (b.group.hasPeriodLeakage && b.group.dominantRoute.includes('Vis') ? '<span class="badge badge-red font-bold" style="font-size:10px; background:#dc2626; color:#fff;">❌ BYPASSED</span>' : '<span class="text-muted text-xs">—</span>')}
          </td>
          <td class="font-bold text-danger" style="white-space:nowrap;">
            ${formatNum(b.totalScrap)} <span style="font-size:10.5px; font-weight:600;">(${b.scrapPct})</span>
          </td>
          <td class="font-bold text-teal">${formatNum(b.currentQty)}</td>
          <td>
            <span class="badge badge-green font-bold">Store (Completed)</span>
          </td>
        </tr>
      `;
    }).join('');

    const totalBatchRowHtml = `
      <tr class="total-row font-bold text-danger" style="background:var(--bg-glass-hover); border-top:2px solid var(--border);">
        <td colspan="5" style="text-align:right;">TOTALS (${allDisplayBatches.length} Specific Batches Displayed):</td>
        <td colspan="3" class="text-amber">Deviated Batches: ${deviatedBatchesCount}</td>
        <td colspan="4"></td>
        <td class="text-danger">${formatNum(allDisplayBatches.reduce((s, b) => s + b.totalScrap, 0))} pcs</td>
        <td class="text-teal">${formatNum(allDisplayBatches.reduce((s, b) => s + b.currentQty, 0))} pcs</td>
        <td></td>
      </tr>
    `;

    // Export Headers & Data Rows
    const headers = [
      '#',
      'Batch No',
      'JMREF No',
      'Mould No',
      'Part No',
      'Description',
      'Production Date',
      'Major Normal Route',
      'Specific Batch Deviated Route',
      'Deviation / Leakage Type',
      'Cryogenic Date',
      'Cryo In',
      'Cryo Out',
      'Cryo Loss',
      'DE Flashing Date',
      'DE Flash In',
      'DE Flash Out',
      'DE Flash Loss',
      'Trimming Date',
      'Trim In',
      'Trim Out',
      'Trim Loss',
      'Visual Date',
      'Visual In',
      'Visual Out',
      'Visual Loss',
      'Combined Scrap Loss',
      'Scrap %',
      'Completed Qty (Pcs)',
      'Reprocess Batch',
      'Status'
    ];

    const dataRows = allDisplayBatches.map((b, i) => [
      i + 1,
      b.batchNo,
      b.jmrefNo,
      b.mouldNo,
      b.partNo,
      b.description,
      b.prodDate || '—',
      b.group.dominantRoute,
      b.routeKey,
      b.leakageStatus,
      b.cryoDate || '—',
      b.cryoIn,
      b.cryoOut,
      b.cryoLoss,
      b.deflashDate || '—',
      b.deflashIn,
      b.deflashOut,
      b.deflashLoss,
      b.trimDate || '—',
      b.trimIn,
      b.trimOut,
      b.trimLoss,
      b.visDate || '—',
      b.visIn,
      b.visOut,
      b.visLoss,
      b.totalScrap,
      b.scrapPct,
      b.currentQty,
      b.isReprocessBatch ? 'Yes' : 'No',
      b.status
    ]);

    const html = `
      ${summaryCards}
      ${noticeBanner}

      <!-- Section 1: JMREF & Mould Divergence Summary -->
      <div class="card mb-6" style="border:1px solid var(--border);">
        <div class="card-header" style="background:var(--bg-glass-hover); border-bottom:1px solid var(--border); padding:12px 18px; display:flex; justify-content:space-between; align-items:center;">
          <h4 class="font-bold" style="font-size:14px; margin:0;">🔀 Section 1: JMREF &amp; Mould Route Inconsistency Summary</h4>
          <span class="text-xs text-muted">${filteredGroups.length} Mould Groups Displayed</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>JMREF &amp; Mould</th>
                <th>Part Details</th>
                <th>Major Normal Route</th>
                <th>Route Inconsistency</th>
                <th>Detected Finishing Routes &amp; Dates</th>
                <th style="text-align:center;">Total Completed</th>
                <th style="text-align:center;">Deviations</th>
                <th style="text-align:right;">Completed Qty</th>
                <th style="text-align:right;">Total Scrap</th>
              </tr>
            </thead>
            <tbody>
              ${groupRowsHtml || '<tr><td colspan="10" style="text-align:center;padding:32px;color:var(--text-muted);"><div style="font-size:24px;margin-bottom:6px;">✅</div><div>No JMREF or Mould process leakages detected in completed batches matching your filter criteria. All completed batches followed consistent finishing routes.</div></td></tr>'}
            </tbody>
          </table>
        </div>
      </div>

      <!-- Section 2: Specific Deviated Batches & Their Deviation Routes -->
      <div class="card" style="border:1px solid var(--border);">
        <div class="card-header" style="background:var(--bg-glass-hover); border-bottom:1px solid var(--border); padding:12px 18px; display:flex; justify-content:space-between; align-items:center;">
          <div>
            <h4 class="font-bold text-danger" style="font-size:14px; margin:0;">🚨 Section 2: Specific Deviated Batches &amp; Their Deviation Routes</h4>
            <div class="text-xs text-muted" style="margin-top:2px;">Specific completed batches that departed from their mould's Major Normal Route</div>
          </div>
          <span class="text-xs text-muted font-bold">${allDisplayBatches.length} Specific Batches</span>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Batch No</th>
                <th>JMREF &amp; Mould</th>
                <th>Part Details</th>
                <th>Production Date</th>
                <th>Major Normal Route</th>
                <th>🚨 Specific Batch Deviated Route</th>
                <th>Deviation / Leakage Type</th>
                <th>❄️ Cryogenic</th>
                <th>🔧 DE Flashing</th>
                <th>✂️ Trimming</th>
                <th>👁️ Visual</th>
                <th>Scrap Loss</th>
                <th>Completed Qty</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              ${batchRowsHtml || '<tr><td colspan="15" style="text-align:center;padding:36px;color:var(--text-muted);"><div style="font-size:26px;margin-bottom:8px;">✅</div><div>No deviated batches found matching the selected criteria. All completed batches followed their mould\'s Major Normal Route!</div></td></tr>'}
              ${allDisplayBatches.length > 0 ? totalBatchRowHtml : ''}
            </tbody>
          </table>
        </div>
      </div>
    `;

    return { html, headers, dataRows };
  }

  // ── Render Modal Rows for Deviated Batches Popup ─────────────
  function renderDeviatedModalRows(batches, query) {
    const q = (query || '').toLowerCase().trim();
    const filtered = q ? batches.filter(b => b.batchNo.toLowerCase().includes(q) || (b.prodDate || '').includes(q)) : batches;

    if (!filtered.length) {
      return '<tr><td colspan="12" style="text-align:center; padding:32px; color:var(--text-muted); font-size:13px;">🔍 No batches matching your search query.</td></tr>';
    }

    return filtered.map((b, i) => {
      const isRecheck = !!(b.batchObj?.recheckCount && b.batchObj.recheckCount > 0);
      return `
        <tr>
          <td class="text-muted text-xs">${i + 1}</td>
          <td>
            <a href="javascript:void(0)" onclick="App.showBatchGenealogy ? App.showBatchGenealogy('${escapeHtml(b.batchNo)}') : null" class="font-bold text-blue hover:underline" title="Click to view Batch Genealogy">
              ${escapeHtml(b.batchNo)}
            </a>
            ${isRecheck ? '<span class="badge badge-amber" style="font-size:9.5px; margin-left:4px;">RECHECK</span>' : ''}
            ${b.isReprocessBatch ? '<span class="badge badge-purple font-semibold" style="font-size:9.5px; margin-left:4px;">REPROCESS</span>' : ''}
          </td>
          <td class="font-bold text-xs" style="white-space:nowrap;">${b.prodDate ? formatDate(b.prodDate) : '—'}</td>
          <td style="min-width:160px; font-size:11.5px;">
            <div style="display:flex; align-items:center; flex-wrap:wrap; gap:2px;">
              ${b.routeDisplay}
            </div>
          </td>
          <td>${b.leakageBadge}</td>
          <td style="font-size:11.5px; min-width:120px;">
            ${b.hasCryo ? `
              <div class="font-semibold text-blue">📅 ${b.cryoDate ? formatDate(b.cryoDate) : 'Done'}</div>
              <div class="text-xs text-muted">${formatNum(b.cryoIn)}➔${formatNum(b.cryoOut)} ${b.cryoLoss > 0 ? `<span class="text-danger font-semibold">(-${formatNum(b.cryoLoss)})</span>` : ''}</div>
            ` : '<span class="badge badge-red font-bold" style="font-size:10px; background:#dc2626; color:#fff;">❌ BYPASSED</span>'}
          </td>
          <td style="font-size:11.5px; min-width:120px;">
            ${b.hasDeflash ? `
              <div class="font-semibold text-amber">📅 ${b.deflashDate ? formatDate(b.deflashDate) : 'Done'}</div>
              <div class="text-xs text-muted">${formatNum(b.deflashIn)}➔${formatNum(b.deflashOut)} ${b.deflashLoss > 0 ? `<span class="text-danger font-semibold">(-${formatNum(b.deflashLoss)})</span>` : ''}</div>
            ` : (b.group.hasLeakage && b.group.dominantRoute.includes('De-Flash') ? '<span class="badge badge-red font-bold" style="font-size:10px; background:#dc2626; color:#fff;">❌ BYPASSED</span>' : '<span class="text-muted text-xs">—</span>')}
          </td>
          <td style="font-size:11.5px; min-width:120px;">
            ${b.hasTrim ? `
              <div class="font-semibold text-purple">📅 ${b.trimDate ? formatDate(b.trimDate) : 'Done'}</div>
              <div class="text-xs text-muted">${formatNum(b.trimIn)}➔${formatNum(b.trimOut)} ${b.trimLoss > 0 ? `<span class="text-danger font-semibold">(-${formatNum(b.trimLoss)})</span>` : ''}</div>
            ` : (b.group.hasLeakage && b.group.dominantRoute.includes('Trim') ? '<span class="badge badge-red font-bold" style="font-size:10px; background:#dc2626; color:#fff;">❌ BYPASSED</span>' : '<span class="text-muted text-xs">—</span>')}
          </td>
          <td style="font-size:11.5px; min-width:120px;">
            ${b.hasVis ? `
              <div class="font-semibold text-green">📅 ${b.visDate ? formatDate(b.visDate) : 'Done'}</div>
              <div class="text-xs text-muted">${formatNum(b.visIn)}➔${formatNum(b.visOut)} ${b.visLoss > 0 ? `<span class="text-danger font-semibold">(-${formatNum(b.visLoss)})</span>` : ''}</div>
            ` : (b.group.hasLeakage && b.group.dominantRoute.includes('Vis') ? '<span class="badge badge-red font-bold" style="font-size:10px; background:#dc2626; color:#fff;">❌ BYPASSED</span>' : '<span class="text-muted text-xs">—</span>')}
          </td>
          <td class="font-bold text-danger" style="white-space:nowrap;">
            ${formatNum(b.totalScrap)} <span style="font-size:10.5px; font-weight:600;">(${b.scrapPct})</span>
          </td>
          <td class="font-bold text-teal">${formatNum(b.currentQty)}</td>
          <td><span class="badge badge-green font-bold">Store</span></td>
        </tr>
      `;
    }).join('');
  }

  // ── Open Deviated Batches Popup Modal ──────────────────────
  function openDeviatedBatchesModal(groupKey, specificRouteKey) {
    const group = activeProcessLeakageMap[groupKey];
    if (!group) {
      showToast('No record found for this mould group', 'info');
      return;
    }

    let targetBatches = group.periodBatches || group.batches;
    let flowTitle = '';
    if (specificRouteKey) {
      targetBatches = targetBatches.filter(b => b.routeKey === specificRouteKey);
      flowTitle = specificRouteKey;
    } else {
      targetBatches = targetBatches.filter(b => !b.isDominant);
      flowTitle = 'All Deviated Flows';
    }

    if (!targetBatches.length) {
      showToast('No batches found for this flow', 'info');
      return;
    }

    currentDeviatedModalData = {
      groupKey,
      specificRouteKey,
      group,
      batches: targetBatches
    };

    const existing = document.getElementById('deviated-batches-modal');
    if (existing) existing.remove();

    const totalQty = targetBatches.reduce((s, b) => s + b.currentQty, 0);
    const totalScrap = targetBatches.reduce((s, b) => s + b.totalScrap, 0);

    const modal = document.createElement('div');
    modal.className = 'modal-overlay';
    modal.id = 'deviated-batches-modal';
    modal.style.zIndex = '2200';
    modal.onclick = function(e) { if (e.target === modal) modal.remove(); };

    const renderedRows = renderDeviatedModalRows(targetBatches, '');

    modal.innerHTML = `
      <div class="modal modal-lg" style="max-width: 1100px; border-radius: 14px; width: 95%; max-height: 90vh; display: flex; flex-direction: column; box-shadow:0 24px 48px rgba(0,0,0,0.5);">
        <div class="modal-header" style="flex-shrink: 0; padding: 14px 20px; border-bottom: 1px solid var(--border);">
          <div>
            <h3 style="margin:0; font-size:16px; font-weight:700; display:flex; align-items:center; gap:8px;">
              <span>🚨 Deviated Batches Audit</span>
              <span class="badge badge-teal font-bold">${escapeHtml(group.jmrefNo)}</span>
              <span class="badge badge-gray font-bold">Mould #${group.mouldNo}</span>
            </h3>
            <p class="text-xs text-muted mt-1" style="margin:2px 0 0 0;">
              Part: <strong>${escapeHtml(group.partNo)}</strong> &bull; ${escapeHtml(group.description)}
            </p>
          </div>
          <button class="modal-close" onclick="document.getElementById('deviated-batches-modal').remove()">✕</button>
        </div>

        <!-- Flow Comparison Strip -->
        <div style="background:var(--bg-glass-hover); border-bottom:1px solid var(--border); padding:10px 20px; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:10px;">
          <div style="display:flex; align-items:center; gap:16px; flex-wrap:wrap; font-size:12px;">
            <div>
              <span class="text-muted font-semibold">Major Normal Route:</span>
              <span style="margin-left:4px;">${group.dominantRouteDisplay}</span>
            </div>
            <div style="color:var(--text-muted);">➔</div>
            <div>
              <span class="text-danger font-bold">Deviated Flow Taken:</span>
              <span class="badge badge-red font-bold" style="margin-left:4px; background:#dc2626; color:#fff; font-size:11px;">⚠️ ${flowTitle}</span>
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:12px; font-size:12px;">
            <span class="badge badge-blue font-bold">${targetBatches.length} Completed Batches</span>
            <span class="badge badge-teal font-bold">${formatNum(totalQty)} Pcs</span>
            <span class="badge badge-red font-bold">${formatNum(totalScrap)} Pcs Scrap</span>
          </div>
        </div>

        <!-- Search Bar -->
        <div style="padding:10px 20px; border-bottom:1px solid var(--border); display:flex; gap:10px; align-items:center;">
          <input type="text" id="deviated-modal-search" class="form-control" placeholder="🔍 Search batch number or production date in this list..." oninput="ReportsModule.filterDeviatedModalBatches(this.value)" style="flex:1; height:34px; font-size:12px;">
          <button class="btn btn-secondary btn-sm" onclick="ReportsModule.exportDeviatedBatchesCSV()">⬇️ Export CSV</button>
        </div>

        <!-- Modal Body / Table -->
        <div class="modal-body" style="flex: 1; overflow-y: auto; padding: 0;">
          <table class="data-table" style="margin: 0; width: 100%;">
            <thead style="position: sticky; top: 0; z-index: 10; background: var(--bg-surface);">
              <tr>
                <th>#</th>
                <th>Batch No</th>
                <th>Production Date</th>
                <th>Deviated Flow Traversed</th>
                <th>Deviation Flag</th>
                <th>❄️ Cryo</th>
                <th>🔧 DE Flashing</th>
                <th>✂️ Trimming</th>
                <th>👁️ Visual</th>
                <th>Scrap Loss</th>
                <th>Completed Qty</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody id="deviated-modal-tbody">
              ${renderedRows}
            </tbody>
          </table>
        </div>

        <div class="modal-footer" style="flex-shrink: 0; padding: 10px 20px; border-top: 1px solid var(--border); display: flex; justify-content: flex-end;">
          <button class="btn btn-secondary" onclick="document.getElementById('deviated-batches-modal').remove()">Close</button>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
  }

  // ── Filter batches inside Deviated Batches Popup Modal ───────
  function filterDeviatedModalBatches(query) {
    if (!currentDeviatedModalData) return;
    const tbody = document.getElementById('deviated-modal-tbody');
    if (tbody) {
      tbody.innerHTML = renderDeviatedModalRows(currentDeviatedModalData.batches, query);
    }
  }

  // ── Export Deviated Batches from Popup to CSV ────────────────
  function exportDeviatedBatchesCSV() {
    if (!currentDeviatedModalData || !currentDeviatedModalData.batches.length) {
      showToast('No batches to export', 'warning');
      return;
    }
    const { group, batches, specificRouteKey } = currentDeviatedModalData;
    const rows = batches.map((b, i) => [
      i + 1,
      b.batchNo,
      b.jmrefNo,
      b.mouldNo,
      b.partNo,
      b.prodDate || '',
      group.dominantRoute,
      b.routeKey,
      b.leakageStatus,
      b.cryoDate || '',
      b.cryoIn,
      b.cryoOut,
      b.cryoLoss,
      b.deflashDate || '',
      b.deflashIn,
      b.deflashOut,
      b.deflashLoss,
      b.trimDate || '',
      b.trimIn,
      b.trimOut,
      b.trimLoss,
      b.visDate || '',
      b.visIn,
      b.visOut,
      b.visLoss,
      b.totalScrap,
      b.scrapPct,
      b.currentQty,
      b.isReprocessBatch ? 'Yes' : 'No',
      'Completed'
    ]);

    const headers = [
      '#', 'Batch No', 'JMREF No', 'Mould No', 'Part No', 'Production Date',
      'Major Normal Route', 'Deviated Route', 'Deviation Status',
      'Cryo Date', 'Cryo In', 'Cryo Out', 'Cryo Loss',
      'DE Flash Date', 'DE Flash In', 'DE Flash Out', 'DE Flash Loss',
      'Trim Date', 'Trim In', 'Trim Out', 'Trim Loss',
      'Visual Date', 'Visual In', 'Visual Out', 'Visual Loss',
      'Total Scrap', 'Scrap %', 'Completed Qty', 'Reprocess Batch', 'Status'
    ];

    const csvContent = [headers.join(','), ...rows.map(r => r.map(v => `"${String(v !== undefined && v !== null ? v : '').replace(/"/g, '""')}"`).join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Deviated_Batches_${group.jmrefNo}_M${group.mouldNo}_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Deviated batches CSV exported successfully', 'success');
  }

  // ============================================================
  // BATCH GENEALOGY & TRACEABILITY REPORT
  // ============================================================
  function renderBatchGenealogyReport(filters) {
    const { from, to, jmref, status, pendingStage, plReprocess } = filters || {};
    const q = (jmref || '').trim().toLowerCase();
    const allBatches = (typeof DB !== 'undefined' && DB.Batches)
      ? (DB.Batches.allIncludeArchived ? DB.Batches.allIncludeArchived() : DB.Batches.all())
      : [];

    function isTestBatchLocal(b) {
      if (!b || !b.batchNo) return true;
      const bNo = String(b.batchNo).trim().toUpperCase();
      if (bNo.startsWith('01TEST') || bNo.startsWith('TEST') || bNo.includes('TESTBATCH') || bNo === 'TEST') return true;
      return false;
    }

    function isReprocessBatchLocal(b) {
      if (!b) return false;
      if (b.isReprocess === true || b.isReprocess === 'true') return true;
      if (b.batchType === 'reprocess') return true;
      if (b.batchNo && (b.batchNo.includes('-REP') || b.batchNo.includes('-LREP') || b.batchNo.includes('-REC-') || /[-_](REP|LREP)\d*$/i.test(b.batchNo))) return true;
      if (b.reprocessDestination) return true;
      if (b.notes && /reprocess/i.test(b.notes)) return true;
      return false;
    }

    // Filter out test entities
    const validBatches = allBatches.filter(b => b && b.batchNo && !isTestBatchLocal(b));

    // Date range filter based on productionDate or createdAt
    let filtered = validBatches;
    if (from || to) {
      filtered = filterByDateRange(filtered, 'productionDate', from, to);
    }

    // Status filter
    if (status) {
      if (status === 'completed') {
        filtered = filtered.filter(b => b.status === 'completed' || b.currentStage === 'store');
      } else if (status === 'active') {
        filtered = filtered.filter(b => b.status === 'active' && b.currentStage !== 'store');
      } else if (status === 'rejected') {
        filtered = filtered.filter(b => b.status === 'rejected' || b.currentStage === 'rejected');
      } else if (status === 'missing') {
        filtered = filtered.filter(b => b.status === 'missing');
      }
    }

    // Stage filter
    if (pendingStage) {
      filtered = filtered.filter(b => b.currentStage === pendingStage);
    }

    // Reprocess filter
    if (plReprocess === 'yes' || plReprocess === 'only') {
      filtered = filtered.filter(b => isReprocessBatchLocal(b));
    } else if (plReprocess === 'no' || plReprocess === 'exclude') {
      filtered = filtered.filter(b => !isReprocessBatchLocal(b));
    }

    // Search query filter (batchNo, internalBatchNo, jmrefNo, partNo, parentBatchNo, notes)
    if (q) {
      filtered = filtered.filter(b => {
        const bNo = (b.batchNo || '').toLowerCase();
        const ibNo = String(b.internalBatchNo != null ? b.internalBatchNo : '').toLowerCase();
        const jNo = (b.jmrefNo || '').toLowerCase();
        const pNo = (b.partNo || '').toLowerCase();
        const pbNo = (b.parentBatchNo || '').toLowerCase();
        const n = (b.notes || '').toLowerCase();
        return bNo.includes(q) || ibNo.includes(q) || jNo.includes(q) || pNo.includes(q) || pbNo.includes(q) || n.includes(q);
      });
    }

    // Sort descending by createdAt / productionDate
    filtered.sort((a, b) => {
      const tA = a.createdAt || a.productionDate || '';
      const tB = b.createdAt || b.productionDate || '';
      return tB.localeCompare(tA);
    });

    // KPI Summary Metrics
    const totalCount = filtered.length;
    const completedCount = filtered.filter(b => b.status === 'completed' || b.currentStage === 'store').length;
    const activeWipCount = filtered.filter(b => b.status === 'active' && b.currentStage !== 'store').length;
    const reprocessCount = filtered.filter(b => isReprocessBatchLocal(b)).length;
    const rejectedCount = filtered.filter(b => b.status === 'rejected' || b.currentStage === 'rejected').length;

    // Build KPI Cards HTML
    const summaryCards = `
      <div class="stats-grid mb-4" style="grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px;">
        <div class="stat-card blue">
          <div class="stat-label">Total Batches</div>
          <div class="stat-value blue">${formatNum(totalCount)}</div>
          <div class="stat-sub">matching filters</div>
        </div>
        <div class="stat-card green">
          <div class="stat-label">Completed in Store</div>
          <div class="stat-value green">${formatNum(completedCount)}</div>
          <div class="stat-sub">store received</div>
        </div>
        <div class="stat-card amber">
          <div class="stat-label">Active WIP</div>
          <div class="stat-value amber">${formatNum(activeWipCount)}</div>
          <div class="stat-sub">in production stages</div>
        </div>
        <div class="stat-card purple">
          <div class="stat-label">Reprocess Batches</div>
          <div class="stat-value purple">${formatNum(reprocessCount)}</div>
          <div class="stat-sub">lineage reprocessed</div>
        </div>
        <div class="stat-card red">
          <div class="stat-label">Defect Rejections</div>
          <div class="stat-value red">${formatNum(rejectedCount)}</div>
          <div class="stat-sub">scrapped / rejected</div>
        </div>
      </div>
    `;

    // Quick Trace Box HTML
    const quickTraceBox = `
      <div class="card mb-4" style="background: linear-gradient(135deg, rgba(37,99,235,0.06), rgba(16,185,129,0.06)); border: 1px solid rgba(37,99,235,0.25); border-radius: 12px;">
        <div class="card-body" style="padding: 16px 20px;">
          <div style="display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px;">
            <div>
              <div style="font-weight: 700; font-size: 15px; color: var(--primary); display: flex; align-items: center; gap: 8px;">
                <span>🧬 Fast Batch Genealogy &amp; Traceability Lookup</span>
                <span class="badge badge-teal" style="font-size: 10px;">Instant Modal</span>
              </div>
              <div class="text-xs text-muted" style="margin-top: 4px;">
                Enter or scan any Batch Number or Internal Batch Number to instantly open its complete family lineage, stage route, and loss breakdown:
              </div>
            </div>
            <div style="display: flex; align-items: center; gap: 8px; flex: 1; max-width: 480px; min-width: 280px;">
              <input type="text" id="rpt-genealogy-quick-input" class="form-control" placeholder="Enter Batch No (e.g. 7040-... or IB #)..." style="font-size: 13px;" onkeydown="if(event.key==='Enter'){const v=this.value.trim(); if(v) App.showBatchGenealogy(v);}">
              <button class="btn btn-primary" onclick="const v=(document.getElementById('rpt-genealogy-quick-input')?.value||'').trim(); if(v){App.showBatchGenealogy(v);}else{showToast('Please enter a batch number', 'warning');}" style="white-space: nowrap; font-size: 13px;">
                🔍 Trace Batch
              </button>
            </div>
          </div>
        </div>
      </div>
    `;

    // Table rows
    const headers = [
      '#', 'Batch No', 'Internal Batch No', 'JMREF No', 'Part No', 'Production Date',
      'Current Stage', 'Status', 'Lineage / Origin', 'Initial Qty'
    ];
    const dataRows = [];

    const rowsHtml = filtered.map((b, idx) => {
      const isRep = isReprocessBatchLocal(b);
      const isCompl = b.status === 'completed' || b.currentStage === 'store';
      const isRej = b.status === 'rejected' || b.currentStage === 'rejected';
      const isMiss = b.status === 'missing';
      const stageName = STAGE_LABELS[b.currentStage] || b.currentStage || '—';
      
      let statusBadge = '';
      if (isRej) {
        statusBadge = '<span class="badge badge-red font-bold">❌ Rejected</span>';
      } else if (isMiss) {
        statusBadge = '<span class="badge badge-red font-bold">⚠️ Missing</span>';
      } else if (isCompl) {
        statusBadge = '<span class="badge badge-green font-bold">✅ Completed</span>';
      } else {
        statusBadge = '<span class="badge badge-amber font-bold">⚡ Active WIP</span>';
      }

      // Lineage information
      let lineageDisplay = '<span class="text-muted text-xs">— Original</span>';
      let lineageExport = 'Original';
      if (b.parentBatchNo || b.parentBatchId || isRep) {
        const pLabel = b.parentBatchNo || (b.notes && b.notes.includes('reprocessed') ? 'Parent Batch' : 'Reprocessed');
        lineageDisplay = `<span class="badge badge-purple" style="font-size:11px;" title="Reprocessed / Split lineage">🌳 ${escapeHtmlText(pLabel)}</span>`;
        lineageExport = `Reprocessed from ${pLabel}`;
      }

      const safeBatchNo = escapeHtmlText(b.batchNo);
      const safeId = escapeHtmlText(b.id || b.batchNo);

      dataRows.push([
        idx + 1,
        b.batchNo,
        b.internalBatchNo != null ? b.internalBatchNo : '',
        b.jmrefNo || '',
        b.partNo || '',
        b.productionDate || (b.createdAt ? b.createdAt.slice(0, 10) : ''),
        stageName,
        b.status,
        lineageExport,
        Number(b.initialQty) || 0
      ]);

      return `
        <tr>
          <td class="text-muted text-xs">${idx + 1}</td>
          <td>
            <a href="javascript:void(0)" onclick="App.showBatchGenealogy('${safeId}')" class="font-bold text-blue hover:underline" title="Click to view Batch Genealogy & Details">
              ${safeBatchNo}
            </a>
            ${isRep ? '<span class="badge badge-purple ml-1" style="font-size:9.5px;">REPROCESS</span>' : ''}
          </td>
          <td>
            ${b.internalBatchNo != null ? `<span class="badge badge-teal font-mono font-bold" style="font-size:11px;">IB: ${b.internalBatchNo}</span>` : '<span class="text-muted">—</span>'}
          </td>
          <td><span class="badge badge-teal">${escapeHtmlText(b.jmrefNo || '—')}</span></td>
          <td class="font-semibold text-xs">${escapeHtmlText(b.partNo || '—')}</td>
          <td class="text-xs font-mono" style="white-space: nowrap;">${b.productionDate ? formatDate(b.productionDate) : (b.createdAt ? b.createdAt.slice(0, 10) : '—')}</td>
          <td><span class="stage-chip ${b.currentStage}">${stageName}</span></td>
          <td>${statusBadge}</td>
          <td>${lineageDisplay}</td>
          <td class="font-bold font-mono text-right" style="white-space: nowrap;">${formatNum(b.initialQty)}</td>
          <td class="text-center" style="white-space: nowrap;">
            <button type="button" class="btn btn-secondary btn-xs" onclick="App.showBatchGenealogy('${safeId}')" title="View Full Batch Genealogy & Lineage Tree" style="display: inline-flex; align-items: center; gap: 4px; font-weight: 600;">
              <span>🧬 Trace</span>
            </button>
          </td>
        </tr>
      `;
    }).join('');

    const html = `
      ${summaryCards}
      ${quickTraceBox}
      <div class="card">
        <div class="card-header" style="display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px;">
          <h3 style="font-size: 15px; font-weight: 700; margin: 0;">📋 Traceable Batch Ledger (${formatNum(filtered.length)})</h3>
          <span class="text-xs text-muted">Click any Batch No or Trace button to inspect end-to-end lineage</span>
        </div>
        <div class="table-wrap">
          <table class="data-table" style="font-size: 12.5px;">
            <thead>
              <tr>
                <th>#</th>
                <th>Batch No</th>
                <th>Internal Batch No</th>
                <th>JMREF No</th>
                <th>Part No</th>
                <th>Production Date</th>
                <th>Current Stage</th>
                <th>Status</th>
                <th>Lineage / Origin</th>
                <th style="text-align: right;">Initial Qty</th>
                <th style="text-align: center;">Genealogy Action</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml || '<tr><td colspan="11" class="text-center text-muted py-6">No batches found matching the selected filter criteria.</td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    `;

    return { html, headers, dataRows };
  }


  // ============================================================
  // RM REPORTS IMPLEMENTATIONS
  // ============================================================

  const _rmUomCache = new Map();
  function getRmUom(itemCode) {
    if (!itemCode) return 'kg';
    const clean = String(itemCode).trim().toUpperCase();
    if (_rmUomCache.has(clean)) return _rmUomCache.get(clean);
    let uom = '';
    if (typeof DB !== 'undefined' && DB.RawMaterials) {
      const rm = DB.RawMaterials.byCode ? DB.RawMaterials.byCode(clean) : DB.RawMaterials.all().find(r => (r.code || r.itemCode || '').trim().toUpperCase() === clean);
      if (rm && (rm.uom || rm.unit)) uom = rm.uom || rm.unit;
    }
    if (!uom && typeof DB !== 'undefined' && DB.GrnRecords) {
      const grns = DB.GrnRecords.all ? DB.GrnRecords.all() : [];
      for (let i = 0; i < grns.length; i++) {
        const it = (grns[i].items || []).find(item => (item.itemCode || '').trim().toUpperCase() === clean);
        if (it && it.uom) { uom = it.uom; break; }
      }
    }
    if (!uom && typeof DB !== 'undefined' && DB.DeliveryChallans) {
      const dcs = DB.DeliveryChallans.all ? DB.DeliveryChallans.all() : [];
      for (let i = 0; i < dcs.length; i++) {
        const it = (dcs[i].rmItems || []).find(item => (item.itemCode || '').trim().toUpperCase() === clean);
        if (it && it.uom) { uom = it.uom; break; }
      }
    }
    uom = uom || 'kg';
    _rmUomCache.set(clean, uom);
    return uom;
  }

  // ── 1. RM Inventory & 3-State Stock Balance Report ───────────
  function renderRmInventory(filters) {
    const { rmCode, rmCategory, rmStockStatus } = filters;
    const allRms = (typeof DB !== 'undefined' && DB.RawMaterials && DB.RawMaterials.all) ? DB.RawMaterials.all() : [];
    const allGrns = (typeof DB !== 'undefined' && DB.GrnRecords && DB.GrnRecords.all) ? DB.GrnRecords.all() : [];
    const allDcs = (typeof DB !== 'undefined' && DB.DeliveryChallans && DB.DeliveryChallans.all) ? DB.DeliveryChallans.all() : [];
    const allBatches = (typeof DB !== 'undefined' && DB.Batches && DB.Batches.all) ? DB.Batches.all() : [];

    // 1. Build index of admin-created RM Master catalog entries
    const validRmCodes = new Set();
    const jmrefToRmCode = new Map();
    const itemsMap = new Map();

    allRms.forEach(rm => {
      const code = (rm.code || rm.itemCode || '').trim().toUpperCase();
      if (code) {
        validRmCodes.add(code);
        if (rm.linkedJmref) {
          jmrefToRmCode.set(rm.linkedJmref.trim().toUpperCase(), code);
        }
        itemsMap.set(code, {
          code,
          name: rm.name || rm.description || '—',
          category: rm.category || 'Rubber Compound',
          uom: rm.uom || rm.unit || getRmUom(code),
          linkedJmref: rm.linkedJmref || '—',
          unitPrice: parseFloat(rm.unitPrice || rm.rate || rm.price) || 0,
          reorderLevel: parseFloat(rm.reorderLevel) || 0,
          spec: rm.spec || rm.specification || '—'
        });
      }
    });

    // 2. Compile live stock aggregates strictly for admin-created RM Codes
    const stockMap = new Map();

    allGrns.forEach(grn => {
      (grn.items || []).forEach(it => {
        const code = (it.itemCode || '').trim().toUpperCase();
        if (!code || !validRmCodes.has(code)) return;
        let e = stockMap.get(code);
        if (!e) {
          e = { inward: 0, dispatched: 0, consumed: 0, uom: it.uom || getRmUom(code), lastRate: parseFloat(it.unitRate || it.rate) || 0, name: it.name || it.description || '' };
          stockMap.set(code, e);
        }
        e.inward += (parseFloat(it.receivedQty) || 0);
        if (it.unitRate || it.rate) e.lastRate = parseFloat(it.unitRate || it.rate);
      });
    });

    allDcs.forEach(dc => {
      (dc.rmItems || []).forEach(it => {
        const code = (it.itemCode || '').trim().toUpperCase();
        if (!code || !validRmCodes.has(code)) return;
        let e = stockMap.get(code);
        if (!e) {
          e = { inward: 0, dispatched: 0, consumed: 0, uom: it.uom || getRmUom(code), lastRate: parseFloat(it.rate) || 0, name: it.name || '' };
          stockMap.set(code, e);
        }
        e.dispatched += (parseFloat(it.qty) || 0);
        if (it.rate && !e.lastRate) e.lastRate = parseFloat(it.rate);
      });
    });

    const allMasters = (typeof DB !== 'undefined' && DB.Master && DB.Master.all) ? DB.Master.all() : [];
    const masterMap = new Map();
    allMasters.forEach(m => {
      if (m.jmrefNo) masterMap.set((m.jmrefNo || '').trim().toUpperCase(), m);
      if (m.partNo) masterMap.set((m.partNo || '').trim().toUpperCase(), m);
    });

    allBatches.forEach(b => {
      if (!b || !b.batchNo || b.status === 'missing' || (b.isArchived && b.status !== 'rejected')) return;
      let code = (b.sourceRmCode || '').trim().toUpperCase();
      const bJm = (b.jmrefNo || '').trim().toUpperCase();
      const bPart = (b.partNo || '').trim().toUpperCase();
      const masterItem = masterMap.get(bJm) || masterMap.get(bPart);

      // Match strictly to an admin-created RM
      if (!code || !validRmCodes.has(code)) {
        if (bJm && jmrefToRmCode.has(bJm)) {
          code = jmrefToRmCode.get(bJm);
        } else if (bPart && jmrefToRmCode.has(bPart)) {
          code = jmrefToRmCode.get(bPart);
        } else if (masterItem && masterItem.compoundCode && validRmCodes.has(masterItem.compoundCode.trim().toUpperCase())) {
          code = masterItem.compoundCode.trim().toUpperCase();
        } else {
          return; // Ignore batches not linked to any admin-created RM
        }
      }

      const batchQty = parseFloat(b.initialQty || b.qty) || 0;
      const stdGrams = parseFloat(masterItem ? (masterItem.blankWeight || masterItem.stdShotWeightGrams) : 0) || 0;
      const consumedKg = (parseFloat(b.rmConsumedQty) > 0) ? parseFloat(b.rmConsumedQty) : (stdGrams > 0 ? (batchQty * stdGrams / 1000) : 0);

      if (consumedKg > 0) {
        let e = stockMap.get(code);
        if (!e) {
          e = { inward: 0, dispatched: 0, consumed: 0, uom: getRmUom(code), lastRate: 0, name: masterItem ? `${masterItem.description || code} Compound` : '' };
          stockMap.set(code, e);
        }
        e.consumed += consumedKg;
      }
    });

    // 3. Items list is strictly the admin-created RM Master entries
    let items = Array.from(itemsMap.values());

    // 3. Apply filters
    if (rmCode) {
      const q = rmCode.trim().toLowerCase();
      items = items.filter(it => 
        it.code.toLowerCase().includes(q) || 
        it.name.toLowerCase().includes(q) || 
        (it.linkedJmref && it.linkedJmref.toLowerCase().includes(q))
      );
    }

    if (rmCategory) {
      items = items.filter(it => it.category === rmCategory);
    }

    // 4. Calculate stock, valuations and statuses
    let totalWarehouseVal = 0;
    let totalUnderProcessVal = 0;
    let totalWarehouseQty = 0;
    let totalUnderProcessQty = 0;
    let totalConsumedQty = 0;
    let totalInwardQty = 0;
    let totalDispatchedQty = 0;
    let lowStockCount = 0;
    let outOfStockCount = 0;

    const rowsData = [];

    items.forEach(it => {
      const stk = stockMap.get(it.code) || { inward: 0, dispatched: 0, consumed: 0 };
      const inward = stk.inward || 0;
      const dispatched = stk.dispatched || 0;
      const consumed = stk.consumed || 0;
      const warehouseBal = Math.max(0, inward - dispatched);
      const underProcess = Math.max(0, dispatched - consumed);
      const rate = it.unitPrice || stk.lastRate || 0;
      const warehouseVal = warehouseBal * rate;
      const underProcessVal = underProcess * rate;
      const totalAvailable = warehouseBal + underProcess;

      let statusKey = 'ok';
      let statusBadge = '<span class="badge badge-green font-bold">✅ Adequate</span>';
      if (warehouseBal <= 0) {
        statusKey = 'out';
        statusBadge = '<span class="badge badge-red font-bold">🔴 Out of Stock</span>';
        outOfStockCount++;
      } else if (it.reorderLevel > 0 && warehouseBal <= it.reorderLevel) {
        statusKey = 'low';
        statusBadge = '<span class="badge badge-amber font-bold">⚠️ Reorder Alert</span>';
        lowStockCount++;
      } else if (underProcess > 0) {
        statusKey = 'processing';
        statusBadge = '<span class="badge badge-blue font-bold">🔄 In Process</span>';
      }

      if (rmStockStatus) {
        if (rmStockStatus === 'low' && statusKey !== 'low') return;
        if (rmStockStatus === 'out' && statusKey !== 'out') return;
        if (rmStockStatus === 'warehouse' && warehouseBal <= 0) return;
        if (rmStockStatus === 'under_process' && underProcess <= 0) return;
      }

      totalInwardQty += inward;
      totalDispatchedQty += dispatched;
      totalWarehouseQty += warehouseBal;
      totalUnderProcessQty += underProcess;
      totalConsumedQty += consumed;
      totalWarehouseVal += warehouseVal;
      totalUnderProcessVal += underProcessVal;

      const itCodeUpper = it.code.trim().toUpperCase();
      const itLinkedJmref = (it.linkedJmref || '').trim().toUpperCase();
      const rmBatches = allBatches.filter(b => {
        if (!b || !b.batchNo) return false;
        if (b.status === 'missing' || (b.isArchived && b.status !== 'rejected')) return false;
        const bRm = (b.sourceRmCode || '').trim().toUpperCase();
        if (bRm && bRm === itCodeUpper) return true;
        const bJm = (b.jmrefNo || '').trim().toUpperCase();
        if (itLinkedJmref && itLinkedJmref !== '—' && bJm === itLinkedJmref) return true;
        const masterItem = masterMap.get(bJm) || masterMap.get((b.partNo || '').trim().toUpperCase());
        if (masterItem) {
          const comp = (masterItem.compoundCode || masterItem.compound || '').trim().toUpperCase();
          if (comp && comp === itCodeUpper) return true;
        }
        return false;
      });
      const wipBatchesCount = rmBatches.filter(b => b.status === 'active' && b.currentStage !== 'store').length;
      const rmBatchesCount = rmBatches.length;

      // Check Delivery Challans for Subcontractor holding
      const dcItems = [];
      allDcs.forEach(dc => {
        const vendorName = dc.vendorName || dc.vendorId || 'Subcontractor';
        (dc.rmItems || []).forEach(itSub => {
          const itCode = (itSub.itemCode || '').trim().toUpperCase();
          if (itCode === itCodeUpper) {
            dcItems.push({
              dcNo: dc.dcNo,
              vendorName,
              qty: parseFloat(itSub.qty) || 0
            });
          }
        });
      });
      const distinctSubs = new Set(dcItems.map(d => d.vendorName));
      const subconCount = distinctSubs.size;

      rowsData.push({
        item: it,
        inward,
        dispatched,
        warehouseBal,
        warehouseVal,
        underProcess,
        underProcessVal,
        consumed,
        totalAvailable,
        rate,
        rmBatchesCount,
        wipBatchesCount,
        subconCount,
        statusBadge,
        statusText: statusKey === 'out' ? 'Out of Stock' : (statusKey === 'low' ? 'Reorder Alert' : (statusKey === 'processing' ? 'In Process' : 'Adequate'))
      });
    });

    if (!rowsData.length) {
      return emptyState('No Raw Materials found matching the selected filters.');
    }

    // Sort by warehouse stock desc
    rowsData.sort((a,b) => b.warehouseBal - a.warehouseBal);

    const headers = [
      'RM Code', 'Material Name', 'Category', 'UOM', 'Linked JMREF',
      'Total Inward', 'Dispatched to Sub', 'Warehouse Stock',
      'Under Process', 'Consumed in Batches', 'Total Stock',
      'Reorder Level', 'Stock Status'
    ];

    const dataRows = rowsData.map(r => [
      r.item.code,
      r.item.name,
      r.item.category,
      r.item.uom,
      r.item.linkedJmref || '—',
      r.inward > 0 ? `${r.inward.toFixed(2)} ${r.item.uom}` : '0.00 ' + r.item.uom,
      r.dispatched > 0 ? `${r.dispatched.toFixed(2)} ${r.item.uom}` : '0.00 ' + r.item.uom,
      `${r.warehouseBal.toFixed(2)} ${r.item.uom}`,
      `${r.underProcess.toFixed(2)} ${r.item.uom}`,
      `${r.consumed.toFixed(2)} ${r.item.uom}`,
      `${r.totalAvailable.toFixed(2)} ${r.item.uom}`,
      r.item.reorderLevel > 0 ? `${r.item.reorderLevel} ${r.item.uom}` : '—',
      r.statusText
    ]);

    // Append total row for export
    dataRows.push([
      'TOTAL',
      `${rowsData.length} SKUs`,
      '',
      '',
      '',
      totalInwardQty.toFixed(2),
      totalDispatchedQty.toFixed(2),
      totalWarehouseQty.toFixed(2),
      totalUnderProcessQty.toFixed(2),
      totalConsumedQty.toFixed(2),
      (totalWarehouseQty + totalUnderProcessQty).toFixed(2),
      '',
      ''
    ]);

    const tbodyRows = rowsData.map(r => `
      <tr>
        <td class="font-semibold text-blue font-mono" style="white-space:nowrap;">
          <span class="badge badge-teal" style="cursor:pointer;" title="View in RM Master" onclick="App.navigate('rm-master')">${r.item.code}</span>
        </td>
        <td>
          <div class="font-semibold" style="font-size:12.5px;">${r.item.name}</div>
          ${r.item.spec && r.item.spec !== '—' ? `<div class="text-xs text-muted font-mono">${r.item.spec}</div>` : ''}
        </td>
        <td><span class="badge badge-gray text-xs">${r.item.category}</span></td>
        <td class="text-center font-mono text-xs font-bold text-teal">${r.item.uom}</td>
        <td>
          ${r.item.linkedJmref && r.item.linkedJmref !== '—' ? `<span class="badge badge-purple" style="font-size:11px;">🎯 ${r.item.linkedJmref}</span>` : '<span class="text-muted">—</span>'}
        </td>
        <td class="text-right font-mono text-muted">${r.inward > 0 ? formatNum(r.inward, 2) + ' <span class="text-xs text-muted">' + r.item.uom + '</span>' : '—'}</td>
        <td class="text-right font-mono text-muted">${r.dispatched > 0 ? formatNum(r.dispatched, 2) + ' <span class="text-xs text-muted">' + r.item.uom + '</span>' : '—'}</td>
        <td class="text-right font-mono font-bold text-success" style="font-size:13px;">${formatNum(r.warehouseBal, 2)} <span class="text-xs">${r.item.uom}</span></td>
        <td class="text-right font-mono" style="font-size:13px;">
          <div class="font-bold text-amber" style="cursor:pointer; text-decoration:underline;" 
            onclick="ReportsModule.openSubconRmBalanceModal('${r.item.code}', '${r.item.name.replace(/'/g, "\\'")}', '${r.item.uom}')" 
            title="Click to view Subcontractor / Supplier Balance Breakdown by DC">
            ${r.underProcess > 0 ? formatNum(r.underProcess, 2) + ' <span class="text-xs">' + r.item.uom + '</span>' : '0.00 <span class="text-xs">' + r.item.uom + '</span>'} ↗
          </div>
          <div style="display:flex; gap:3px; justify-content:flex-end; flex-wrap:wrap; margin-top:3px;">
            ${r.subconCount > 0 ? `
              <button type="button" class="btn btn-xs badge badge-amber" style="cursor:pointer; border:none; padding:2px 6px; font-size:10px;"
                onclick="ReportsModule.openSubconRmBalanceModal('${r.item.code}', '${r.item.name.replace(/'/g, "\\'")}', '${r.item.uom}')"
                title="View Subcontractor / Supplier DC Breakdown for ${r.item.code}">
                🏢 ${r.subconCount} Subcon${r.subconCount > 1 ? 's' : ''} (DC Breakdown)
              </button>
            ` : ''}
            ${r.wipBatchesCount > 0 ? `
              <button type="button" class="btn btn-xs badge badge-purple" style="cursor:pointer; border:none; padding:2px 6px; font-size:10px;" 
                onclick="ReportsModule.openRmBatchesModal('${r.item.code}', '', '', 'wip')" title="Click to view ${r.wipBatchesCount} batches in WIP inventory">
                ⚡ ${r.wipBatchesCount} in WIP
              </button>
            ` : ''}
          </div>
        </td>
        <td class="text-right font-mono">
          <div class="font-bold text-blue">${r.consumed > 0 ? formatNum(r.consumed, 2) + ' <span class="text-xs">' + r.item.uom + '</span>' : '0.00 <span class="text-xs">' + r.item.uom + '</span>'}</div>
          ${r.rmBatchesCount > 0 ? `
            <button type="button" class="btn btn-xs badge badge-blue mt-1" style="cursor:pointer; display:inline-flex; align-items:center; gap:3px; padding:2px 6px; font-size:10.5px; border:none;" 
              onclick="ReportsModule.openRmBatchesModal('${r.item.code}', '', '', 'all')" title="Click to view all ${r.rmBatchesCount} batches created & WIP mapping">
              🏭 ${r.rmBatchesCount} Batches
            </button>
          ` : ''}
        </td>
        <td class="text-right font-mono font-bold">${formatNum(r.totalAvailable, 2)} <span class="text-xs text-muted">${r.item.uom}</span></td>
        <td class="text-center font-mono text-xs ${r.item.reorderLevel > 0 && r.warehouseBal <= r.item.reorderLevel ? 'font-bold text-danger' : 'text-muted'}">${r.item.reorderLevel > 0 ? formatNum(r.item.reorderLevel) + ' ' + r.item.uom : '—'}</td>
        <td class="text-center">${r.statusBadge}</td>
      </tr>
    `).join('');

    const html = `
      <!-- RM Inventory KPI Cards -->
      <div class="stats-grid mb-6" style="grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 14px;">
        <div class="stat-card blue">
          <div class="stat-label">Total RM Materials</div>
          <div class="stat-value blue">${formatNum(rowsData.length)}</div>
          <div class="text-xs text-muted mt-1">Cataloged SKUs</div>
        </div>
        <div class="stat-card green">
          <div class="stat-label">Warehouse Stock (Physical)</div>
          <div class="stat-value green" style="font-size:18px;">${formatNum(totalWarehouseQty, 1)}</div>
          <div class="text-xs text-success font-semibold mt-1">In Plant Warehouse</div>
        </div>
        <div class="stat-card amber">
          <div class="stat-label">Under Process (Subcontractor)</div>
          <div class="stat-value amber" style="font-size:18px;">${formatNum(totalUnderProcessQty, 1)}</div>
          <div class="text-xs font-semibold mt-1" style="color:var(--accent-amber);">Dispatched for Moulding</div>
        </div>
        <div class="stat-card teal">
          <div class="stat-label">Total Active Stock</div>
          <div class="stat-value teal" style="font-size:18px;">${formatNum(totalWarehouseQty + totalUnderProcessQty, 1)}</div>
          <div class="text-xs text-muted mt-1">Warehouse + Under Process</div>
        </div>
        <div class="stat-card ${lowStockCount + outOfStockCount > 0 ? 'red' : 'green'}">
          <div class="stat-label">Stock Alerts</div>
          <div class="stat-value ${lowStockCount + outOfStockCount > 0 ? 'red' : 'green'}">${formatNum(lowStockCount + outOfStockCount)}</div>
          <div class="text-xs text-muted mt-1">${outOfStockCount} Out of Stock / ${lowStockCount} Low</div>
        </div>
      </div>

      <!-- Quick Action Navigation Banner -->
      <div class="flex items-center justify-between p-3 mb-4 rounded-lg bg-card border border-subtle" style="background:var(--bg-card); border:1px solid var(--border-color); border-radius:8px;">
        <div class="flex items-center gap-2">
          <span style="font-size:18px;">💡</span>
          <span class="text-xs text-muted"><strong>3-State Tracking:</strong> Quantities are measured in each material's configured RM Master UOM (e.g. kg, pcs, bags, drums, ltr). Click batch counts to view WIP mapping.</span>
        </div>
        <div class="flex gap-2">
          <button class="btn btn-secondary btn-xs" onclick="App.navigate('report_rm_sub_balance')">🏢 View Subcontractor Balances</button>
          <button class="btn btn-secondary btn-xs" onclick="App.navigate('report_rm_consumption')">🔥 View Batch Consumption</button>
        </div>
      </div>

      <!-- RM Stock Table -->
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>RM Code</th>
              <th>Material Name & Spec</th>
              <th>Category</th>
              <th class="text-center">UOM</th>
              <th>Linked FG</th>
              <th class="text-right">Total Inward</th>
              <th class="text-right">Dispatched</th>
              <th class="text-right">Warehouse Stock</th>
              <th class="text-right">Under Process</th>
              <th class="text-right">Consumed in Batches</th>
              <th class="text-right">Total Stock</th>
              <th class="text-center">Reorder</th>
              <th class="text-center">Status</th>
            </tr>
          </thead>
          <tbody>
            ${tbodyRows}
            <tr class="total-row font-bold" style="background:var(--bg-card); border-top:2px solid var(--border-color);">
              <td colspan="5">TOTAL (${rowsData.length} SKUs)</td>
              <td class="text-right">${formatNum(totalInwardQty, 2)}</td>
              <td class="text-right">${formatNum(totalDispatchedQty, 2)}</td>
              <td class="text-right text-success" style="font-size:13px;">${formatNum(totalWarehouseQty, 2)}</td>
              <td class="text-right text-amber" style="font-size:13px;">${formatNum(totalUnderProcessQty, 2)}</td>
              <td class="text-right text-blue">${formatNum(totalConsumedQty, 2)}</td>
              <td class="text-right font-bold">${formatNum(totalWarehouseQty + totalUnderProcessQty, 2)}</td>
              <td colspan="2"></td>
            </tr>
          </tbody>
        </table>
      </div>`;

    return { headers, dataRows, html };
  }

  // ── Helper: Robust Batch Raw Material Consumption Calculation ──
  function getBatchRmConsumedQty(batch, rmItem, masterItem, dcItem) {
    if (!batch) return 0;
    const explicit = parseFloat(batch.rmConsumedQty);
    if (explicit > 0) return explicit;

    const batchQty = parseFloat(batch.initialQty || batch.qty) || 0;
    const uom = String(rmItem?.uom || rmItem?.unit || dcItem?.uom || 'kg').trim().toLowerCase();

    // If UOM is pieces/nos or category is insert, 1 part requires 1 piece/insert
    if (uom === 'pcs' || uom === 'nos' || uom === 'piece' || uom === 'pieces' || uom === 'plate' || uom === 'plates' || (rmItem?.category || '').toLowerCase().includes('insert')) {
      return batchQty;
    }

    // For compound (kg), calculate from standard grams per piece
    const stdGrams = parseFloat(rmItem?.stdGramsPerPiece || rmItem?.stdShotWeightGrams || masterItem?.blankWeight || masterItem?.stdShotWeightGrams) || 0;
    if (stdGrams > 0) {
      return (batchQty * stdGrams) / 1000;
    }

    return batchQty > 0 ? batchQty : 0;
  }

  // ── 2. Subcontractor RM Balance & Holding Report ─────────────
  function renderRmSubBalance(filters) {
    const { subcontractorId, rmCode, dcStatus, from, to } = filters;
    const allDcs = (typeof DB !== 'undefined' && DB.DeliveryChallans && DB.DeliveryChallans.all) ? DB.DeliveryChallans.all() : [];
    const allBatches = (typeof DB !== 'undefined' && DB.Batches && DB.Batches.all) ? DB.Batches.all() : [];
    const allRms = (typeof DB !== 'undefined' && DB.RawMaterials && DB.RawMaterials.all) ? DB.RawMaterials.all() : [];
    const allMasters = (typeof DB !== 'undefined' && DB.Master && DB.Master.all) ? DB.Master.all() : [];
    const allRejections = (typeof DB !== 'undefined' && DB.RejectionTracker && DB.RejectionTracker.all) ? DB.RejectionTracker.all() : [];

    const masterMap = new Map();
    allMasters.forEach(m => {
      if (m.jmrefNo) masterMap.set(m.jmrefNo.trim().toUpperCase(), m);
      if (m.partNo) masterMap.set(m.partNo.trim().toUpperCase(), m);
    });

    const rejectionByBatchId = new Map();
    const rejectionByBatchNo = new Map();
    allRejections.forEach(r => {
      const q = parseFloat(r.qty) || 0;
      if (r.batchId) rejectionByBatchId.set(r.batchId, (rejectionByBatchId.get(r.batchId) || 0) + q);
      if (r.batchNo) {
        const bNo = String(r.batchNo).trim().toUpperCase();
        rejectionByBatchNo.set(bNo, (rejectionByBatchNo.get(bNo) || 0) + q);
      }
    });

    const rmPriceMap = new Map();
    const rmUomMap = new Map();
    const rmMap = new Map();
    allRms.forEach(r => {
      const code = (r.code || r.itemCode || '').trim().toUpperCase();
      if (code) {
        rmMap.set(code, r);
        rmPriceMap.set(code, parseFloat(r.unitPrice || r.rate) || 0);
        rmUomMap.set(code, r.uom || r.unit || 'kg');
      }
    });

    // 1. Calculate consumption per DC & RM code
    const dcConsumedMap = {};
    const dcBatchesMap = new Map();
    allBatches.forEach(b => {
      if (b.sourceRmDcNo) {
        const dcKey = b.sourceRmDcNo.trim().toUpperCase();
        let list = dcBatchesMap.get(dcKey);
        if (!list) { list = []; dcBatchesMap.set(dcKey, list); }
        list.push(b);

        const bRm = (b.sourceRmCode || '').trim().toUpperCase();
        const rmItem = rmMap.get(bRm);
        const masterItem = masterMap.get((b.jmrefNo || '').trim().toUpperCase()) || masterMap.get((b.partNo || '').trim().toUpperCase());
        const consumed = getBatchRmConsumedQty(b, rmItem, masterItem, null);

        if (bRm && consumed > 0) {
          const key = `${dcKey}|${bRm}`;
          dcConsumedMap[key] = (dcConsumedMap[key] || 0) + consumed;
        }
      }
    });

    // 2. Filter RM Delivery Challans (strictly raw-material processing)
    let dcs = allDcs.filter(dc => dc.type === 'rm-processing' || (dc.rmItems && dc.rmItems.length > 0));

    if (from || to) {
      dcs = filterByDateRange(dcs, 'date', from, to);
    }

    if (subcontractorId) {
      const targetSub = String(subcontractorId).trim().toLowerCase();
      dcs = dcs.filter(dc => {
        const vId = (dc.vendorId || '').toLowerCase();
        const vName = (dc.vendorName || '').toLowerCase();
        return vId === targetSub || vName === targetSub || vName.includes(targetSub);
      });
    }

    // 3. Flatten line items & accumulate subcontractor summaries
    const lineItems = [];
    const subSummaryMap = new Map();
    const today = new Date();

    dcs.forEach(dc => {
      const subName = dc.vendorName || dc.vendorId || 'Unknown Subcontractor';
      const dcKey = (dc.dcNo || '').trim().toUpperCase();
      (dc.rmItems || []).forEach(it => {
        const code = (it.itemCode || '').trim().toUpperCase();
        if (!code) return;

        if (rmCode) {
          const q = rmCode.trim().toLowerCase();
          if (!code.toLowerCase().includes(q) && !(it.name || '').toLowerCase().includes(q)) return;
        }

        const rmItem = rmMap.get(code);
        const uom = it.uom || rmUomMap.get(code) || getRmUom(code);
        const sentQty = parseFloat(it.qty) || 0;
        const key = `${dcKey}|${code}`;
        const consumedQty = dcConsumedMap[key] || 0;
        const balanceQty = Math.max(0, sentQty - consumedQty);
        const rate = parseFloat(it.rate) || rmPriceMap.get(code) || 0;
        const holdingVal = balanceQty * rate;

        let ageDays = 0;
        if (dc.date) {
          const dcD = new Date(dc.date);
          if (!isNaN(dcD.getTime())) {
            ageDays = Math.max(0, Math.floor((today - dcD) / 86400000));
          }
        }

        let statusText = 'Undrawn Holding';
        let statusBadge = '<span class="badge badge-blue">🔵 Holding</span>';
        if (balanceQty <= 0.001) {
          statusText = 'Fully Consumed';
          statusBadge = '<span class="badge badge-green">✅ Reconciled</span>';
        } else if (consumedQty > 0) {
          statusText = 'Partially Consumed';
          statusBadge = '<span class="badge badge-amber">🔄 Partial</span>';
        }

        if (dcStatus === 'open' && balanceQty <= 0.001) return;
        if (dcStatus === 'closed' && balanceQty > 0.001) return;

        const allDcBatches = dcBatchesMap.get(dcKey) || [];
        const dcBatches = allDcBatches.filter(b => !code || (b.sourceRmCode || '').trim().toUpperCase() === code);
        const dcWipCount = dcBatches.filter(b => b.status === 'active' && b.currentStage !== 'store').length;
        let dcRejectedPcs = 0;
        dcBatches.forEach(b => {
          const rej = rejectionByBatchId.get(b.id) || rejectionByBatchNo.get((b.batchNo || '').trim().toUpperCase()) || (b.status === 'rejected' ? (parseFloat(b.initialQty || b.qty) || 0) : 0);
          dcRejectedPcs += rej;
        });

        lineItems.push({
          subName,
          dcNo: dc.dcNo,
          dcDate: dc.date || (dc.createdAt ? dc.createdAt.slice(0, 10) : '—'),
          vehicleNo: dc.vehicleNo || '—',
          itemCode: code,
          itemName: it.name || code,
          uom,
          sentQty,
          consumedQty,
          balanceQty,
          rate,
          holdingVal,
          ageDays,
          dcBatchesCount: dcBatches.length,
          dcWipCount,
          rejectedPcs: dcRejectedPcs,
          statusText,
          statusBadge
        });

        // Subcontractor group summary
        let sum = subSummaryMap.get(subName);
        if (!sum) {
          sum = { subName, allDcs: new Set(), activeDcs: new Set(), uoms: new Set(), totalSent: 0, totalConsumed: 0, totalBalance: 0, totalValue: 0 };
          subSummaryMap.set(subName, sum);
        }
        sum.allDcs.add(dcKey);
        if (balanceQty > 0.001) sum.activeDcs.add(dc.dcNo);
        sum.uoms.add(uom);
        sum.totalSent += sentQty;
        sum.totalConsumed += consumedQty;
        sum.totalBalance += balanceQty;
        sum.totalValue += holdingVal;
      });
    });

    if (!lineItems.length) {
      return emptyState('No Subcontractor RM Delivery Challans found for the selected filters.');
    }

    // Sort by Subcontractor and Date desc
    lineItems.sort((a,b) => (b.dcDate).localeCompare(a.dcDate));

    // KPI Aggregations
    let totalSentAll = 0;
    let totalConsumedAll = 0;
    let totalBalanceAll = 0;
    let totalHoldingValueAll = 0;
    let activeSubcontractorsCount = 0;

    subSummaryMap.forEach(s => {
      totalSentAll += s.totalSent;
      totalConsumedAll += s.totalConsumed;
      totalBalanceAll += s.totalBalance;
      totalHoldingValueAll += s.totalValue;
      if (s.totalBalance > 0.001) activeSubcontractorsCount++;
    });

    const headers = [
      'Subcontractor', 'DC No', 'DC Date', 'Vehicle No', 'RM Code', 'Material Name',
      'Dispatched Qty', 'Consumed Qty', 'Balance at Subcontractor', 'UOM', 'Rate (₹)',
      'Holding Value (₹)', 'Age (Days)', 'Status'
    ];

    const dataRows = lineItems.map(r => [
      r.subName,
      r.dcNo,
      r.dcDate,
      r.vehicleNo,
      r.itemCode,
      r.itemName,
      `${r.sentQty.toFixed(2)} ${r.uom}`,
      `${r.consumedQty.toFixed(2)} ${r.uom}`,
      `${r.balanceQty.toFixed(2)} ${r.uom}`,
      r.uom,
      r.rate > 0 ? r.rate.toFixed(2) : '—',
      r.holdingVal > 0 ? r.holdingVal.toFixed(2) : '0.00',
      r.ageDays,
      r.statusText
    ]);

    // Total row
    dataRows.push([
      'TOTAL',
      `${lineItems.length} Challan Items`,
      '',
      '',
      '',
      '',
      totalSentAll.toFixed(2),
      totalConsumedAll.toFixed(2),
      totalBalanceAll.toFixed(2),
      '',
      '',
      totalHoldingValueAll.toFixed(2),
      '',
      ''
    ]);

    // Summary Table HTML
    const subSummariesArray = Array.from(subSummaryMap.values()).sort((a,b) => b.totalBalance - a.totalBalance);
    const summaryTbody = subSummariesArray.map(s => {
      const uomDisplay = s.uoms.size === 1 ? Array.from(s.uoms)[0] : '';
      
      // Accurately map batches dispatched against this subcontractor's RM DCs
      const subBatches = allBatches.filter(b => {
        if (!b.sourceRmDcNo) return false;
        const bDc = b.sourceRmDcNo.trim().toUpperCase();
        return s.allDcs.has(bDc);
      });
      const subWipCount = subBatches.filter(b => b.status === 'active' && b.currentStage !== 'store').length;
      let subRejCount = 0;
      subBatches.forEach(b => {
        const rej = rejectionByBatchId.get(b.id) || rejectionByBatchNo.get((b.batchNo || '').trim().toUpperCase()) || (b.status === 'rejected' ? (parseFloat(b.initialQty || b.qty) || 0) : 0);
        subRejCount += rej;
      });

      return `
      <tr>
        <td class="font-bold text-blue">${s.subName}</td>
        <td class="text-center"><span class="badge ${s.activeDcs.size > 0 ? 'badge-amber' : 'badge-green'} font-mono">${s.activeDcs.size} Open DCs</span></td>
        <td class="text-right font-mono">${formatNum(s.totalSent, 2)} ${uomDisplay}</td>
        <td class="text-right font-mono">
          <div class="font-bold text-blue">${formatNum(s.totalConsumed, 2)} ${uomDisplay}</div>
          ${subBatches.length > 0 ? `
            <button type="button" class="btn btn-xs badge badge-blue mt-1" style="cursor:pointer; display:inline-flex; align-items:center; gap:3px; padding:2px 6px; font-size:10.5px; border:none;"
              onclick="ReportsModule.openRmBatchesModal('', '${s.subName.replace(/'/g, "\\'")}', '', 'all')" title="View ${subBatches.length} Batches & WIP Mapping">
              📦 ${subBatches.length} Batches ${subWipCount > 0 ? `(${subWipCount} WIP)` : ''} ${subRejCount > 0 ? `(❌ ${subRejCount} rej)` : ''}
            </button>
          ` : ''}
        </td>
        <td class="text-right font-mono font-bold ${s.totalBalance > 0.001 ? 'text-amber' : 'text-success'}" style="font-size:13px;">${formatNum(s.totalBalance, 2)} ${uomDisplay}</td>
        <td class="text-right font-mono text-teal font-semibold">₹${Number(s.totalValue).toLocaleString('en-IN', {maximumFractionDigits:2})}</td>
        <td class="text-center">
          ${s.totalBalance > 0.001 ? '<span class="badge badge-amber font-bold">⚠️ Material Held</span>' : '<span class="badge badge-green font-bold">✅ Fully Settled</span>'}
        </td>
      </tr>
      `;
    }).join('');

    // Detailed Line-Items Table HTML
    const detailTbody = lineItems.map(r => `
      <tr>
        <td class="font-semibold text-blue" style="white-space:nowrap;">${r.subName}</td>
        <td class="font-mono font-bold text-teal" style="white-space:nowrap;">${r.dcNo}</td>
        <td class="text-xs" style="white-space:nowrap;">${r.dcDate}</td>
        <td class="text-xs text-muted font-mono">${r.vehicleNo}</td>
        <td class="font-mono font-semibold" style="white-space:nowrap;">${r.itemCode}</td>
        <td style="font-size:12.5px;">${r.itemName}</td>
        <td class="text-right font-mono">${formatNum(r.sentQty, 2)} <span class="text-xs text-muted">${r.uom}</span></td>
        <td class="text-right font-mono">
          <div class="font-bold text-blue">${formatNum(r.consumedQty, 2)} <span class="text-xs">${r.uom}</span></div>
          ${r.dcBatchesCount > 0 ? `
            <button type="button" class="btn btn-xs badge badge-teal mt-1" style="cursor:pointer; display:inline-flex; align-items:center; gap:3px; padding:2px 6px; font-size:10.5px; border:none;"
              onclick="ReportsModule.openRmBatchesModal('${r.itemCode}', '${r.subName.replace(/'/g, "\\'")}', '${r.dcNo}', 'all')" title="View ${r.dcBatchesCount} Batches created against DC ${r.dcNo}">
              🏭 ${r.dcBatchesCount} Batches ${r.dcWipCount > 0 ? `(${r.dcWipCount} WIP)` : ''} ${r.rejectedPcs > 0 ? `(❌ ${r.rejectedPcs} rej)` : ''}
            </button>
          ` : ''}
        </td>
        <td class="text-right font-mono font-bold ${r.balanceQty > 0.001 ? 'text-amber' : 'text-success'}" style="font-size:13px;">${formatNum(r.balanceQty, 2)} <span class="text-xs">${r.uom}</span></td>
        <td class="text-center font-mono text-xs font-semibold text-teal">${r.uom}</td>
        <td class="text-right font-mono text-muted">${r.rate > 0 ? '₹' + r.rate.toFixed(2) : '—'}</td>
        <td class="text-right font-mono text-teal">₹${Number(r.holdingVal).toLocaleString('en-IN', {maximumFractionDigits:2})}</td>
        <td class="text-center font-mono text-xs ${r.ageDays > 30 ? 'font-bold text-danger' : 'text-muted'}">${r.ageDays}d</td>
        <td class="text-center">${r.statusBadge}</td>
      </tr>
    `).join('');

    const html = `
      <!-- KPI Summary Cards -->
      <div class="stats-grid mb-6" style="grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 14px;">
        <div class="stat-card blue">
          <div class="stat-label">Subcontractors Holding RM</div>
          <div class="stat-value blue">${formatNum(activeSubcontractorsCount)}</div>
          <div class="text-xs text-muted mt-1">Out of ${subSummaryMap.size} Processors</div>
        </div>
        <div class="stat-card purple">
          <div class="stat-label">Total RM Dispatched</div>
          <div class="stat-value purple" style="font-size:18px;">${formatNum(totalSentAll, 1)}</div>
          <div class="text-xs text-muted mt-1">Across all RM DCs</div>
        </div>
        <div class="stat-card teal" style="cursor:pointer;" onclick="ReportsModule.openRmBatchesModal('', '${subcontractorId ? String(subcontractorId).replace(/'/g, "\\'") : ''}', '', 'all')" title="Click to view all Subcontractor Batches & WIP Mapping">
          <div class="stat-label">Total Consumed in Batches ↗</div>
          <div class="stat-value teal" style="font-size:18px;">${formatNum(totalConsumedAll, 1)}</div>
          <div class="text-xs text-success font-semibold mt-1">Click to view WIP Mapping</div>
        </div>
        <div class="stat-card amber">
          <div class="stat-label">Net Subcontractor Balance</div>
          <div class="stat-value amber" style="font-size:18px;">${formatNum(totalBalanceAll, 1)}</div>
          <div class="text-xs font-semibold mt-1" style="color:var(--accent-amber);">Valuation: ₹${Number(totalHoldingValueAll).toLocaleString('en-IN', {maximumFractionDigits:0})}</div>
        </div>
      </div>

      <!-- Subcontractor Holding Summary Table -->
      <div class="card mb-6" style="border: 1px solid var(--border-color); background: var(--bg-card); border-radius: 8px;">
        <div class="card-header flex items-center justify-between" style="padding: 12px 16px; border-bottom: 1px solid var(--border-color);">
          <h4 class="font-bold text-sm" style="color:var(--accent-teal);">🏢 Subcontractor Material Accountability Summary</h4>
          <span class="text-xs text-muted font-mono">Consolidated RM Holdings</span>
        </div>
        <div class="table-wrap" style="padding: 0;">
          <table class="data-table" style="margin: 0;">
            <thead>
              <tr>
                <th>Subcontractor Name</th>
                <th class="text-center">Open DCs</th>
                <th class="text-right">Total Sent</th>
                <th class="text-right">Total Consumed</th>
                <th class="text-right">Current Balance</th>
                <th class="text-right">Holding Value (₹)</th>
                <th class="text-center">Accountability Status</th>
              </tr>
            </thead>
            <tbody>
              ${summaryTbody}
              <tr class="total-row font-bold" style="background:var(--bg-card); border-top:2px solid var(--border-color);">
                <td>TOTAL</td>
                <td class="text-center font-mono">${Array.from(subSummaryMap.values()).reduce((sum, s) => sum + s.activeDcs.size, 0)} Open DCs</td>
                <td class="text-right font-mono">${formatNum(totalSentAll, 2)}</td>
                <td class="text-right font-mono">${formatNum(totalConsumedAll, 2)}</td>
                <td class="text-right font-mono text-amber" style="font-size:13px;">${formatNum(totalBalanceAll, 2)}</td>
                <td class="text-right font-mono text-teal">₹${Number(totalHoldingValueAll).toLocaleString('en-IN', {maximumFractionDigits:2})}</td>
                <td></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Detailed Line-Items Breakdown -->
      <div class="card" style="border: 1px solid var(--border-color); background: var(--bg-card); border-radius: 8px;">
        <div class="card-header flex items-center justify-between" style="padding: 12px 16px; border-bottom: 1px solid var(--border-color);">
          <h4 class="font-bold text-sm" style="color:var(--accent-blue);">📋 Delivery Challans Line-Item Balance Detail</h4>
          <span class="text-xs text-muted font-mono">${lineItems.length} Challan Items</span>
        </div>
        <div class="table-wrap" style="padding: 0;">
          <table class="data-table" style="margin: 0;">
            <thead>
              <tr>
                <th>Subcontractor</th>
                <th>DC No</th>
                <th>DC Date</th>
                <th>Vehicle No</th>
                <th>RM Code</th>
                <th>Material Name</th>
                <th class="text-right">Dispatched</th>
                <th class="text-right">Consumed</th>
                <th class="text-right">Balance at Sub</th>
                <th class="text-center">UOM</th>
                <th class="text-right">Rate (₹)</th>
                <th class="text-right">Holding Val (₹)</th>
                <th class="text-center">Age</th>
                <th class="text-center">Status</th>
              </tr>
            </thead>
            <tbody>
              ${detailTbody}
            </tbody>
          </table>
        </div>
      </div>`;

    return { headers, dataRows, html };
  }

  

  // ── 3. RM Consumption & Batch Traceability Report ───────────
  function renderRmConsumption(filters) {
    const { from, to, jmref, rmCode, prodType, subcontractorId } = filters;
    const allBatches = (typeof DB !== 'undefined' && DB.Batches && DB.Batches.all) ? DB.Batches.all() : [];
    const allRms = (typeof DB !== 'undefined' && DB.RawMaterials && DB.RawMaterials.all) ? DB.RawMaterials.all() : [];
    const allMasters = (typeof DB !== 'undefined' && DB.Master && DB.Master.all) ? DB.Master.all() : [];
    const allDcs = (typeof DB !== 'undefined' && DB.DeliveryChallans && DB.DeliveryChallans.all) ? DB.DeliveryChallans.all() : [];
    const allVendors = (typeof DB !== 'undefined' && DB.Vendors && DB.Vendors.all) ? DB.Vendors.all() : [];
    const allSubs = (typeof DB !== 'undefined' && DB.Subcontractors && DB.Subcontractors.all) ? DB.Subcontractors.all() : [];
    const allRejections = (typeof DB !== 'undefined' && DB.RejectionTracker && DB.RejectionTracker.all) ? DB.RejectionTracker.all() : [];

    // 1. Build fast lookup maps and strictly index admin-created RM Masters
    const masterByJmref = new Map();
    const masterByPart = new Map();
    allMasters.forEach(m => {
      const jm = (m.jmrefNo || '').trim().toUpperCase();
      const pt = (m.partNo || '').trim().toUpperCase();
      if (jm) masterByJmref.set(jm, m);
      if (pt) masterByPart.set(pt, m);
    });

    const rmMap = new Map();
    const validRmCodes = new Set();
    const rmLstByLinkedJmref = new Map();
    allRms.forEach(r => {
      const c = (r.code || r.itemCode || '').trim().toUpperCase();
      if (c) {
        rmMap.set(c, r);
        validRmCodes.add(c);
      }
      if (r.linkedJmref) {
        rmLstByLinkedJmref.set(r.linkedJmref.trim().toUpperCase(), r);
      }
    });

    if (validRmCodes.size === 0) {
      return emptyState('No Raw Material Masters created. Please define Raw Material Masters in the RM Master module first.');
    }

    // RM Delivery Challans lookup
    const rmDcMap = new Map();
    allDcs.forEach(dc => {
      if (dc.dcNo && (dc.type === 'rm-processing' || (dc.rmItems && dc.rmItems.length > 0))) {
        rmDcMap.set(dc.dcNo.trim().toUpperCase(), dc);
      }
    });

    // Rejection mapping: index rejections by batchId and batchNo
    const rejectionByBatchId = new Map();
    const rejectionByBatchNo = new Map();
    allRejections.forEach(r => {
      const q = parseFloat(r.qty) || 0;
      if (r.batchId) rejectionByBatchId.set(r.batchId, (rejectionByBatchId.get(r.batchId) || 0) + q);
      if (r.batchNo) {
        const bNo = String(r.batchNo).trim().toUpperCase();
        rejectionByBatchNo.set(bNo, (rejectionByBatchNo.get(bNo) || 0) + q);
      }
    });

    // Vendor and Subcontractor name lookup
    const vendorMap = new Map();
    allVendors.forEach(v => { if (v.id) vendorMap.set(v.id, v.name || v.id); });
    allSubs.forEach(s => { if (s.id) vendorMap.set(s.id, s.name || s.id); });

    // 2. Filter candidate batches:
    // Exclude missing batches, legacy REC batches, and invalid/zero qty records.
    // Strictly require batch to be related to RM trace (created via RM DC, explicit RM Code, or recorded RM consumption)
    let candidateBatches = allBatches.filter(b => {
      if (!b || !b.batchNo) return false;
      const bNo = String(b.batchNo).trim();
      if (bNo.includes('-REC-') || bNo.includes('REC')) return false;
      if (b.status === 'missing') return false;
      const qty = parseFloat(b.initialQty || b.qty) || 0;
      if (qty <= 0) return false;

      const hasRmTrace = Boolean((b.sourceRmDcNo && b.sourceRmDcNo.trim()) || (b.sourceRmCode && b.sourceRmCode.trim()) || (parseFloat(b.rmConsumedQty) > 0));
      if (!hasRmTrace) return false;

      return true;
    });

    if (from || to) {
      candidateBatches = filterByDateRange(candidateBatches, 'productionDate', from, to);
    }

    if (jmref) {
      const q = jmref.trim().toLowerCase();
      candidateBatches = candidateBatches.filter(b => 
        (b.jmrefNo && b.jmrefNo.toLowerCase().includes(q)) || 
        (b.partNo && b.partNo.toLowerCase().includes(q)) ||
        (b.batchNo && b.batchNo.toLowerCase().includes(q))
      );
    }

    // 3. Enrich each batch with Raw Material compound, BOM consumption & Rejection details
    // Strictly restrict to batches connected to admin-created RM Masters!
    const rows = [];
    let totalPieces = 0;
    let totalRejectedPieces = 0;
    let totalTheoretical = 0;
    let totalActual = 0;
    let totalMaterialCost = 0;

    candidateBatches.forEach(b => {
      const batchQty = parseFloat(b.initialQty || b.qty) || 0;
      const cleanJm = (b.jmrefNo || '').trim().toUpperCase();
      const cleanPart = (b.partNo || '').trim().toUpperCase();
      const cleanBatchNo = (b.batchNo || '').trim().toUpperCase();
      const masterItem = masterByJmref.get(cleanJm) || masterByPart.get(cleanPart) || {};

      // Determine Raw Material code strictly matching created RM Masters
      let resolvedRmCode = (b.sourceRmCode || '').trim().toUpperCase();
      
      // Look up from source RM DC if not directly specified
      if ((!resolvedRmCode || !validRmCodes.has(resolvedRmCode)) && b.sourceRmDcNo) {
        const dc = rmDcMap.get(b.sourceRmDcNo.trim().toUpperCase());
        if (dc && dc.rmItems && dc.rmItems.length > 0) {
          const matchItem = dc.rmItems.find(it => validRmCodes.has((it.itemCode || '').trim().toUpperCase()));
          if (matchItem) resolvedRmCode = (matchItem.itemCode || '').trim().toUpperCase();
        }
      }

      // Look up from linked RM Master by JMREF
      if ((!resolvedRmCode || !validRmCodes.has(resolvedRmCode)) && cleanJm) {
        const linkedRm = rmLstByLinkedJmref.get(cleanJm);
        if (linkedRm) resolvedRmCode = (linkedRm.code || linkedRm.itemCode || '').trim().toUpperCase();
      }

      // Look up from Master compoundCode ONLY IF that compound code was actually created as an RM Master
      if ((!resolvedRmCode || !validRmCodes.has(resolvedRmCode)) && masterItem.compoundCode) {
        const cCode = masterItem.compoundCode.trim().toUpperCase();
        if (validRmCodes.has(cCode)) {
          resolvedRmCode = cCode;
        }
      }

      // CRITICAL: Strictly restrict report to admin-created RM Masters!
      if (!resolvedRmCode || !validRmCodes.has(resolvedRmCode)) {
        return; // SKIP batches that do not use an admin-created RM Master
      }

      // Look up RM catalog entry
      const rmItem = rmMap.get(resolvedRmCode) || {};
      const rmName = rmItem.name || rmItem.description || `${resolvedRmCode} Material`;
      const uom = rmItem.uom || rmItem.unit || getRmUom(resolvedRmCode);

      // Determine Actual & Theoretical Consumption
      const actualQty = getBatchRmConsumedQty(b, rmItem, masterItem, null);
      let theoreticalQty = 0;
      const isPieces = (uom.toLowerCase() === 'pcs' || uom.toLowerCase() === 'nos' || (rmItem.category || '').toLowerCase().includes('insert'));
      const stdGrams = parseFloat(rmItem.stdGramsPerPiece || rmItem.stdShotWeightGrams || masterItem.blankWeight || masterItem.stdShotWeightGrams) || 0;

      if (isPieces) {
        theoreticalQty = batchQty;
      } else {
        theoreticalQty = stdGrams > 0 ? (batchQty * stdGrams / 1000) : actualQty;
      }

      const varianceQty = actualQty - theoreticalQty;
      const variancePct = theoreticalQty > 0 ? ((varianceQty / theoreticalQty) * 100) : 0;
      const rate = parseFloat(rmItem.unitPrice || rmItem.rate) || 0;
      const cost = actualQty * rate;

      // Determine Rejected Pieces
      let rejectedPcs = rejectionByBatchId.get(b.id) || rejectionByBatchNo.get(cleanBatchNo) || 0;
      if (!rejectedPcs && (b.status === 'rejected' || b.currentStage === 'rejected')) {
        rejectedPcs = batchQty;
      }

      // Determine DC and Subcontractor channel
      const sourceDc = (b.sourceRmDcNo || '').trim().toUpperCase() || '—';
      const linkedDc = b.sourceRmDcNo ? rmDcMap.get(b.sourceRmDcNo.trim().toUpperCase()) : null;
      const isSub = (b.productionType === 'sub' || b.productionType === 'subcontractor' || (linkedDc && linkedDc.vendorName && !linkedDc.vendorName.toLowerCase().includes('in house')));
      const channel = isSub ? 'Subcontractor' : 'In-House';
      const subcontractor = b.subcontractor || (linkedDc ? linkedDc.vendorName : '') || vendorMap.get(b.vendorId) || vendorMap.get(b.subcontractorId) || (isSub ? 'Subcontractor' : 'In-House Unit');

      // Filter by rmCode
      if (rmCode) {
        const q = rmCode.trim().toLowerCase();
        const matchesRm = resolvedRmCode.toLowerCase().includes(q) ||
                          rmName.toLowerCase().includes(q) ||
                          (sourceDc && sourceDc.toLowerCase().includes(q));
        if (!matchesRm) return;
      }

      // Filter by prodType
      if (prodType) {
        if (prodType === 'inhouse' || prodType === 'in-house') {
          if (channel !== 'In-House') return;
        } else if (prodType === 'sub' || prodType === 'subcontractor') {
          if (channel !== 'Subcontractor') return;
        }
      }

      // Filter by subcontractorId
      if (subcontractorId) {
        const targetSub = String(subcontractorId).trim().toLowerCase();
        const matchesSub = subcontractor.toLowerCase().includes(targetSub) ||
                           (b.vendorId && String(b.vendorId).toLowerCase() === targetSub) ||
                           (b.subcontractorId && String(b.subcontractorId).toLowerCase() === targetSub);
        if (!matchesSub) return;
      }

      totalPieces += batchQty;
      totalRejectedPieces += rejectedPcs;
      totalTheoretical += theoreticalQty;
      totalActual += actualQty;
      totalMaterialCost += cost;

      rows.push({
        date: b.productionDate || (b.createdAt ? b.createdAt.slice(0, 10) : '—'),
        batchNo: b.batchNo,
        jmrefNo: b.jmrefNo || masterItem.jmrefNo || '—',
        partNo: b.partNo || masterItem.partNo || '—',
        channel,
        subcontractor,
        sourceDc,
        rmCode: resolvedRmCode,
        rmName,
        uom,
        batchQty,
        rejectedPcs,
        status: b.status || 'active',
        stdGrams,
        theoreticalQty,
        actualQty,
        varianceQty,
        variancePct,
        rate,
        cost
      });
    });

    if (!rows.length) {
      return emptyState('No production batches with Raw Material consumption found matching the selected filters.');
    }

    // Sort by date desc
    rows.sort((a,b) => (b.date || '').localeCompare(a.date || ''));

    const totalBatches = rows.length;

    const headers = [
      'Production Date', 'Batch No', 'JMREF No', 'Part No', 'Channel', 'Subcontractor / Unit',
      'Source RM DC No', 'RM Code', 'Material Name', 'Batch Qty (pcs)', 'Rejected Pcs', 'Std BOM (g/pc)',
      'Theoretical RM', 'Actual Consumed', 'Variance', 'Variance (%)', 'UOM', 'Rate (₹)',
      'Total Material Cost (₹)'
    ];

    const dataRows = rows.map(r => [
      r.date,
      r.batchNo,
      r.jmrefNo,
      r.partNo,
      r.channel,
      r.subcontractor,
      r.sourceDc,
      r.rmCode,
      r.rmName,
      r.batchQty,
      r.rejectedPcs > 0 ? `${r.rejectedPcs} pcs` : '0',
      r.stdGrams > 0 ? r.stdGrams.toFixed(1) + ' g/pc' : '—',
      r.theoreticalQty > 0 ? `${r.theoreticalQty.toFixed(2)} ${r.uom}` : '—',
      `${r.actualQty.toFixed(2)} ${r.uom}`,
      r.varianceQty !== 0 ? `${(r.varianceQty > 0 ? '+' : '') + r.varianceQty.toFixed(2)} ${r.uom}` : `0.00 ${r.uom}`,
      r.variancePct !== 0 ? r.variancePct.toFixed(1) + '%' : '0.0%',
      r.uom,
      r.rate > 0 ? r.rate.toFixed(2) : '—',
      r.cost > 0 ? r.cost.toFixed(2) : '0.00'
    ]);

    // Totals row for export
    dataRows.push([
      'TOTAL',
      `${totalBatches} Batches`,
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      totalPieces,
      totalRejectedPieces,
      '',
      totalTheoretical.toFixed(2),
      totalActual.toFixed(2),
      (totalActual - totalTheoretical).toFixed(2),
      totalTheoretical > 0 ? (((totalActual - totalTheoretical) / totalTheoretical) * 100).toFixed(1) + '%' : '0.0%',
      '',
      '',
      totalMaterialCost.toFixed(2)
    ]);

    const avgGramsPerPiece = totalPieces > 0 ? ((totalActual * 1000) / totalPieces).toFixed(1) : '0.0';

    const tbodyRows = rows.map(r => `
      <tr>
        <td class="text-xs" style="white-space:nowrap;">${r.date}</td>
        <td class="font-mono font-bold text-blue" style="white-space:nowrap;">
          <span style="cursor:pointer; text-decoration:underline;" onclick="event.stopPropagation(); App.showBatchGenealogy('${r.batchNo}')" title="Click to view Batch Genealogy & Lifecycle Details">
            ${r.batchNo}
          </span>
          ${r.status === 'rejected' ? '<span class="badge badge-red text-xs ml-1 font-bold" style="font-size:10px;">❌ Rejected</span>' : ''}
        </td>
        <td><span class="badge badge-teal" style="font-size:11.5px;">${r.jmrefNo}</span></td>
        <td class="text-xs font-mono text-muted">${r.partNo}</td>
        <td><span class="badge ${r.channel === 'Subcontractor' ? 'badge-purple' : 'badge-gray'} text-xs">${r.channel}</span></td>
        <td class="text-xs font-semibold" style="white-space:nowrap;">${r.subcontractor}</td>
        <td class="font-mono font-bold text-teal" style="white-space:nowrap;">
          ${r.sourceDc && r.sourceDc !== '—' ? `
            <button type="button" class="btn btn-xs badge badge-teal" style="cursor:pointer; border:none; padding:2px 6px; font-size:11px;" 
              onclick="ReportsModule.openRmBatchesModal('${r.rmCode}', '${r.subcontractor.replace(/'/g, "\\'")}', '${r.sourceDc}', 'all')" title="View all batches created from DC ${r.sourceDc}">
              🚚 ${r.sourceDc}
            </button>
          ` : '<span class="text-muted">—</span>'}
        </td>
        <td class="font-mono font-semibold" style="white-space:nowrap;">${r.rmCode}</td>
        <td style="font-size:12px; max-width:180px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${r.rmName}">${r.rmName}</td>
        <td class="text-right font-mono font-bold">${formatNum(r.batchQty)} pcs</td>
        <td class="text-right font-mono ${r.rejectedPcs > 0 ? 'font-bold text-danger' : 'text-muted'}">
          ${r.rejectedPcs > 0 ? `<span class="badge badge-red font-bold" style="font-size:11px;">❌ ${formatNum(r.rejectedPcs)} pcs</span>` : '<span class="text-muted">0</span>'}
        </td>
        <td class="text-right font-mono text-muted">${r.stdGrams > 0 ? r.stdGrams.toFixed(1) + ' g/pc' : '—'}</td>
        <td class="text-right font-mono text-muted">${r.theoreticalQty > 0 ? formatNum(r.theoreticalQty, 2) + ' <span class="text-xs">' + r.uom + '</span>' : '—'}</td>
        <td class="text-right font-mono font-bold text-blue" style="font-size:13px;">${formatNum(r.actualQty, 2)} <span class="text-xs">${r.uom}</span></td>
        <td class="text-right font-mono ${r.varianceQty > 0.05 ? 'font-bold text-danger' : (r.varianceQty < -0.05 ? 'text-success' : 'text-muted')}">
          ${r.varianceQty !== 0 ? (r.varianceQty > 0 ? '+' : '') + formatNum(r.varianceQty, 2) + ' <span class="text-xs">' + r.uom + '</span>' : '0.00 ' + r.uom}
        </td>
        <td class="text-right font-mono text-xs ${r.variancePct > 5 ? 'font-bold text-danger' : 'text-muted'}">
          ${r.variancePct !== 0 ? (r.variancePct > 0 ? '+' : '') + r.variancePct.toFixed(1) + '%' : '0.0%'}
        </td>
        <td class="text-right font-mono text-teal">₹${Number(r.cost).toLocaleString('en-IN', {maximumFractionDigits:2})}</td>
      </tr>
    `).join('');

    const html = `
      <!-- RM Consumption KPI Cards -->
      <div class="stats-grid mb-6" style="grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 14px;">
        <div class="stat-card blue" style="cursor:pointer;" onclick="ReportsModule.openRmBatchesModal('${(rmCode || '').replace(/'/g, "\\'")}', '${(subcontractorId || '').replace(/'/g, "\\'")}', '', 'all')" title="Click to view Batches & WIP Inventory Mapping">
          <div class="stat-label">Batches Traced ↗</div>
          <div class="stat-value blue">${formatNum(totalBatches)}</div>
          <div class="text-xs text-blue font-semibold mt-1">Click to view WIP Mapping</div>
        </div>
        <div class="stat-card green">
          <div class="stat-label">Total Pieces Molded</div>
          <div class="stat-value green">${formatNum(totalPieces)}</div>
          <div class="text-xs text-success font-semibold mt-1">Finished Goods Output</div>
        </div>
        <div class="stat-card red">
          <div class="stat-label">Rejected Pieces</div>
          <div class="stat-value red">${formatNum(totalRejectedPieces)}</div>
          <div class="text-xs text-danger font-semibold mt-1">${totalPieces > 0 ? ((totalRejectedPieces / totalPieces) * 100).toFixed(1) + '% Rejection Rate' : '0%'}</div>
        </div>
        <div class="stat-card teal">
          <div class="stat-label">Total Material Consumed</div>
          <div class="stat-value teal" style="font-size:18px;">${formatNum(totalActual, 1)}</div>
          <div class="text-xs text-muted mt-1">Avg ${avgGramsPerPiece} g / piece</div>
        </div>
        <div class="stat-card ${totalActual > totalTheoretical && totalTheoretical > 0 ? 'amber' : 'green'}">
          <div class="stat-label">Material Variance vs BOM</div>
          <div class="stat-value ${totalActual > totalTheoretical && totalTheoretical > 0 ? 'amber' : 'green'}" style="font-size:18px;">
            ${totalTheoretical > 0 ? (totalActual >= totalTheoretical ? '+' : '') + formatNum(totalActual - totalTheoretical, 1) : 'BOM Traced'}
          </div>
          <div class="text-xs font-semibold mt-1" style="color:var(--accent-amber);">
            ${totalTheoretical > 0 ? (((totalActual - totalTheoretical) / totalTheoretical) * 100).toFixed(1) + '% Variance' : 'Actual Tracked'}
          </div>
        </div>
        <div class="stat-card purple">
          <div class="stat-label">Consumed Material Cost</div>
          <div class="stat-value purple" style="font-size:18px;">₹${Number(totalMaterialCost).toLocaleString('en-IN', {maximumFractionDigits:0})}</div>
          <div class="text-xs text-muted mt-1">Valuation at Master Rates</div>
        </div>
      </div>

      <!-- RM Consumption Table -->
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Batch No</th>
              <th>JMREF</th>
              <th>Part No</th>
              <th>Channel</th>
              <th>Subcontractor / Unit</th>
              <th>Source DC No</th>
              <th>RM Code</th>
              <th>Material Description</th>
              <th class="text-right">Molded (pcs)</th>
              <th class="text-right">Rejected Pcs</th>
              <th class="text-right">BOM (g/pc)</th>
              <th class="text-right">Theoretical</th>
              <th class="text-right">Actual Consumed</th>
              <th class="text-right">Variance</th>
              <th class="text-right">Var (%)</th>
              <th class="text-right">Cost (₹)</th>
            </tr>
          </thead>
          <tbody>
            ${tbodyRows}
            <tr class="total-row font-bold" style="background:var(--bg-card); border-top:2px solid var(--border-color);">
              <td colspan="9">TOTAL (${totalBatches} Batches)</td>
              <td class="text-right font-mono">${formatNum(totalPieces)} pcs</td>
              <td class="text-right font-mono ${totalRejectedPieces > 0 ? 'text-danger' : 'text-muted'}">${formatNum(totalRejectedPieces)} pcs</td>
              <td></td>
              <td class="text-right font-mono">${formatNum(totalTheoretical, 2)}</td>
              <td class="text-right font-mono text-blue" style="font-size:13px;">${formatNum(totalActual, 2)}</td>
              <td class="text-right font-mono ${totalActual > totalTheoretical ? 'text-danger' : 'text-success'}">
                ${(totalActual - totalTheoretical).toFixed(2)}
              </td>
              <td class="text-right font-mono">
                ${totalTheoretical > 0 ? (((totalActual - totalTheoretical) / totalTheoretical) * 100).toFixed(1) + '%' : ''}
              </td>
              <td class="text-right font-mono text-teal">₹${Number(totalMaterialCost).toLocaleString('en-IN', {maximumFractionDigits:2})}</td>
            </tr>
          </tbody>
        </table>
      </div>`;

    return { headers, dataRows, html };
  }

  

  // ── 4. RM GRN Inward & Supplier Receipt Register ────────────
  function renderRmInwardRegister(filters) {
    const { from, to, supplierName, rmCode, rmCategory } = filters;
    const allGrns = (typeof DB !== 'undefined' && DB.GrnRecords && DB.GrnRecords.all) ? DB.GrnRecords.all() : [];

    let grns = allGrns;
    if (from || to) {
      grns = filterByDateRange(grns, 'grnDate', from, to);
    }

    if (supplierName) {
      const target = supplierName.trim().toLowerCase();
      grns = grns.filter(g => (g.supplierName || g.supplier || '').toLowerCase().includes(target));
    }

    const rows = [];
    let totalReceivedQty = 0;
    let totalAcceptedQty = 0;
    let totalRejectedQty = 0;
    let totalInwardAmount = 0;
    const uniqueSuppliers = new Set();

    grns.forEach(grn => {
      const sName = grn.supplierName || grn.supplier || '—';
      uniqueSuppliers.add(sName);
      (grn.items || []).forEach(it => {
        const code = (it.itemCode || '').trim().toUpperCase();
        if (rmCode) {
          const q = rmCode.trim().toLowerCase();
          if (!code.toLowerCase().includes(q) && !(it.name || it.description || '').toLowerCase().includes(q)) return;
        }
        if (rmCategory && it.category !== rmCategory) return;

        const uom = it.uom || getRmUom(code);
        const recQty = parseFloat(it.receivedQty) || 0;
        const accQty = parseFloat(it.acceptedQty) || recQty;
        const rejQty = parseFloat(it.rejectedQty) || Math.max(0, recQty - accQty);
        const rate = parseFloat(it.unitRate || it.rate) || 0;
        const amt = parseFloat(it.amount) || (recQty * rate);

        totalReceivedQty += recQty;
        totalAcceptedQty += accQty;
        totalRejectedQty += rejQty;
        totalInwardAmount += amt;

        rows.push({
          date: grn.grnDate || grn.date || (grn.createdAt ? grn.createdAt.slice(0, 10) : '—'),
          grnNo: grn.grnNo,
          supplier: sName,
          poNo: grn.poNo || '—',
          invoiceNo: grn.invoiceNo || '—',
          vehicleNo: grn.vehicleNo || '—',
          rmCode: code,
          rmName: it.name || it.description || '—',
          category: it.category || 'Rubber Compound',
          heatNo: it.heatNo || '—',
          receivedQty: recQty,
          acceptedQty: accQty,
          rejectedQty: rejQty,
          uom,
          rate,
          amount: amt,
          receivedBy: grn.receivedBy || '—'
        });
      });
    });

    if (!rows.length) {
      return emptyState('No Raw Material GRN Receipts found matching the selected filters.');
    }

    // Sort by Date desc
    rows.sort((a,b) => (b.date).localeCompare(a.date));

    const headers = [
      'GRN Date', 'GRN No', 'Supplier Name', 'PO No', 'Invoice No', 'Vehicle No',
      'RM Code', 'Material Name', 'Category', 'Heat / Lot No', 'Received Qty',
      'Accepted Qty', 'Rejected Qty', 'UOM', 'Unit Rate (₹)', 'Total Amount (₹)', 'Received By'
    ];

    const dataRows = rows.map(r => [
      r.date,
      r.grnNo,
      r.supplier,
      r.poNo,
      r.invoiceNo,
      r.vehicleNo,
      r.rmCode,
      r.rmName,
      r.category,
      r.heatNo,
      `${r.receivedQty.toFixed(2)} ${r.uom}`,
      `${r.acceptedQty.toFixed(2)} ${r.uom}`,
      `${r.rejectedQty.toFixed(2)} ${r.uom}`,
      r.uom,
      r.rate > 0 ? r.rate.toFixed(2) : '—',
      r.amount > 0 ? r.amount.toFixed(2) : '0.00',
      r.receivedBy
    ]);

    // Totals row for export
    dataRows.push([
      'TOTAL',
      `${rows.length} Items`,
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
      totalReceivedQty.toFixed(2),
      totalAcceptedQty.toFixed(2),
      totalRejectedQty.toFixed(2),
      '',
      '',
      totalInwardAmount.toFixed(2),
      ''
    ]);

    const tbodyRows = rows.map(r => `
      <tr>
        <td class="text-xs" style="white-space:nowrap;">${r.date}</td>
        <td class="font-mono font-bold text-teal" style="white-space:nowrap;">
          <span class="badge badge-teal" style="cursor:pointer;" title="View in Raw Material GRN" onclick="App.navigate('raw-material')">${r.grnNo}</span>
        </td>
        <td class="font-semibold text-blue" style="white-space:nowrap;">${r.supplier}</td>
        <td class="text-xs font-mono text-muted">${r.poNo}</td>
        <td class="text-xs font-mono">${r.invoiceNo}</td>
        <td class="text-xs text-muted font-mono">${r.vehicleNo}</td>
        <td class="font-mono font-semibold" style="white-space:nowrap;">${r.rmCode}</td>
        <td style="font-size:12px;">${r.rmName}</td>
        <td><span class="badge badge-gray text-xs">${r.category}</span></td>
        <td class="font-mono text-xs">${r.heatNo !== '—' ? `<span class="badge badge-purple">${r.heatNo}</span>` : '—'}</td>
        <td class="text-right font-mono font-bold" style="font-size:12.5px;">${formatNum(r.receivedQty, 2)} <span class="text-xs">${r.uom}</span></td>
        <td class="text-right font-mono font-bold text-success">${formatNum(r.acceptedQty, 2)} <span class="text-xs">${r.uom}</span></td>
        <td class="text-right font-mono ${r.rejectedQty > 0 ? 'font-bold text-danger' : 'text-muted'}">${r.rejectedQty > 0 ? formatNum(r.rejectedQty, 2) + ' <span class="text-xs">' + r.uom + '</span>' : '0.00 ' + r.uom}</td>
        <td class="text-center font-mono text-xs font-semibold text-teal">${r.uom}</td>
        <td class="text-right font-mono text-muted">${r.rate > 0 ? '₹' + r.rate.toFixed(2) : '—'}</td>
        <td class="text-right font-mono text-teal font-semibold">₹${Number(r.amount).toLocaleString('en-IN', {maximumFractionDigits:2})}</td>
        <td class="text-xs text-muted" style="white-space:nowrap;">${r.receivedBy}</td>
      </tr>
    `).join('');

    const html = `
      <!-- GRN Inward KPI Cards -->
      <div class="stats-grid mb-6" style="grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 14px;">
        <div class="stat-card blue">
          <div class="stat-label">Inward GRNs / Shipments</div>
          <div class="stat-value blue">${formatNum(grns.length)}</div>
          <div class="text-xs text-muted mt-1">${uniqueSuppliers.size} Suppliers</div>
        </div>
        <div class="stat-card green">
          <div class="stat-label">Total Material Received</div>
          <div class="stat-value green" style="font-size:18px;">${formatNum(totalReceivedQty, 1)}</div>
          <div class="text-xs text-success font-semibold mt-1">Accepted: ${formatNum(totalAcceptedQty, 1)}</div>
        </div>
        <div class="stat-card ${totalRejectedQty > 0 ? 'red' : 'green'}">
          <div class="stat-label">Quality Rejections</div>
          <div class="stat-value ${totalRejectedQty > 0 ? 'red' : 'green'}" style="font-size:18px;">${formatNum(totalRejectedQty, 1)}</div>
          <div class="text-xs text-muted mt-1">${totalReceivedQty > 0 ? ((totalRejectedQty / totalReceivedQty) * 100).toFixed(1) : 0}% Rejection Rate</div>
        </div>
        <div class="stat-card teal">
          <div class="stat-label">Total Inward Purchase Value</div>
          <div class="stat-value teal" style="font-size:18px;">₹${Number(totalInwardAmount).toLocaleString('en-IN', {maximumFractionDigits:0})}</div>
          <div class="text-xs text-muted mt-1">Invoiced Expenditure</div>
        </div>
      </div>

      <!-- Inward Register Table -->
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>GRN No</th>
              <th>Supplier Name</th>
              <th>PO No</th>
              <th>Invoice No</th>
              <th>Vehicle No</th>
              <th>RM Code</th>
              <th>Material Description</th>
              <th>Category</th>
              <th>Heat / Lot No</th>
              <th class="text-right">Received</th>
              <th class="text-right">Accepted</th>
              <th class="text-right">Rejected</th>
              <th class="text-center">UOM</th>
              <th class="text-right">Rate (₹)</th>
              <th class="text-right">Amount (₹)</th>
              <th>Received By</th>
            </tr>
          </thead>
          <tbody>
            ${tbodyRows}
            <tr class="total-row font-bold" style="background:var(--bg-card); border-top:2px solid var(--border-color);">
              <td colspan="10">TOTAL (${rows.length} Line Items)</td>
              <td class="text-right font-mono" style="font-size:13px;">${formatNum(totalReceivedQty, 2)}</td>
              <td class="text-right font-mono text-success" style="font-size:13px;">${formatNum(totalAcceptedQty, 2)}</td>
              <td class="text-right font-mono ${totalRejectedQty > 0 ? 'text-danger' : ''}">${formatNum(totalRejectedQty, 2)}</td>
              <td></td>
              <td></td>
              <td class="text-right font-mono text-teal">₹${Number(totalInwardAmount).toLocaleString('en-IN', {maximumFractionDigits:2})}</td>
              <td></td>
            </tr>
          </tbody>
        </table>
      </div>`;

    return { headers, dataRows, html };
  }

  

  // ── 5. RM Stock Ledger & Movement Audit Trail (Layman-Friendly Design) ──
  function renderRmStockLedger(filters) {
    const { rmCode, from, to, txType } = filters;
    const allRms = (typeof DB !== 'undefined' && DB.RawMaterials && DB.RawMaterials.all) ? DB.RawMaterials.all() : [];
    const allGrns = (typeof DB !== 'undefined' && DB.GrnRecords && DB.GrnRecords.all) ? DB.GrnRecords.all() : [];
    const allDcs = (typeof DB !== 'undefined' && DB.DeliveryChallans && DB.DeliveryChallans.all) ? DB.DeliveryChallans.all() : [];
    const allBatches = (typeof DB !== 'undefined' && DB.Batches && DB.Batches.all) ? DB.Batches.all() : [];
    const allMasters = (typeof DB !== 'undefined' && DB.Master && DB.Master.all) ? DB.Master.all() : [];
    const allSubs = (typeof DB !== 'undefined' && DB.Subcontractors && DB.Subcontractors.all) ? DB.Subcontractors.all() : [];
    const allVendors = (typeof DB !== 'undefined' && DB.Vendors && DB.Vendors.all) ? DB.Vendors.all() : [];

    const selectedCode = (rmCode || '').trim().toUpperCase();

    // Map Master items
    const masterMap = new Map();
    allMasters.forEach(m => {
      if (m.jmrefNo) masterMap.set(m.jmrefNo.trim().toUpperCase(), m);
      if (m.partNo) masterMap.set(m.partNo.trim().toUpperCase(), m);
    });

    // Map Raw Materials
    const rmMap = new Map();
    const validRmCodes = new Set();
    allRms.forEach(r => {
      const code = (r.code || r.itemCode || '').trim().toUpperCase();
      if (code) {
        rmMap.set(code, r);
        validRmCodes.add(code);
      }
    });

    // Map Subcontractor names
    const subMap = new Map();
    allSubs.forEach(s => { if (s.id) subMap.set(s.id, s.name || s.id); });
    allVendors.forEach(v => { if (v.id) subMap.set(v.id, v.name || v.id); });

    // Map RM Delivery Challans strictly
    const rmDcMap = new Map();
    allDcs.forEach(dc => {
      if (dc.dcNo && (dc.type === 'rm-processing' || (dc.rmItems && dc.rmItems.length > 0))) {
        rmDcMap.set(dc.dcNo.trim().toUpperCase(), dc);
      }
    });

    // 1. Compile chronological transaction events
    const events = [];

    // A. Inwards from Supplier GRNs
    allGrns.forEach(grn => {
      (grn.items || []).forEach(it => {
        const code = (it.itemCode || '').trim().toUpperCase();
        if (!code || (validRmCodes.size > 0 && !validRmCodes.has(code))) return;
        if (selectedCode && code !== selectedCode) return;

        const rmItem = rmMap.get(code);
        const uom = it.uom || rmItem?.uom || getRmUom(code);
        const qty = parseFloat(it.receivedQty || it.acceptedQty) || 0;
        if (qty <= 0) return;

        const supplierName = grn.supplierName || grn.supplier || 'Supplier';
        events.push({
          date: grn.grnDate || grn.date || (grn.createdAt ? grn.createdAt.slice(0, 10) : '2026-01-01'),
          timestamp: grn.createdAt || grn.grnDate || '2026-01-01T00:00:00',
          type: 'inward',
          typeLabel: '📥 Received from Supplier',
          badgeClass: 'badge-green',
          refNo: grn.grnNo,
          refType: 'GRN',
          party: supplierName,
          rmCode: code,
          rmName: it.name || it.description || rmItem?.name || code,
          uom,
          inwardQty: qty,
          outwardQty: 0,
          consumedQty: 0,
          narrative: `Received ${formatNum(qty)} ${uom} from supplier ${supplierName} via ${grn.grnNo}${grn.invoiceNo ? ` (Invoice: ${grn.invoiceNo})` : ''}`,
          notes: `Inv: ${grn.invoiceNo || '—'} | PO: ${grn.poNo || '—'}`
        });
      });
    });

    // B. Outwards to Subcontractors on RM Delivery Challans
    allDcs.forEach(dc => {
      if (dc.type !== 'rm-processing' && (!dc.rmItems || dc.rmItems.length === 0)) return;
      (dc.rmItems || []).forEach(it => {
        const code = (it.itemCode || '').trim().toUpperCase();
        if (!code || (validRmCodes.size > 0 && !validRmCodes.has(code))) return;
        if (selectedCode && code !== selectedCode) return;

        const rmItem = rmMap.get(code);
        const uom = it.uom || rmItem?.uom || getRmUom(code);
        const qty = parseFloat(it.qty) || 0;
        if (qty <= 0) return;

        const subName = dc.vendorName || (dc.vendorId ? subMap.get(dc.vendorId) : '') || 'Subcontractor';
        events.push({
          date: dc.date || (dc.createdAt ? dc.createdAt.slice(0, 10) : '2026-01-01'),
          timestamp: dc.createdAt || dc.date || '2026-01-01T00:00:00',
          type: 'outward',
          typeLabel: '🚚 Sent to Subcontractor',
          badgeClass: 'badge-amber',
          refNo: dc.dcNo,
          refType: 'DC',
          party: subName,
          rmCode: code,
          rmName: it.name || rmItem?.name || code,
          uom,
          inwardQty: 0,
          outwardQty: qty,
          consumedQty: 0,
          narrative: `Dispatched ${formatNum(qty)} ${uom} to ${subName} via ${dc.dcNo}${dc.purpose ? ` for ${dc.purpose}` : ''}`,
          notes: `Purpose: ${dc.purpose || 'RM Processing'} | Veh: ${dc.vehicleNo || '—'}`
        });
      });
    });

    // C. Moulding Consumptions in Batches
    allBatches.forEach(b => {
      if (!b || !b.batchNo) return;
      const bNoUpper = (b.batchNo || '').trim().toUpperCase();
      if (bNoUpper.includes('-REC-') || bNoUpper.includes('REC')) return false;

      const bDcNo = (b.sourceRmDcNo || '').trim().toUpperCase();
      const linkedDc = bDcNo ? rmDcMap.get(bDcNo) : null;
      let code = (b.sourceRmCode || '').trim().toUpperCase();
      if (!code && linkedDc && linkedDc.rmItems && linkedDc.rmItems[0]) {
        code = (linkedDc.rmItems[0].itemCode || '').trim().toUpperCase();
      }
      if (!code || (validRmCodes.size > 0 && !validRmCodes.has(code))) return;
      if (selectedCode && code !== selectedCode) return;

      const rmItem = rmMap.get(code);
      const masterItem = masterMap.get((b.jmrefNo || '').trim().toUpperCase()) || masterMap.get((b.partNo || '').trim().toUpperCase());
      const uom = rmItem?.uom || (linkedDc && linkedDc.rmItems && linkedDc.rmItems[0] ? linkedDc.rmItems[0].uom : getRmUom(code));
      const qty = getBatchRmConsumedQty(b, rmItem, masterItem, linkedDc?.rmItems?.[0]);
      if (qty <= 0) return;

      const subParty = b.subcontractor || (b.subcontractorId ? subMap.get(b.subcontractorId) : '') || (linkedDc ? linkedDc.vendorName : '') || (b.productionType === 'sub' ? 'Subcontractor' : 'In-House Moulding');

      events.push({
        date: b.productionDate || (b.createdAt ? b.createdAt.slice(0, 10) : '2026-01-01'),
        timestamp: b.createdAt || b.productionDate || '2026-01-01T00:00:00',
        type: 'consumed',
        typeLabel: '🏭 Used in Production',
        badgeClass: 'badge-blue',
        refNo: b.batchNo,
        refType: 'Batch',
        party: subParty,
        rmCode: code,
        rmName: rmItem?.name || code,
        uom,
        inwardQty: 0,
        outwardQty: 0,
        consumedQty: qty,
        sourceDc: bDcNo,
        narrative: `Moulded ${formatNum(qty)} ${uom} into Batch ${b.batchNo} (${formatNum(b.initialQty || b.qty)} pcs)${bDcNo ? ` against DC ${bDcNo}` : ''}`,
        notes: `JMREF: ${b.jmrefNo || '—'}${bDcNo ? ` | Source DC: ${bDcNo}` : ''}`
      });
    });

    if (!events.length) {
      return emptyState('No movement transactions found for the selected Raw Material.');
    }

    // Sort chronologically ascending
    events.sort((a,b) => (a.date + a.timestamp).localeCompare(b.date + b.timestamp));

    // Calculate Running Balances
    let runningWarehouse = 0;
    let runningUnderProcess = 0;

    let openingWarehouse = 0;
    let openingUnderProcess = 0;

    const filteredEvents = [];
    let periodInward = 0;
    let periodOutward = 0;
    let periodConsumed = 0;

    events.forEach(ev => {
      const isBeforeFrom = from && ev.date < from;
      const isAfterTo = to && ev.date > to;

      if (ev.type === 'inward') {
        runningWarehouse += ev.inwardQty;
      } else if (ev.type === 'outward') {
        runningWarehouse = Math.max(0, runningWarehouse - ev.outwardQty);
        runningUnderProcess += ev.outwardQty;
      } else if (ev.type === 'consumed') {
        if (runningUnderProcess >= ev.consumedQty) {
          runningUnderProcess = Math.max(0, runningUnderProcess - ev.consumedQty);
        } else {
          runningWarehouse = Math.max(0, runningWarehouse - ev.consumedQty);
        }
      }

      if (isBeforeFrom) {
        openingWarehouse = runningWarehouse;
        openingUnderProcess = runningUnderProcess;
        return;
      }

      if (isAfterTo) return;

      if (txType && ev.type !== txType) return;

      periodInward += ev.inwardQty;
      periodOutward += ev.outwardQty;
      periodConsumed += ev.consumedQty;

      filteredEvents.push({
        ...ev,
        warehouseBal: runningWarehouse,
        underProcessBal: runningUnderProcess,
        totalStock: runningWarehouse + runningUnderProcess
      });
    });

    if (!filteredEvents.length) {
      return emptyState('No transactions found within the selected date range.');
    }

    const primaryUom = filteredEvents[0]?.uom || 'kg';

    const headers = [
      'Date', 'What Happened (Movement)', 'Document Ref No', 'Party / Entity', 'RM Code',
      'Material Name', 'Inward Received (+)', 'Dispatched to Sub (-)', 'Consumed in Moulding (-)',
      'Balance in Factory', 'Balance with Subcontractor', 'Total Stock', 'UOM', 'Activity Narrative'
    ];

    const dataRows = filteredEvents.map(r => [
      r.date,
      r.typeLabel,
      r.refNo,
      r.party,
      r.rmCode,
      r.rmName,
      r.inwardQty > 0 ? `${r.inwardQty.toFixed(2)} ${r.uom}` : '—',
      r.outwardQty > 0 ? `${r.outwardQty.toFixed(2)} ${r.uom}` : '—',
      r.consumedQty > 0 ? `${r.consumedQty.toFixed(2)} ${r.uom}` : '—',
      `${r.warehouseBal.toFixed(2)} ${r.uom}`,
      `${r.underProcessBal.toFixed(2)} ${r.uom}`,
      `${r.totalStock.toFixed(2)} ${r.uom}`,
      r.uom,
      r.narrative
    ]);

    // Build Layman Table Body Rows
    const tbodyRows = filteredEvents.map((r, idx) => {
      let ledgerBatches = [];
      if (r.type === 'outward' && r.refNo) {
        ledgerBatches = allBatches.filter(b => (b.sourceRmDcNo || '').trim().toUpperCase() === (r.refNo || '').trim().toUpperCase() && (!r.rmCode || (b.sourceRmCode || '').trim().toUpperCase() === r.rmCode.trim().toUpperCase()));
      } else if (r.type === 'consumed' && r.refNo) {
        ledgerBatches = allBatches.filter(b => b.batchNo === r.refNo);
      }

      return `
      <tr style="border-bottom: 1px solid var(--border-color);">
        <td class="text-xs font-mono" style="white-space:nowrap; padding: 10px 12px;">${r.date}</td>
        <td style="white-space:nowrap; padding: 10px 12px;">
          <span class="badge ${r.badgeClass} font-bold text-xs" style="padding: 3px 8px; display:inline-flex; align-items:center; gap:4px;">
            ${r.typeLabel}
          </span>
        </td>
        <td class="font-mono font-bold text-teal" style="white-space:nowrap; padding: 10px 12px;">
          ${r.refType === 'Batch' ? `
            <span style="cursor:pointer; text-decoration:underline;" onclick="event.stopPropagation(); App.showBatchGenealogy('${r.refNo}')" title="Click to view Batch Genealogy">
              ${r.refNo}
            </span>
          ` : r.refNo}
          ${ledgerBatches.length > 0 && r.type === 'outward' ? `
            <button type="button" class="btn btn-xs badge badge-purple" style="cursor:pointer; margin-left:4px; font-size:10px; padding:1px 5px; border:none; vertical-align:middle;"
              onclick="ReportsModule.openRmBatchesModal('${r.rmCode}', '', '${r.refNo}', 'all')" title="View ${ledgerBatches.length} Batches created & WIP mapping">
              📦 ${ledgerBatches.length} Batches
            </button>
          ` : ''}
        </td>
        <td class="font-semibold text-blue" style="white-space:nowrap; padding: 10px 12px;">${r.party}</td>
        <td class="font-mono text-xs font-bold" style="white-space:nowrap; padding: 10px 12px;">${r.rmCode}</td>
        <td class="text-right font-mono font-bold ${r.inwardQty > 0 ? 'text-success' : 'text-muted'}" style="padding: 10px 12px;">
          ${r.inwardQty > 0 ? `+${formatNum(r.inwardQty, 2)} <span class="text-xs font-normal">${r.uom}</span>` : '—'}
        </td>
        <td class="text-right font-mono font-bold ${r.outwardQty > 0 ? 'text-amber' : 'text-muted'}" style="padding: 10px 12px;">
          ${r.outwardQty > 0 ? `-${formatNum(r.outwardQty, 2)} <span class="text-xs font-normal">${r.uom}</span>` : '—'}
        </td>
        <td class="text-right font-mono font-bold ${r.consumedQty > 0 ? 'text-blue' : 'text-muted'}" style="padding: 10px 12px;">
          ${r.consumedQty > 0 ? `-${formatNum(r.consumedQty, 2)} <span class="text-xs font-normal">${r.uom}</span>` : '—'}
        </td>
        <td class="text-right font-mono font-bold text-success" style="font-size:13px; padding: 10px 12px; background: rgba(16, 185, 129, 0.04);">
          ${formatNum(r.warehouseBal, 2)} <span class="text-xs font-normal">${r.uom}</span>
        </td>
        <td class="text-right font-mono font-bold text-amber" style="font-size:13px; padding: 10px 12px; background: rgba(245, 158, 11, 0.04);">
          ${formatNum(r.underProcessBal, 2)} <span class="text-xs font-normal">${r.uom}</span>
        </td>
        <td style="font-size:12px; color:var(--text-color); padding: 10px 12px; max-width:280px;" title="${escapeHtmlText(r.narrative)}">
          ${escapeHtmlText(r.narrative)}
        </td>
      </tr>
      `;
    }).join('');

    const html = `
      <!-- Layman Stock Flow Formula Banner -->
      <div class="card mb-6" style="background:var(--bg-card); border: 1px solid var(--border-color); border-radius: 12px; padding: 18px 20px;">
        <div class="flex items-center justify-between mb-4" style="border-bottom: 1px solid var(--border-color); padding-bottom: 12px;">
          <div>
            <h4 class="font-bold text-sm" style="color:var(--accent-teal); margin:0; display:flex; align-items:center; gap:8px;">
              <span>⚖️</span> <span>Raw Material Stock Balance Flow</span>
            </h4>
            <p class="text-xs text-muted" style="margin:2px 0 0 0;">Simple arithmetic showing how Factory Warehouse Stock and Subcontractor Holdings move step-by-step</p>
          </div>
          <div class="flex items-center gap-2">
            <span class="badge badge-purple font-mono">${selectedCode ? `Item: ${selectedCode}` : 'All Raw Materials'}</span>
            <span class="badge badge-blue font-mono">${filteredEvents.length} Movement Records</span>
          </div>
        </div>

        <!-- 5-Step Visual Arithmetic Cards -->
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; align-items: stretch;">
          <div style="background: rgba(147, 51, 234, 0.07); border: 1px solid rgba(147, 51, 234, 0.25); border-radius: 8px; padding: 12px 14px;">
            <div class="text-xs text-muted font-bold uppercase" style="letter-spacing: 0.5px;">1. Opening Stock</div>
            <div class="font-mono font-bold text-purple" style="font-size: 19px; margin: 5px 0;">${formatNum(openingWarehouse, 1)} <span class="text-xs font-normal">${primaryUom}</span></div>
            <div class="text-xs text-muted">Stock at start of period</div>
          </div>

          <div style="background: rgba(16, 185, 129, 0.07); border: 1px solid rgba(16, 185, 129, 0.25); border-radius: 8px; padding: 12px 14px;">
            <div class="text-xs text-success font-bold uppercase" style="letter-spacing: 0.5px;">2. (+) Received</div>
            <div class="font-mono font-bold text-success" style="font-size: 19px; margin: 5px 0;">+${formatNum(periodInward, 1)} <span class="text-xs font-normal">${primaryUom}</span></div>
            <div class="text-xs text-success font-semibold">From Suppliers (GRN)</div>
          </div>

          <div style="background: rgba(245, 158, 11, 0.07); border: 1px solid rgba(245, 158, 11, 0.25); border-radius: 8px; padding: 12px 14px;">
            <div class="text-xs text-amber font-bold uppercase" style="letter-spacing: 0.5px;">3. (-) Dispatched</div>
            <div class="font-mono font-bold text-amber" style="font-size: 19px; margin: 5px 0;">-${formatNum(periodOutward, 1)} <span class="text-xs font-normal">${primaryUom}</span></div>
            <div class="text-xs text-amber font-semibold">Sent to Subcontractors (DC)</div>
          </div>

          <div style="background: rgba(59, 130, 246, 0.07); border: 1px solid rgba(59, 130, 246, 0.25); border-radius: 8px; padding: 12px 14px;">
            <div class="text-xs text-blue font-bold uppercase" style="letter-spacing: 0.5px;">4. (-) Used in Batches</div>
            <div class="font-mono font-bold text-blue" style="font-size: 19px; margin: 5px 0;">-${formatNum(periodConsumed, 1)} <span class="text-xs font-normal">${primaryUom}</span></div>
            <div class="text-xs text-blue font-semibold">Moulded in Production</div>
          </div>

          <div style="background: rgba(13, 148, 136, 0.12); border: 2px solid var(--accent-teal); border-radius: 8px; padding: 12px 14px;">
            <div class="text-xs font-bold uppercase" style="color:var(--accent-teal); letter-spacing: 0.5px;">5. (=) Factory Balance</div>
            <div class="font-mono font-bold text-teal" style="font-size: 21px; margin: 5px 0;">${formatNum(runningWarehouse, 1)} <span class="text-xs font-normal">${primaryUom}</span></div>
            <div class="text-xs text-success font-semibold">Physical in Warehouse</div>
          </div>
        </div>

        <!-- Bottom Summary Indicators -->
        <div class="flex flex-wrap items-center justify-between gap-3 mt-4 pt-3" style="border-top: 1px dashed var(--border-color); font-size: 12.5px;">
          <div class="flex items-center gap-2">
            <span>🏢 <strong>Currently with Subcontractors:</strong></span>
            <span class="badge badge-amber font-mono font-bold" style="font-size: 12.5px;">${formatNum(runningUnderProcess, 1)} ${primaryUom}</span>
            <span class="text-xs text-muted">(Dispatched on Delivery Challans awaiting production conversion)</span>
          </div>
          <div class="flex items-center gap-2">
            <span>🌐 <strong>Total Company Stock:</strong></span>
            <span class="badge badge-teal font-mono font-bold" style="font-size: 13px;">${formatNum(runningWarehouse + runningUnderProcess, 1)} ${primaryUom}</span>
            <span class="text-xs text-muted">(Factory Warehouse + Subcontractor floor)</span>
          </div>
        </div>
      </div>

      <!-- Chronological Movement Ledger Table -->
      <div class="card" style="border: 1px solid var(--border-color); background: var(--bg-card); border-radius: 8px;">
        <div class="card-header flex items-center justify-between" style="padding: 12px 16px; border-bottom: 1px solid var(--border-color);">
          <h4 class="font-bold text-sm" style="color:var(--accent-blue);">📋 Chronological Stock Movement Ledger</h4>
          <span class="text-xs text-muted font-mono">${filteredEvents.length} Transactions</span>
        </div>
        <div class="table-wrap" style="padding: 0;">
          <table class="data-table" style="margin: 0;">
            <thead>
              <tr>
                <th>Date</th>
                <th>Activity / Movement</th>
                <th>Reference No</th>
                <th>Partner / Subcontractor / Supplier</th>
                <th>RM Code</th>
                <th class="text-right">Inward (+)</th>
                <th class="text-right">Outward (-)</th>
                <th class="text-right">Consumed (-)</th>
                <th class="text-right" style="background: rgba(16, 185, 129, 0.04);">Factory Balance</th>
                <th class="text-right" style="background: rgba(245, 158, 11, 0.04);">At Subcontractor</th>
                <th>Activity Narrative</th>
              </tr>
            </thead>
            <tbody>
              ${tbodyRows}
              <tr class="total-row font-bold" style="background:var(--bg-card); border-top:2px solid var(--border-color);">
                <td colspan="5">PERIOD TOTALS</td>
                <td class="text-right font-mono text-success">+${formatNum(periodInward, 2)}</td>
                <td class="text-right font-mono text-amber">-${formatNum(periodOutward, 2)}</td>
                <td class="text-right font-mono text-blue">-${formatNum(periodConsumed, 2)}</td>
                <td class="text-right font-mono text-success" style="font-size:13px;">${formatNum(runningWarehouse, 2)}</td>
                <td class="text-right font-mono text-amber" style="font-size:13px;">${formatNum(runningUnderProcess, 2)}</td>
                <td></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>`;

    return { headers, dataRows, html };
  }

  // ── RM Dispatched DC Batches & WIP Mapping Modal Subsystem ────
  let currentRmBatchesModalData = null;
  let currentRmBatchesStageTab = 'all';
  let currentRmBatchesModalSearch = '';

  function openRmBatchesModal(rmCode = '', subName = '', dcNo = '', initialFilter = 'all') {
    currentRmBatchesStageTab = initialFilter || 'all';
    currentRmBatchesModalSearch = '';

    const allBatches = (typeof DB !== 'undefined' && DB.Batches && DB.Batches.all) ? DB.Batches.all() : [];
    const allDcs = (typeof DB !== 'undefined' && DB.DeliveryChallans && DB.DeliveryChallans.all) ? DB.DeliveryChallans.all() : [];
    const allRms = (typeof DB !== 'undefined' && DB.RawMaterials && DB.RawMaterials.all) ? DB.RawMaterials.all() : [];
    const master = (typeof DB !== 'undefined' && DB.Master && DB.Master.all) ? DB.Master.all() : [];
    const allRejections = (typeof DB !== 'undefined' && DB.RejectionTracker && DB.RejectionTracker.all) ? DB.RejectionTracker.all() : [];
    const allSubs = (typeof DB !== 'undefined' && DB.Subcontractors && DB.Subcontractors.all) ? DB.Subcontractors.all() : [];
    const allVendors = (typeof DB !== 'undefined' && DB.Vendors && DB.Vendors.all) ? DB.Vendors.all() : [];

    const cleanRm = (rmCode || '').trim().toUpperCase();
    const cleanSub = (subName || '').trim().toLowerCase();
    const cleanDc = (dcNo || '').trim().toUpperCase();

    // Map subcontractor/vendor names
    const subMap = new Map();
    allSubs.forEach(s => { if (s.id) subMap.set(s.id, s.name || s.id); });
    allVendors.forEach(v => { if (v.id) subMap.set(v.id, v.name || v.id); });

    // Map rejections by batchId and batchNo
    const rejectionByBatchId = new Map();
    const rejectionByBatchNo = new Map();
    allRejections.forEach(r => {
      const q = parseFloat(r.qty) || 0;
      if (r.batchId) rejectionByBatchId.set(r.batchId, (rejectionByBatchId.get(r.batchId) || 0) + q);
      if (r.batchNo) {
        const bNo = String(r.batchNo).trim().toUpperCase();
        rejectionByBatchNo.set(bNo, (rejectionByBatchNo.get(bNo) || 0) + q);
      }
    });

    // Map RM Delivery Challans ONLY (do not include finished good trimming DCs)
    const dcMap = new Map();
    allDcs.forEach(d => {
      if (d.dcNo && (d.type === 'rm-processing' || (d.rmItems && d.rmItems.length > 0))) {
        dcMap.set(d.dcNo.trim().toUpperCase(), d);
      }
    });

    // Map RM UOMs and names
    const rmMap = new Map();
    const validRmCodes = new Set();
    allRms.forEach(r => {
      const c = (r.code || r.itemCode || '').trim().toUpperCase();
      if (c) {
        rmMap.set(c, r);
        validRmCodes.add(c);
      }
    });

    // Map Part descriptions
    const partMap = new Map();
    master.forEach(p => {
      if (p.jmrefNo) partMap.set(p.jmrefNo.trim().toUpperCase(), p);
      if (p.partNo) partMap.set(p.partNo.trim().toUpperCase(), p);
    });

    // Filter candidate batches
    const matchedBatches = allBatches.filter(b => {
      if (!b || !b.batchNo) return false;
      const bNoUpper = (b.batchNo || '').trim().toUpperCase();
      if (bNoUpper.includes('-REC-') || bNoUpper.includes('REC')) return false;
      if (b.status === 'missing') return false;

      // Strictly require batch to be related to RM trace (created via RM DC, explicit RM Code, or recorded RM consumption)
      const bDcNo = (b.sourceRmDcNo || '').trim().toUpperCase();
      const hasRmTrace = Boolean(bDcNo || (b.sourceRmCode && b.sourceRmCode.trim()) || (parseFloat(b.rmConsumedQty) > 0));
      if (!hasRmTrace) return false;

      const partObj = partMap.get((b.jmrefNo || '').toUpperCase()) || partMap.get((b.partNo || '').toUpperCase()) || {};
      const linkedDc = bDcNo ? dcMap.get(bDcNo) : null;

      // Determine resolved RM code strictly matching created RM masters
      let bRm = (b.sourceRmCode || '').trim().toUpperCase();
      if ((!bRm || !validRmCodes.has(bRm)) && linkedDc && linkedDc.rmItems && linkedDc.rmItems.length > 0) {
        const m = linkedDc.rmItems.find(it => validRmCodes.has((it.itemCode || '').trim().toUpperCase()));
        if (m) bRm = (m.itemCode || '').trim().toUpperCase();
      }
      if ((!bRm || !validRmCodes.has(bRm)) && partObj.compoundCode) {
        const cCode = partObj.compoundCode.trim().toUpperCase();
        if (validRmCodes.has(cCode)) bRm = cCode;
      }

      // Strictly restrict modal to batches linked to valid RM Masters or RM Delivery Challans
      if (!validRmCodes.has(bRm) && !bDcNo) return false;

      // DC Filter
      if (cleanDc && bDcNo !== cleanDc) return false;

      // RM Code Filter
      if (cleanRm) {
        let rmMatched = (bRm === cleanRm);
        if (!rmMatched && linkedDc) {
          rmMatched = (linkedDc.rmItems || []).some(it => (it.itemCode || '').trim().toUpperCase() === cleanRm);
        }
        if (!rmMatched) return false;
      }

      // Subcontractor Filter (strictly prevent empty string false matching)
      if (cleanSub) {
        const dcVendorName = (linkedDc ? (linkedDc.vendorName || '') : '').trim().toLowerCase();
        const dcVendorId = (linkedDc ? (linkedDc.vendorId || '') : '').trim().toLowerCase();
        const bSubName = (b.subcontractor || (b.subcontractorId ? subMap.get(b.subcontractorId) : '') || '').trim().toLowerCase();
        const bSubId = String(b.subcontractorId || b.vendorId || '').trim().toLowerCase();

        // If batch has a source RM DC, the DC vendor must match cleanSub
        if (linkedDc) {
          const matchDc = (dcVendorName && (dcVendorName.includes(cleanSub) || cleanSub.includes(dcVendorName))) ||
                          (dcVendorId && (dcVendorId === cleanSub));
          if (!matchDc) return false;
        } else {
          const matchSub = (bSubName && (bSubName.includes(cleanSub) || cleanSub.includes(bSubName))) ||
                           (bSubId && (bSubId === cleanSub));
          if (!matchSub) return false;
        }
      }

      return true;
    });

    // Enrich batch items with full metadata
    const enrichedBatches = matchedBatches.map(b => {
      const bNoUpper = (b.batchNo || '').trim().toUpperCase();
      const partObj = partMap.get((b.jmrefNo || '').toUpperCase()) || partMap.get((b.partNo || '').toUpperCase()) || {};
      const bDcNo = (b.sourceRmDcNo || '').trim().toUpperCase();
      const dcObj = bDcNo ? (dcMap.get(bDcNo) || {}) : {};

      const bRm = (b.sourceRmCode || (dcObj.rmItems && dcObj.rmItems[0] ? dcObj.rmItems[0].itemCode : '') || partObj.compoundCode || '').trim().toUpperCase();
      const rmItem = rmMap.get(bRm) || {};
      const uom = rmItem.uom || rmItem.unit || (dcObj.rmItems && dcObj.rmItems[0] ? dcObj.rmItems[0].uom : getRmUom(bRm));

      const batchQty = parseFloat(b.initialQty || b.qty) || 0;
      const rmConsumedQty = getBatchRmConsumedQty(b, rmItem, partObj, dcObj.rmItems ? dcObj.rmItems[0] : null);

      // Calculate Rejected Pieces
      let rejectedPcs = rejectionByBatchId.get(b.id) || rejectionByBatchNo.get(bNoUpper) || 0;
      if (!rejectedPcs && (b.status === 'rejected' || b.currentStage === 'rejected')) {
        rejectedPcs = batchQty;
      }

      const currentStage = b.currentStage || 'production';
      const isMissing = (b.status === 'missing');
      const isCompleted = (b.status === 'completed' || currentStage === 'store');
      const isWip = (!isCompleted && !isMissing && b.status === 'active');

      return {
        id: b.id,
        batchNo: b.batchNo || '—',
        internalBatchNo: b.internalBatchNo || '',
        jmrefNo: b.jmrefNo || partObj.jmrefNo || '—',
        partNo: b.partNo || partObj.partNo || '—',
        description: b.description || partObj.description || '—',
        productionDate: b.productionDate || (b.createdAt ? b.createdAt.slice(0, 10) : '—'),
        sourceRmDcNo: bDcNo || '—',
        dcDate: dcObj.date || (dcObj.createdAt ? dcObj.createdAt.slice(0, 10) : '—'),
        sourceRmCode: bRm || '—',
        rmName: rmItem.name || (partObj.description ? `${partObj.description} Material` : (bRm !== '—' ? `${bRm} Material` : '—')),
        rmConsumedQty,
        uom: uom,
        qty: batchQty,
        rejectedPcs,
        subcontractor: b.subcontractor || (b.subcontractorId ? subMap.get(b.subcontractorId) : '') || dcObj.vendorName || (b.vendorId ? subMap.get(b.vendorId) : '') || (b.productionType === 'sub' ? 'Subcontractor' : 'In-House Unit'),
        currentStage: currentStage,
        stageLabel: STAGE_LABELS[currentStage] || currentStage,
        status: b.status || 'active',
        isWip: isWip,
        isCompleted: isCompleted,
        isMissing: isMissing,
        notes: b.notes || ''
      };
    });

    // Sort by production date desc, then batchNo desc
    enrichedBatches.sort((a,b) => (b.productionDate).localeCompare(a.productionDate) || (b.batchNo).localeCompare(a.batchNo));

    currentRmBatchesModalData = {
      rmCode: cleanRm,
      subName: subName,
      dcNo: cleanDc,
      batches: enrichedBatches
    };

    // Calculate aggregated metrics
    const totalBatches = enrichedBatches.length;
    const wipCount = enrichedBatches.filter(b => b.isWip && b.status !== 'rejected').length;
    const completedCount = enrichedBatches.filter(b => b.isCompleted).length;
    const totalQtyPcs = enrichedBatches.reduce((acc, b) => acc + b.qty, 0);
    const totalRejectedPcs = enrichedBatches.reduce((acc, b) => acc + (b.rejectedPcs || 0), 0);
    const totalConsumed = enrichedBatches.reduce((acc, b) => acc + b.rmConsumedQty, 0);
    const primaryUom = enrichedBatches.length > 0 ? enrichedBatches[0].uom : 'kg';

    // Remove existing modal if any
    const existing = document.getElementById('rm-batches-wip-modal');
    if (existing) existing.remove();

    // Context label for header
    let contextTitle = 'Dispatched DC Batches & WIP Inventory Mapping';
    let contextSubtitleParts = [];
    if (cleanDc) contextSubtitleParts.push(`Delivery Challan: <strong class="text-teal font-mono">${cleanDc}</strong>`);
    if (subName) contextSubtitleParts.push(`Subcontractor: <strong class="text-blue">${escapeHtmlText(subName)}</strong>`);
    if (cleanRm) contextSubtitleParts.push(`Raw Material: <strong class="text-purple font-mono">${cleanRm}</strong>`);
    const contextSubtitle = contextSubtitleParts.length > 0 ? contextSubtitleParts.join(' &bull; ') : 'All Batches Produced from Subcontractor Material Dispatches mapped to Factory WIP Pipeline';

    const modal = document.createElement('div');
    modal.className = 'modal-overlay';
    modal.id = 'rm-batches-wip-modal';
    modal.style.zIndex = '2100';
    modal.onclick = function(e) { if (e.target === modal) closeRmBatchesModal(); };

    modal.innerHTML = `
      <div class="modal modal-lg" style="max-width: 1220px; width: 95%; max-height: 92vh; border-radius: 16px; display: flex; flex-direction: column; overflow: hidden; box-shadow: 0 25px 50px -12px rgba(0,0,0,0.35);">
        <!-- Modal Header -->
        <div class="modal-header flex items-center justify-between" style="padding: 16px 20px; border-bottom: 1px solid var(--border-color); background: var(--bg-card); flex-shrink: 0;">
          <div>
            <h3 style="margin:0; font-size: 17px; font-weight: 700; display:flex; align-items:center; gap:8px;">
              <span>🏭</span>
              <span>${contextTitle}</span>
              <span class="badge badge-blue font-mono" style="font-size:12px;">${totalBatches} Batches</span>
            </h3>
            <p class="text-xs text-muted mt-1" style="margin:0;">${contextSubtitle}</p>
          </div>
          <button class="btn btn-secondary btn-sm" onclick="ReportsModule.closeRmBatchesModal()" style="border-radius:50%; width:32px; height:32px; padding:0; display:flex; align-items:center; justify-content:center; font-size:16px;">✕</button>
        </div>

        <!-- Modal Body Container -->
        <div style="padding: 16px 20px; overflow-y: auto; flex: 1; display: flex; flex-direction: column; gap: 14px;">
          <!-- KPI Summary Strip -->
          <div class="stats-grid" style="grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; margin: 0;">
            <div class="stat-card blue" style="padding: 12px 14px;">
              <div class="stat-label">Batches Produced</div>
              <div class="stat-value blue" style="font-size: 20px;">${formatNum(totalBatches)}</div>
              <div class="text-xs text-muted mt-1">From Dispatched DCs</div>
            </div>
            <div class="stat-card purple" style="padding: 12px 14px;">
              <div class="stat-label">Active in WIP Pipeline</div>
              <div class="stat-value purple" style="font-size: 20px;">${formatNum(wipCount)}</div>
              <div class="text-xs font-semibold mt-1" style="color:var(--accent-purple);">⚡ In Production & Finishing</div>
            </div>
            <div class="stat-card green" style="padding: 12px 14px;">
              <div class="stat-label">Finished Goods / Store</div>
              <div class="stat-value green" style="font-size: 20px;">${formatNum(completedCount)}</div>
              <div class="text-xs text-success font-semibold mt-1">✅ Ready for Dispatch</div>
            </div>
            <div class="stat-card red" style="padding: 12px 14px;">
              <div class="stat-label">Rejected Pieces</div>
              <div class="stat-value red" style="font-size: 20px;">${formatNum(totalRejectedPcs)}</div>
              <div class="text-xs text-danger font-semibold mt-1">${totalQtyPcs > 0 ? ((totalRejectedPcs / totalQtyPcs) * 100).toFixed(1) + '% Rejection Rate' : '0%'}</div>
            </div>
            <div class="stat-card teal" style="padding: 12px 14px;">
              <div class="stat-label">Total Molded Parts</div>
              <div class="stat-value teal" style="font-size: 20px;">${formatNum(totalQtyPcs)}</div>
              <div class="text-xs text-muted mt-1">Output (pcs)</div>
            </div>
            <div class="stat-card amber" style="padding: 12px 14px;">
              <div class="stat-label">RM Consumed</div>
              <div class="stat-value amber" style="font-size: 20px;">${formatNum(totalConsumed, 2)} <span style="font-size:13px;">${primaryUom}</span></div>
              <div class="text-xs font-semibold mt-1" style="color:var(--accent-amber);">Deducted from DC Balance</div>
            </div>
          </div>

          <!-- Controls Bar: Filter Pills & Search -->
          <div class="flex flex-wrap items-center justify-between gap-3 p-2 rounded-lg" style="background:var(--bg-card); border:1px solid var(--border-color); border-radius:8px;">
            <!-- Stage Tabs / Filter Pills -->
            <div class="flex flex-wrap gap-1" id="rm-modal-stage-pills">
              ${renderRmStageFilterPills(enrichedBatches, currentRmBatchesStageTab)}
            </div>

            <!-- Search & Actions -->
            <div class="flex items-center gap-2">
              <div class="relative" style="min-width: 240px;">
                <input type="text" id="rm-batches-modal-search" class="form-input" placeholder="🔍 Search Batch, JMREF, DC, Sub..." 
                  style="padding: 6px 12px; font-size: 12.5px; border-radius: 6px;"
                  value="${escapeHtmlText(currentRmBatchesModalSearch)}"
                  oninput="ReportsModule.filterRmBatchesModal(this.value)">
              </div>
              <button class="btn btn-secondary btn-sm" onclick="ReportsModule.exportRmBatchesModalCSV()" title="Export filtered batches to CSV" style="white-space:nowrap; display:flex; align-items:center; gap:5px;">
                <span>📥</span> <span>Export CSV</span>
              </button>
            </div>
          </div>

          <!-- Batch WIP Mapping Table -->
          <div class="table-wrap" style="border: 1px solid var(--border-color); border-radius: 8px; max-height: 480px; overflow-y: auto;">
            <table class="data-table" style="margin: 0;">
              <thead style="position: sticky; top: 0; background: var(--bg-card); z-index: 2;">
                <tr>
                  <th style="width: 40px;">#</th>
                  <th>Batch No</th>
                  <th>JMREF No & Part</th>
                  <th>Prod Date</th>
                  <th>Source RM DC</th>
                  <th>Subcontractor / Unit</th>
                  <th>Current WIP Stage</th>
                  <th class="text-center">Inventory Status</th>
                  <th class="text-right">Molded Qty</th>
                  <th class="text-right">Rejected Pcs</th>
                  <th class="text-right">RM Consumed</th>
                  <th class="text-center" style="width: 70px;">Action</th>
                </tr>
              </thead>
              <tbody id="rm-batches-modal-tbody">
                ${renderRmBatchesModalRows(enrichedBatches, currentRmBatchesStageTab, currentRmBatchesModalSearch)}
              </tbody>
            </table>
          </div>
        </div>

        <!-- Modal Footer -->
        <div class="modal-footer flex items-center justify-between" style="padding: 12px 20px; border-top: 1px solid var(--border-color); background: var(--bg-card); flex-shrink: 0;">
          <div class="text-xs text-muted" id="rm-batches-modal-count-display">
            Showing ${getFilteredRmBatches(enrichedBatches, currentRmBatchesStageTab, currentRmBatchesModalSearch).length} of ${totalBatches} batches
          </div>
          <div class="flex gap-2">
            <button class="btn btn-secondary btn-sm" onclick="ReportsModule.closeRmBatchesModal()">Close</button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
  }

  function escapeHtmlText(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function getWipStageBadge(stage, isCompleted, isMissing, status) {
    if (status === 'rejected' || stage === 'rejected') {
      return '<span class="badge badge-red font-bold">❌ Rejected</span>';
    }
    if (isMissing) {
      return '<span class="badge badge-red font-bold">⚠️ Missing Batch</span>';
    }
    if (isCompleted || stage === 'store') {
      return '<span class="badge badge-green font-bold">🏪 Store / FG</span>';
    }
    switch (stage) {
      case 'production':
        return '<span class="badge badge-blue font-bold">🏭 Production (Moulding)</span>';
      case 'cryogenic':
        return '<span class="badge badge-purple font-bold">❄️ Cryogenic Deflash</span>';
      case 'deflashing':
        return '<span class="badge badge-purple font-bold">🪚 Manual DE Flashing</span>';
      case 'waiting-trimming':
        return '<span class="badge badge-amber font-bold">⏳ Waiting Trimming</span>';
      case 'trimming':
        return '<span class="badge badge-teal font-bold">✂️ Trimming</span>';
      case 'post-curing':
        return '<span class="badge badge-amber font-bold">♨️ Post Curing</span>';
      case 'waiting-visual':
        return '<span class="badge badge-amber font-bold">⏳ Waiting Visual</span>';
      case 'visual':
        return '<span class="badge badge-blue font-bold">👁️ Visual Inspection</span>';
      case 'gauge':
        return '<span class="badge badge-blue font-bold">📏 Gauge Check</span>';
      case 'quality':
        return '<span class="badge badge-amber font-bold">⭐ Quality Final</span>';
      default:
        return `<span class="badge badge-gray font-bold">📍 ${STAGE_LABELS[stage] || stage || 'WIP'}</span>`;
    }
  }

  function renderRmStageFilterPills(batches, activeTab) {
    const tabs = [
      { key: 'all', label: 'All Batches', count: batches.length },
      { key: 'wip', label: '⚡ Active WIP', count: batches.filter(b => b.isWip && b.status !== 'rejected').length },
      { key: 'production', label: '🏭 Production', count: batches.filter(b => b.currentStage === 'production' && !b.isCompleted && b.status !== 'rejected').length },
      { key: 'cryo', label: '❄️ Cryo / Deflash', count: batches.filter(b => (b.currentStage === 'cryogenic' || b.currentStage === 'deflashing') && !b.isCompleted && b.status !== 'rejected').length },
      { key: 'trimming', label: '✂️ Trimming', count: batches.filter(b => (b.currentStage === 'trimming' || b.currentStage === 'waiting-trimming') && !b.isCompleted && b.status !== 'rejected').length },
      { key: 'visual', label: '👁️ Visual / Gauge', count: batches.filter(b => (b.currentStage === 'visual' || b.currentStage === 'waiting-visual' || b.currentStage === 'gauge') && !b.isCompleted && b.status !== 'rejected').length },
      { key: 'quality', label: '⭐ QC Final', count: batches.filter(b => b.currentStage === 'quality' && !b.isCompleted && b.status !== 'rejected').length },
      { key: 'rejected', label: '❌ Rejected', count: batches.filter(b => b.status === 'rejected' || b.currentStage === 'rejected' || b.rejectedPcs > 0).length },
      { key: 'store', label: '🏪 Store / FG', count: batches.filter(b => b.isCompleted).length }
    ];

    return tabs.map(t => `
      <button type="button" class="btn btn-xs ${activeTab === t.key ? 'btn-primary font-bold' : 'btn-secondary'}" 
        style="border-radius: 6px; font-size: 11.5px; padding: 4px 8px; display: inline-flex; align-items: center; gap: 4px;"
        onclick="ReportsModule.setRmBatchesStageTab('${t.key}')">
        <span>${t.label}</span>
        <span class="badge ${activeTab === t.key ? 'badge-blue' : 'badge-gray'}" style="font-size: 10px; padding: 1px 5px;">${t.count}</span>
      </button>
    `).join('');
  }

  function getFilteredRmBatches(batches, stageTab, searchVal) {
    let filtered = batches;

    // Stage Tab Filtering
    if (stageTab === 'wip') {
      filtered = filtered.filter(b => b.isWip && b.status !== 'rejected');
    } else if (stageTab === 'production') {
      filtered = filtered.filter(b => b.currentStage === 'production' && !b.isCompleted && b.status !== 'rejected');
    } else if (stageTab === 'cryo') {
      filtered = filtered.filter(b => (b.currentStage === 'cryogenic' || b.currentStage === 'deflashing') && !b.isCompleted && b.status !== 'rejected');
    } else if (stageTab === 'trimming') {
      filtered = filtered.filter(b => (b.currentStage === 'trimming' || b.currentStage === 'waiting-trimming') && !b.isCompleted && b.status !== 'rejected');
    } else if (stageTab === 'visual') {
      filtered = filtered.filter(b => (b.currentStage === 'visual' || b.currentStage === 'waiting-visual' || b.currentStage === 'gauge') && !b.isCompleted && b.status !== 'rejected');
    } else if (stageTab === 'quality') {
      filtered = filtered.filter(b => b.currentStage === 'quality' && !b.isCompleted && b.status !== 'rejected');
    } else if (stageTab === 'rejected') {
      filtered = filtered.filter(b => b.status === 'rejected' || b.currentStage === 'rejected' || b.rejectedPcs > 0);
    } else if (stageTab === 'store') {
      filtered = filtered.filter(b => b.isCompleted);
    }

    // Search Query Filtering
    if (searchVal && searchVal.trim()) {
      const q = searchVal.trim().toLowerCase();
      filtered = filtered.filter(b => 
        (b.batchNo && b.batchNo.toLowerCase().includes(q)) ||
        (b.internalBatchNo && String(b.internalBatchNo).toLowerCase().includes(q)) ||
        (b.jmrefNo && b.jmrefNo.toLowerCase().includes(q)) ||
        (b.partNo && b.partNo.toLowerCase().includes(q)) ||
        (b.sourceRmDcNo && b.sourceRmDcNo.toLowerCase().includes(q)) ||
        (b.sourceRmCode && b.sourceRmCode.toLowerCase().includes(q)) ||
        (b.subcontractor && b.subcontractor.toLowerCase().includes(q)) ||
        (b.stageLabel && b.stageLabel.toLowerCase().includes(q)) ||
        (b.description && b.description.toLowerCase().includes(q))
      );
    }

    return filtered;
  }

  function renderRmBatchesModalRows(batches, stageTab, searchVal) {
    const list = getFilteredRmBatches(batches, stageTab, searchVal);

    if (!list.length) {
      return `
        <tr>
          <td colspan="12" class="text-center p-6 text-muted">
            <div style="font-size:24px; margin-bottom:6px;">🔍</div>
            <div class="font-bold">No batches found matching the selected stage and search filters.</div>
            <div class="text-xs text-muted mt-1">Try switching stage tabs or clearing the search text.</div>
          </td>
        </tr>
      `;
    }

    return list.map((b, idx) => `
      <tr>
        <td class="text-xs text-muted font-mono" style="width: 40px;">${idx + 1}</td>
        <td class="font-mono font-bold text-blue" style="white-space:nowrap;">
          <span style="cursor:pointer; text-decoration:underline;" onclick="event.stopPropagation(); App.showBatchGenealogy('${b.batchNo}')" title="Click to open Batch Genealogy & Lifecycle Details">
            ${b.batchNo}
          </span>
          ${b.internalBatchNo ? `<span class="badge badge-gray text-xs ml-1" style="font-size:10px;">#${b.internalBatchNo}</span>` : ''}
          ${b.status === 'rejected' ? '<span class="badge badge-red text-xs ml-1 font-bold" style="font-size:10px;">❌ Rejected</span>' : ''}
        </td>
        <td>
          <div class="font-semibold" style="font-size:12.5px;">
            <span class="badge badge-teal" style="font-size:11px;">🎯 ${b.jmrefNo}</span>
            <span class="font-mono text-xs text-muted ml-1">${b.partNo}</span>
          </div>
          ${b.description && b.description !== '—' ? `<div class="text-xs text-muted font-mono mt-0.5" style="max-width:200px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtmlText(b.description)}">${b.description}</div>` : ''}
        </td>
        <td class="text-xs font-mono" style="white-space:nowrap;">${b.productionDate}</td>
        <td class="font-mono font-bold text-teal" style="white-space:nowrap;">
          <span class="badge badge-teal" style="font-size:11px;">🚚 ${b.sourceRmDcNo}</span>
          ${b.sourceRmCode && b.sourceRmCode !== '—' ? `<div class="text-xs text-muted font-mono mt-0.5">${b.sourceRmCode}</div>` : ''}
        </td>
        <td class="font-semibold text-blue text-xs" style="white-space:nowrap;">${b.subcontractor}</td>
        <td style="white-space:nowrap;">${getWipStageBadge(b.currentStage, b.isCompleted, b.isMissing, b.status)}</td>
        <td class="text-center" style="white-space:nowrap;">
          ${b.status === 'rejected' || b.currentStage === 'rejected' ? '<span class="badge badge-red font-bold">❌ Rejected</span>' : (b.isMissing ? '<span class="badge badge-red font-bold">⚠️ Missing</span>' : (b.isCompleted ? '<span class="badge badge-green font-bold">✅ Completed</span>' : '<span class="badge badge-purple font-bold">⚡ Active WIP</span>'))}
        </td>
        <td class="text-right font-mono font-bold" style="white-space:nowrap;">${formatNum(b.qty)} <span class="text-xs text-muted">pcs</span></td>
        <td class="text-right font-mono ${b.rejectedPcs > 0 ? 'font-bold text-danger' : 'text-muted'}" style="white-space:nowrap;">
          ${b.rejectedPcs > 0 ? `<span class="badge badge-red font-bold" style="font-size:11px;">❌ ${formatNum(b.rejectedPcs)} pcs</span>` : '<span class="text-muted">0</span>'}
        </td>
        <td class="text-right font-mono font-bold text-blue" style="font-size:13px; white-space:nowrap;">${formatNum(b.rmConsumedQty, 2)} <span class="text-xs">${b.uom}</span></td>
        <td class="text-center" style="white-space:nowrap;">
          <button type="button" class="btn btn-secondary btn-xs" onclick="event.stopPropagation(); App.showBatchGenealogy('${b.batchNo}')" title="View Full Batch Genealogy & History">
            👁️ View
          </button>
        </td>
      </tr>
    `).join('');
  }

  function setRmBatchesStageTab(key) {
    currentRmBatchesStageTab = key;
    if (!currentRmBatchesModalData) return;

    const pillsContainer = document.getElementById('rm-modal-stage-pills');
    if (pillsContainer) {
      pillsContainer.innerHTML = renderRmStageFilterPills(currentRmBatchesModalData.batches, key);
    }

    const tbody = document.getElementById('rm-batches-modal-tbody');
    if (tbody) {
      tbody.innerHTML = renderRmBatchesModalRows(currentRmBatchesModalData.batches, key, currentRmBatchesModalSearch);
    }

    const countDisplay = document.getElementById('rm-batches-modal-count-display');
    if (countDisplay) {
      const filtered = getFilteredRmBatches(currentRmBatchesModalData.batches, key, currentRmBatchesModalSearch);
      countDisplay.textContent = `Showing ${filtered.length} of ${currentRmBatchesModalData.batches.length} batches`;
    }
  }

  function filterRmBatchesModal(val) {
    currentRmBatchesModalSearch = val;
    if (!currentRmBatchesModalData) return;

    const tbody = document.getElementById('rm-batches-modal-tbody');
    if (tbody) {
      tbody.innerHTML = renderRmBatchesModalRows(currentRmBatchesModalData.batches, currentRmBatchesStageTab, val);
    }

    const countDisplay = document.getElementById('rm-batches-modal-count-display');
    if (countDisplay) {
      const filtered = getFilteredRmBatches(currentRmBatchesModalData.batches, currentRmBatchesStageTab, val);
      countDisplay.textContent = `Showing ${filtered.length} of ${currentRmBatchesModalData.batches.length} batches`;
    }
  }

  function exportRmBatchesModalCSV() {
    if (!currentRmBatchesModalData || !currentRmBatchesModalData.batches.length) {
      showToast('No batches available to export', 'warning');
      return;
    }

    const list = getFilteredRmBatches(currentRmBatchesModalData.batches, currentRmBatchesStageTab, currentRmBatchesModalSearch);
    if (!list.length) {
      showToast('No batches matching current filter to export', 'warning');
      return;
    }

    const headers = [
      '#', 'Batch No', 'Internal Batch No', 'JMREF No', 'Part No', 'Part Description',
      'Production Date', 'Source RM DC No', 'DC Date', 'RM Code', 'Material Name',
      'RM Consumed Qty', 'UOM', 'Molded Output Qty (pcs)', 'Rejected Pcs (pcs)', 'Current WIP Stage',
      'Inventory Status', 'Subcontractor / Unit'
    ];

    const rows = list.map((b, i) => [
      i + 1,
      b.batchNo,
      b.internalBatchNo || '',
      b.jmrefNo,
      b.partNo,
      b.description,
      b.productionDate,
      b.sourceRmDcNo,
      b.dcDate,
      b.sourceRmCode,
      b.rmName,
      b.rmConsumedQty.toFixed(2),
      b.uom,
      b.qty,
      b.rejectedPcs || 0,
      b.stageLabel,
      b.status === 'rejected' ? 'Rejected' : (b.isMissing ? 'Missing' : (b.isCompleted ? 'Store / FG Completed' : 'Active WIP')),
      b.subcontractor
    ]);

    const csvContent = [headers.join(','), ...rows.map(r => r.map(v => `"${String(v !== undefined && v !== null ? v : '').replace(/"/g, '""')}"`).join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const prefix = currentRmBatchesModalData.dcNo ? `DC_${currentRmBatchesModalData.dcNo}` : (currentRmBatchesModalData.rmCode ? `RM_${currentRmBatchesModalData.rmCode}` : 'RM_Dispatched');
    a.download = `${prefix}_Batches_WIP_Mapping_${new Date().toISOString().slice(0,10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast(`Exported ${list.length} batches to CSV`, 'success');
  }

  function closeRmBatchesModal() {
    const modal = document.getElementById('rm-batches-wip-modal');
    if (modal) modal.remove();
  }

  // ── Subcontractor / Supplier RM Balance Modal Subsystem ──────
  let currentSubconRmBalanceModalData = null;
  let currentSubconRmBalanceModalSearch = '';
  let currentSubconRmBalanceModalStatusFilter = 'all';

  function openSubconRmBalanceModal(rmCode = '', rmName = '', uom = '') {
    currentSubconRmBalanceModalStatusFilter = 'all';
    currentSubconRmBalanceModalSearch = '';

    const allBatches = (typeof DB !== 'undefined' && DB.Batches && DB.Batches.all) ? DB.Batches.all() : [];
    const allDcs = (typeof DB !== 'undefined' && DB.DeliveryChallans && DB.DeliveryChallans.all) ? DB.DeliveryChallans.all() : [];
    const allRms = (typeof DB !== 'undefined' && DB.RawMaterials && DB.RawMaterials.all) ? DB.RawMaterials.all() : [];
    const allRejections = (typeof DB !== 'undefined' && DB.RejectionTracker && DB.RejectionTracker.all) ? DB.RejectionTracker.all() : [];

    const cleanRm = (rmCode || '').trim().toUpperCase();

    // Fast lookup for RM UOM and names
    const rmMap = new Map();
    allRms.forEach(r => {
      const c = (r.code || r.itemCode || '').trim().toUpperCase();
      if (c) rmMap.set(c, r);
    });

    // Rejection mapping
    const rejectionByBatchId = new Map();
    const rejectionByBatchNo = new Map();
    allRejections.forEach(r => {
      const q = parseFloat(r.qty) || 0;
      if (r.batchId) rejectionByBatchId.set(r.batchId, (rejectionByBatchId.get(r.batchId) || 0) + q);
      if (r.batchNo) {
        const bNo = String(r.batchNo).trim().toUpperCase();
        rejectionByBatchNo.set(bNo, (rejectionByBatchNo.get(bNo) || 0) + q);
      }
    });

    // Map DC batches and consumptions
    const dcConsumedMap = {};
    const dcBatchesMap = new Map();
    allBatches.forEach(b => {
      if (!b || !b.batchNo || b.status === 'missing') return;
      const bDc = (b.sourceRmDcNo || '').trim().toUpperCase();
      if (bDc) {
        let list = dcBatchesMap.get(bDc);
        if (!list) { list = []; dcBatchesMap.set(bDc, list); }
        list.push(b);

        const bRm = (b.sourceRmCode || '').trim().toUpperCase();
        if (bRm && b.rmConsumedQty) {
          const key = `${bDc}|${bRm}`;
          dcConsumedMap[key] = (dcConsumedMap[key] || 0) + (parseFloat(b.rmConsumedQty) || 0);
        }
      }
    });

    // Filter relevant Delivery Challans
    const candidateDcs = allDcs.filter(dc => dc.type === 'rm-processing' || (dc.rmItems && dc.rmItems.length > 0));
    const today = new Date();
    const lineItems = [];

    candidateDcs.forEach(dc => {
      const subName = dc.vendorName || dc.vendorId || 'Subcontractor / Supplier';
      const dcNo = dc.dcNo || '—';
      const dcDate = dc.date || (dc.createdAt ? dc.createdAt.slice(0, 10) : '—');
      const vehicleNo = dc.vehicleNo || '—';

      (dc.rmItems || []).forEach(it => {
        const itemCode = (it.itemCode || '').trim().toUpperCase();
        if (!itemCode) return;

        // If specific RM code is requested, filter
        if (cleanRm && itemCode !== cleanRm) return;

        const rmObj = rmMap.get(itemCode) || {};
        const itemName = it.name || it.description || rmObj.name || (itemCode + ' Material');
        const itemUom = it.uom || rmObj.uom || uom || getRmUom(itemCode);
        const sentQty = parseFloat(it.qty) || 0;

        const dcKey = dcNo.trim().toUpperCase();
        const consKey = `${dcKey}|${itemCode}`;
        const consumedQty = dcConsumedMap[consKey] || 0;
        const balanceQty = Math.max(0, sentQty - consumedQty);
        const rate = parseFloat(it.rate) || parseFloat(rmObj.unitPrice || rmObj.rate) || 0;
        const holdingVal = balanceQty * rate;

        let ageDays = 0;
        if (dcDate && dcDate !== '—') {
          const d = new Date(dcDate);
          if (!isNaN(d.getTime())) {
            ageDays = Math.max(0, Math.floor((today - d) / 86400000));
          }
        }

        // Get batches created from this DC and item
        const allDcBatches = dcBatchesMap.get(dcKey) || [];
        const dcBatches = allDcBatches.filter(b => (b.sourceRmCode || '').trim().toUpperCase() === itemCode || (!b.sourceRmCode && cleanRm));
        const wipCount = dcBatches.filter(b => b.status === 'active' && b.currentStage !== 'store').length;
        const completedCount = dcBatches.filter(b => b.status === 'completed' || b.currentStage === 'store').length;
        
        let dcRejectedPcs = 0;
        dcBatches.forEach(b => {
          const rej = rejectionByBatchId.get(b.id) || rejectionByBatchNo.get((b.batchNo || '').trim().toUpperCase()) || (b.status === 'rejected' ? (parseFloat(b.initialQty || b.qty) || 0) : 0);
          dcRejectedPcs += rej;
        });

        let statusKey = 'open';
        let statusBadge = '<span class="badge badge-blue font-bold">🔵 Active Holding</span>';
        let statusText = 'Active Holding';
        if (balanceQty <= 0.001) {
          statusKey = 'closed';
          statusBadge = '<span class="badge badge-green font-bold">✅ Reconciled</span>';
          statusText = 'Fully Consumed';
        } else if (consumedQty > 0) {
          statusKey = 'partial';
          statusBadge = '<span class="badge badge-amber font-bold">🔄 Partial Balance</span>';
          statusText = 'Partially Consumed';
        }

        lineItems.push({
          dcNo,
          dcDate,
          subName,
          vehicleNo,
          itemCode,
          itemName,
          uom: itemUom,
          sentQty,
          consumedQty,
          balanceQty,
          rate,
          holdingVal,
          ageDays,
          statusKey,
          statusBadge,
          statusText,
          dcBatchesCount: dcBatches.length,
          wipCount,
          completedCount,
          rejectedPcs: dcRejectedPcs
        });
      });
    });

    // Sort by DC Date desc
    lineItems.sort((a,b) => (b.dcDate).localeCompare(a.dcDate));

    currentSubconRmBalanceModalData = {
      rmCode: cleanRm,
      rmName: rmName,
      uom: uom,
      items: lineItems
    };

    // Calculate aggregated metrics
    const totalDispatched = lineItems.reduce((acc, it) => acc + it.sentQty, 0);
    const totalConsumed = lineItems.reduce((acc, it) => acc + it.consumedQty, 0);
    const totalBalance = lineItems.reduce((acc, it) => acc + it.balanceQty, 0);
    const totalValue = lineItems.reduce((acc, it) => acc + it.holdingVal, 0);
    const activeDcsCount = lineItems.filter(it => it.balanceQty > 0.001).length;
    const totalBatchesProduced = lineItems.reduce((acc, it) => acc + it.dcBatchesCount, 0);
    const totalRejectedPcs = lineItems.reduce((acc, it) => acc + it.rejectedPcs, 0);
    const primaryUom = uom || (lineItems.length > 0 ? lineItems[0].uom : 'pcs');

    // Remove existing modal if any
    const existing = document.getElementById('subcon-rm-balance-modal');
    if (existing) existing.remove();

    let contextSubtitle = 'Delivery Challans & Material Holding Breakdown across all Subcontractors / Suppliers';
    if (cleanRm) {
      contextSubtitle = `Raw Material: <strong class="text-teal font-mono">${cleanRm}</strong> ${rmName ? '&bull; <strong>' + escapeHtmlText(rmName) + '</strong>' : ''} &bull; UOM: <strong class="text-purple">${primaryUom}</strong>`;
    }

    const modal = document.createElement('div');
    modal.className = 'modal-overlay';
    modal.id = 'subcon-rm-balance-modal';
    modal.style.zIndex = '2150';
    modal.onclick = function(e) { if (e.target === modal) closeSubconRmBalanceModal(); };

    modal.innerHTML = `
      <div class="modal modal-lg" style="max-width: 1240px; width: 95%; max-height: 92vh; border-radius: 16px; display: flex; flex-direction: column; overflow: hidden; box-shadow: 0 25px 50px -12px rgba(0,0,0,0.35);">
        <!-- Modal Header -->
        <div class="modal-header flex items-center justify-between" style="padding: 16px 20px; border-bottom: 1px solid var(--border-color); background: var(--bg-card); flex-shrink: 0;">
          <div>
            <h3 style="margin:0; font-size: 17px; font-weight: 700; display:flex; align-items:center; gap:8px;">
              <span>🏢</span>
              <span>Subcontractor / Supplier RM Holding Balance & Delivery Challans</span>
              <span class="badge badge-amber font-mono" style="font-size:12px;">${lineItems.length} Challans</span>
            </h3>
            <p class="text-xs text-muted mt-1" style="margin:0;">${contextSubtitle}</p>
          </div>
          <button class="btn btn-secondary btn-sm" onclick="ReportsModule.closeSubconRmBalanceModal()" style="border-radius:50%; width:32px; height:32px; padding:0; display:flex; align-items:center; justify-content:center; font-size:16px;">✕</button>
        </div>

        <!-- Modal Body Container -->
        <div style="padding: 16px 20px; overflow-y: auto; flex: 1; display: flex; flex-direction: column; gap: 14px;">
          <!-- KPI Summary Strip -->
          <div class="stats-grid" style="grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; margin: 0;">
            <div class="stat-card blue" style="padding: 12px 14px;">
              <div class="stat-label">Total Dispatched</div>
              <div class="stat-value blue" style="font-size: 20px;">${formatNum(totalDispatched, 2)} <span style="font-size:12px;">${primaryUom}</span></div>
              <div class="text-xs text-muted mt-1">Across ${lineItems.length} Challan Items</div>
            </div>
            <div class="stat-card teal" style="padding: 12px 14px;">
              <div class="stat-label">Material Consumed</div>
              <div class="stat-value teal" style="font-size: 20px;">${formatNum(totalConsumed, 2)} <span style="font-size:12px;">${primaryUom}</span></div>
              <div class="text-xs text-success font-semibold mt-1">Consumed in Batches</div>
            </div>
            <div class="stat-card amber" style="padding: 12px 14px;">
              <div class="stat-label">Live Subcon Balance</div>
              <div class="stat-value amber" style="font-size: 20px;">${formatNum(totalBalance, 2)} <span style="font-size:12px;">${primaryUom}</span></div>
              <div class="text-xs font-semibold mt-1" style="color:var(--accent-amber);">⚡ Under-Process Holding</div>
            </div>
            <div class="stat-card purple" style="padding: 12px 14px;">
              <div class="stat-label">Active Holding DCs</div>
              <div class="stat-value purple" style="font-size: 20px;">${formatNum(activeDcsCount)}</div>
              <div class="text-xs font-semibold mt-1" style="color:var(--accent-purple);">Balance > 0</div>
            </div>
            <div class="stat-card green" style="padding: 12px 14px; cursor:pointer;" onclick="ReportsModule.openRmBatchesModal('${cleanRm}', '', '', 'all')" title="Click to view Batches & WIP Mapping">
              <div class="stat-label">Batches Produced ↗</div>
              <div class="stat-value green" style="font-size: 20px;">${formatNum(totalBatchesProduced)}</div>
              <div class="text-xs text-success font-semibold mt-1">Click to view WIP Mapping</div>
            </div>
            <div class="stat-card red" style="padding: 12px 14px;">
              <div class="stat-label">Rejected Pieces</div>
              <div class="stat-value red" style="font-size: 20px;">${formatNum(totalRejectedPcs)}</div>
              <div class="text-xs text-danger font-semibold mt-1">${totalRejectedPcs > 0 ? '❌ Scrapped in Processing' : '0 Rejections'}</div>
            </div>
          </div>

          <!-- Controls Bar: Filter Pills & Search -->
          <div class="flex flex-wrap items-center justify-between gap-3 p-2 rounded-lg" style="background:var(--bg-card); border:1px solid var(--border-color); border-radius:8px;">
            <!-- Status Filter Pills -->
            <div class="flex flex-wrap gap-1" id="subcon-balance-filter-pills">
              ${renderSubconBalanceFilterPills(lineItems, currentSubconRmBalanceModalStatusFilter)}
            </div>

            <!-- Search & Actions -->
            <div class="flex items-center gap-2">
              <div class="relative" style="min-width: 250px;">
                <input type="text" id="subcon-rm-balance-search" class="form-input" placeholder="🔍 Search DC No, Subcontractor, RM Code..." 
                  style="padding: 6px 12px; font-size: 12.5px; border-radius: 6px;"
                  value="${escapeHtmlText(currentSubconRmBalanceModalSearch)}"
                  oninput="ReportsModule.filterSubconRmBalanceModal(this.value)">
              </div>
              <button class="btn btn-secondary btn-sm" onclick="ReportsModule.exportSubconRmBalanceCSV()" title="Export Subcontractor RM Balance to CSV" style="white-space:nowrap; display:flex; align-items:center; gap:5px;">
                <span>📥</span> <span>Export CSV</span>
              </button>
            </div>
          </div>

          <!-- Subcontractor DC Balance Table -->
          <div class="table-wrap" style="border: 1px solid var(--border-color); border-radius: 8px; max-height: 480px; overflow-y: auto;">
            <table class="data-table" style="margin: 0;">
              <thead style="position: sticky; top: 0; background: var(--bg-card); z-index: 2;">
                <tr>
                  <th style="width: 40px;">#</th>
                  <th>DC No</th>
                  <th>DC Date</th>
                  <th>Subcontractor / Supplier</th>
                  <th>Vehicle No</th>
                  <th>RM Item Code & Description</th>
                  <th class="text-right">Dispatched Qty</th>
                  <th class="text-right">Consumed Qty</th>
                  <th class="text-right">Holding Balance</th>
                  <th class="text-right">Age (Days)</th>
                  <th class="text-center">Batches Created</th>
                  <th class="text-center">Status</th>
                  <th class="text-center" style="width: 90px;">Action</th>
                </tr>
              </thead>
              <tbody id="subcon-rm-balance-tbody">
                ${renderSubconRmBalanceModalRows(lineItems, currentSubconRmBalanceModalStatusFilter, currentSubconRmBalanceModalSearch)}
              </tbody>
            </table>
          </div>
        </div>

        <!-- Modal Footer -->
        <div class="modal-footer flex items-center justify-between" style="padding: 12px 20px; border-top: 1px solid var(--border-color); background: var(--bg-card); flex-shrink: 0;">
          <div class="text-xs text-muted" id="subcon-rm-balance-count-display">
            Showing ${getFilteredSubconBalanceItems(lineItems, currentSubconRmBalanceModalStatusFilter, currentSubconRmBalanceModalSearch).length} of ${lineItems.length} Challan items
          </div>
          <div class="flex gap-2">
            <button class="btn btn-secondary btn-sm" onclick="ReportsModule.closeSubconRmBalanceModal()">Close</button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
  }

  function renderSubconBalanceFilterPills(items, activeStatus) {
    const tabs = [
      { key: 'all', label: 'All Challans', count: items.length },
      { key: 'holding', label: '🔵 Active Holding (>0)', count: items.filter(r => r.balanceQty > 0.001).length },
      { key: 'closed', label: '✅ Fully Reconciled', count: items.filter(r => r.balanceQty <= 0.001).length }
    ];

    return tabs.map(t => `
      <button type="button" class="btn btn-xs ${activeStatus === t.key ? 'btn-primary font-bold' : 'btn-secondary'}" 
        style="border-radius: 6px; font-size: 11.5px; padding: 4px 8px; display: inline-flex; align-items: center; gap: 4px;"
        onclick="ReportsModule.setSubconRmBalanceStatusFilter('${t.key}')">
        <span>${t.label}</span>
        <span class="badge ${activeStatus === t.key ? 'badge-blue' : 'badge-gray'}" style="font-size: 10px; padding: 1px 5px;">${t.count}</span>
      </button>
    `).join('');
  }

  function getFilteredSubconBalanceItems(items, statusFilter, searchVal) {
    let filtered = items;

    if (statusFilter === 'holding') {
      filtered = filtered.filter(r => r.balanceQty > 0.001);
    } else if (statusFilter === 'closed') {
      filtered = filtered.filter(r => r.balanceQty <= 0.001);
    }

    if (searchVal && searchVal.trim()) {
      const q = searchVal.trim().toLowerCase();
      filtered = filtered.filter(r =>
        (r.dcNo && r.dcNo.toLowerCase().includes(q)) ||
        (r.subName && r.subName.toLowerCase().includes(q)) ||
        (r.itemCode && r.itemCode.toLowerCase().includes(q)) ||
        (r.itemName && r.itemName.toLowerCase().includes(q)) ||
        (r.vehicleNo && r.vehicleNo.toLowerCase().includes(q)) ||
        (r.statusText && r.statusText.toLowerCase().includes(q))
      );
    }

    return filtered;
  }

  function renderSubconRmBalanceModalRows(items, statusFilter, searchVal) {
    const list = getFilteredSubconBalanceItems(items, statusFilter, searchVal);

    if (!list.length) {
      return `
        <tr>
          <td colspan="13" class="text-center p-6 text-muted">
            <div style="font-size:24px; margin-bottom:6px;">🔍</div>
            <div class="font-bold">No Delivery Challans found matching the selected filter.</div>
            <div class="text-xs text-muted mt-1">Try switching filters or clearing the search text.</div>
          </td>
        </tr>
      `;
    }

    return list.map((r, idx) => `
      <tr>
        <td class="text-xs text-muted font-mono" style="width: 40px;">${idx + 1}</td>
        <td class="font-mono font-bold text-teal" style="white-space:nowrap;">
          <button type="button" class="btn btn-xs badge badge-teal" style="cursor:pointer; border:none; padding:3px 7px; font-size:11.5px;"
            onclick="ReportsModule.openRmBatchesModal('${r.itemCode}', '${r.subName.replace(/'/g, "\\'")}', '${r.dcNo}', 'all')"
            title="View all batches created from DC ${r.dcNo}">
            🚚 ${r.dcNo}
          </button>
        </td>
        <td class="text-xs font-mono" style="white-space:nowrap;">${r.dcDate}</td>
        <td>
          <div class="font-semibold text-blue" style="font-size:12.5px;">${escapeHtmlText(r.subName)}</div>
        </td>
        <td class="text-xs font-mono text-muted" style="white-space:nowrap;">${r.vehicleNo}</td>
        <td>
          <div class="font-semibold" style="font-size:12.5px;">
            <span class="badge badge-purple font-mono" style="font-size:11px;">${r.itemCode}</span>
            <span class="ml-1">${escapeHtmlText(r.itemName)}</span>
          </div>
        </td>
        <td class="text-right font-mono font-bold text-muted" style="white-space:nowrap;">
          ${formatNum(r.sentQty, 2)} <span class="text-xs">${r.uom}</span>
        </td>
        <td class="text-right font-mono font-bold text-blue" style="white-space:nowrap;">
          ${formatNum(r.consumedQty, 2)} <span class="text-xs">${r.uom}</span>
        </td>
        <td class="text-right font-mono font-bold ${r.balanceQty > 0.001 ? 'text-amber' : 'text-success'}" style="font-size:13px; white-space:nowrap;">
          ${formatNum(r.balanceQty, 2)} <span class="text-xs">${r.uom}</span>
        </td>
        <td class="text-right font-mono" style="white-space:nowrap;">
          ${r.ageDays > 30 ? `<span class="badge badge-amber font-bold">${r.ageDays} d</span>` : `${r.ageDays} d`}
        </td>
        <td class="text-center" style="white-space:nowrap;">
          ${r.dcBatchesCount > 0 ? `
            <button type="button" class="btn btn-xs badge badge-purple" style="cursor:pointer; border:none; padding:2px 6px; font-size:11px;"
              onclick="ReportsModule.openRmBatchesModal('${r.itemCode}', '${r.subName.replace(/'/g, "\\'")}', '${r.dcNo}', 'all')"
              title="Click to view ${r.dcBatchesCount} batches in WIP modal">
              ⚡ ${r.dcBatchesCount} Batches
            </button>
            ${r.rejectedPcs > 0 ? `<div class="mt-0.5"><span class="badge badge-red font-bold" style="font-size:10px;">❌ ${formatNum(r.rejectedPcs)} rej</span></div>` : ''}
          ` : '<span class="text-muted text-xs">—</span>'}
        </td>
        <td class="text-center" style="white-space:nowrap;">${r.statusBadge}</td>
        <td class="text-center" style="white-space:nowrap;">
          <button type="button" class="btn btn-secondary btn-xs" 
            onclick="ReportsModule.openRmBatchesModal('${r.itemCode}', '${r.subName.replace(/'/g, "\\'")}', '${r.dcNo}', 'all')"
            title="View Batches & WIP Mapping for DC ${r.dcNo}">
            ⚡ Batches
          </button>
        </td>
      </tr>
    `).join('');
  }

  function setSubconRmBalanceStatusFilter(key) {
    currentSubconRmBalanceModalStatusFilter = key;
    if (!currentSubconRmBalanceModalData) return;

    const pillsContainer = document.getElementById('subcon-balance-filter-pills');
    if (pillsContainer) {
      pillsContainer.innerHTML = renderSubconBalanceFilterPills(currentSubconRmBalanceModalData.items, key);
    }

    const tbody = document.getElementById('subcon-rm-balance-tbody');
    if (tbody) {
      tbody.innerHTML = renderSubconRmBalanceModalRows(currentSubconRmBalanceModalData.items, key, currentSubconRmBalanceModalSearch);
    }

    const countDisplay = document.getElementById('subcon-rm-balance-count-display');
    if (countDisplay) {
      const filtered = getFilteredSubconBalanceItems(currentSubconRmBalanceModalData.items, key, currentSubconRmBalanceModalSearch);
      countDisplay.textContent = `Showing ${filtered.length} of ${currentSubconRmBalanceModalData.items.length} Challan items`;
    }
  }

  function filterSubconRmBalanceModal(val) {
    currentSubconRmBalanceModalSearch = val;
    if (!currentSubconRmBalanceModalData) return;

    const tbody = document.getElementById('subcon-rm-balance-tbody');
    if (tbody) {
      tbody.innerHTML = renderSubconRmBalanceModalRows(currentSubconRmBalanceModalData.items, currentSubconRmBalanceModalStatusFilter, val);
    }

    const countDisplay = document.getElementById('subcon-rm-balance-count-display');
    if (countDisplay) {
      const filtered = getFilteredSubconBalanceItems(currentSubconRmBalanceModalData.items, currentSubconRmBalanceModalStatusFilter, val);
      countDisplay.textContent = `Showing ${filtered.length} of ${currentSubconRmBalanceModalData.items.length} Challan items`;
    }
  }

  function exportSubconRmBalanceCSV() {
    if (!currentSubconRmBalanceModalData || !currentSubconRmBalanceModalData.items.length) {
      showToast('No challan items available to export', 'warning');
      return;
    }

    const list = getFilteredSubconBalanceItems(currentSubconRmBalanceModalData.items, currentSubconRmBalanceModalStatusFilter, currentSubconRmBalanceModalSearch);
    if (!list.length) {
      showToast('No challans matching current filter to export', 'warning');
      return;
    }

    const headers = [
      '#', 'DC No', 'DC Date', 'Subcontractor / Supplier', 'Vehicle No',
      'RM Item Code', 'Material Name', 'Dispatched Qty', 'Consumed Qty',
      'Holding Balance at Subcontractor', 'UOM', 'Rate (₹)', 'Holding Value (₹)',
      'Age (Days)', 'Batches Molded', 'Rejected Pcs', 'Status'
    ];

    const rows = list.map((r, i) => [
      i + 1,
      r.dcNo,
      r.dcDate,
      r.subName,
      r.vehicleNo,
      r.itemCode,
      r.itemName,
      r.sentQty.toFixed(2),
      r.consumedQty.toFixed(2),
      r.balanceQty.toFixed(2),
      r.uom,
      r.rate > 0 ? r.rate.toFixed(2) : '—',
      r.holdingVal > 0 ? r.holdingVal.toFixed(2) : '0.00',
      r.ageDays,
      r.dcBatchesCount,
      r.rejectedPcs,
      r.statusText
    ]);

    const csvContent = [headers.join(','), ...rows.map(row => row.map(v => `"${String(v !== undefined && v !== null ? v : '').replace(/"/g, '""')}"`).join(','))].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const prefix = currentSubconRmBalanceModalData.rmCode ? `Subcon_Balance_RM_${currentSubconRmBalanceModalData.rmCode}` : 'Subcontractor_RM_Balance';
    a.download = `${prefix}_${new Date().toISOString().slice(0,10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast(`Exported ${list.length} Challan items to CSV`, 'success');
  }

  function closeSubconRmBalanceModal() {
    const modal = document.getElementById('subcon-rm-balance-modal');
    if (modal) modal.remove();
  }


  const savedFilters = {};
  const savedResults = {};

  // ── Collect Filters ────────────────────────────────────────
  function collectFilters() {
    const g = id => (document.getElementById(id) || {}).value || '';
    return {
      from: g('rpt-from'), to: g('rpt-to'),
      jmref: g('rpt-jmref') || g('rpt-partno'),
      partNo: g('rpt-partno'),
      operatorId: g('rpt-operator'),
      rejectionRate: g('rpt-rejection-rate'),
      reprocessDestination: g('rpt-reprocess-dest'),
      childStatus: g('rpt-reprocess-child-status'),
      pendingStage: g('rpt-pending-stage'),
      pendingTimeframe: g('rpt-pending-timeframe'),
      prodType: g('rpt-prod-type'),
      subcontractorId: g('rpt-subcontractor'),
      vendorId: g('rpt-vendor'),
      auditSessionId: g('rpt-audit-session'),
      auditStatus: g('rpt-audit-status'),
      auditBatchStatus: g('rpt-audit-batch-status'),
      status: g('rpt-status'),
      excludeAdmin: g('rpt-exclude-admin'),
      cftWip: g('rpt-cft-wip'),
      plDeviation: g('rpt-pl-deviation'),
      plMould: g('rpt-pl-mould'),
      plReprocess: g('rpt-pl-reprocess'),
      plStatus: g('rpt-pl-status'),
      rmCode: g('rpt-rm-code'),
      rmCategory: g('rpt-rm-category'),
      rmStockStatus: g('rpt-rm-stock-status'),
      supplierName: g('rpt-supplier'),
      dcStatus: g('rpt-dc-status'),
      txType: g('rpt-tx-type'),
    };
  }

  function restoreSavedFilters(reportKey) {
    const saved = savedFilters[reportKey];
    if (!saved) return;

    const setVal = (id, val) => {
      const el = document.getElementById(id);
      if (el && val !== undefined && val !== null && val !== '') el.value = val;
    };

    setVal('rpt-from', saved.from);
    setVal('rpt-to', saved.to);
    setVal('rpt-jmref', saved.jmref);
    setVal('rpt-partno', saved.partNo);
    setVal('rpt-operator', saved.operatorId);
    setVal('rpt-rejection-rate', saved.rejectionRate);
    setVal('rpt-reprocess-dest', saved.reprocessDestination);
    setVal('rpt-reprocess-child-status', saved.childStatus);
    setVal('rpt-pending-stage', saved.pendingStage);
    setVal('rpt-pending-timeframe', saved.pendingTimeframe);
    setVal('rpt-prod-type', saved.prodType);
    setVal('rpt-subcontractor', saved.subcontractorId);
    setVal('rpt-vendor', saved.vendorId);
    setVal('rpt-audit-session', saved.auditSessionId);
    setVal('rpt-audit-status', saved.auditStatus);
    setVal('rpt-audit-batch-status', saved.auditBatchStatus);
    setVal('rpt-status', saved.status);
    setVal('rpt-exclude-admin', saved.excludeAdmin);
    setVal('rpt-cft-wip', saved.cftWip);
    setVal('rpt-pl-deviation', saved.plDeviation);
    setVal('rpt-pl-mould', saved.plMould);
    setVal('rpt-pl-reprocess', saved.plReprocess);
    setVal('rpt-pl-status', saved.plStatus);
    setVal('rpt-rm-code', saved.rmCode);
    setVal('rpt-rm-category', saved.rmCategory);
    setVal('rpt-rm-stock-status', saved.rmStockStatus);
    setVal('rpt-supplier', saved.supplierName);
    setVal('rpt-dc-status', saved.dcStatus);
    setVal('rpt-tx-type', saved.txType);
  }

  function restoreSavedResult(reportKey) {
    const saved = savedResults[reportKey];
    if (!saved || !saved.result) return false;

    const output = document.getElementById('report-output');
    if (!output) return false;

    const result = saved.result;
    const filters = saved.filters || {};

    if (typeof result === 'string') {
      output.innerHTML = result;
      return true;
    }

    output.dataset.headers   = JSON.stringify(result.headers || []);
    output.dataset.rows      = JSON.stringify(result.dataRows || []);
    output.dataset.filters   = JSON.stringify(filters || {});
    output.dataset.reportKey = reportKey;

    paginateReportTables(output, result.html);

    if (result.onRender) {
      setTimeout(() => result.onRender(), 50);
    }
    return true;
  }

  // ── Run Report (Instant Generation & Background Sync) ─────
  async function runReport(reportKey) {
    const filters = collectFilters();
    savedFilters[reportKey] = filters;

    // Pull required historical data & batches on-demand before rendering
    const runBtn = document.getElementById('rpt-run-btn');
    const oldBtnText = runBtn ? runBtn.innerHTML : '';
    if (runBtn) {
      runBtn.disabled = true;
      runBtn.innerHTML = '⏳ Loading...';
    }

    try {
      if (typeof DB !== 'undefined' && DB.fetchHistoricalForReport) {
        await DB.fetchHistoricalForReport({
          from: filters.from,
          to: filters.to,
          jmref: filters.jmref,
          reportKey
        });
      }
    } catch (e) {
      console.warn('[Reports] Historical fetch error:', e);
    } finally {
      if (runBtn) {
        runBtn.disabled = false;
        runBtn.innerHTML = oldBtnText;
      }
    }

    let result;

    switch(reportKey) {
      case 'reprocess':  result = renderReprocess(filters); break;
      case 'inventory':  result = renderInventory(filters); break;
      case 'store-stock':result = renderStoreStock(filters); break;
      case 'store-aging': result = renderStoreAging(filters); break;
      case 'daily-summary': result = renderDailySummary(filters); break;
      case 'sales':      result = renderSales(filters); break;
      case 'production': result = renderProduction(filters); break;
      case 'cryogenic':  result = renderStageLoss('cryogenic', filters); break;
      case 'deflashing': result = renderStageLoss('deflashing', filters); break;
      case 'trimming':   result = renderStageLoss('trimming', filters, ['Vendor']); break;
      case 'post-curing':result = renderStageLoss('post-curing', filters); break;
      case 'waiting-visual':result = renderWaitingVisualReport(filters); break;
      case 'visual':     result = renderStageLoss('visual', filters, ['Inspector', 'Reprocess Qty']); break;
      case 'gauge':      result = renderStageLoss('gauge', filters); break;
      case 'quality':    result = renderQualityFinalReport(filters); break;
      case 'rejected':   result = renderRejected(filters); break;
      case 'recheck':    result = renderRecheck(filters); break;
      case 'slob':       result = renderSlob(filters); break;
      case 'aging':      result = renderAging(filters); break;
      case 'pending-batches': result = renderPendingBatches(filters); break;
      case 'sub-pending':     result = renderSubPending(filters); break;
      case 'sub-batches':     result = renderSubBatchesReport(filters); break;
      case 'sub-performance': result = renderSubPerformance(filters); break;
      case 'qty-gain':        result = renderQtyGainReport(filters); break;
      case 'qty-loss':        result = renderQtyLossReport(filters); break;
      case 'op-efficiency':   result = renderOpEfficiency(filters); break;
      case 'mould-lifecycle': result = renderMouldLifecycle(filters); break;
      case 'cycle-time':      result = renderCycleTime(filters); break;
      case 'wip-valuation':   result = renderWipValuation(filters); break;
      case 'sub-vs-inhouse':  result = renderSubVsInhouse(filters); break;
      case 'analytics':       result = renderAnalytics(filters); break;
      case 'stock-audit':     result = renderStockAuditReport(filters); break;
      case 'audit-missing-batches': result = renderAuditMissingCrossSessionReport(filters); break;
      case 'cryo-deflash-trim': result = renderCryoDeflashTrimReport(filters); break;
      case 'process-leakage': result = renderProcessLeakageReport(filters); break;
      case 'rm-inventory':        result = renderRmInventory(filters); break;
      case 'rm-sub-balance':      result = renderRmSubBalance(filters); break;
      case 'rm-consumption':      result = renderRmConsumption(filters); break;
      case 'rm-inward-register':  result = renderRmInwardRegister(filters); break;
      case 'rm-stock-ledger':     result = renderRmStockLedger(filters); break;
      case 'batch-genealogy':     result = renderBatchGenealogyReport(filters); break;
      default: result = emptyState('Unknown report');
    }

    // Save generated result in memory for instant restoration
    savedResults[reportKey] = {
      result,
      filters,
      timestamp: new Date().toISOString()
    };

    const output = document.getElementById('report-output');
    if (!output) return;

    if (typeof result === 'string') {
      output.innerHTML = result;
      return;
    }
    
    // Store for export
    output.dataset.headers   = JSON.stringify(result.headers || []);
    output.dataset.rows      = JSON.stringify(result.dataRows || []);
    output.dataset.filters   = JSON.stringify(filters || {});
    output.dataset.reportKey = reportKey;

    // Paginate table rows dynamically if they exceed 50 entries
    paginateReportTables(output, result.html);

    if (result.onRender) {
      setTimeout(() => result.onRender(), 50);
    }
  }

  // ── Report Functional Groups ──────────────────────────────
  const REPORT_GROUPS = [
    { id:'inv_stock',      label:'Inventory & Stock Management', icon:'📦', color:'#10b981', desc:'Finished goods, live WIP inventory, Store stock valuation, FIFO aging, pending batches, and SLOB analysis' },
    { id:'prod_ops',       label:'Production & Operations',      icon:'🏭', color:'#3b82f6', desc:'Daily output, cycle times, bottleneck tracking, operator yield, mould lifts, and process routes' },
    { id:'quality_loss',   label:'Quality, Inspection & Process Loss', icon:'⭐', color:'#f59e0b', desc:'Quality Final evaluations, visual/gauge inspections, reprocess logs, and stage scrap tracking' },
    { id:'subcontractor',  label:'Subcontractor & Vendor Intelligence', icon:'🏢', color:'#8b5cf6', desc:'Subcontractor vs. in-house comparison, vendor performance scorecards, and pending WIP' },
    { id:'raw_material',   label:'Raw Material (RM) Tracking',    icon:'🧪', color:'#ec4899', desc:'3-State physical vs under-process stock, subcontractor holding, GRN register, and running ledger' },
    { id:'stock_audit',    label:'Physical Stock Taking & Audit', icon:'🛡️', color:'#ef4444', desc:'Monthly physical stock count reconciliation, variance tracking, and missing batches cross-audit' },
    { id:'sales_analytics',label:'Sales & Executive Analytics',   icon:'📈', color:'#06b6d4', desc:'Customer sales dispatches, revenue, and visual analytics dashboards' },
  ];

  // ── Report Configs ─────────────────────────────────────────
  const REPORTS = [
    // ── Inventory & Stock Management (8) ──
    { key:'inventory', module:'report_inventory', group:'inv_stock', label:'📦 Inventory Report', desc:'Current quantity per part at each stage (WIP & Store)' },
    { key:'store-stock', module:'report_store_stock', group:'inv_stock', label:'🏪 Store Stock Report', desc:'Finished Goods inventory available in Store with batch breakdown and valuation' },
    { key:'store-aging', module:'report_store_aging', group:'inv_stock', label:'⏳ Finished-Goods FIFO Aging Report', desc:'Available stock batches in the Store with FIFO-calculated remaining quantities and age' },
    { key:'wip-valuation', module:'report_wip_valuation', group:'inv_stock', label:'💰 WIP Inventory Valuation', desc:'Financial valuation of live inventory based on part sale prices' },
    { key:'aging', module:'report_aging', group:'inv_stock', label:'⏳ Aging WIP Report (> 1 Week)', desc:'Active batches sitting in the same stage for more than 7 days' },
    { key:'pending-batches', module:'report_pending_batches', group:'inv_stock', label:'⏳ Pending Batch Report', desc:'Pending batches filtered by stage and timeframe from date Received' },
    { key:'waiting-visual', module:'report_waiting_visual', group:'inv_stock', label:'⏳ Waiting for Visual Report', desc:'Rack allocation and location details' },
    { key:'slob', module:'report_slob', group:'inv_stock', label:'📉 SLOB Report', desc:'Slow-moving and Obsolete inventory aging analysis' },

    // ── Production & Operations (7) ──
    { key:'production', module:'report_production', group:'prod_ops', label:'🏭 Production Report', desc:'Operator-wise and JMREF-wise production output' },
    { key:'daily-summary', module:'report_daily_summary', group:'prod_ops', label:'📊 Daily Production & Scrap Summary', desc:'Daily overview of total pieces molded, completed, reprocessed, and scrap rates across all stages' },
    { key:'cycle-time', module:'report_cycle_time', group:'prod_ops', label:'⏳ Production Cycle Time & Bottlenecks', desc:'Average hours/days batches spend at each process stage' },
    { key:'op-efficiency', module:'report_op_efficiency', group:'prod_ops', label:'👷 Operator & Inspector Efficiency', desc:'Operator-wise and Inspector-wise output, yield, and defect rates' },
    { key:'mould-lifecycle', module:'report_mould_lifecycle', group:'prod_ops', label:'⚙️ Mould Lifecycle & Performance', desc:'Accumulative lift count, output yield, and maintenance alert status per mould' },
    { key:'cryo-deflash-trim', module:'report_cryo_deflash_trim', group:'prod_ops', label:'❄️🔧✂️ 3-Stage Process (Cryo, De-Flash & Trim)', desc:'JMREFs that undergo all three processes with live WIP & scrap tracking' },
    { key:'process-leakage', module:'report_process_leakage', group:'prod_ops', label:'🔀 JMREF & Mould Process Leakage Report', desc:'Identify JMREFs and Moulds where batches follow inconsistent finishing processes to detect SOP bypass' },
    { key:'batch-genealogy', module:'report_batch_genealogy', group:'prod_ops', label:'🧬 Batch Genealogy & Traceability Report', desc:'Complete batch family lineage, split sub-batches, reprocess trails, and end-to-end stage movement history' },

    // ── Quality, Inspection & Process Loss (12) ──
    { key:'quality', module:'report_quality', group:'quality_loss', label:'⭐ Quality Final (QC) Report', desc:'Detailed evaluation outcomes, pass rate, rework history, and scrap loss at Quality Final inspection stage' },
    { key:'visual', module:'report_visual', group:'quality_loss', label:'👁️ Visual Inspection Report', desc:'Inspector-wise loss and inspection records' },
    { key:'gauge', module:'report_gauge', group:'quality_loss', label:'📏 Gauge Inspection Report', desc:'Loss during gauge inspection' },
    { key:'rejected', module:'report_rejected', group:'quality_loss', label:'🚫 Rejected Batch Report', desc:'All batches rejected due to quality issues' },
    { key:'recheck', module:'report_recheck', group:'quality_loss', label:'🔄 Quality Final Recheck', desc:'Date-wise and operator-wise recheck tracking' },
    { key:'reprocess', module:'report_reprocess', group:'quality_loss', label:'🔄 Reprocessed Items Report', desc:'Chronological list of all batches and quantities sent for reprocessing' },
    { key:'qty-loss', module:'report_qty_loss', group:'quality_loss', label:'📉 Whole Batch Loss & Scrap Report', desc:'Cumulative quantity loss and scrap rate per batch from production to completion' },
    { key:'qty-gain', module:'report_qty_gain', group:'quality_loss', label:'📈 Quantity Gain Report', desc:'Stages where the batch output quantity was greater than the input quantity' },
    { key:'cryogenic', module:'report_cryogenic', group:'quality_loss', label:'❄️ Cryogenic Loss Report', desc:'Loss during cryogenic processing' },
    { key:'deflashing', module:'report_deflashing', group:'quality_loss', label:'🔧 DE Flashing Loss Report', desc:'Loss during manual DE flashing' },
    { key:'trimming', module:'report_trimming', group:'quality_loss', label:'✂️ Trimming Loss Report', desc:'Loss during trimming process' },
    { key:'post-curing', module:'report_post_curing', group:'quality_loss', label:'🔥 Post Curing Loss Report', desc:'Loss during post curing process' },

    // ── Subcontractor & Vendor Intelligence (4) ──
    { key:'sub-vs-inhouse', module:'report_sub_vs_inhouse', group:'subcontractor', label:'🏢 Subcontractor vs. In-House Comparison', desc:'Yield, cycle time, and rejection comparison between manufacturing channels' },
    { key:'sub-pending', module:'report_sub_pending', group:'subcontractor', label:'🏢 Subcontractor Pending Batches', desc:'Batches of subcontractor parts currently in pending/WIP stages other than Store' },
    { key:'sub-batches', module:'report_sub_batches', group:'subcontractor', label:'🏢 Subcontractor Batches Report (by Production Date)', desc:'Chronological list of all subcontractor-produced batches filtered by production date and subcontractor' },
    { key:'sub-performance', module:'report_sub_performance', group:'subcontractor', label:'🏢 Subcontractor & Vendor Performance Scorecard', desc:'Detailed quality, speed, and WIP load scorecard for all subcontractors and process vendors' },

    // ── Raw Material (RM) Tracking (5) ──
    { key:'rm-inventory', module:'report_rm_inventory', group:'raw_material', label:'🧪 RM Inventory & 3-State Stock Tracking', desc:'Live Raw Material inventory status showing Warehouse Balance, Under-Process stock at Subcontractors, and Consumed volume with financial valuation' },
    { key:'rm-sub-balance', module:'report_rm_sub_balance', group:'raw_material', label:'🏢 Subcontractor RM Balance & Holding Report', desc:'Subcontractor-wise holding of Raw Materials dispatched via Delivery Challans' },
    { key:'rm-consumption', module:'report_rm_consumption', group:'raw_material', label:'🔥 RM Consumption & Batch Traceability Report', desc:'Batch-wise and JMREF-wise Raw Material consumption analysis during production moulding' },
    { key:'rm-inward-register', module:'report_rm_inward_register', group:'raw_material', label:'📥 RM GRN Inward & Supplier Receipt Register', desc:'Supplier-wise and shipment-wise raw material inward receipt register with purchase order, invoice, and lot tracking' },
    { key:'rm-stock-ledger', module:'report_rm_stock_ledger', group:'raw_material', label:'🔄 RM Stock Ledger & Movement Audit Trail', desc:'Item-level chronological transaction ledger tracking every Inward, Outward, and Moulding Consumption' },

    // ── Physical Stock Taking & Audit (2) ──
    { key:'stock-audit', module:'report_stock_audit', group:'stock_audit', label:'📊 Stock Audit Discrepancy & Reconciliation', desc:'Monthly physical stock audit variance, exact match rates, and financial discrepancy report' },
    { key:'audit-missing-batches', module:'report_audit_missing', group:'stock_audit', label:'🚨 Missing Batches Cross-Session Audit', desc:'Actual missing batches by stage verified against all monthly stock taking sessions' },

    // ── Sales & Executive Analytics (2) ──
    { key:'sales', module:'report_sales', group:'sales_analytics', label:'💰 Sales Report', desc:'Sales records with date range filter and customer breakdown' },
    { key:'analytics', module:'report_analytics', group:'sales_analytics', label:'📈 Production & Quality Analytics', desc:'Interactive visual charts showing WIP bottlenecks, daily production yield trends, and top defective parts' }
  ];

  // ── In-Page Reports Hub ────────────────────────────────────
  let hubSearchQuery = '';
  let hubSelectedGroup = 'all';

  function renderReportsHub() {
    const el = document.getElementById('content');
    if (!el) return;

    // Filter reports according to user permissions
    const permittedReports = REPORTS.filter(r => {
      if (typeof Auth !== 'undefined' && Auth.isAdmin && Auth.isAdmin()) return true;
      const navItem = (typeof NAV !== 'undefined' ? NAV : []).find(n => n.module === r.module);
      if (!navItem) return true;
      if (!navItem.perm) return true;
      return typeof Auth !== 'undefined' && Auth.hasPermission ? Auth.hasPermission(navItem.perm) : true;
    });

    const activeGroups = REPORT_GROUPS.map(grp => {
      const reports = permittedReports.filter(r => r.group === grp.id);
      return { ...grp, reports };
    }).filter(grp => grp.reports.length > 0);

    const totalCount = permittedReports.length;

    el.innerHTML = `
      <div class="animate-in reports-hub-container">
        <!-- Hub Header Banner -->
        <div class="card mb-6" style="background: linear-gradient(135deg, rgba(27,122,67,0.06), rgba(59,130,246,0.06)); border: 1px solid rgba(27,122,67,0.15);">
          <div class="card-body" style="padding: 24px;">
            <div class="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <div class="flex items-center gap-2 mb-1">
                  <span style="font-size: 24px;">📊</span>
                  <h2 class="font-extrabold" style="font-size: 22px; margin: 0; letter-spacing: -0.3px;">Enterprise Reports Hub</h2>
                  <span class="badge badge-teal" style="font-size: 11px; padding: 3px 8px; font-weight: 700;">${totalCount} Reports Active</span>
                </div>
                <p class="text-sm text-muted" style="margin: 0; max-width: 680px;">
                  Comprehensive operations, inventory, quality, subcontractor, raw material, and audit intelligence organized into 7 functional domains. Search or select any report below to launch.
                </p>
              </div>
              <div class="flex items-center gap-3">
                <div class="stat-box" style="padding: 8px 16px; background: white; border-radius: 8px; border: 1px solid var(--border); text-align: center; box-shadow: 0 1px 3px rgba(0,0,0,0.04);">
                  <div class="text-xs text-muted font-bold uppercase" style="letter-spacing: 0.5px;">Domains</div>
                  <div class="font-extrabold text-blue" style="font-size: 18px;">${activeGroups.length}</div>
                </div>
                <div class="stat-box" style="padding: 8px 16px; background: white; border-radius: 8px; border: 1px solid var(--border); text-align: center; box-shadow: 0 1px 3px rgba(0,0,0,0.04);">
                  <div class="text-xs text-muted font-bold uppercase" style="letter-spacing: 0.5px;">Data Export</div>
                  <div class="font-extrabold text-success" style="font-size: 18px;">Excel & CSV</div>
                </div>
              </div>
            </div>

            <!-- Search and Filter Bar -->
            <div class="mt-5 flex flex-col md:flex-row gap-3 items-stretch md:items-center">
              <div style="position: relative; flex: 1;">
                <span style="position: absolute; left: 14px; top: 50%; transform: translateY(-50%); font-size: 15px; color: var(--text-muted); pointer-events: none;">🔍</span>
                <input type="text" id="hub-search-input" class="form-control" placeholder="Search 40 reports by name, stage, RM, mould, scrap, subcontractor, or description..." value="${escapeHtml(hubSearchQuery)}" oninput="ReportsModule.filterReportsHub(this.value)" style="padding-left: 40px; font-size: 13.5px; height: 42px; border-radius: 8px;">
                ${hubSearchQuery ? `<button class="btn btn-ghost btn-xs" onclick="ReportsModule.filterReportsHub('')" style="position: absolute; right: 10px; top: 50%; transform: translateY(-50%); font-size: 13px;">✕</button>` : ''}
              </div>
            </div>

            <!-- Category Filter Tabs -->
            <div class="flex gap-2 mt-4 overflow-x-auto pb-1" style="scrollbar-width: thin;">
              <button class="btn btn-xs ${hubSelectedGroup === 'all' ? 'btn-teal' : 'btn-secondary'}" onclick="ReportsModule.selectHubCategory('all')" style="font-size: 11.5px; padding: 4px 10px; border-radius: 6px; white-space: nowrap;">
                All Domains (${totalCount})
              </button>
              ${activeGroups.map(grp => `
                <button class="btn btn-xs ${hubSelectedGroup === grp.id ? 'btn-teal' : 'btn-secondary'}" onclick="ReportsModule.selectHubCategory('${grp.id}')" style="font-size: 11.5px; padding: 4px 10px; border-radius: 6px; white-space: nowrap;">
                  ${grp.icon} ${grp.label} (${grp.reports.length})
                </button>
              `).join('')}
            </div>
          </div>
        </div>

        <!-- Functional Categories Grid -->
        <div id="hub-groups-container" style="display: flex; flex-direction: column; gap: 24px;">
          ${renderHubGroupsHtml(activeGroups, hubSearchQuery, hubSelectedGroup)}
        </div>
      </div>
    `;
  }

  function renderHubGroupsHtml(activeGroups, query, selectedGroup) {
    const q = (query || '').toLowerCase().trim();
    const filteredGroups = activeGroups.filter(grp => selectedGroup === 'all' || grp.id === selectedGroup);

    let html = '';
    let totalMatchedReports = 0;

    filteredGroups.forEach(grp => {
      const matchedReports = grp.reports.filter(r => {
        if (!q) return true;
        return (r.label || '').toLowerCase().includes(q) ||
               (r.desc || '').toLowerCase().includes(q) ||
               (r.key || '').toLowerCase().includes(q) ||
               (r.module || '').toLowerCase().includes(q);
      });

      if (matchedReports.length === 0) return;
      totalMatchedReports += matchedReports.length;

      html += `
        <div class="card" style="border-top: 3px solid ${grp.color};">
          <div class="card-header" style="background: rgba(0,0,0,0.015); padding: 12px 18px; display: flex; align-items: center; justify-content: space-between;">
            <div style="display: flex; align-items: center; gap: 8px;">
              <span style="font-size: 20px;">${grp.icon}</span>
              <div>
                <h3 style="font-size: 15px; font-weight: 700; margin: 0; color: var(--text-primary);">${grp.label}</h3>
                <p class="text-xs text-muted" style="margin: 0; line-height: 1.3;">${grp.desc}</p>
              </div>
            </div>
            <span class="badge badge-teal" style="font-size: 11px; padding: 3px 8px; font-weight: 700;">${matchedReports.length} Reports</span>
          </div>
          <div class="card-body" style="padding: 16px;">
            <div style="display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 14px;">
              ${matchedReports.map(r => `
                <div class="hub-report-card" onclick="App.navigate('${r.module}')">
                  <div>
                    <div class="flex items-center justify-between gap-2 mb-1">
                      <h4 style="font-size: 13.5px; font-weight: 700; margin: 0; color: var(--text-primary); display: flex; align-items: center; gap: 6px;">
                        ${r.label}
                      </h4>
                      <span class="hub-arrow" style="font-size: 13px; font-weight: bold; color: var(--accent-blue);">➜</span>
                    </div>
                    <p style="font-size: 12px; color: var(--text-secondary); margin: 0; line-height: 1.4;">${r.desc}</p>
                  </div>
                  <div class="flex items-center justify-between mt-3 pt-2" style="border-top: 1px dashed rgba(0,0,0,0.06);">
                    <span class="font-mono text-xs text-muted" style="font-size: 11px;">#${r.key}</span>
                    <span class="text-xs font-semibold text-blue" style="display: flex; align-items: center; gap: 3px;">Launch Report ↗</span>
                  </div>
                </div>
              `).join('')}
            </div>
          </div>
        </div>
      `;
    });

    if (totalMatchedReports === 0) {
      return `
        <div class="card card-body text-center" style="padding: 48px 24px;">
          <div style="font-size: 36px; margin-bottom: 8px;">🔍</div>
          <h3 class="font-bold" style="font-size: 16px;">No reports matched your search</h3>
          <p class="text-sm text-muted mt-1">No report found matching "${escapeHtml(q)}". Try searching by process stage, batch, mould, or raw material.</p>
          <div class="mt-4">
            <button class="btn btn-secondary btn-sm" onclick="ReportsModule.filterReportsHub('')">Clear Search Filter</button>
          </div>
        </div>
      `;
    }

    return html;
  }

  function filterReportsHub(val) {
    hubSearchQuery = val || '';
    const container = document.getElementById('hub-groups-container');
    if (!container) {
      renderReportsHub();
      return;
    }
    const permittedReports = REPORTS.filter(r => {
      if (typeof Auth !== 'undefined' && Auth.isAdmin && Auth.isAdmin()) return true;
      const navItem = (typeof NAV !== 'undefined' ? NAV : []).find(n => n.module === r.module);
      if (!navItem) return true;
      if (!navItem.perm) return true;
      return typeof Auth !== 'undefined' && Auth.hasPermission ? Auth.hasPermission(navItem.perm) : true;
    });

    const activeGroups = REPORT_GROUPS.map(grp => {
      const reports = permittedReports.filter(r => r.group === grp.id);
      return { ...grp, reports };
    }).filter(grp => grp.reports.length > 0);

    container.innerHTML = renderHubGroupsHtml(activeGroups, hubSearchQuery, hubSelectedGroup);
  }

  function selectHubCategory(catId) {
    hubSelectedGroup = catId;
    renderReportsHub();
  }

  // ── Render ────────────────────────────────────────────────
  function render(reportKey = 'hub') {
    const session = Auth.getSession();
    const el = document.getElementById('content');
    if (!el) return;

    if (reportKey === 'hub') {
      renderReportsHub();
      return;
    }

    const report = REPORTS.find(r => r.key === reportKey);
    if (!report) return;

    if (reportKey !== 'aging') {
      agingSearch = '';
    }

    const groupInfo = REPORT_GROUPS.find(g => g.id === report.group);

    el.innerHTML = `
      <div class="animate-in">
        <div class="flex items-center justify-between mb-4">
          <div>
            <div class="flex items-center gap-2 mb-1">
              <button class="btn btn-ghost btn-xs text-muted no-print" onclick="App.navigate('reports')" style="font-size:12px; padding:3px 8px; border:1px solid var(--border); border-radius:4px; display:inline-flex; align-items:center; gap:4px;">
                ◀ All Reports Hub
              </button>
              ${groupInfo ? `<span class="badge" style="font-size:11px; background:rgba(0,0,0,0.05); color:var(--text-secondary);">${groupInfo.icon} ${groupInfo.label}</span>` : ''}
            </div>
            <h2 class="font-bold" style="font-size:20px;">${report.label}</h2>
            <p class="text-sm text-muted mt-1">${report.desc}</p>
          </div>
        </div>

        <div class="card animate-in">
          <div class="card-header">
            <h3>${report.label}</h3>
            <div class="flex gap-2">
              <button class="btn btn-secondary btn-sm no-print" id="rpt-export-csv">⬇️ CSV</button>
              <button class="btn btn-teal btn-sm no-print" id="rpt-export-excel">📊 Excel</button>
              <button class="btn btn-sm no-print" id="rpt-export-pdf" style="background:#dc2626; color:white; border-color:#dc2626;">📄 PDF</button>
              <button class="btn btn-ghost btn-sm no-print" onclick="window.print()">🖨️ Print</button>
            </div>
          </div>
          <div class="card-body">
            <!-- Filters -->
            <div class="filter-bar" id="rpt-filters" style="display:flex;flex-wrap:wrap;gap:12px;margin-bottom:24px;align-items:flex-end;">
              ${buildFilters(reportKey)}
              <div class="form-group mb-0">
                <label class="form-label" style="visibility:hidden;display:block;">&nbsp;</label>
                <button class="btn btn-primary" id="rpt-run-btn">🔍 Generate Report</button>
              </div>
            </div>
            <div id="report-output">
              <div class="empty-state"><div class="empty-icon">🔍</div><p>Set filters and click Generate Report</p></div>
            </div>
          </div>
        </div>
      </div>`;

    document.getElementById('rpt-run-btn')?.addEventListener('click', () => runReport(reportKey));

    // Listen to input changes to persist filter selections
    const filterContainer = document.getElementById('rpt-filters');
    if (filterContainer) {
      filterContainer.addEventListener('input', () => saveCurrentFilters(reportKey));
      filterContainer.addEventListener('change', () => saveCurrentFilters(reportKey));
    }

    // Restore previously selected filter inputs
    restoreSavedFilters(reportKey);

    // Restore previously generated report output if available
    const restored = restoreSavedResult(reportKey);
    if (!restored && ['inventory', 'store-stock', 'batch-genealogy', 'rm-inventory', 'rm-sub-balance', 'rm-consumption', 'rm-inward-register', 'rm-stock-ledger'].includes(reportKey)) {
      setTimeout(() => {
        document.getElementById('rpt-run-btn')?.click();
      }, 50);
    }

    document.getElementById('rpt-export-csv')?.addEventListener('click', () => {
      const out = document.getElementById('report-output');
      if (!out?.dataset.headers) { showToast('Generate the report first', 'warning'); return; }
      exportCSV(
        JSON.parse(out.dataset.headers), 
        JSON.parse(out.dataset.rows), 
        `JMPL_${reportKey}_${new Date().toISOString().slice(0,10)}`,
        report.label,
        JSON.parse(out.dataset.filters || '{}')
      );
    });
    document.getElementById('rpt-export-excel')?.addEventListener('click', () => {
      const out = document.getElementById('report-output');
      if (!out?.dataset.headers) { showToast('Generate the report first', 'warning'); return; }
      exportExcel(
        JSON.parse(out.dataset.headers), 
        JSON.parse(out.dataset.rows), 
        `JMPL_${reportKey}_${new Date().toISOString().slice(0,10)}`, 
        report.label,
        JSON.parse(out.dataset.filters || '{}')
      );
    });
    document.getElementById('rpt-export-pdf')?.addEventListener('click', () => {
      const out = document.getElementById('report-output');
      if (!out?.dataset.headers) { showToast('Generate the report first', 'warning'); return; }
      exportPDF(
        JSON.parse(out.dataset.headers), 
        JSON.parse(out.dataset.rows), 
        `JMPL_${reportKey}_${new Date().toISOString().slice(0,10)}`, 
        report.label,
        JSON.parse(out.dataset.filters || '{}')
      );
    });

  }

  function filterAging(val) {
    agingSearch = val;
    runReport('aging');
    const inp = document.getElementById('aging-search');
    if (inp) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  }

  function renderAnalytics(filters) {
    const { from, to } = filters;
    
    const today = new Date();
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(today.getDate() - 30);
    
    const fromDate = from || thirtyDaysAgo.toISOString().slice(0, 10);
    const toDate = to || today.toISOString().slice(0, 10);

    const master = DB.Master.all();
    const batches = DB.Batches.all();
    const stageRecords = DB.StageRecords.all();

    const stages = ['production', 'cryogenic', 'deflashing', 'trimming', 'post-curing', 'waiting-visual', 'visual', 'gauge', 'quality'];
    const wipCounts = stages.map(stage => {
      const activeBatches = batches.filter(b => b.currentStage === stage && b.status === 'active');
      return activeBatches.reduce((sum, b) => {
        const incoming = stageRecords.filter(r => r.batchId === b.id && r.movedTo === stage);
        if (incoming.length) {
          return sum + (incoming[incoming.length - 1].outputQty || 0);
        }
        return sum + (b.initialQty || 0);
      }, 0);
    });

    const dateList = [];
    let curr = new Date(fromDate);
    const end = new Date(toDate);
    while (curr <= end) {
      dateList.push(curr.toISOString().slice(0, 10));
      curr.setDate(curr.getDate() + 1);
    }

    const dailyOutput = Array(dateList.length).fill(0);
    const dailyScrap = Array(dateList.length).fill(0);

    const rangeRecords = stageRecords.filter(r => r.date >= fromDate && r.date <= toDate);
    rangeRecords.forEach(r => {
      const idx = dateList.indexOf(r.date);
      if (idx !== -1) {
        if (r.stage === 'production') {
          dailyOutput[idx] += (r.outputQty || 0);
        }
        dailyScrap[idx] += (r.lossQty || 0);
      }
    });

    activeTopDefectsMap = {};
    const partScrapMap = {};
    rangeRecords.forEach(r => {
      const loss = Number(r.lossQty || 0);
      if (loss <= 0) return;
      const b = DB.Batches.find(r.batchId);
      if (!b) return;
      
      const jmref = b.jmrefNo || 'Unknown';
      if (!partScrapMap[jmref]) {
        partScrapMap[jmref] = {
          jmrefNo: jmref,
          partNo: b.partNo || '—',
          totalScrap: 0,
          batches: []
        };
      }

      partScrapMap[jmref].totalScrap += loss;
      partScrapMap[jmref].batches.push({
        batchId: b.id,
        batchNo: b.batchNo || '—',
        partNo: b.partNo || '—',
        stage: STAGE_LABELS[r.stage] || STAGE_LABELS[r.movedFrom] || r.stage || '—',
        date: r.date || (r.createdAt ? r.createdAt.slice(0,10) : '—'),
        inputQty: r.inputQty || 0,
        outputQty: r.outputQty || 0,
        lossQty: loss,
        notes: r.notes || '—'
      });
    });

    const topDefects = Object.values(partScrapMap)
      .sort((a, b) => b.totalScrap - a.totalScrap)
      .slice(0, 5);

    topDefects.forEach(d => {
      activeTopDefectsMap[d.jmrefNo] = d;
    });

    const defectRowsHtml = topDefects.map((d, idx) => `
      <tr style="cursor:pointer;" onclick="ReportsModule.openDefectiveBatchesModal('${d.jmrefNo}')">
        <td style="padding:6px 8px;"><span class="badge ${idx===0?'badge-red':idx===1?'badge-amber':'badge-secondary'}">#${idx + 1}</span></td>
        <td style="padding:6px 8px;" class="font-semibold text-blue">${d.jmrefNo} <span class="text-xs text-muted">(${d.partNo})</span></td>
        <td style="padding:6px 8px;" class="font-bold text-danger">${formatNum(d.totalScrap)} pcs</td>
        <td style="padding:6px 8px;" class="text-right">
          <button class="btn btn-ghost btn-xs text-blue" onclick="event.stopPropagation(); ReportsModule.openDefectiveBatchesModal('${d.jmrefNo}')">
            🔍 View ${d.batches.length} Batch(es)
          </button>
        </td>
      </tr>
    `).join('');

    const topDefectsTableHtml = topDefects.length > 0 ? `
      <div class="mt-4" style="border-top:1px solid var(--border); padding-top:10px;">
        <table class="data-table" style="font-size:11.5px; width:100%;">
          <thead>
            <tr><th style="padding:4px 8px;">Rank</th><th style="padding:4px 8px;">Part (JMREF)</th><th style="padding:4px 8px;">Scrap Qty</th><th style="padding:4px 8px;" class="text-right">Action</th></tr>
          </thead>
          <tbody>${defectRowsHtml}</tbody>
        </table>
      </div>
    ` : '<p class="text-xs text-muted mt-2 text-center">No scrap recorded for selected date range.</p>';

    const html = `
      <div class="animate-in" style="display:flex; flex-direction:column; gap:24px;">
        <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 24px;">
          <div class="card" style="padding: 16px;">
            <h3 style="font-size:14px; font-weight:700; color:var(--primary); margin-bottom:12px;">📊 WIP Inventory Bottlenecks (Active Pieces in Pipeline)</h3>
            <div style="height: 300px; position: relative;">
              <canvas id="chart-bottleneck"></canvas>
            </div>
          </div>
          
          <div class="card" style="padding: 16px;">
            <h3 style="font-size:14px; font-weight:700; color:var(--primary); margin-bottom:12px;">🚫 Top 5 Defective Parts (Total Scrap Qty)</h3>
            <div style="height: 220px; position: relative;">
              <canvas id="chart-defects"></canvas>
            </div>
            ${topDefectsTableHtml}
          </div>
        </div>

        <div class="card" style="padding: 16px; width: 100%;">
          <h3 style="font-size:14px; font-weight:700; color:var(--primary); margin-bottom:12px;">📈 Daily Production Yield vs. Scrap Trend</h3>
          <div style="height: 320px; position: relative;">
            <canvas id="chart-trend"></canvas>
          </div>
        </div>
      </div>
    `;

    const headers = ['Metric/Part/Stage', 'Values'];
    const dataRows = [
      ['Date Range', `${fromDate} to ${toDate}`],
      ['Top Defects', JSON.stringify(topDefects.map(d => ({ jmrefNo: d.jmrefNo, scrap: d.totalScrap })))],
      ['WIP Counts', JSON.stringify(wipCounts)]
    ];

    const onRender = async () => {
      if (typeof Chart === 'undefined') {
        try {
          if (typeof loadScriptAsync === 'function') {
            await loadScriptAsync('https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js');
          } else {
            await new Promise((res, rej) => {
              const s = document.createElement('script');
              s.src = 'https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js';
              s.onload = res;
              s.onerror = rej;
              document.head.appendChild(s);
            });
          }
        } catch (e) {
          console.warn('Failed to load Chart.js', e);
          return;
        }
      }
      const ctxBottleneck = document.getElementById('chart-bottleneck')?.getContext('2d');
      if (ctxBottleneck) {
        new Chart(ctxBottleneck, {
          type: 'doughnut',
          data: {
            labels: stages.map(s => STAGE_LABELS[s] || s),
            datasets: [{
              label: 'Pieces in WIP',
              data: wipCounts,
              backgroundColor: [
                '#3b82f6', '#60a5fa', '#f59e0b', '#10b981', '#8b5cf6', '#ec4899', '#f43f5e', '#06b6d4', '#14b8a6'
              ],
              borderWidth: 1,
              borderColor: 'var(--bg-card)'
            }]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
              legend: {
                position: 'right',
                labels: { color: '#94a3b8', font: { size: 10 } }
              }
            }
          }
        });
      }

      const ctxDefects = document.getElementById('chart-defects')?.getContext('2d');
      if (ctxDefects) {
        new Chart(ctxDefects, {
          type: 'bar',
          data: {
            labels: topDefects.map(d => d.jmrefNo),
            datasets: [{
              label: 'Scrap Quantity',
              data: topDefects.map(d => d.totalScrap),
              backgroundColor: '#ef4444',
              borderRadius: 6
            }]
          },
          options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            onClick: (evt, activeElements) => {
              if (activeElements && activeElements.length > 0) {
                const index = activeElements[0].index;
                const clickedItem = topDefects[index];
                if (clickedItem) {
                  openDefectiveBatchesModal(clickedItem.jmrefNo);
                }
              }
            },
            plugins: {
              legend: { display: false }
            },
            scales: {
              x: { grid: { display: false }, ticks: { color: '#94a3b8' } },
              y: { grid: { display: false }, ticks: { color: '#94a3b8' } }
            }
          }
        });
      }

      const ctxTrend = document.getElementById('chart-trend')?.getContext('2d');
      if (ctxTrend) {
        new Chart(ctxTrend, {
          type: 'line',
          data: {
            labels: dateList.map(d => d.slice(5)),
            datasets: [
              {
                label: 'Moulded Quantity',
                data: dailyOutput,
                borderColor: '#3b82f6',
                backgroundColor: 'rgba(59, 130, 246, 0.1)',
                fill: true,
                tension: 0.3,
                borderWidth: 2
              },
              {
                label: 'Scrap Quantity',
                data: dailyScrap,
                borderColor: '#ef4444',
                backgroundColor: 'rgba(239, 68, 68, 0.1)',
                fill: true,
                tension: 0.3,
                borderWidth: 2
              }
            ]
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
              legend: {
                position: 'top',
                labels: { color: '#94a3b8' }
              }
            },
            scales: {
              x: { grid: { display: false }, ticks: { color: '#94a3b8' } },
              y: { grid: { color: 'rgba(148, 163, 184, 0.1)' }, ticks: { color: '#94a3b8' } }
            }
          }
        });
      }
    };

    return { html, headers, dataRows, onRender };
  }

  function renderDailySummary(filters) {
    const { from, to } = filters;
    const todayStr = new Date().toISOString().slice(0, 10);
    const fromDate = from || todayStr;
    const toDate = to || todayStr;

    const stageRecords = DB.StageRecords.all();
    const master = DB.Master.all();

    const recs = stageRecords.filter(r => r.date >= fromDate && r.date <= toDate);

    function isReconcileOrStockRecord(r, batch) {
      if (!r) return false;
      const n = ((r.notes || '') + ' ' + (batch && batch.notes || '')).toLowerCase();
      if (n.includes('reconciliation') || n.includes('reconcil') || 
          n.includes('stock adjustment') || n.includes('direct store stock') ||
          n.includes('closed via stock') || n.includes('zeroed via stock') || 
          n.includes('zeroing') || n.includes('stock upload') ||
          n.includes('stock intake') || n.includes('initialization')) {
        return true;
      }
      if (r.movedFrom === 'Stock Upload' || r.movedFrom === 'stock upload') {
        return true;
      }
      if (batch) {
        const bNo = batch.batchNo || '';
        if (bNo.startsWith('STK-ADJ-') || bNo.includes('-REC-')) return true;
        if (batch.isStockUpload && (!r.movedFrom || r.movedFrom === 'Stock Upload')) return true;
      }
      return false;
    }

    let totalMoulded = 0;
    let totalCompleted = 0;
    let totalScrap = 0;
    let totalScrapValue = 0;
    let totalReprocess = 0;

    recs.forEach(r => {
      const b = DB.Batches.find(r.batchId);
      if (r.stage === 'production') {
        totalMoulded += (r.outputQty || 0);
      }
      if (r.stage === 'store' && !isReconcileOrStockRecord(r, b)) {
        totalCompleted += (r.inputQty || 0);
      }
      totalScrap += (r.lossQty || 0);
      totalReprocess += (r.reprocessQty || 0);
    });

    const yieldRate = (totalCompleted + totalScrap) > 0 
      ? ((totalCompleted / (totalCompleted + totalScrap)) * 100).toFixed(1) 
      : '0.0';

    const stages = ['production', 'cryogenic', 'deflashing', 'trimming', 'post-curing', 'waiting-visual', 'visual', 'gauge', 'quality', 'store'];
    const stageSummary = stages.map(s => {
      const stageRecs = recs.filter(r => r.stage === s);
      let input = 0;
      let output = 0;
      let loss = 0;
      let reprocess = 0;

      stageRecs.forEach(r => {
        input += (r.inputQty || 0);
        output += (r.outputQty || 0);
        loss += (r.lossQty || 0);
        reprocess += (r.reprocessQty || 0);
      });

      if (s === 'store') {
        const storeRecs = stageRecs.filter(r => {
          const b = DB.Batches.find(r.batchId);
          return !isReconcileOrStockRecord(r, b);
        });
        input = storeRecs.reduce((sum, r) => sum + (r.inputQty || 0), 0);
        output = input;
      }

      const scrapRate = input > 0 ? ((loss / input) * 100).toFixed(1) : '0.0';

      return {
        stage: STAGE_LABELS[s] || s,
        input,
        output,
        loss,
        reprocess,
        scrapRate
      };
    });

    activeDailySummaryMap = {};
    const partSummaryMap = {};
    recs.forEach(r => {
      const batch = DB.Batches.find(r.batchId);
      if (!batch) return;

      const jmrefKey = batch.jmrefNo || batch.partNo || 'Unknown';
      if (!partSummaryMap[jmrefKey]) {
        const m = master.find(p => 
          (batch.partId && p.id === batch.partId) ||
          (p.jmrefNo && batch.jmrefNo && p.jmrefNo.toLowerCase() === batch.jmrefNo.toLowerCase()) ||
          (p.partNo && batch.partNo && p.partNo.toLowerCase() === batch.partNo.toLowerCase())
        ) || {};
        const unitPrice = Number(m.salePrice !== undefined && m.salePrice !== null ? m.salePrice : (m.standardCost || 0));
        partSummaryMap[jmrefKey] = {
          partNo: batch.partNo || m.partNo || 'Unknown',
          jmrefNo: batch.jmrefNo || '—',
          description: m.description || batch.description || '—',
          unitPrice,
          moulded: 0,
          completed: 0,
          scrapped: 0,
          scrapValue: 0,
          reprocessed: 0
        };

        activeDailySummaryMap[jmrefKey] = {
          jmrefNo: batch.jmrefNo || '—',
          partNo: batch.partNo || m.partNo || 'Unknown',
          description: m.description || batch.description || '—',
          fromDate,
          toDate,
          records: [],
          uniqueBatchIds: new Set()
        };
        if (batch.jmrefNo && !activeDailySummaryMap[batch.jmrefNo]) {
          activeDailySummaryMap[batch.jmrefNo] = activeDailySummaryMap[jmrefKey];
        }
      }

      const entry = partSummaryMap[jmrefKey];
      const isReconcile = isReconcileOrStockRecord(r, batch);
      if (r.stage === 'production') {
        entry.moulded += (r.outputQty || 0);
      }
      if (r.stage === 'store' && !isReconcile) {
        entry.completed += (r.inputQty || 0);
      }
      const lQty = (r.lossQty || 0);
      entry.scrapped += lQty;
      const lVal = lQty * entry.unitPrice;
      entry.scrapValue += lVal;
      totalScrapValue += lVal;
      entry.reprocessed += (r.reprocessQty || 0);

      if (!isReconcile) {
        activeDailySummaryMap[jmrefKey].records.push({
          batchId: batch.id,
          batchNo: batch.batchNo || '—',
          stage: STAGE_LABELS[r.stage] || r.stage || '—',
          rawStage: r.stage,
          date: r.date || (r.createdAt ? r.createdAt.slice(0, 10) : '—'),
          inputQty: Number(r.inputQty || 0),
          outputQty: Number(r.outputQty || 0),
          lossQty: Number(r.lossQty || 0),
          reprocessQty: Number(r.reprocessQty || 0),
          notes: r.notes || '',
          currentStage: STAGE_LABELS[batch.currentStage] || batch.currentStage || '—',
          status: batch.status === 'completed' ? 'Completed' : (batch.status === 'rejected' ? 'Rejected' : 'Active WIP')
        });
        activeDailySummaryMap[jmrefKey].uniqueBatchIds.add(batch.id);
      }
    });

    const partRows = Object.values(partSummaryMap);
    partRows.sort((a, b) => {
      const scrapDiff = (b.scrapped || 0) - (a.scrapped || 0);
      if (scrapDiff !== 0) return scrapDiff;
      const valDiff = (b.scrapValue || 0) - (a.scrapValue || 0);
      if (valDiff !== 0) return valDiff;
      return (a.partNo || '').localeCompare(b.partNo || '');
    });

    const kpiHtml = `
      <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px; margin-bottom: 24px;">
        <div class="card" style="padding: 16px; background: var(--bg-primary); border: 1px solid var(--border); border-left: 4px solid var(--accent-blue);">
          <div class="text-sm text-muted">Total Moulded Today</div>
          <div class="font-bold mt-2" style="font-size: 24px; color: var(--primary);">${formatNum(totalMoulded)}</div>
        </div>
        <div class="card" style="padding: 16px; background: var(--bg-primary); border: 1px solid var(--border); border-left: 4px solid var(--accent-green);">
          <div class="text-sm text-muted">Completed (Moved to Store)</div>
          <div class="font-bold mt-2" style="font-size: 24px; color: var(--accent-green);">${formatNum(totalCompleted)}</div>
          <div class="text-xs text-muted mt-1">Excludes Reconcile Stock</div>
        </div>
        <div class="card" style="padding: 16px; background: var(--bg-primary); border: 1px solid var(--border); border-left: 4px solid var(--accent-red);">
          <div class="text-sm text-muted">Total Scrapped (Loss)</div>
          <div class="font-bold mt-2" style="font-size: 24px; color: var(--accent-red);">${formatNum(totalScrap)}</div>
          <div class="text-xs text-muted mt-1">Loss on Value: <strong style="color:var(--accent-red); font-weight:700;">₹${formatNum(Math.round(totalScrapValue))}</strong></div>
        </div>
        <div class="card" style="padding: 16px; background: var(--bg-primary); border: 1px solid var(--border); border-left: 4px solid var(--accent-teal);">
          <div class="text-sm text-muted">Completed Yield Rate</div>
          <div class="font-bold mt-2" style="font-size: 24px; color: var(--accent-teal);">${yieldRate}%</div>
        </div>
      </div>
    `;

    const stageTableRows = stageSummary.map(s => {
      const scrapRateClass = parseFloat(s.scrapRate) > 5 ? 'text-danger font-bold' : 'text-muted';
      return `
        <tr>
          <td class="font-semibold">${s.stage}</td>
          <td>${s.input > 0 ? formatNum(s.input) : '—'}</td>
          <td>${s.output > 0 ? formatNum(s.output) : '—'}</td>
          <td class="${s.loss > 0 ? 'text-danger font-semibold' : ''}">${s.loss > 0 ? formatNum(s.loss) : '—'}</td>
          <td class="${s.reprocess > 0 ? 'text-warning font-semibold' : ''}">${s.reprocess > 0 ? formatNum(s.reprocess) : '—'}</td>
          <td class="${scrapRateClass}">${parseFloat(s.scrapRate) > 0 ? s.scrapRate + '%' : '—'}</td>
        </tr>
      `;
    }).join('');

    const stageTableHtml = `
      <h3 style="font-size: 14px; font-weight:700; color:var(--primary); margin: 24px 0 12px 0;">🏢 Stage-wise Input, Output, and Scrap Rates</h3>
      <div class="table-wrap" style="margin-bottom: 24px;">
        <table class="data-table">
          <thead>
            <tr>
              <th>Stage</th>
              <th>Input Qty</th>
              <th>Output Qty</th>
              <th>Scrap (Loss)</th>
              <th>Reprocess Qty</th>
              <th>Scrap Rate (%)</th>
            </tr>
          </thead>
          <tbody>
            ${stageTableRows}
          </tbody>
        </table>
      </div>
    `;

    let partTableRows = '';
    if (partRows.length === 0) {
      partTableRows = `<tr><td colspan="8" class="text-center text-muted" style="padding: 20px;">No production records found for the selected date range.</td></tr>`;
    } else {
      partTableRows = partRows.map(r => `
        <tr>
          <td class="font-semibold text-blue">${r.partNo}</td>
          <td>
            <span class="badge badge-teal" style="cursor:pointer; display:inline-flex; align-items:center; gap:4px; font-weight:700;" title="Click to view all batches processed for ${r.jmrefNo}" onclick="ReportsModule.openDailySummaryBatchesModal('${r.jmrefNo.replace(/'/g, "\\'")}')">
              ${r.jmrefNo} 🔍
            </span>
          </td>
          <td class="text-muted text-sm">${r.description}</td>
          <td class="font-bold">${r.moulded > 0 ? formatNum(r.moulded) : '—'}</td>
          <td class="font-bold text-success">${r.completed > 0 ? formatNum(r.completed) : '—'}</td>
          <td class="text-danger font-semibold">${r.scrapped > 0 ? formatNum(r.scrapped) : '—'}</td>
          <td class="text-danger font-semibold">${r.scrapValue > 0 ? '₹' + formatNum(Math.round(r.scrapValue)) : '—'}</td>
          <td class="text-warning font-semibold">${r.reprocessed > 0 ? formatNum(r.reprocessed) : '—'}</td>
        </tr>
      `).join('');
    }

    const partTableHtml = `
      <h3 style="font-size: 14px; font-weight:700; color:var(--primary); margin: 12px 0;">📦 Item-wise Summary (Sorted by Highest Scrapped)</h3>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Part No</th>
              <th>JMREF No</th>
              <th>Description</th>
              <th>Moulded</th>
              <th>Completed (Store)</th>
              <th>Scrapped</th>
              <th>Scrap Value (₹)</th>
              <th>Reprocessed</th>
            </tr>
          </thead>
          <tbody>
            ${partTableRows}
          </tbody>
        </table>
      </div>
    `;

    const html = `
      <div class="daily-summary-dashboard animate-in">
        ${kpiHtml}
        ${stageTableHtml}
        ${partTableHtml}
      </div>
    `;

    const headers = ['Type', 'Name / Stage / Part No', 'JMREF No', 'Description / Stage output', 'Input / Moulded Qty', 'Completed / Output Qty', 'Scrapped / Loss Qty', 'Loss Value (₹)', 'Reprocess Qty', 'Scrap / Yield Rate'];
    
    const exportRows = [];
    exportRows.push(['KPI Summary', 'Total Moulded Today', '', '', totalMoulded, '', '', '', '', '']);
    exportRows.push(['KPI Summary', 'Completed (Store)', '', '', '', totalCompleted, '', '', '', '']);
    exportRows.push(['KPI Summary', 'Total Scrapped (Loss)', '', '', '', '', totalScrap, Math.round(totalScrapValue), '', '']);
    exportRows.push(['KPI Summary', 'Completed Yield Rate', '', '', '', '', '', '', '', yieldRate + '%']);
    exportRows.push(['', '', '', '', '', '', '', '', '', '']); 

    exportRows.push(['Header', 'Stage Breakdown', '', '', '', '', '', '', '', '']);
    stageSummary.forEach(s => {
      exportRows.push(['Stage Data', s.stage, '', '', s.input, s.output, s.loss, '', s.reprocess, s.scrapRate + '%']);
    });
    exportRows.push(['', '', '', '', '', '', '', '', '', '']); 

    exportRows.push(['Header', 'Part Summary', '', '', '', '', '', '', '', '']);
    partRows.forEach(r => {
      exportRows.push(['Part Data', r.partNo, r.jmrefNo, r.description, r.moulded, r.completed, r.scrapped, Math.round(r.scrapValue), r.reprocessed, '']);
    });

    return { html, headers, dataRows: exportRows };
  }

  function renderStoreAging(filters) {
    const { jmref } = filters;
    const master = DB.Master.all();
    const batches = DB.Batches.all();
    const stageRecords = DB.StageRecords.all();
    const sales = DB.Sales.all();
    const today = new Date();

    let parts = master.filter(p => {
      if (jmref) {
        const q = jmref.toLowerCase();
        const matchJmref = p.jmrefNo && p.jmrefNo.toLowerCase().includes(q);
        const matchPartNo = p.partNo && p.partNo.toLowerCase().includes(q);
        return matchJmref || matchPartNo;
      }
      return true;
    });

    const agingRows = [];

    parts.forEach(p => {
      const partBatches = batches.filter(b => b.jmrefNo === p.jmrefNo && b.status === 'completed');
      if (partBatches.length === 0) return;

      const batchEntries = partBatches.map(b => {
        const storeRecs = stageRecords.filter(r => r.batchId === b.id && r.stage === 'store');
        const lastRec = storeRecs.length ? storeRecs[storeRecs.length - 1] : null;
        
        const storeQty = lastRec ? (lastRec.inputQty || 0) : (b.initialQty || 0);
        const storeDateStr = lastRec ? (lastRec.date || lastRec.createdAt || b.completedAt || b.createdAt) : (b.completedAt || b.createdAt || '');
        
        return {
          batch: b,
          storeQty,
          storeDateStr: storeDateStr ? storeDateStr.slice(0, 10) : ''
        };
      });

      batchEntries.sort((a, b) => {
        if (!a.storeDateStr) return 1;
        if (!b.storeDateStr) return -1;
        return a.storeDateStr.localeCompare(b.storeDateStr);
      });

      let totalSold = sales.filter(s => s.jmrefNo === p.jmrefNo).reduce((s, r) => s + (r.qty || 0), 0);

      batchEntries.forEach(entry => {
        let remainingQty = entry.storeQty;
        if (totalSold >= remainingQty) {
          totalSold -= remainingQty;
          remainingQty = 0;
        } else if (totalSold > 0) {
          remainingQty -= totalSold;
          totalSold = 0;
        }

        if (remainingQty > 0) {
          let ageDays = 0;
          if (entry.storeDateStr) {
            const entryDate = new Date(entry.storeDateStr);
            const diffTime = Math.abs(today - entryDate);
            ageDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
          }

          agingRows.push({
            partNo: p.partNo,
            jmrefNo: p.jmrefNo,
            description: p.description,
            batchNo: entry.batch.batchNo,
            storeDate: entry.storeDateStr || '—',
            initialQty: entry.storeQty,
            remainingQty,
            ageDays
          });
        }
      });
    });

    agingRows.sort((a, b) => b.ageDays - a.ageDays);

    const headers = ['Part No', 'JMREF No', 'Description', 'Batch No', 'Date Completed', 'Original Qty', 'Remaining Qty', 'Age (Days)'];
    
    if (agingRows.length === 0) {
      return {
        html: emptyState('No finished goods inventory found in the Store.'),
        headers,
        dataRows: []
      };
    }

    const dataRows = agingRows.map(r => [
      r.partNo,
      r.jmrefNo,
      r.description,
      r.batchNo,
      r.storeDate,
      r.initialQty,
      r.remainingQty,
      r.ageDays
    ]);

    const theadCols = headers.map(h => `<th>${h}</th>`).join('');
    
    const tbodyRows = agingRows.map(r => {
      let ageClass = 'text-success font-semibold';
      if (r.ageDays > 30) ageClass = 'text-danger font-bold';
      else if (r.ageDays > 15) ageClass = 'text-warning font-semibold';

      return `
        <tr>
          <td class="font-semibold text-blue">${r.partNo}</td>
          <td><span class="badge badge-teal">${r.jmrefNo}</span></td>
          <td class="text-muted text-sm">${r.description}</td>
          <td class="font-semibold">${r.batchNo}</td>
          <td>${r.storeDate}</td>
          <td>${formatNum(r.initialQty)}</td>
          <td class="font-bold text-success">${formatNum(r.remainingQty)}</td>
          <td class="${ageClass}">${r.ageDays} days</td>
        </tr>
      `;
    }).join('');

    const html = `
      <div class="table-wrap">
        <table class="data-table">
          <thead><tr>${theadCols}</tr></thead>
          <tbody>${tbodyRows}</tbody>
        </table>
      </div>`;

    return { html, headers, dataRows };
  }

  function showPartBatches(jmrefNo, partNo) {
    const batches = DB.Batches.all().filter(b => b.jmrefNo === jmrefNo && b.status === 'active' && b.currentStage !== 'store');
    
    // Sort by date desc
    batches.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));

    let rowsHtml = '';
    if (batches.length === 0) {
      rowsHtml = `<tr><td colspan="6" class="text-center text-muted" style="padding:20px;">No batches found for this part.</td></tr>`;
    } else {
      rowsHtml = batches.map(b => {
        const stageLabel = STAGE_LABELS[b.currentStage] || b.currentStage || 'Unknown';
        const isStore = b.currentStage === 'store';
        
        let qty = b.initialQty || 0;
        const statusClass = b.status === 'active' ? 'badge-blue' : 'badge-teal';
        const stageClass = isStore ? 'text-success font-bold' : 'text-blue font-semibold';
        
        let vendorName = '—';
        if (b.vendorId) {
          const v = DB.Vendors.find(b.vendorId);
          if (v) vendorName = v.name;
        }

        const dateStr = b.createdAt ? b.createdAt.slice(0, 10) : '—';

        return `
          <tr>
            <td class="font-semibold">${b.batchNo}</td>
            <td class="${stageClass}">${stageLabel}</td>
            <td class="font-bold">${formatNum(qty)}</td>
            <td>${vendorName}</td>
            <td><span class="badge ${statusClass}">${b.status}</span></td>
            <td class="text-muted text-sm">${dateStr}</td>
          </tr>
        `;
      }).join('');
    }

    const modalHtml = `
      <div class="modal-overlay" id="inventory-detail-overlay" onclick="if(event.target===this) ReportsModule.closePartBatches()" style="z-index: 10000;">
        <div class="modal" style="max-width: 800px; width: 100%;">
          <div class="modal-header">
            <h3 style="font-size:16px; font-weight:700; color:var(--primary);">📦 WIP Batches for Part: ${partNo} (${jmrefNo})</h3>
            <button class="btn btn-ghost" onclick="ReportsModule.closePartBatches()">✕</button>
          </div>
          <div class="modal-body" style="max-height: 60vh;">
            <div class="table-wrap">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Batch No</th>
                    <th>Destination Stage</th>
                    <th>Qty</th>
                    <th>Vendor</th>
                    <th>Status</th>
                    <th>Date Created</th>
                  </tr>
                </thead>
                <tbody>
                  ${rowsHtml}
                </tbody>
              </table>
            </div>
          </div>
          <div class="modal-footer">
            <button class="btn btn-secondary" onclick="ReportsModule.closePartBatches()">Close</button>
          </div>
        </div>
      </div>
    `;

    closePartBatches();

    const div = document.createElement('div');
    div.id = 'inventory-detail-container';
    div.innerHTML = modalHtml;
    document.body.appendChild(div);
  }

  // ── Executive KPI Metric Summary Cards ──────────────────────
  function buildReportKpiBanner(container) {
    let headers = [];
    let dataRows = [];
    try {
      if (container.dataset.headers) headers = JSON.parse(container.dataset.headers);
      if (container.dataset.rows) dataRows = JSON.parse(container.dataset.rows);
    } catch (e) {
      return '';
    }

    if (!Array.isArray(dataRows) || !dataRows.length || !Array.isArray(headers) || !headers.length) {
      return '';
    }

    if (container.dataset.reportKey === 'sub-pending' || container.dataset.reportKey === 'pending-batches') {
      return '';
    }

    // Exclude any bottom TOTAL summary row when counting batches and totals
    const isSummaryRow = (r) => {
      if (!r) return true;
      if (Array.isArray(r)) {
        const str = r.join(' ').toLowerCase();
        return str.includes('total:') || (r[0] === '' && /total/i.test(str));
      }
      if (typeof r === 'object') {
        return !!(r.isTotal || (r.batchNo && String(r.batchNo).toLowerCase().includes('total')));
      }
      return false;
    };

    const actualBatchRows = dataRows.filter(r => !isSummaryRow(r));
    const totalBatches = actualBatchRows.length;
    let qtyTotal = 0;
    let hasQty = false;
    let qtyColName = '';

    let lossTotal = 0;
    let hasLoss = false;
    let lossColName = '';

    let valTotal = 0;
    let hasVal = false;
    let valColName = '';

    headers.forEach((h, idx) => {
      const hLower = String(h).toLowerCase();
      if (!hasQty && (/qty|pieces|output|input|wip|store|produced|stock|total/i.test(hLower)) && !/loss|scrap|reject|rate|%|price|cost|val/i.test(hLower)) {
        hasQty = true;
        qtyColName = h;
        actualBatchRows.forEach(r => {
          if (!r || r[idx] == null) return;
          const v = parseFloat(String(r[idx]).replace(/[₹$,\s]/g, ''));
          if (!isNaN(v)) qtyTotal += v;
        });
      }
      if (!hasLoss && (/loss|scrap|reject/i.test(hLower)) && !/%|rate/i.test(hLower)) {
        hasLoss = true;
        lossColName = h;
        actualBatchRows.forEach(r => {
          if (!r || r[idx] == null) return;
          const v = parseFloat(String(r[idx]).replace(/[₹$,\s]/g, ''));
          if (!isNaN(v)) lossTotal += v;
        });
      }
      if (!hasVal && (/price|amount|val|cost|₹/i.test(hLower)) && !/%|rate/i.test(hLower)) {
        hasVal = true;
        valColName = h;
        actualBatchRows.forEach(r => {
          if (!r || r[idx] == null) return;
          const v = parseFloat(String(r[idx]).replace(/[₹$,\s]/g, ''));
          if (!isNaN(v)) valTotal += v;
        });
      }
    });

    const cards = [];
    cards.push(`
      <div class="stat-card blue" style="padding: 12px 16px; border-radius: 8px; border-left: 4px solid var(--accent-blue);">
        <div class="stat-label" style="font-size: 11px; font-weight: 700; text-transform: uppercase; color: var(--text-muted); letter-spacing: 0.5px;">📦 Total Batches</div>
        <div class="stat-value blue" style="font-size: 20px; font-weight: 800; margin-top: 4px;">${formatNum(totalBatches)}</div>
      </div>
    `);

    if (hasQty && qtyTotal > 0) {
      cards.push(`
        <div class="stat-card teal" style="padding: 12px 16px; border-radius: 8px; border-left: 4px solid var(--accent-teal);">
          <div class="stat-label" style="font-size: 11px; font-weight: 700; text-transform: uppercase; color: var(--text-muted); letter-spacing: 0.5px;">📦 Total ${qtyColName}</div>
          <div class="stat-value teal" style="font-size: 20px; font-weight: 800; margin-top: 4px;">${formatNum(Math.round(qtyTotal))}</div>
        </div>
      `);
    }

    if (hasLoss && lossTotal > 0) {
      const scrapRate = (qtyTotal > 0) ? ((lossTotal / (qtyTotal + lossTotal)) * 100).toFixed(1) + '%' : '';
      cards.push(`
        <div class="stat-card red" style="padding: 12px 16px; border-radius: 8px; border-left: 4px solid var(--accent-red);">
          <div class="stat-label" style="font-size: 11px; font-weight: 700; text-transform: uppercase; color: var(--text-muted); letter-spacing: 0.5px;">📉 Total ${lossColName}</div>
          <div class="stat-value red" style="font-size: 20px; font-weight: 800; margin-top: 4px;">${formatNum(Math.round(lossTotal))} ${scrapRate ? `<span style="font-size: 12px; font-weight: 600; color: var(--accent-red);">(${scrapRate})</span>` : ''}</div>
        </div>
      `);
    }

    if (hasVal && valTotal > 0) {
      cards.push(`
        <div class="stat-card green" style="padding: 12px 16px; border-radius: 8px; border-left: 4px solid var(--accent-green);">
          <div class="stat-label" style="font-size: 11px; font-weight: 700; text-transform: uppercase; color: var(--text-muted); letter-spacing: 0.5px;">💰 Total ${valColName}</div>
          <div class="stat-value green" style="font-size: 20px; font-weight: 800; margin-top: 4px;">₹${formatNum(Math.round(valTotal))}</div>
        </div>
      `);
    }

    if (cards.length >= 1) {
      return `
        <div class="stats-grid report-kpi-banner no-print mb-4" style="display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; margin-bottom: 20px;">
          ${cards.join('')}
        </div>
      `;
    }
    return '';
  }

  function paginateReportTables(container, html) {
    const hasCustomStats = html.includes('stats-grid') || html.includes('report-kpi-banner');
    const kpiBanner = hasCustomStats ? '' : buildReportKpiBanner(container);

    container.innerHTML = kpiBanner + html;
    
    const tables = container.querySelectorAll('table.data-table');
    if (!tables.length) return;
    
    tables.forEach((table) => {
      const tbody = table.querySelector('tbody');
      if (!tbody) return;
      
      const rows = Array.from(tbody.querySelectorAll('tr'));
      if (!rows.length) return;
      
      // Separate TOTAL row if present so it remains pinned at bottom on all pages
      let totalRowHtml = '';
      const lastRow = rows[rows.length - 1];
      const isTotal = lastRow && (
        lastRow.textContent.includes('TOTAL') || 
        lastRow.classList.contains('total-row') || 
        (lastRow.classList.contains('text-danger') && lastRow.querySelector('td[colspan]'))
      );
      if (isTotal) {
        totalRowHtml = rows.pop().outerHTML;
      }

      // Structure all data rows for fast sorting and searching
      const allRowData = rows.map((r, idx) => ({
        idx,
        html: r.outerHTML,
        text: r.textContent.toLowerCase(),
        cells: Array.from(r.children).map(td => td.textContent.trim())
      }));

      let currentQuery = '';
      let filteredData = allRowData.slice();
      let sortCol = -1;
      let sortDir = 'none';
      let currentPage = 1;
      let itemsPerPage = 50;

      const tableWrap = table.closest('.table-wrap') || table.parentElement;

      // Clean up any existing toolbar / pagination
      const prevToolbar = tableWrap.parentElement.querySelector('.report-table-toolbar');
      if (prevToolbar) prevToolbar.remove();
      const prevPaginator = tableWrap.parentElement.querySelector('.report-pagination');
      if (prevPaginator) prevPaginator.remove();

      // Create Instant Search & Count Toolbar
      const toolbar = document.createElement('div');
      toolbar.className = 'report-table-toolbar flex justify-between items-center mb-3 no-print';
      toolbar.style.cssText = 'flex-wrap: wrap; gap: 10px; padding: 4px 2px;';
      toolbar.innerHTML = `
        <div class="flex items-center gap-2">
          <span class="text-xs text-muted font-medium">
            Records: <strong class="table-record-count text-blue">${allRowData.length}</strong>
          </span>
          <span class="text-xs filter-tag" style="display:none; color: var(--accent-amber); font-weight: 600;">(filtered)</span>
        </div>
        <div class="flex items-center" style="position: relative; max-width: 320px; width: 100%;">
          <span style="position: absolute; left: 10px; top: 50%; transform: translateY(-50%); font-size: 13px; color: var(--text-muted); pointer-events: none;">🔍</span>
          <input type="text" class="form-control form-control-sm report-table-search" placeholder="Instant filter in table..." style="padding-left: 30px; padding-right: 26px; font-size: 12px; height: 32px; border-radius: 6px; width: 100%;">
          <button type="button" class="btn btn-ghost btn-xs clear-search-btn" title="Clear filter" style="display:none; position: absolute; right: 4px; top: 50%; transform: translateY(-50%); padding: 2px 6px; font-size: 11px; color: var(--text-muted);">✕</button>
        </div>
      `;
      tableWrap.before(toolbar);

      // Create Pagination Bar
      const paginator = document.createElement('div');
      paginator.className = 'report-pagination flex justify-between items-center p-4 no-print';
      paginator.style.cssText = 'border-top:1px solid var(--border); flex-wrap:wrap; gap:12px; background:var(--bg-glass-hover); border-radius: 0 0 var(--radius-md) var(--radius-md); margin-bottom: 16px;';
      tableWrap.after(paginator);

      function parseSortVal(str) {
        if (!str || str === '—' || str === '-') return -Infinity;
        const clean = String(str).replace(/[₹$,\s]/g, '');
        if (clean.endsWith('%')) {
          const num = parseFloat(clean.slice(0, -1));
          if (!isNaN(num)) return num;
        }
        const num = parseFloat(clean);
        if (!isNaN(num) && /^-?\d+(\.\d+)?$/.test(clean)) {
          return num;
        }
        if (/^\d{4}-\d{2}-\d{2}/.test(str)) {
          const ts = new Date(str).getTime();
          if (!isNaN(ts)) return ts;
        }
        return String(str).toLowerCase();
      }

      function applySort() {
        if (sortCol < 0 || sortDir === 'none') {
          filteredData.sort((a, b) => a.idx - b.idx);
          return;
        }
        filteredData.sort((a, b) => {
          const va = parseSortVal(a.cells[sortCol]);
          const vb = parseSortVal(b.cells[sortCol]);
          let cmp = 0;
          if (typeof va === 'number' && typeof vb === 'number') {
            cmp = va - vb;
          } else {
            cmp = String(va).localeCompare(String(vb));
          }
          return sortDir === 'asc' ? cmp : -cmp;
        });
      }

      // Setup interactive clickable headers
      const thElements = Array.from(table.querySelectorAll('thead th'));
      thElements.forEach((th, cIdx) => {
        th.style.cursor = 'pointer';
        th.style.userSelect = 'none';
        th.title = 'Click to sort';

        const indicator = document.createElement('span');
        indicator.className = 'sort-indicator';
        indicator.style.cssText = 'margin-left: 6px; font-size: 10px; opacity: 0.35; font-weight: normal;';
        indicator.textContent = '⇅';
        th.appendChild(indicator);

        th.addEventListener('click', () => {
          if (sortCol === cIdx) {
            sortDir = sortDir === 'asc' ? 'desc' : (sortDir === 'desc' ? 'none' : 'asc');
          } else {
            sortCol = cIdx;
            sortDir = 'asc';
          }

          thElements.forEach((h, i) => {
            const ind = h.querySelector('.sort-indicator');
            if (!ind) return;
            if (i === sortCol) {
              if (sortDir === 'asc') {
                ind.textContent = '▲';
                ind.style.opacity = '1';
                ind.style.color = 'var(--primary)';
              } else if (sortDir === 'desc') {
                ind.textContent = '▼';
                ind.style.opacity = '1';
                ind.style.color = 'var(--primary)';
              } else {
                ind.textContent = '⇅';
                ind.style.opacity = '0.35';
                ind.style.color = '';
              }
            } else {
              ind.textContent = '⇅';
              ind.style.opacity = '0.35';
              ind.style.color = '';
            }
          });

          applySort();
          currentPage = 1;
          renderTable();
        });
      });

      // Filter input listener
      const searchInput = toolbar.querySelector('.report-table-search');
      const clearBtn = toolbar.querySelector('.clear-search-btn');
      const countEl = toolbar.querySelector('.table-record-count');
      const filterTag = toolbar.querySelector('.filter-tag');

      searchInput?.addEventListener('input', (e) => {
        currentQuery = (e.target.value || '').trim().toLowerCase();
        if (clearBtn) clearBtn.style.display = currentQuery ? 'block' : 'none';
        if (filterTag) filterTag.style.display = currentQuery ? 'inline' : 'none';

        if (!currentQuery) {
          filteredData = allRowData.slice();
        } else {
          filteredData = allRowData.filter(r => r.text.includes(currentQuery));
        }

        if (countEl) countEl.textContent = filteredData.length;
        applySort();
        currentPage = 1;
        renderTable();
      });

      clearBtn?.addEventListener('click', () => {
        if (searchInput) searchInput.value = '';
        currentQuery = '';
        clearBtn.style.display = 'none';
        if (filterTag) filterTag.style.display = 'none';
        filteredData = allRowData.slice();
        if (countEl) countEl.textContent = filteredData.length;
        applySort();
        currentPage = 1;
        renderTable();
      });

      function renderTable() {
        const totalItems = filteredData.length;
        const isAll = itemsPerPage === 'ALL';
        const totalPages = isAll ? 1 : Math.ceil(totalItems / itemsPerPage) || 1;
        if (currentPage > totalPages) currentPage = totalPages;
        if (currentPage < 1) currentPage = 1;

        const startIdx = isAll ? 0 : (currentPage - 1) * itemsPerPage;
        const endIdx = isAll ? totalItems : currentPage * itemsPerPage;

        if (totalItems === 0) {
          tbody.innerHTML = `<tr><td colspan="${thElements.length || 10}" class="text-center p-6 text-muted" style="padding: 32px 0;">No matching records found for "<strong>${currentQuery}</strong>"</td></tr>`;
        } else {
          tbody.innerHTML = filteredData.slice(startIdx, endIdx).map(r => r.html).join('') + (totalRowHtml || '');
        }

        // Hide pagination controls if total filtered items is <= 50 and using default size
        if (allRowData.length <= 50 && totalItems <= 50 && itemsPerPage === 50) {
          paginator.style.display = 'none';
          return;
        }
        paginator.style.display = 'flex';

        paginator.innerHTML = `
          <div class="text-sm text-muted">
            Showing <strong>${totalItems === 0 ? 0 : startIdx + 1}</strong> to <strong>${Math.min(endIdx, totalItems)}</strong> of <strong>${totalItems}</strong> entries
          </div>
          <div class="flex items-center gap-4">
            <div class="flex items-center gap-1.5 text-xs text-muted">
              <span>Per page:</span>
              <div class="btn-group" style="display:inline-flex; border-radius:4px; overflow:hidden; border:1px solid var(--border);">
                ${[50, 100, 250, 'ALL'].map(sz => `
                  <button type="button" class="btn btn-xs ${itemsPerPage === sz ? 'btn-primary' : 'btn-ghost'} page-sz-btn" data-size="${sz}" style="padding:2px 8px; border:none; border-radius:0;">
                    ${sz === 'ALL' ? 'All' : sz}
                  </button>
                `).join('')}
              </div>
            </div>
            <div class="flex gap-2">
              <button class="btn btn-secondary btn-xs prev-btn" ${currentPage === 1 ? 'disabled style="opacity:0.5; cursor:not-allowed;"' : ''}>◀ Previous</button>
              <span class="text-sm font-semibold flex items-center px-2">Page ${currentPage} of ${totalPages}</span>
              <button class="btn btn-secondary btn-xs next-btn" ${currentPage === totalPages ? 'disabled style="opacity:0.5; cursor:not-allowed;"' : ''}>Next ▶</button>
            </div>
          </div>
        `;

        paginator.querySelector('.prev-btn')?.addEventListener('click', () => {
          if (currentPage > 1) {
            currentPage--;
            renderTable();
            table.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        });
        paginator.querySelector('.next-btn')?.addEventListener('click', () => {
          if (currentPage < totalPages) {
            currentPage++;
            renderTable();
            table.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        });
        paginator.querySelectorAll('.page-sz-btn').forEach(btn => {
          btn.addEventListener('click', () => {
            const sz = btn.getAttribute('data-size');
            itemsPerPage = sz === 'ALL' ? 'ALL' : parseInt(sz, 10);
            currentPage = 1;
            renderTable();
          });
        });
      }

      renderTable();
    });
  }

  function closePartBatches() {
    const el = document.getElementById('inventory-detail-container');
    if (el) el.remove();
  }

  function openDefectiveBatchesModal(jmrefNo) {
    currentModalJmrefNo = jmrefNo;
    defectiveModalSearch = '';

    const item = activeTopDefectsMap[jmrefNo];
    if (!item) {
      showToast('No batch scrap details found for ' + jmrefNo, 'info');
      return;
    }

    const existing = document.getElementById('defective-batches-modal');
    if (existing) existing.remove();

    const modal = document.createElement('div');
    modal.className = 'modal-overlay';
    modal.id = 'defective-batches-modal';
    modal.style.zIndex = '2100';

    modal.innerHTML = `
      <div class="modal modal-lg" style="max-width: 880px; border-radius: 16px; width: 92%;">
        <div class="modal-header">
          <div>
            <h3 style="margin:0; font-size:17px; font-weight:700;">🚫 Batch Scrap &amp; Defect Details</h3>
            <p class="text-sm text-muted mt-1" style="margin:0;">
              Part: <strong class="text-teal">${item.jmrefNo}</strong> (${item.partNo}) | 
              Total Scrap: <strong class="text-danger">${formatNum(item.totalScrap)} pcs</strong>
            </p>
          </div>
          <button class="modal-close" onclick="document.getElementById('defective-batches-modal').remove()">✕</button>
        </div>
        <div class="modal-body" style="padding: 16px;">
          <div style="margin-bottom: 12px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
            <span class="text-sm font-semibold text-muted">Showing ${item.batches.length} loss record(s)</span>
            <div class="search-input" style="max-width: 240px; margin: 0;">
              <span class="search-icon">&#128269;</span>
              <input type="text" id="defective-modal-search" class="form-control form-control-sm" placeholder="Search batch or notes..." oninput="ReportsModule.filterDefectiveModalBatches(this.value)">
            </div>
          </div>
          <div class="table-wrap" style="max-height: 400px; overflow-y: auto;">
            <table class="data-table" style="font-size:12px;">
              <thead>
                <tr>
                  <th style="width:35px;">#</th>
                  <th>Batch Number</th>
                  <th>Stage</th>
                  <th>Loss Date</th>
                  <th>Input Qty</th>
                  <th>Output Qty</th>
                  <th class="text-danger">Scrap Qty</th>
                  <th>Notes / Remarks</th>
                </tr>
              </thead>
              <tbody id="defective-modal-tbody">
                ${renderDefectiveModalRows(item.batches, '')}
              </tbody>
            </table>
          </div>
        </div>
        <div class="modal-footer" style="justify-content: space-between; align-items: center;">
          <span class="text-sm font-bold text-danger">Total Scrap Qty: ${formatNum(item.totalScrap)} pcs</span>
          <button class="btn btn-secondary" onclick="document.getElementById('defective-batches-modal').remove()">Close</button>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
  }

  function renderDefectiveModalRows(batches, searchVal) {
    let filtered = batches;
    if (searchVal) {
      const q = searchVal.toLowerCase();
      filtered = filtered.filter(b => 
        (b.batchNo || '').toLowerCase().includes(q) ||
        (b.stage || '').toLowerCase().includes(q) ||
        (b.notes || '').toLowerCase().includes(q)
      );
    }

    if (!filtered.length) {
      return `<tr><td colspan="8" class="text-center text-muted" style="padding:24px;">No matching batch loss records found</td></tr>`;
    }

    return filtered.map((b, idx) => `
      <tr>
        <td class="text-muted">${idx + 1}</td>
        <td><strong class="text-blue">${b.batchNo}</strong></td>
        <td><span class="badge badge-teal">${b.stage}</span></td>
        <td>${b.date}</td>
        <td>${formatNum(b.inputQty)}</td>
        <td>${formatNum(b.outputQty)}</td>
        <td class="font-bold text-danger">${formatNum(b.lossQty)} pcs</td>
        <td class="text-sm text-muted">${b.notes}</td>
      </tr>
    `).join('');
  }

  function filterDefectiveModalBatches(val) {
    defectiveModalSearch = val;
    const item = activeTopDefectsMap[currentModalJmrefNo];
    if (!item) return;
    const tbody = document.getElementById('defective-modal-tbody');
    if (tbody) {
      tbody.innerHTML = renderDefectiveModalRows(item.batches, val);
    }
  }

  function openDailySummaryBatchesModal(key) {
    currentDailySummaryModalKey = key;
    dailySummaryModalSearch = '';

    let item = activeDailySummaryMap[key];
    if (!item) {
      const foundKey = Object.keys(activeDailySummaryMap).find(k => 
        k.toLowerCase() === key.toLowerCase() ||
        (activeDailySummaryMap[k].jmrefNo && activeDailySummaryMap[k].jmrefNo.toLowerCase() === key.toLowerCase()) ||
        (activeDailySummaryMap[k].partNo && activeDailySummaryMap[k].partNo.toLowerCase() === key.toLowerCase())
      );
      if (foundKey) item = activeDailySummaryMap[foundKey];
    }

    if (!item) {
      // Dynamic fallback if modal opened without pre-cached map
      const master = DB.Master.all();
      const p = master.find(m => 
        (m.jmrefNo && m.jmrefNo.toLowerCase() === key.toLowerCase()) ||
        (m.partNo && m.partNo.toLowerCase() === key.toLowerCase())
      ) || {};
      const batches = DB.Batches.all().filter(b => 
        (b.jmrefNo && b.jmrefNo.toLowerCase() === key.toLowerCase()) ||
        (b.partNo && b.partNo.toLowerCase() === key.toLowerCase())
      );
      const batchIds = new Set(batches.map(b => b.id));
      const sRecs = DB.StageRecords.all().filter(r => batchIds.has(r.batchId));
      
      const records = [];
      const uniqueBatchIds = new Set();
      sRecs.forEach(r => {
        const b = batches.find(x => x.id === r.batchId);
        records.push({
          batchId: r.batchId,
          batchNo: b ? (b.batchNo || '—') : '—',
          stage: STAGE_LABELS[r.stage] || r.stage || '—',
          rawStage: r.stage,
          date: r.date || (r.createdAt ? r.createdAt.slice(0, 10) : '—'),
          inputQty: Number(r.inputQty || 0),
          outputQty: Number(r.outputQty || 0),
          lossQty: Number(r.lossQty || 0),
          reprocessQty: Number(r.reprocessQty || 0),
          notes: r.notes || '',
          currentStage: b ? (STAGE_LABELS[b.currentStage] || b.currentStage || '—') : '—',
          status: b ? (b.status === 'completed' ? 'Completed' : (b.status === 'rejected' ? 'Rejected' : 'Active WIP')) : '—'
        });
        uniqueBatchIds.add(r.batchId);
      });

      item = {
        jmrefNo: p.jmrefNo || key,
        partNo: p.partNo || '—',
        description: p.description || '—',
        fromDate: 'All Processed',
        toDate: 'History',
        records,
        uniqueBatchIds
      };
    }

    if (!item || !item.records || item.records.length === 0) {
      showToast('No batch processing records found for ' + key, 'info');
      return;
    }

    const existing = document.getElementById('daily-summary-batches-modal');
    if (existing) existing.remove();

    const uniqueBatchesCount = item.uniqueBatchIds ? item.uniqueBatchIds.size : new Set(item.records.map(r => r.batchId)).size;
    const totalInput = item.records.reduce((s, r) => s + (r.inputQty || 0), 0);
    const totalOutput = item.records.reduce((s, r) => s + (r.outputQty || 0), 0);
    const totalScrap = item.records.reduce((s, r) => s + (r.lossQty || 0), 0);
    const totalReprocess = item.records.reduce((s, r) => s + (r.reprocessQty || 0), 0);

    const safeJmref = String(item.jmrefNo || key).replace(/"/g, '&quot;');
    const safePart = String(item.partNo || '').replace(/"/g, '&quot;');
    const safeDesc = String(item.description || '').replace(/"/g, '&quot;');

    const modal = document.createElement('div');
    modal.className = 'modal-overlay';
    modal.id = 'daily-summary-batches-modal';
    modal.style.zIndex = '2100';
    modal.onclick = function(e) { if (e.target === modal) modal.remove(); };

    modal.innerHTML = `
      <div class="modal modal-lg" style="max-width: 1020px; border-radius: 16px; width: 95%; max-height: 90vh; display: flex; flex-direction: column;">
        <div class="modal-header" style="flex-shrink: 0;">
          <div>
            <h3 style="margin:0; font-size:17px; font-weight:700;">📦 Processed Batches &mdash; <span class="text-teal">${safeJmref}</span> (${safePart})</h3>
            <p class="text-sm text-muted mt-1" style="margin:0;">
              Period: <strong>${item.fromDate} to ${item.toDate}</strong> &bull; ${safeDesc}
            </p>
          </div>
          <button class="modal-close" onclick="document.getElementById('daily-summary-batches-modal').remove()">✕</button>
        </div>

        <div class="modal-body" style="padding: 16px; overflow-y: auto; flex: 1;">
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 12px; margin-bottom: 16px;">
            <div style="background: var(--bg-primary); border: 1px solid var(--border); border-radius: 8px; padding: 10px; text-align: center;">
              <div class="text-xs text-muted">Batches Processed</div>
              <div class="font-bold text-blue" style="font-size: 18px; margin-top: 4px;">${uniqueBatchesCount}</div>
            </div>
            <div style="background: var(--bg-primary); border: 1px solid var(--border); border-radius: 8px; padding: 10px; text-align: center;">
              <div class="text-xs text-muted">Stage Transactions</div>
              <div class="font-bold text-teal" style="font-size: 18px; margin-top: 4px;">${item.records.length}</div>
            </div>
            <div style="background: var(--bg-primary); border: 1px solid var(--border); border-radius: 8px; padding: 10px; text-align: center;">
              <div class="text-xs text-muted">Total Input Qty</div>
              <div class="font-bold" style="font-size: 18px; margin-top: 4px; color: var(--primary);">${formatNum(totalInput)}</div>
            </div>
            <div style="background: var(--bg-primary); border: 1px solid var(--border); border-radius: 8px; padding: 10px; text-align: center;">
              <div class="text-xs text-muted">Total Output Qty</div>
              <div class="font-bold text-success" style="font-size: 18px; margin-top: 4px;">${formatNum(totalOutput)}</div>
            </div>
            <div style="background: var(--bg-primary); border: 1px solid var(--border); border-radius: 8px; padding: 10px; text-align: center;">
              <div class="text-xs text-muted">Total Scrapped</div>
              <div class="font-bold text-danger" style="font-size: 18px; margin-top: 4px;">${formatNum(totalScrap)}</div>
            </div>
            <div style="background: var(--bg-primary); border: 1px solid var(--border); border-radius: 8px; padding: 10px; text-align: center;">
              <div class="text-xs text-muted">Reprocess Qty</div>
              <div class="font-bold text-warning" style="font-size: 18px; margin-top: 4px;">${formatNum(totalReprocess)}</div>
            </div>
          </div>

          <div style="margin-bottom: 12px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
            <span class="text-sm font-semibold text-muted">Showing all batch stage processing records</span>
            <div class="search-input" style="max-width: 280px; margin: 0;">
              <span class="search-icon">&#128269;</span>
              <input type="text" id="daily-summary-modal-search" class="form-control form-control-sm" placeholder="Search batch, stage, notes..." oninput="ReportsModule.filterDailySummaryModalBatches(this.value)">
            </div>
          </div>

          <div class="table-wrap" style="max-height: 420px; overflow-y: auto;">
            <table class="data-table" style="font-size:12px;">
              <thead>
                <tr>
                  <th style="width:35px;">#</th>
                  <th>Batch Number</th>
                  <th>Stage Processed</th>
                  <th>Process Date</th>
                  <th>Input Qty</th>
                  <th>Output Qty</th>
                  <th class="text-danger">Scrap Qty</th>
                  <th class="text-warning">Reprocess</th>
                  <th>Current Stage</th>
                  <th>Status</th>
                  <th>Notes</th>
                </tr>
              </thead>
              <tbody id="daily-summary-modal-tbody">
                ${renderDailySummaryModalRows(item.records, '')}
              </tbody>
            </table>
          </div>
        </div>

        <div class="modal-footer" style="flex-shrink: 0; justify-content: space-between; align-items: center;">
          <span class="text-xs text-muted">Batches processed across multiple stages will display each stage transaction above.</span>
          <button class="btn btn-secondary" onclick="document.getElementById('daily-summary-batches-modal').remove()">Close</button>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
  }

  function renderDailySummaryModalRows(records, searchVal) {
    let filtered = records;
    if (searchVal) {
      const q = searchVal.toLowerCase();
      filtered = filtered.filter(b => 
        (b.batchNo || '').toLowerCase().includes(q) ||
        (b.stage || '').toLowerCase().includes(q) ||
        (b.notes || '').toLowerCase().includes(q) ||
        (b.status || '').toLowerCase().includes(q) ||
        (b.currentStage || '').toLowerCase().includes(q)
      );
    }

    if (!filtered.length) {
      return `<tr><td colspan="11" class="text-center text-muted" style="padding:24px;">No matching batch processing records found</td></tr>`;
    }

    return filtered.map((b, idx) => {
      const statusBadge = b.status === 'Completed' ? 'badge-green' : (b.status === 'Rejected' ? 'badge-red' : 'badge-amber');
      const safeNotes = String(b.notes || '').replace(/"/g, '&quot;');
      return `
        <tr>
          <td class="text-muted text-xs">${idx + 1}</td>
          <td><strong class="text-blue font-mono">${b.batchNo}</strong></td>
          <td><span class="badge badge-teal">${b.stage}</span></td>
          <td class="font-semibold text-xs">${formatDate(b.date)}</td>
          <td>${b.inputQty > 0 ? formatNum(b.inputQty) : '—'}</td>
          <td class="font-semibold">${b.outputQty > 0 ? formatNum(b.outputQty) : '—'}</td>
          <td class="${b.lossQty > 0 ? 'font-bold text-danger' : 'text-muted'}">${b.lossQty > 0 ? formatNum(b.lossQty) + ' pcs' : '—'}</td>
          <td class="${b.reprocessQty > 0 ? 'font-bold text-warning' : 'text-muted'}">${b.reprocessQty > 0 ? formatNum(b.reprocessQty) : '—'}</td>
          <td><span class="badge badge-blue">${b.currentStage}</span></td>
          <td><span class="badge ${statusBadge}">${b.status}</span></td>
          <td class="text-xs text-muted" style="max-width:180px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${safeNotes}">${b.notes || '—'}</td>
        </tr>
      `;
    }).join('');
  }

  function filterDailySummaryModalBatches(val) {
    dailySummaryModalSearch = val;
    let item = activeDailySummaryMap[currentDailySummaryModalKey];
    if (!item) {
      const foundKey = Object.keys(activeDailySummaryMap).find(k => 
        k.toLowerCase() === currentDailySummaryModalKey.toLowerCase() ||
        (activeDailySummaryMap[k].jmrefNo && activeDailySummaryMap[k].jmrefNo.toLowerCase() === currentDailySummaryModalKey.toLowerCase())
      );
      if (foundKey) item = activeDailySummaryMap[foundKey];
    }
    if (!item) return;
    const tbody = document.getElementById('daily-summary-modal-tbody');
    if (tbody) {
      tbody.innerHTML = renderDailySummaryModalRows(item.records, val);
    }
  }

  window.exportCSV = exportCSV;
  window.exportExcel = exportExcel;
  window.applyDatePreset = applyDatePreset;
  window.openDeviatedBatchesModal = openDeviatedBatchesModal;
  window.openRmBatchesModal = openRmBatchesModal;
  window.filterRmBatchesModal = filterRmBatchesModal;
  window.setRmBatchesStageTab = setRmBatchesStageTab;
  window.exportRmBatchesModalCSV = exportRmBatchesModalCSV;
  window.closeRmBatchesModal = closeRmBatchesModal;
  window.openSubconRmBalanceModal = openSubconRmBalanceModal;
  window.closeSubconRmBalanceModal = closeSubconRmBalanceModal;
  window.filterSubconRmBalanceModal = filterSubconRmBalanceModal;
  window.setSubconRmBalanceStatusFilter = setSubconRmBalanceStatusFilter;
  window.exportSubconRmBalanceCSV = exportSubconRmBalanceCSV;

  return { render, filterReportsHub, selectHubCategory, renderReportsHub, REPORT_GROUPS, REPORTS, filterAging, showPartBatches, closePartBatches, openDefectiveBatchesModal, filterDeviatedModalBatches, openDailySummaryBatchesModal, filterDailySummaryModalBatches, openDeviatedBatchesModal, filterDeviatedModalBatches, exportDeviatedBatchesCSV, exportCSV, exportExcel, applyDatePreset, openRmBatchesModal, filterRmBatchesModal, setRmBatchesStageTab, exportRmBatchesModalCSV, closeRmBatchesModal, openSubconRmBalanceModal, closeSubconRmBalanceModal, filterSubconRmBalanceModal, setSubconRmBalanceStatusFilter, exportSubconRmBalanceCSV };
})();

if (typeof window !== 'undefined') {
  window.GenealogyModule = window.GenealogyModule || {
    openBatchModal: (batchIdOrNo) => (window.App && window.App.showBatchGenealogy) ? window.App.showBatchGenealogy(batchIdOrNo) : null,
    showBatchGenealogy: (batchIdOrNo) => (window.App && window.App.showBatchGenealogy) ? window.App.showBatchGenealogy(batchIdOrNo) : null
  };
}
