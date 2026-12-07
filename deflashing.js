// ============================================================
// deflashing.js — Manual DE Flashing Department Module
// ============================================================
const DeflashingModule = (() => {
  let _activeBatch = null;
  function getInputQty(batchId) {
    const recs = DB.StageRecords.byBatch(batchId).filter(r => r.movedTo === 'deflashing');
    if (!recs.length) return (DB.Batches.find(batchId)||{}).initialQty||0;
    const lastRec = recs[recs.length - 1];
    return lastRec.isRecheck ? lastRec.recheckQty : lastRec.outputQty;
  }

  const STAGE_LABELS = { 
    production: 'Production', 
    cryogenic: 'Cryogenic', 
    deflashing: 'Flash Removal', 
    trimming: 'Trimming', 
    'post-curing': 'Post Curing',
    'waiting-visual': 'Waiting for Visual Inspection',
    visual: 'Visual Inspection', 
    gauge: 'Gauge Inspection', 
    quality: 'Quality Final', 
    store: 'Store' 
  };

  let historySearch = '';
  let pendingSearch = '';
  let currentPage = 1;
  const itemsPerPage = 50;

  function render() {
    currentPage = 1;
    pendingSearch = '';
    const el = document.getElementById('content');
    const batches = DB.Batches.byStage('deflashing');
    const history = DB.StageRecords.byStage('deflashing');
    const thisMonth = new Date().toISOString().slice(0,7);
    const monthLoss = DB.LossTracker.byStage('deflashing').filter(l=>(l.date||'').startsWith(thisMonth)).reduce((s,l)=>s+(l.lossQty||0),0);
    const totalQty = batches.reduce((sum, b) => sum + getInputQty(b.id), 0);
    el.innerHTML = `
      <div class="animate-in">
        <div class="mb-6"><h2 class="font-bold" style="font-size:20px;">Flash Removal</h2><p class="text-sm text-muted mt-1">Process batches through Flash Removal</p></div>
        <div class="stats-grid" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr));max-width:700px;margin-bottom:24px;">
          <div class="stat-card amber"><div class="stat-label">Pending Batches</div><div class="stat-value amber">${batches.length}</div></div>
          <div class="stat-card blue"><div class="stat-label">Total WIP Qty</div><div class="stat-value blue">${formatNum(totalQty)}</div></div>
          <div class="stat-card red"><div class="stat-label">Loss This Month</div><div class="stat-value red">${formatNum(monthLoss)}</div></div>
          <div class="stat-card teal"><div class="stat-label">Total Processed</div><div class="stat-value teal">${history.length}</div></div>
        </div>
        <div class="tabs" id="de-tabs">
          <button class="tab-btn active" data-tab="pending">Pending Batches</button>
          <button class="tab-btn" data-tab="history">History</button>
        </div>
        <div id="de-content">${pendingTab(batches)}</div>
      </div>
      ${processModal()}${rejectModal()}`;
    document.querySelectorAll('#de-tabs .tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        currentPage = 1;
        document.querySelectorAll('#de-tabs .tab-btn').forEach(b=>b.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById('de-content').innerHTML = btn.dataset.tab==='pending' ? pendingTab(DB.Batches.byStage('deflashing', pendingSearch)) : historyTab();
      });
    });
  }

  function pendingTab(batches) {
    let filtered = [...batches].sort((a, b) => ((Number(b.internalBatchNo) || 0) - (Number(a.internalBatchNo) || 0)) || (b.createdAt || '').localeCompare(a.createdAt || ''));
    if (pendingSearch) {
      const q = pendingSearch.toLowerCase();
      filtered = filtered.filter(b => (b.batchNo || '').toLowerCase().includes(q));
    }
    if (!filtered.length && !pendingSearch) return `<div class="card card-body"><div class="empty-state"><div class="empty-icon">&#128295;</div><p>No batches in Flash Removal stage</p></div></div>`;
    
    const totalItems = filtered.length;
    const totalPages = Math.ceil(totalItems / itemsPerPage) || 1;
    if (currentPage > totalPages) currentPage = totalPages;
    if (currentPage < 1) currentPage = 1;
    const startIdx = (currentPage - 1) * itemsPerPage;
    const endIdx = currentPage * itemsPerPage;
    const pageItems = filtered.slice(startIdx, endIdx);

    const rows = pageItems.map(b => {
      const inputQty = getInputQty(b.id);
      return `<tr>
        <td><input type="checkbox" class="bulk-stage-check" value="${b.id}" style="cursor:pointer;" onclick="event.stopPropagation()"></td>
        <td class="font-semibold text-blue">${b.batchNo}</td>
        <td>${b.partNo||'—'}</td>
        <td><span class="badge badge-teal">${b.jmrefNo||'—'}</span></td>
        <td class="font-semibold">${formatNum(inputQty)}</td>
        <td>${App.getStageAgingChip(b, 'deflashing')}</td>
        <td class="text-muted text-sm">${(b.createdAt||'').slice(0,10)}</td>
        <td>
          <div class="flex gap-2">
            <button class="btn btn-amber btn-xs" onclick="DeflashingModule.openProcess('${b.id}',${inputQty})">Process &amp; Move</button>
            <button class="btn btn-danger btn-xs" onclick="DeflashingModule.openReject('${b.id}')">Reject</button>
          </div>
        </td>
      </tr>`;
    }).join('');
    return `<div class="card">
      <div class="card-header" style="flex-direction:row; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
        <div style="display:flex; align-items:center; gap:16px;">
          <h3>Pending Batches</h3>
          <button class="btn btn-secondary btn-sm" onclick="App.bulkPrintStageSelected()" style="padding:4px 12px; height:32px; display:flex; align-items:center; gap:6px;">🖨️ Bulk Print</button>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
          <div class="search-input" style="max-width: 250px; margin: 0;">
            <span class="search-icon">&#128269;</span>
            <input type="text" id="de-pending-search" class="form-control form-control-sm" placeholder="Search by Batch No..." value="${pendingSearch}" oninput="DeflashingModule.filterPending(this.value)">
          </div>
          <button class="btn btn-secondary btn-sm" onclick="Scanner.start('de-pending-search', (val) => DeflashingModule.filterPending(val))" style="padding: 4px 8px; display: flex; align-items: center; justify-content: center; height: 32px;" title="Scan QR Code">📷</button>
        </div>
      </div>
      </div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th><input type="checkbox" onclick="App.toggleAllStageChecks(this)" style="cursor:pointer;"></th><th>Batch No</th><th>Part No</th><th>JMREF</th><th>Input Qty</th><th>Stage Aging</th><th>Received</th><th>Actions</th></tr></thead><tbody>${rows || '<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--text-muted);">No matching batches found</td></tr>'}</tbody></table></div>
      ${totalPages > 1 ? `
      <div class="flex justify-between items-center p-4" style="border-top:1px solid var(--border); flex-wrap:wrap; gap:12px; background:var(--bg-glass-hover);">
        <div class="text-sm text-muted">
          Showing <strong>${startIdx + 1}</strong> to <strong>${Math.min(endIdx, totalItems)}</strong> of <strong>${totalItems}</strong> entries
        </div>
        <div class="flex gap-2">
          <button class="btn btn-secondary btn-xs" onclick="DeflashingModule.changePage(${currentPage - 1})" ${currentPage === 1 ? 'disabled' : ''}>◀ Previous</button>
          <span class="text-sm font-semibold flex items-center px-2">Page ${currentPage} of ${totalPages}</span>
          <button class="btn btn-secondary btn-xs" onclick="DeflashingModule.changePage(${currentPage + 1})" ${currentPage === totalPages ? 'disabled' : ''}>Next ▶</button>
        </div>
      </div>` : ''}
    </div>`;
  }

  function historyTab() {
    let recs = DB.StageRecords.byStage('deflashing');
    const vendors = DB.Vendors.all();
    
    if (historySearch) {
      const q = historySearch.toLowerCase();
      recs = recs.filter(r => {
        const b = DB.Batches.find(r.batchId) || {};
        return (b.batchNo || '').toLowerCase().includes(q);
      });
    }

    recs.sort((a, b) => {
      const bObj = DB.Batches.find(b.batchId) || {};
      const aObj = DB.Batches.find(a.batchId) || {};
      const dateA = a.timestamp || a.date || aObj.receivedAt || aObj.createdAt || '';
      const dateB = b.timestamp || b.date || bObj.receivedAt || bObj.createdAt || '';
      const dateCompare = dateB.localeCompare(dateA);
      if (dateCompare !== 0) return dateCompare;
      return (bObj.batchNo || '').localeCompare(aObj.batchNo || '', undefined, { numeric: true, sensitivity: 'base' });
    });

    if (!recs.length) return `
      <div class="card card-body">
        <div style="display:flex; align-items:center; gap:8px; margin-bottom: 12px; max-width: 280px;">
          <input type="text" id="de-history-search" class="form-control form-control-sm" placeholder="Search by Batch No..." value="${historySearch}" oninput="DeflashingModule.filterHistory(this.value)">
          <button class="btn btn-secondary btn-sm" onclick="Scanner.start('de-history-search', (val) => DeflashingModule.filterHistory(val))" style="padding: 4px 8px; display: flex; align-items: center; justify-content: center; height: 32px;" title="Scan QR Code">📷</button>
        </div>
        <div class="empty-state"><div class="empty-icon">&#128202;</div><p>No processing history found</p></div>
      </div>`;

    const totalItems = recs.length;
    const totalPages = Math.ceil(totalItems / itemsPerPage) || 1;
    if (currentPage > totalPages) currentPage = totalPages;
    if (currentPage < 1) currentPage = 1;
    const startIdx = (currentPage - 1) * itemsPerPage;
    const endIdx = currentPage * itemsPerPage;
    const pageItems = recs.slice(startIdx, endIdx);

    const rows = pageItems.map(r => {
      const b = DB.Batches.find(r.batchId)||{};
      const v = vendors.find(vv=>vv.id===r.vendorId)||{};
      const pct = r.inputQty ? ((r.lossQty / r.inputQty) * 100).toFixed(1) + '%' : '0.0%';
      return `<tr>
        <td class="font-semibold">${b.batchNo||'—'}</td>
        <td>${b.jmrefNo||'—'}</td>
        <td>${v.name||'—'}</td>
        <td>${formatNum(r.inputQty)}</td>
        <td>${formatNum(r.outputQty)}</td>
        <td class="text-danger font-semibold">${formatNum(r.lossQty)}</td>
        <td><span class="badge badge-red">${pct}</span></td>
        <td><span class="badge badge-gray">${r.movedTo||'—'}</span></td>
        <td class="text-muted text-sm">${(r.date||'').slice(0,10)}</td>
      </tr>`;
    }).join('');

    return `
      <div class="card animate-in">
        <div class="card-header" style="flex-direction:row; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
          <h3>Processing History</h3>
          <div style="display:flex; align-items:center; gap:8px;">
            <div class="search-input" style="max-width: 250px; margin: 0;">
              <span class="search-icon">&#128269;</span>
              <input type="text" id="de-history-search" class="form-control form-control-sm" placeholder="Search by Batch No..." value="${historySearch}" oninput="DeflashingModule.filterHistory(this.value)">
            </div>
            <button class="btn btn-secondary btn-sm" onclick="Scanner.start('de-history-search', (val) => DeflashingModule.filterHistory(val))" style="padding: 4px 8px; display: flex; align-items: center; justify-content: center; height: 32px;" title="Scan QR Code">📷</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Batch</th><th>JMREF</th><th>Vendor</th><th>Input</th><th>Output</th><th>Loss</th><th>% Loss</th><th>Moved To</th><th>Date</th></tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        ${totalPages > 1 ? `
        <div class="flex justify-between items-center p-4" style="border-top:1px solid var(--border); flex-wrap:wrap; gap:12px; background:var(--bg-glass-hover);">
          <div class="text-sm text-muted">
            Showing <strong>${startIdx + 1}</strong> to <strong>${Math.min(endIdx, totalItems)}</strong> of <strong>${totalItems}</strong> entries
          </div>
          <div class="flex gap-2">
            <button class="btn btn-secondary btn-xs" onclick="DeflashingModule.changePage(${currentPage - 1})" ${currentPage === 1 ? 'disabled' : ''}>◀ Previous</button>
            <span class="text-sm font-semibold flex items-center px-2">Page ${currentPage} of ${totalPages}</span>
            <button class="btn btn-secondary btn-xs" onclick="DeflashingModule.changePage(${currentPage + 1})" ${currentPage === totalPages ? 'disabled' : ''}>Next ▶</button>
          </div>
        </div>` : ''}
      </div>`;
  }

  function filterHistory(val) {
    currentPage = 1;
    historySearch = val;
    const content = document.getElementById('de-content');
    if (content) {
      content.innerHTML = historyTab();
      const inp = document.getElementById('de-history-search');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    }
  }

  function processModal() {
    const vendors = DB.Vendors.byDept('deflashing');
    const shanthi = vendors.find(v => v.name.toLowerCase().includes('shanthi') || v.name.toLowerCase().includes('flash'));
    const vendorOpts = vendors.map(v => `<option value="${v.id}" ${shanthi && v.id === shanthi.id ? 'selected' : ''}>${v.name}</option>`).join('');
    return `<div class="modal-overlay hidden" id="de-process-modal">
      <div class="modal modal-sm">
        <div class="modal-header"><h3>Process DE Flashing</h3><button class="modal-close" onclick="document.getElementById('de-process-modal').classList.add('hidden')">&#x2715;</button></div>
        <div class="modal-body">
          <input type="hidden" id="de-batch-id">
          <input type="hidden" id="de-input-qty">
          <div id="de-batch-info" style="padding:12px;background:var(--bg-input);border-radius:8px;margin-bottom:16px;"></div>
          <div class="form-row-2">
            <div class="form-group"><label class="form-label">Output Quantity <span class="required">*</span></label><input type="number" id="de-output-qty" class="form-control" min="0" oninput="DeflashingModule.calcLoss()"></div>
            <div class="form-group"><label class="form-label">Loss Quantity (Auto)</label><input type="text" id="de-loss-qty" class="form-control" readonly style="color:var(--accent-red);font-weight:700;"></div>
          </div>
          <div class="form-row-2">
            <div class="form-group" style="flex:1;">
              <label class="form-label">Destination <span class="required">*</span></label>
              <select id="de-destination" class="form-control" onchange="DeflashingModule.onDestinationChange()">
                <option value="waiting-trimming">Waiting for Trimming</option>
                <option value="trimming">Trimming</option>
                <option value="cryogenic">Cryogenic</option>
                <option value="post-curing">Post Curing</option>
                <option value="waiting-visual">Waiting for Visual inspection</option>
                <option value="visual">Visual Inspection</option>
              </select>
            </div>
            <div class="form-group hidden" id="de-vendor-group" style="flex:1;">
              <label class="form-label">Vendor <span class="required">*</span></label>
              <select id="de-vendor" class="form-control"><option value="">Select vendor...</option>${vendorOpts}</select>
            </div>
          </div>
          <div id="de-stock-fields" class="hidden">
            <hr style="margin: 16px 0; border: 0; border-top: 1px solid var(--border);">
            <h4 style="margin-bottom:12px; color:var(--primary); font-size:14px;">📦 Stock Upload Sub-Batch Details</h4>
            
            <div class="form-row-2">
              <div class="form-group" style="flex:1;">
                <label class="form-label">TR NO <span class="required">*</span></label>
                <input type="text" id="de-trno" class="form-control" placeholder="e.g. TR-01" oninput="DeflashingModule.updateDynamicBatchNo()">
              </div>
              <div class="form-group" style="flex:1;">
                <label class="form-label">Shift <span class="required">*</span></label>
                <select id="de-shift-move" class="form-control" onchange="DeflashingModule.updateDynamicBatchNo()">
                  <option value="day">Day (D)</option>
                  <option value="night">Night (N)</option>
                </select>
              </div>
            </div>

            <div class="form-row-2">
              <div class="form-group" style="flex:1;">
                <label class="form-label">Production Date <span class="required">*</span></label>
                <input type="date" id="de-date-move" class="form-control" onchange="DeflashingModule.updateDynamicBatchNo()">
              </div>
              <div class="form-group" style="flex:1;">
                <label class="form-label">Press No <span class="required">*</span></label>
                <input type="text" id="de-press-move" class="form-control" placeholder="e.g. PR-01" oninput="DeflashingModule.updateDynamicBatchNo()">
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">Production Type <span class="required">*</span></label>
              <div class="flex gap-3 mt-2">
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="radio" name="de-type-move" id="de-type-move-inhouse" value="inhouse" checked onchange="DeflashingModule.updateDynamicBatchNo()"> <span>In-House (I)</span></label>
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="radio" name="de-type-move" id="de-type-move-subcontractor" value="subcontractor" onchange="DeflashingModule.updateDynamicBatchNo()"> <span>Subcontractor (S)</span></label>
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">Sub-Batch No (Auto)</label>
              <input type="text" id="de-sub-batch-no" class="form-control" readonly style="opacity:0.8; font-weight:bold; color:var(--primary);">
            </div>
          </div>
          <div class="form-group"><label class="form-label">Notes</label><textarea id="de-notes" class="form-control" rows="2"></textarea></div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-secondary" onclick="document.getElementById('de-process-modal').classList.add('hidden')">Cancel</button>
          <button class="btn btn-amber" onclick="DeflashingModule.process()">Move Batch</button>
        </div>
      </div>
    </div>`;
  }
  function rejectModal() {
    return `<div class="modal-overlay hidden" id="de-reject-modal">
      <div class="modal modal-sm">
        <div class="modal-header"><h3>Reject Batch</h3><button class="modal-close" onclick="document.getElementById('de-reject-modal').classList.add('hidden')">&#x2715;</button></div>
        <div class="modal-body">
          <input type="hidden" id="de-reject-id">
          <div id="de-reject-info" style="margin-bottom:16px;padding:12px;background:rgba(255,71,87,0.08);border:1px solid rgba(255,71,87,0.2);border-radius:8px;"></div>
          <div class="form-group"><label class="form-label">Rejection Reason</label><textarea id="de-reject-reason" class="form-control" rows="3"></textarea></div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-secondary" onclick="document.getElementById('de-reject-modal').classList.add('hidden')">Cancel</button>
          <button class="btn btn-danger" onclick="DeflashingModule.rejectBatch()">Confirm Reject</button>
        </div>
      </div>
    </div>`;
  }
  function onDestinationChange() {
    const dest = document.getElementById('de-destination').value;
    const vendorGroup = document.getElementById('de-vendor-group');
    const vendorSelect = document.getElementById('de-vendor');
    if (!vendorGroup || !vendorSelect) return;
    if (dest === 'trimming' || dest === 'deflashing') {
      vendorGroup.classList.remove('hidden');
      const vendors = DB.Vendors.byDept(dest);
      
      let defaultVendorId = '';
      if (dest === 'deflashing') {
        const shanthi = vendors.find(v => v.name.toLowerCase().includes('shanthi') || v.name.toLowerCase().includes('flash'));
        if (shanthi) defaultVendorId = shanthi.id;
      }

      if (vendors.length === 1) {
        vendorSelect.innerHTML = `<option value="${vendors[0].id}" selected>${vendors[0].name}</option>`;
        vendorSelect.value = vendors[0].id;
      } else {
        vendorSelect.innerHTML = '<option value="">Select vendor...</option>' + vendors.map(v => `<option value="${v.id}" ${v.id === defaultVendorId ? 'selected' : ''}>${v.name}</option>`).join('');
        vendorSelect.value = defaultVendorId || '';
      }
    } else {
      vendorGroup.classList.add('hidden');
      vendorSelect.innerHTML = '<option value="">Not required</option>';
      vendorSelect.value = '';
    }
  }
  let _deInputQty = 0;
  function openProcess(batchId, inputQty) {
    _deInputQty = inputQty;
    const b = DB.Batches.find(batchId)||{};
    if (b && window.QuickMovementHandler && QuickMovementHandler.isQuickMoveConfigured(b)) {
      QuickMovementHandler.openScannerModal(batchId);
      return;
    }
    _activeBatch = b;
    document.getElementById('de-batch-id').value = batchId;
    document.getElementById('de-input-qty').value = inputQty;
    
    const isStock = b.batchNo && b.batchNo.includes('-REC-');
    const stockFields = document.getElementById('de-stock-fields');
    if (stockFields) {
      if (isStock) {
        stockFields.classList.remove('hidden');
        document.getElementById('de-trno').value = '';
        document.getElementById('de-shift-move').value = 'day';
        document.getElementById('de-date-move').value = new Date().toISOString().slice(0,10);
        document.getElementById('de-press-move').value = '';
        document.getElementById('de-type-move-inhouse').checked = true;
        document.getElementById('de-sub-batch-no').value = '';
      } else {
        stockFields.classList.add('hidden');
      }
    }

    const lossInput = document.getElementById('de-loss-qty');
    if (lossInput) {
      if (isStock) {
        lossInput.removeAttribute('readonly');
        lossInput.style.color = 'var(--text)';
        lossInput.placeholder = 'Enter loss quantity';
      } else {
        lossInput.setAttribute('readonly', 'true');
        lossInput.style.color = 'var(--accent-red)';
        lossInput.placeholder = '';
      }
    }

    document.getElementById('de-batch-info').innerHTML = `<strong>${b.batchNo}</strong> — ${b.jmrefNo}<br><span class="text-muted text-sm">Input Qty: <strong>${formatNum(inputQty)}</strong></span>`;
    document.getElementById('de-destination').value = 'waiting-trimming';
    onDestinationChange();
    document.getElementById('de-output-qty').value = '';
    document.getElementById('de-loss-qty').value = '';
    document.getElementById('de-notes').value = '';
    document.getElementById('de-process-modal').classList.remove('hidden');
  }

  function updateDynamicBatchNo() {
    if (!_activeBatch) return;
    const trNo = (document.getElementById('de-trno')?.value || '').trim();
    const shift = document.getElementById('de-shift-move')?.value || 'day';
    const dateVal = document.getElementById('de-date-move')?.value || '';
    const pressNo = (document.getElementById('de-press-move')?.value || '').trim();
    const typeVal = document.querySelector('[name=de-type-move]:checked')?.value || 'inhouse';
    
    let dayStr = '';
    if (dateVal) {
      dayStr = dateVal.split('-')[2] || '';
    }
    
    const shiftCode = shift === 'night' ? 'N' : 'D';
    const typeCode = typeVal === 'subcontractor' ? 'S' : 'I';
    const subBatchInput = document.getElementById('de-sub-batch-no');
    if (subBatchInput) {
      if (trNo && dayStr && pressNo) {
        subBatchInput.value = `${_activeBatch.jmrefNo}-${trNo}-${dayStr}-${shiftCode}-${typeCode}-${pressNo}`;
      } else {
        subBatchInput.value = '';
      }
    }
  }
  function calcLoss() {
    const isStock = _activeBatch && _activeBatch.batchNo && _activeBatch.batchNo.includes('-REC-');
    if (!isStock) {
      const out = parseInt(document.getElementById('de-output-qty').value)||0;
      document.getElementById('de-loss-qty').value = Math.max(0, _deInputQty - out);
    }
  }
  async function process() {
    const run = async () => {
    try {
      const batchId = document.getElementById('de-batch-id').value;
    const checkBatch = DB.Batches.find(batchId);
    if (!checkBatch || checkBatch.currentStage !== 'deflashing' || (checkBatch.status !== 'active' && checkBatch.status !== 'missing')) {
      showToast('Error: This batch is no longer in the DE Flashing stage or is inactive.', 'error');
      document.getElementById('def-process-modal').classList.add('hidden');
      render();
      return;
    }
    const vendorId = document.getElementById('de-vendor').value;
    const outputQty = parseInt(document.getElementById('de-output-qty').value);
    const destination = document.getElementById('de-destination').value;
    const notes = document.getElementById('de-notes').value.trim();
    if ((destination === 'trimming' || destination === 'deflashing') && !vendorId) { showToast('Please select a vendor', 'error'); return; }
    if (isNaN(outputQty) || outputQty < 0) { showToast('Enter a valid output quantity', 'error'); return; }
    
    const lossQty = Math.max(0, _deInputQty - outputQty);
    if (lossQty > 0.10 * _deInputQty) {
      if (!notes) {
          showLossWarning(); return;
      }
    }
    const session = Auth.getSession();
    const batch = DB.Batches.find(batchId);
    const dateStr = new Date().toISOString().slice(0,10);
    const finalVendorId = (destination === 'trimming' || destination === 'deflashing') ? vendorId : '';

    const isStock = _activeBatch && _activeBatch.batchNo && _activeBatch.batchNo.includes('-REC-');
    if (isStock) {
      const trNo = (document.getElementById('de-trno')?.value || '').trim();
      const shift = document.getElementById('de-shift-move')?.value || 'day';
      const dateVal = document.getElementById('de-date-move')?.value || '';
      const pressNo = (document.getElementById('de-press-move')?.value || '').trim();
      const typeVal = document.querySelector('[name=de-type-move]:checked')?.value || 'inhouse';
      const subBatchNo = (document.getElementById('de-sub-batch-no')?.value || '').trim();
      const lossQty = parseInt(document.getElementById('de-loss-qty').value) || 0;
      
      if (!trNo) { showToast('Please enter a TR No', 'error'); return; }
      if (!dateVal) { showToast('Please select a production date', 'error'); return; }
      if (!pressNo) { showToast('Please enter a Press No', 'error'); return; }
      if (!subBatchNo) { showToast('Please fill all sub-batch fields', 'error'); return; }
      if (lossQty < 0) { showToast('Loss quantity cannot be negative', 'error'); return; }

      if (DB.Batches.all().some(b => b.batchNo === subBatchNo)) {
        showToast('Sub-batch number already exists: ' + subBatchNo, 'error');
        return;
      }

      const totalDeducted = outputQty + lossQty;
      if (lossQty > 0.10 * totalDeducted) {
        if (!notes) {
          showLossWarning(); return;
        }
      }
      

      const remainingQty = Math.max(0, (_activeBatch.initialQty || 0) - totalDeducted);
      const subBatchId = DB.genId();

      const splitOps = [
        {
          type: 'update',
          table: 'batches',
          id: _activeBatch.id,
          expectedStage: 'deflashing',
          expectedStatus: ['active', 'missing'],
          changes: {
            initialQty: remainingQty,
            status: remainingQty === 0 ? 'completed' : 'active',
            completedAt: remainingQty === 0 ? new Date().toISOString() : null
          }
        },
        {
          type: 'insert',
          table: 'batches',
          id: subBatchId,
          checkCloudDuplicate: true,
          record: {
            batchNo: subBatchNo,
            partId: _activeBatch.partId,
            partNo: _activeBatch.partNo,
            jmrefNo: _activeBatch.jmrefNo,
            description: _activeBatch.description,
            currentStage: destination,
            status: 'active',
            initialQty: outputQty,
            trNo,
            shift,
            productionType: typeVal,
            pressNo,
            productionDate: dateVal,
            createdAt: new Date().toISOString(),
            notes: 'Sub-batch created from Stock Upload pool batch: ' + _activeBatch.batchNo
          }
        },
        {
          type: 'insert',
          table: 'stageRecords',
          record: {
            batchId: subBatchId,
            stage: 'deflashing',
            inputQty: totalDeducted,
            outputQty: outputQty,
            lossQty: lossQty,
            vendorId: finalVendorId,
            movedTo: destination,
            movedFrom: 'deflashing',
            date: dateStr,
            recordedBy: session?.userId,
            notes: notes
          }
        }
      ];

      if (lossQty > 0) {
        splitOps.push({
          type: 'insert',
          table: 'lossTracker',
          record: {
            batchId: subBatchId,
            stage: 'deflashing',
            lossQty,
            date: dateStr,
            jmrefNo: _activeBatch.jmrefNo,
            partNo: _activeBatch.partNo
          }
        });
      }

      await DB.commitBatchAsync(splitOps);

      setTimeout(() => {
        const confirmPrint = confirm(`Would you like to print the label for the new sub-batch: ${subBatchNo}?`);
        if (confirmPrint) {
          window.printBarcode(subBatchId);
        }
      }, 500);

      document.getElementById('de-process-modal').classList.add('hidden');
      showToast('Sub-batch created and moved to ' + (STAGE_LABELS[destination] || destination), 'success');
      App.navigate(App.current);
      return;
    }

    const ops = [
      { type: 'insert', table: 'stageRecords', record: { batchId, stage:'deflashing', inputQty:_deInputQty, outputQty, lossQty, vendorId: finalVendorId, movedTo:destination, movedFrom:'deflashing', date:dateStr, recordedBy:session?.userId, notes:notes } },
      { type: 'update', table: 'batches', id: batchId, expectedStage: 'deflashing', expectedStatus: ['active', 'missing'], changes: { currentStage:destination } }
    ];
    if (lossQty > 0) ops.push({ type: 'insert', table: 'lossTracker', record: { batchId, stage:'deflashing', lossQty, date:dateStr, jmrefNo:batch?.jmrefNo, partNo:batch?.partNo } });
    await DB.commitBatchAsync(ops);
    document.getElementById('de-process-modal').classList.add('hidden');
    showToast('Batch moved to ' + (STAGE_LABELS[destination] || destination), 'success');
    if (typeof App !== 'undefined' && App.clearPendingRefresh) App.clearPendingRefresh();
    App.navigate(App.current);
  } catch (err) {
    console.error("Deflashing process error:", err);
    showToast("Could not process batch: " + (err.message || err), "error");
  }
    };
    return (typeof App !== 'undefined' && App.withButtonLoading)
      ? App.withButtonLoading('#def-process-modal .modal-footer .btn-amber', '⏳ Moving...', run)
      : run();
}
  function openReject(batchId) {
    const b = DB.Batches.find(batchId)||{};
    document.getElementById('de-reject-id').value = batchId;
    document.getElementById('de-reject-info').innerHTML = `Rejecting: <strong>${b.batchNo}</strong> — ${b.jmrefNo}`;
    document.getElementById('de-reject-reason').value = '';
    document.getElementById('de-reject-modal').classList.remove('hidden');
  }
  async function rejectBatch() {
    try {
      const batchId = document.getElementById('de-reject-id').value;
      const reason = document.getElementById('de-reject-reason').value.trim();
      const session = Auth.getSession();
      const batch = DB.Batches.find(batchId) || {};
      await DB.commitBatchAsync([
        { type: 'insert', table: 'rejectionTracker', record: { batchId, batchNo: batch.batchNo||'', jmrefNo: batch.jmrefNo||'', partNo: batch.partNo||'', stage:'deflashing', qty:getInputQty(batchId), date:new Date().toISOString(), reason, rejectedBy:session?.userId } },
        { type: 'update', table: 'batches', id: batchId, expectedStage: 'deflashing', expectedStatus: ['active', 'missing'], changes: { status:'rejected' } }
      ]);
      document.getElementById('de-reject-modal').classList.add('hidden');
      showToast('Batch rejected', 'success');
      render();
    } catch (err) {
      console.error("Deflashing reject error:", err);
      showToast("Could not reject batch online: " + (err.message || err), "error");
    }
  }
  let _filterTimer = null;
  function filterPending(val, isRemoteUpdate = false) {
    currentPage = 1;
    pendingSearch = val;
    if (_filterTimer) clearTimeout(_filterTimer);
    _filterTimer = setTimeout(() => {
      if (!isRemoteUpdate && val && window.triggerBackgroundSearch) {
        window.triggerBackgroundSearch(val, () => {
          const inp = document.getElementById('de-pending-search');
          if (inp && inp.value === val) filterPending(val, true);
        });
      }
      const content = document.getElementById('de-content');
      if (content) {
        const batches = DB.Batches.byStage('deflashing', pendingSearch);
        content.innerHTML = pendingTab(batches);
        const inp = document.getElementById('de-pending-search');
        if (inp) {
          if (inp.value !== val) inp.value = val;
          if (document.activeElement !== inp) inp.focus();
          try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch(e) {}
        }
      }
    }, isRemoteUpdate ? 0 : 120);
  }

  function changePage(page) {
    currentPage = page;
    const activeTab = document.querySelector('#de-tabs .tab-btn.active');
    const tabType = activeTab ? activeTab.dataset.tab : 'pending';
    const batches = DB.Batches.byStage('deflashing', pendingSearch);
    document.getElementById('de-content').innerHTML = tabType === 'pending' ? pendingTab(batches) : historyTab();
  }

  return { render, openProcess, calcLoss, process, openReject, rejectBatch, filterHistory, filterPending, updateDynamicBatchNo, onDestinationChange, changePage };
})();
window.DeflashingModule = DeflashingModule;
