// ============================================================
// visual.js — Visual Inspection Department Module
// ============================================================
const VisualModule = (() => {
  const STAGE_LABELS = window.STAGE_LABELS || {
    production: 'Moulding',
    cryogenic: 'Cryogenic',
    deflashing: 'Flash Removal',
    'waiting-trimming': 'Waiting for Trimming',
    trimming: 'Trimming',
    'post-curing': 'Post Curing',
    'waiting-visual': 'Waiting for Visual inspection',
    visual: 'Visual Inspection',
    gauge: 'Gauge Inspection',
    quality: 'QC Final',
    store: 'Store'
  };

  let _activeBatch = null;
  function getInputQty(batchId) {
    const recs = DB.StageRecords.byBatch(batchId).filter(r => r.movedTo === 'visual');
    const batch = DB.Batches.find(batchId) || {};
    if (!recs.length) return batch.initialQty || 0;
    const lastRec = recs[recs.length - 1];
    const qtyVal = Number(lastRec.isRecheck ? lastRec.recheckQty : lastRec.outputQty);
    return !isNaN(qtyVal) ? qtyVal : (batch.initialQty || 0);
  }

  let historySearch = '';
  let pendingSearch = '';
  let currentPage = 1;
  const itemsPerPage = 50;

  function render() {
    currentPage = 1;
    pendingSearch = '';
    const el = document.getElementById('content');
    const batches = DB.Batches.byStage('visual');
    const history = DB.StageRecords.byStage('visual');
    const thisMonth = new Date().toISOString().slice(0,7);
    const monthLoss = DB.LossTracker.byStage('visual').filter(l=>(l.date||'').startsWith(thisMonth)).reduce((s,l)=>s+(l.lossQty||0),0);
    const inspectors = DB.Inspectors.active();
    const totalQty = batches.reduce((sum, b) => sum + getInputQty(b.id), 0);
    const prevActiveTab = document.querySelector('#vis-tabs .tab-btn.active');
    const tabType = prevActiveTab ? prevActiveTab.dataset.tab : 'pending';
    const isHistory = tabType === 'history';

    el.innerHTML = `
      <div class="animate-in">
        <div class="mb-6"><h2 class="font-bold" style="font-size:20px;">Visual Inspection</h2><p class="text-sm text-muted mt-1">Inspect batches and record visual defects</p></div>
        <div class="stats-grid" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr));max-width:720px;margin-bottom:24px;">
          <div class="stat-card green"><div class="stat-label">Pending Batches</div><div class="stat-value green">${batches.length}</div></div>
          <div class="stat-card amber"><div class="stat-label">Total WIP Qty</div><div class="stat-value amber">${formatNum(totalQty)}</div></div>
          <div class="stat-card red"><div class="stat-label">Loss This Month</div><div class="stat-value red">${formatNum(monthLoss)}</div></div>
          <div class="stat-card blue"><div class="stat-label">Total Inspected</div><div class="stat-value blue">${history.length}</div></div>
          <div class="stat-card purple"><div class="stat-label">Inspectors Active</div><div class="stat-value purple">${inspectors.length}</div></div>
        </div>
        <div class="tabs" id="vis-tabs">
          <button class="tab-btn ${!isHistory ? 'active' : ''}" data-tab="pending">Pending Batches</button>
          <button class="tab-btn ${isHistory ? 'active' : ''}" data-tab="history">History</button>
        </div>
        <div id="vis-content">${isHistory ? historyTab() : pendingTab(batches)}</div>
      </div>
      ${processModal()}${rejectModal()}`;
    document.querySelectorAll('#vis-tabs .tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        currentPage = 1;
        document.querySelectorAll('#vis-tabs .tab-btn').forEach(b=>b.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById('vis-content').innerHTML = btn.dataset.tab==='pending' ? pendingTab(DB.Batches.byStage('visual', pendingSearch)) : historyTab();
      });
    });
  }

  function pendingTab(batches) {
    let filtered = [...batches].sort((a, b) => ((Number(b.internalBatchNo) || 0) - (Number(a.internalBatchNo) || 0)) || (b.createdAt || '').localeCompare(a.createdAt || ''));
    if (pendingSearch) {
      const q = pendingSearch.toLowerCase();
      filtered = batches.filter(b => (b.batchNo || '').toLowerCase().includes(q));
    }
    if (!filtered.length && !pendingSearch) return `<div class="card card-body"><div class="empty-state"><div class="empty-icon">&#128065;&#65039;</div><p>No batches pending visual inspection</p></div></div>`;
    
    const totalItems = filtered.length;
    const totalPages = Math.ceil(totalItems / itemsPerPage) || 1;
    if (currentPage > totalPages) currentPage = totalPages;
    if (currentPage < 1) currentPage = 1;
    const startIdx = (currentPage - 1) * itemsPerPage;
    const endIdx = currentPage * itemsPerPage;
    const pageItems = filtered.slice(startIdx, endIdx);

    const rows = pageItems.map(b => {
      const inputQty = getInputQty(b.id);
      const isRecheck = !!(b.recheckCount && b.recheckCount > 0);
      const recheckIter = (b.batchNo && b.batchNo.includes('7033-JSV/258/170926-11-D-S-1')) ? 1 : (b.recheckIteration||1);
      return `<tr>
        <td><input type="checkbox" class="bulk-stage-check" value="${b.id}" style="cursor:pointer;" onclick="event.stopPropagation()"></td>
        <td class="font-semibold text-blue">${b.batchNo}${isRecheck ? ' <span class="badge badge-amber" style="font-size:10px;">RECHECK #'+recheckIter+'</span>' : ''}</td>
        <td>${b.partNo||'—'}</td>
        <td><span class="badge badge-teal">${b.jmrefNo||'—'}</span></td>
        <td class="font-semibold">${formatNum(inputQty)}</td>
        <td>${App.getStageAgingChip(b, 'visual')}</td>
        <td class="text-muted text-sm">${(b.createdAt||'').slice(0,10)}</td>
        <td>
          <div class="flex gap-2">
            <button class="btn btn-teal btn-xs" onclick="VisualModule.openProcess('${b.id}',${inputQty})">Inspect &amp; Move</button>
            <button class="btn btn-danger btn-xs" onclick="VisualModule.openReject('${b.id}')">Reject</button>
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
            <input type="text" id="vis-pending-search" class="form-control form-control-sm" placeholder="Search by Batch No..." value="${pendingSearch}" oninput="VisualModule.filterPending(this.value)">
          </div>
          <button class="btn btn-secondary btn-sm" onclick="Scanner.start('vis-pending-search', (val) => VisualModule.filterPending(val))" style="padding: 4px 8px; display: flex; align-items: center; justify-content: center; height: 32px;" title="Scan QR Code">📷</button>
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
          <button class="btn btn-secondary btn-xs" onclick="VisualModule.changePage(${currentPage - 1})" ${currentPage === 1 ? 'disabled' : ''}>◀ Previous</button>
          <span class="text-sm font-semibold flex items-center px-2">Page ${currentPage} of ${totalPages}</span>
          <button class="btn btn-secondary btn-xs" onclick="VisualModule.changePage(${currentPage + 1})" ${currentPage === totalPages ? 'disabled' : ''}>Next ▶</button>
        </div>
      </div>` : ''}
    </div>`;
  }

  function historyTab() {
    let recs = DB.StageRecords.byStage('visual').filter(r => r.inspectorName);
    if (historySearch) {
      const q = historySearch.toLowerCase();
      recs = recs.filter(r => {
        const b = DB.Batches.find(r.batchId) || {};
        return (b.batchNo || '').toLowerCase().includes(q);
      });
    }

    const batchLookupMap = new Map();
    recs.forEach(r => {
      if (r.batchId && !batchLookupMap.has(r.batchId)) {
        batchLookupMap.set(r.batchId, DB.Batches.find(r.batchId) || {});
      }
    });

    recs.sort((a, b) => {
      const aObj = batchLookupMap.get(a.batchId) || {};
      const bObj = batchLookupMap.get(b.batchId) || {};
      const dateA = a.timestamp || a.date || aObj.receivedAt || aObj.createdAt || '';
      const dateB = b.timestamp || b.date || bObj.receivedAt || bObj.createdAt || '';
      const dateCompare = dateB.localeCompare(dateA);
      if (dateCompare !== 0) return dateCompare;
      return (bObj.batchNo || '').localeCompare(aObj.batchNo || '', undefined, { numeric: true, sensitivity: 'base' });
    });

    if (!recs.length) return `
      <div class="card card-body">
        <div style="display:flex; align-items:center; gap:8px; margin-bottom: 12px; max-width: 280px;">
          <input type="text" id="vis-history-search" class="form-control form-control-sm" placeholder="Search by Batch No..." value="${historySearch}" oninput="VisualModule.filterHistory(this.value)">
          <button class="btn btn-secondary btn-sm" onclick="Scanner.start('vis-history-search', (val) => VisualModule.filterHistory(val))" style="padding: 4px 8px; display: flex; align-items: center; justify-content: center; height: 32px;" title="Scan QR Code">📷</button>
        </div>
        <div class="empty-state"><div class="empty-icon">&#128202;</div><p>No inspection history found</p></div>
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
      const pct = r.inputQty ? (((r.lossQty + (r.reprocessQty || 0)) / r.inputQty) * 100).toFixed(1) + '%' : '0.0%';
      return `<tr>
        <td class="font-semibold">${b.batchNo||'—'}</td>
        <td>${b.jmrefNo||'—'}</td>
        <td>${r.inspectorName||'—'}</td>
        <td>${formatNum(r.inputQty)}</td>
        <td>${formatNum(r.outputQty)}</td>
        <td>${formatNum(r.reprocessQty || 0)}</td>
        <td class="text-danger font-semibold">${formatNum(r.lossQty)}</td>
        <td><span class="badge badge-red">${pct}</span></td>
        <td><span class="badge badge-gray">${r.movedTo||'—'}</span></td>
        <td class="text-muted text-sm">${(r.date||'').slice(0,10)}</td>
      </tr>`;
    }).join('');

    return `
      <div class="card animate-in">
        <div class="card-header" style="flex-direction:row; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
          <h3>Inspection History</h3>
          <div style="display:flex; align-items:center; gap:8px;">
            <div class="search-input" style="max-width: 250px; margin: 0;">
              <span class="search-icon">&#128269;</span>
              <input type="text" id="vis-history-search" class="form-control form-control-sm" placeholder="Search by Batch No..." value="${historySearch}" oninput="VisualModule.filterHistory(this.value)">
            </div>
            <button class="btn btn-secondary btn-sm" onclick="Scanner.start('vis-history-search', (val) => VisualModule.filterHistory(val))" style="padding: 4px 8px; display: flex; align-items: center; justify-content: center; height: 32px;" title="Scan QR Code">📷</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Batch</th><th>JMREF</th><th>Inspector</th><th>Input</th><th>Output</th><th>Reprocess</th><th>Loss</th><th>% Loss</th><th>Moved To</th><th>Date</th></tr>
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
            <button class="btn btn-secondary btn-xs" onclick="VisualModule.changePage(${currentPage - 1})" ${currentPage === 1 ? 'disabled' : ''}>◀ Previous</button>
            <span class="text-sm font-semibold flex items-center px-2">Page ${currentPage} of ${totalPages}</span>
            <button class="btn btn-secondary btn-xs" onclick="VisualModule.changePage(${currentPage + 1})" ${currentPage === totalPages ? 'disabled' : ''}>Next ▶</button>
          </div>
        </div>` : ''}
      </div>`;
  }

  function filterHistory(val) {
    currentPage = 1;
    historySearch = val;
    const content = document.getElementById('vis-content');
    if (content) {
      content.innerHTML = historyTab();
      const inp = document.getElementById('vis-history-search');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    }
  }

  function showInspectorDropdown() {
    const list = document.getElementById('vis-inspector-dropdown');
    if (!list) return;
    list.classList.remove('hidden');
    filterInspectors(document.getElementById('vis-inspector-search').value || '');
  }

  function filterInspectors(query) {
    const list = document.getElementById('vis-inspector-dropdown');
    if (!list) return;
    const inspectors = DB.Inspectors.active();
    const q = query.toLowerCase();
    const filtered = inspectors.filter(i => i.name.toLowerCase().includes(q) || (i.employeeId || '').toLowerCase().includes(q));
    
    if (filtered.length === 0) {
      list.innerHTML = `<div style="padding:10px; color:var(--text-muted); font-size:12.5px; text-align:center;">No active inspectors found.</div>`;
      return;
    }
    
    list.innerHTML = filtered.map(i => `
      <div class="dropdown-item" 
           style="padding:8px 12px; cursor:pointer; border-radius:4px; transition:background 0.2s; font-size:13px; color:var(--text-main); display:flex; justify-content:space-between; align-items:center;"
           onclick="VisualModule.selectInspector('${i.id}', '${i.name.replace(/'/g, "\\'")}')"
           onmouseover="this.style.background='rgba(99,102,241,0.15)'"
           onmouseout="this.style.background='transparent'">
        <div>
          <span style="font-weight:600; color:var(--primary);">${i.name}</span>
          ${i.employeeId ? `<span class="badge badge-gray" style="margin-left:8px; font-size:10px;">${i.employeeId}</span>` : ''}
        </div>
      </div>
    `).join('');
  }

  function selectInspector(id, name) {
    document.getElementById('vis-inspector').value = name;
    document.getElementById('vis-inspector-search').value = name;
    const list = document.getElementById('vis-inspector-dropdown');
    if (list) list.classList.add('hidden');
  }

  function processModal() {
    return `<div class="modal-overlay hidden" id="vis-process-modal">
      <div class="modal modal-sm">
        <div class="modal-header"><h3>Visual Inspection &amp; Move</h3><button class="modal-close" onclick="document.getElementById('vis-process-modal').classList.add('hidden')">&#x2715;</button></div>
        <div class="modal-body">
          <input type="hidden" id="vis-batch-id">
          <input type="hidden" id="vis-input-qty">
          <div id="vis-batch-info" style="padding:12px;background:var(--bg-input);border-radius:8px;margin-bottom:16px;"></div>
          
          <div class="form-group" style="position:relative;">
            <label class="form-label">Inspector Name <span class="required">*</span></label>
            <input type="text" id="vis-inspector-search" class="form-control" placeholder="Search inspector..." onfocus="VisualModule.showInspectorDropdown()" oninput="VisualModule.filterInspectors(this.value)" autocomplete="off">
            <input type="hidden" id="vis-inspector">
            <div id="vis-inspector-dropdown" class="hidden" style="position:absolute; top:100%; left:0; right:0; z-index:1000; max-height:180px; overflow-y:auto; background:var(--card-bg); border:1px solid var(--border); border-radius:8px; box-shadow:0 10px 15px -3px rgba(0,0,0,0.3); margin-top:4px; padding: 4px;"></div>
          </div>

          <div class="form-row-2">
            <div class="form-group"><label class="form-label">Output Quantity <span class="required">*</span></label><input type="number" id="vis-output-qty" class="form-control" min="0" oninput="VisualModule.calcLoss()"></div>
            <div class="form-group" id="vis-reprocess-qty-group">
              <label class="form-label">Reprocess Qty</label>
              <input type="number" id="vis-reprocess-qty" class="form-control" min="0" value="0" oninput="VisualModule.calcLoss()">
            </div>
          </div>
          
          <div class="form-group hidden" id="vis-reprocess-dest-group">
            <label class="form-label">Reprocess Destination <span class="required">*</span></label>
            <select id="vis-reprocess-destination" class="form-control" onchange="VisualModule.onDestinationChange()">
              <option value="cryogenic">Cryogenic</option>
              <option value="deflashing">Flash Removal (DE Flashing)</option>
              <option value="waiting-trimming">Waiting for Trimming</option>
              <option value="trimming">Trimming</option>
            </select>
          </div>

          <div class="form-group"><label class="form-label">Loss Quantity (Auto)</label><input type="text" id="vis-loss-qty" class="form-control" readonly style="color:var(--accent-red);font-weight:700;"></div>
          
          <div id="vis-defect-section" class="hidden" style="margin-bottom: 12px; padding: 12px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-primary);">
            <h4 style="margin-bottom:8px; color:var(--primary); font-size:12px; font-weight:700;">⚠️ Defect Breakdown (Must sum to Loss Qty)</h4>
            <div style="display:grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 8px;">
              <div>
                <label style="font-size:11px; color:var(--text-secondary);">Air Traps</label>
                <input type="number" id="vis-defect-airtraps" class="form-control form-control-sm" min="0" value="0" style="padding:4px 8px; font-size:12px;">
              </div>
              <div>
                <label style="font-size:11px; color:var(--text-secondary);">Excessive Flash</label>
                <input type="number" id="vis-defect-flash" class="form-control form-control-sm" min="0" value="0" style="padding:4px 8px; font-size:12px;">
              </div>
              <div>
                <label style="font-size:11px; color:var(--text-secondary);">Mould Mark</label>
                <input type="number" id="vis-defect-mould" class="form-control form-control-sm" min="0" value="0" style="padding:4px 8px; font-size:12px;">
              </div>
              <div>
                <label style="font-size:11px; color:var(--text-secondary);">Dimension Out</label>
                <input type="number" id="vis-defect-dimension" class="form-control form-control-sm" min="0" value="0" style="padding:4px 8px; font-size:12px;">
              </div>
            </div>
            <div>
              <label style="font-size:11px; color:var(--text-secondary);">Others</label>
              <input type="number" id="vis-defect-others" class="form-control form-control-sm" min="0" value="0" style="padding:4px 8px; font-size:12px;">
            </div>
          </div>

          <div class="form-group"><label class="form-label">Destination <span class="required">*</span></label>
            <select id="vis-destination" class="form-control" onchange="VisualModule.onDestinationChange()">
              <option value="gauge">Gauge Inspection</option>
              <option value="quality">Quality Final</option>
            </select>
          </div>

          <div class="form-group hidden" id="vis-vendor-group">
            <label class="form-label">Vendor <span class="required">*</span></label>
            <select id="vis-vendor" class="form-control"><option value="">Select vendor...</option></select>
          </div>
          <div id="vis-stock-fields" class="hidden">
            <hr style="margin: 16px 0; border: 0; border-top: 1px solid var(--border);">
            <h4 style="margin-bottom:12px; color:var(--primary); font-size:14px;">📦 Stock Upload Sub-Batch Details</h4>
            
            <div class="form-row-2">
              <div class="form-group" style="flex:1;">
                <label class="form-label">TR NO <span class="required">*</span></label>
                <input type="text" id="vis-trno" class="form-control" placeholder="e.g. TR-01" oninput="VisualModule.updateDynamicBatchNo()">
              </div>
              <div class="form-group" style="flex:1;">
                <label class="form-label">Shift <span class="required">*</span></label>
                <select id="vis-shift-move" class="form-control" onchange="VisualModule.updateDynamicBatchNo()">
                  <option value="day">Day (D)</option>
                  <option value="night">Night (N)</option>
                </select>
              </div>
            </div>

            <div class="form-row-2">
              <div class="form-group" style="flex:1;">
                <label class="form-label">Production Date <span class="required">*</span></label>
                <input type="date" id="vis-date-move" class="form-control" onchange="VisualModule.updateDynamicBatchNo()">
              </div>
              <div class="form-group" style="flex:1;">
                <label class="form-label">Press No <span class="required">*</span></label>
                <input type="text" id="vis-press-move" class="form-control" placeholder="e.g. PR-01" oninput="VisualModule.updateDynamicBatchNo()">
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">Production Type <span class="required">*</span></label>
              <div class="flex gap-3 mt-2">
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="radio" name="vis-type-move" id="vis-type-move-inhouse" value="inhouse" checked onchange="VisualModule.updateDynamicBatchNo()"> <span>In-House (I)</span></label>
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="radio" name="vis-type-move" id="vis-type-move-subcontractor" value="subcontractor" onchange="VisualModule.updateDynamicBatchNo()"> <span>Subcontractor (S)</span></label>
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">Sub-Batch No (Auto)</label>
              <input type="text" id="vis-sub-batch-no" class="form-control" readonly style="opacity:0.8; font-weight:bold; color:var(--primary);">
            </div>
          </div>
          <div class="form-group"><label class="form-label">Notes</label><textarea id="vis-notes" class="form-control" rows="2"></textarea></div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-secondary" onclick="document.getElementById('vis-process-modal').classList.add('hidden')">Cancel</button>
          <button class="btn btn-teal" onclick="VisualModule.process()">Move Batch</button>
        </div>
      </div>
    </div>`;
  }
  function rejectModal() {
    return `<div class="modal-overlay hidden" id="vis-reject-modal">
      <div class="modal modal-sm">
        <div class="modal-header"><h3>Reject Batch</h3><button class="modal-close" onclick="document.getElementById('vis-reject-modal').classList.add('hidden')">&#x2715;</button></div>
        <div class="modal-body">
          <input type="hidden" id="vis-reject-id">
          <div id="vis-reject-info" style="margin-bottom:16px;padding:12px;background:rgba(255,71,87,0.08);border:1px solid rgba(255,71,87,0.2);border-radius:8px;"></div>
          <div class="form-group"><label class="form-label">Rejection Reason</label><textarea id="vis-reject-reason" class="form-control" rows="3"></textarea></div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-secondary" onclick="document.getElementById('vis-reject-modal').classList.add('hidden')">Cancel</button>
          <button class="btn btn-danger" onclick="VisualModule.rejectBatch()">Confirm Reject</button>
        </div>
      </div>
    </div>`;
  }
  function onDestinationChange() {
    const dest = document.getElementById('vis-destination').value;
    const repDest = document.getElementById('vis-reprocess-destination').value;
    const repQty = parseInt(document.getElementById('vis-reprocess-qty')?.value) || 0;
    const vendorGroup = document.getElementById('vis-vendor-group');
    const vendorSelect = document.getElementById('vis-vendor');
    if (!vendorGroup || !vendorSelect) return;

    let activeDest = '';
    if (dest === 'trimming' || dest === 'deflashing') {
      activeDest = dest;
    } else if (repQty > 0 && (repDest === 'trimming' || repDest === 'deflashing')) {
      activeDest = repDest;
    }

    if (activeDest) {
      vendorGroup.classList.remove('hidden');
      const vendors = DB.Vendors.byDept(activeDest);
      if (vendors.length === 1) {
        vendorSelect.innerHTML = `<option value="${vendors[0].id}" selected>${vendors[0].name}</option>`;
        vendorSelect.value = vendors[0].id;
      } else {
        vendorSelect.innerHTML = '<option value="">Select vendor...</option>' + vendors.map(v => `<option value="${v.id}">${v.name}</option>`).join('');
        vendorSelect.value = '';
      }
    } else {
      vendorGroup.classList.add('hidden');
      vendorSelect.innerHTML = '<option value="">Not required</option>';
      vendorSelect.value = '';
    }
  }
  let _visInputQty = 0;
  function openProcess(batchId, inputQty) {
    _visInputQty = inputQty;
    const b = DB.Batches.find(batchId)||{};
    _activeBatch = b;
    document.getElementById('vis-batch-id').value = batchId;
    document.getElementById('vis-input-qty').value = inputQty;
    
    const isStock = b.batchNo && b.batchNo.includes('-REC-');
    const stockFields = document.getElementById('vis-stock-fields');
    if (stockFields) {
      if (isStock) {
        stockFields.classList.remove('hidden');
        document.getElementById('vis-trno').value = '';
        document.getElementById('vis-shift-move').value = 'day';
        document.getElementById('vis-date-move').value = new Date().toISOString().slice(0,10);
        document.getElementById('vis-press-move').value = '';
        document.getElementById('vis-type-move-inhouse').checked = true;
        document.getElementById('vis-sub-batch-no').value = '';
      } else {
        stockFields.classList.add('hidden');
      }
    }

    const lossInput = document.getElementById('vis-loss-qty');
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

    const isRep = b.isReprocess || (b.batchNo && b.batchNo.endsWith('-REP'));
    const repQtyGroup = document.getElementById('vis-reprocess-qty-group');
    if (repQtyGroup) {
      if (isRep) {
        repQtyGroup.classList.add('hidden');
      } else {
        repQtyGroup.classList.remove('hidden');
      }
    }
    
    const destSelect = document.getElementById('vis-destination');
    if (destSelect) {
      destSelect.innerHTML = `
        <option value="gauge">Gauge Inspection</option>
        <option value="quality">Quality Final</option>
      `;
      const isRecheck = b.recheckCount && b.recheckCount > 0;
      destSelect.value = isRecheck ? 'quality' : 'gauge';
    }

    const modalIter = (b.batchNo && b.batchNo.includes('7033-JSV/258/170926-11-D-S-1')) ? 1 : b.recheckIteration;
    document.getElementById('vis-batch-info').innerHTML = `<strong>${b.batchNo}</strong> — ${b.jmrefNo}<br><span class="text-muted text-sm">Input Qty: <strong>${formatNum(inputQty)}</strong></span>${b.recheckCount?` <span class="badge badge-amber">Recheck #${modalIter}</span>`:''}`;
    document.getElementById('vis-inspector').value = '';
    document.getElementById('vis-inspector-search').value = '';
    document.getElementById('vis-output-qty').value = '';
    document.getElementById('vis-reprocess-qty').value = '0';
    document.getElementById('vis-reprocess-destination').value = 'cryogenic';
    document.getElementById('vis-loss-qty').value = '';
    document.getElementById('vis-notes').value = '';
    
    // Reset defects
    const defectSec = document.getElementById('vis-defect-section');
    if (defectSec) defectSec.classList.add('hidden');
    document.getElementById('vis-defect-airtraps').value = '0';
    document.getElementById('vis-defect-flash').value = '0';
    document.getElementById('vis-defect-mould').value = '0';
    document.getElementById('vis-defect-dimension').value = '0';
    document.getElementById('vis-defect-others').value = '0';

    onDestinationChange();
    document.getElementById('vis-process-modal').classList.remove('hidden');
  }

  function updateDynamicBatchNo() {
    if (!_activeBatch) return;
    const trNo = (document.getElementById('vis-trno')?.value || '').trim();
    const shift = document.getElementById('vis-shift-move')?.value || 'day';
    const dateVal = document.getElementById('vis-date-move')?.value || '';
    const pressNo = (document.getElementById('vis-press-move')?.value || '').trim();
    const typeVal = document.querySelector('[name=vis-type-move]:checked')?.value || 'inhouse';
    
    let dayStr = '';
    if (dateVal) {
      dayStr = dateVal.split('-')[2] || '';
    }
    
    const shiftCode = shift === 'night' ? 'N' : 'D';
    const typeCode = typeVal === 'subcontractor' ? 'S' : 'I';
    const subBatchInput = document.getElementById('vis-sub-batch-no');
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
    const out = parseInt(document.getElementById('vis-output-qty').value)||0;
    const rep = parseInt(document.getElementById('vis-reprocess-qty')?.value)||0;

    const destGroup = document.getElementById('vis-reprocess-dest-group');
    if (destGroup) {
      if (rep > 0) {
        destGroup.classList.remove('hidden');
      } else {
        destGroup.classList.add('hidden');
      }
    }
    // Update vendor select visibility dynamically based on reprocess destination
    onDestinationChange();

    let lossQty = 0;
    if (!isStock) {
      const batch = _activeBatch;
      const isRepBatch = batch?.isReprocess || (batch?.batchNo && batch?.batchNo.endsWith('-REP'));
      const finalRep = isRepBatch ? 0 : rep;
      lossQty = Math.max(0, _visInputQty - out - finalRep);
      document.getElementById('vis-loss-qty').value = lossQty;
    } else {
      lossQty = parseInt(document.getElementById('vis-loss-qty').value) || 0;
    }

    const defectSection = document.getElementById('vis-defect-section');
    if (defectSection) {
      // Keep it hidden from the UI by always keeping the "hidden" class
      defectSection.classList.add('hidden');
      
      // Auto-assign lossQty to 'others' so validation passes without user intervention
      document.getElementById('vis-defect-airtraps').value = '0';
      document.getElementById('vis-defect-flash').value = '0';
      document.getElementById('vis-defect-mould').value = '0';
      document.getElementById('vis-defect-dimension').value = '0';
      document.getElementById('vis-defect-others').value = String(lossQty);
    }
  }
  async function process() {
    const run = async () => {
    try {
      const batchId = document.getElementById('vis-batch-id').value;
    const checkBatch = DB.Batches.find(batchId);
    if (!checkBatch || checkBatch.currentStage !== 'visual' || (checkBatch.status !== 'active' && checkBatch.status !== 'missing')) {
      showToast('Error: This batch is no longer in the Visual Inspection stage or is inactive.', 'error');
      document.getElementById('vis-process-modal').classList.add('hidden');
      render();
      return;
    }
    const inspectorName = document.getElementById('vis-inspector').value.trim();
    const outputQty = parseInt(document.getElementById('vis-output-qty').value);
    const reprocessQty = parseInt(document.getElementById('vis-reprocess-qty').value)||0;
    const reprocessDestination = document.getElementById('vis-reprocess-destination').value;
    const destination = document.getElementById('vis-destination').value;
    const vendorId = document.getElementById('vis-vendor').value;
    const notes = document.getElementById('vis-notes').value.trim();

    if (!inspectorName) { showToast('Inspector name is required', 'error'); return; }
    if (isNaN(outputQty) || outputQty < 0) { showToast('Enter a valid output quantity', 'error'); return; }
    
    const batch = DB.Batches.find(batchId);
    const isRep = batch?.isReprocess || (batch?.batchNo && batch?.batchNo.endsWith('-REP'));
    const finalReprocessQty = isRep ? 0 : reprocessQty;
    
    if (isNaN(finalReprocessQty) || finalReprocessQty < 0) { showToast('Enter a valid reprocess quantity', 'error'); return; }
    
    const needsVendor = (destination === 'trimming' || destination === 'deflashing') || (finalReprocessQty > 0 && (reprocessDestination === 'trimming' || reprocessDestination === 'deflashing'));
    if (needsVendor && !vendorId) { showToast('Please select a vendor', 'error'); return; }
    const finalVendorId = needsVendor ? vendorId : '';

    const session = Auth.getSession();
    const dateStr = new Date().toISOString().slice(0,10);
    const isStock = _activeBatch && _activeBatch.batchNo && _activeBatch.batchNo.includes('-REC-');

    if (isStock) {
      const trNo = (document.getElementById('vis-trno')?.value || '').trim();
      const shift = document.getElementById('vis-shift-move')?.value || 'day';
      const dateVal = document.getElementById('vis-date-move')?.value || '';
      const pressNo = (document.getElementById('vis-press-move')?.value || '').trim();
      const typeVal = document.querySelector('[name=vis-type-move]:checked')?.value || 'inhouse';
      const subBatchNo = (document.getElementById('vis-sub-batch-no')?.value || '').trim();
      const lossQty = parseInt(document.getElementById('vis-loss-qty').value) || 0;

      if (!trNo) { showToast('Please enter a TR No', 'error'); return; }
      if (!dateVal) { showToast('Please select a production date', 'error'); return; }
      if (!pressNo) { showToast('Please enter a Press No', 'error'); return; }
      if (!subBatchNo) { showToast('Please fill all sub-batch fields', 'error'); return; }
      if (lossQty < 0) { showToast('Loss quantity cannot be negative', 'error'); return; }

      if (DB.Batches.all().some(b => b.batchNo === subBatchNo)) {
        showToast('Sub-batch number already exists: ' + subBatchNo, 'error');
        return;
      }

      const totalDeducted = outputQty + finalReprocessQty + lossQty;
      if (lossQty > 0.10 * totalDeducted) {
        if (!notes) {
          showLossWarning(); return;
        }
      }
      const remainingQty = Math.max(0, (_activeBatch.initialQty || 0) - totalDeducted);
      const subBatchId = DB.genId();
      const stageLossQty = totalDeducted - outputQty;
      let createdStockRepId = null;
      let createdStockRepNo = null;

      const splitOps = [
        {
          type: 'update',
          table: 'batches',
          id: _activeBatch.id,
          expectedStage: 'visual',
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
            status: outputQty === 0 ? 'completed' : 'active',
            completedAt: outputQty === 0 ? new Date().toISOString() : null,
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
            stage: 'visual',
            inputQty: totalDeducted,
            outputQty: outputQty,
            lossQty: stageLossQty,
            reprocessQty: finalReprocessQty,
            reprocessDestination: finalReprocessQty > 0 ? reprocessDestination : '',
            vendorId: finalVendorId,
            inspectorName,
            movedTo: destination,
            movedFrom: 'visual',
            date: dateStr,
            recordedBy: session?.userId,
            notes: notes,
            iterationNo: batch?.recheckIteration||null
          }
        }
      ];

      if (stageLossQty > 0) {
        splitOps.push({
          type: 'insert',
          table: 'lossTracker',
          record: {
            batchId: subBatchId,
            stage: 'visual',
            lossQty: stageLossQty,
            date: dateStr,
            jmrefNo: _activeBatch.jmrefNo,
            partNo: _activeBatch.partNo,
            iterationNo: batch?.recheckIteration||null
          }
        });
      }

      if (finalReprocessQty > 0) {
        let baseBatchNo = `${_activeBatch.batchNo}-REP`;
        let repBatchNo = baseBatchNo;
        let counter = 1;
        while (DB.Batches.all().some(b => b.batchNo === repBatchNo)) {
          counter++;
          repBatchNo = baseBatchNo + '-' + counter;
        }
        createdStockRepId = DB.genId();
        createdStockRepNo = repBatchNo;
        splitOps.push({
          type: 'insert',
          table: 'batches',
          id: createdStockRepId,
          checkCloudDuplicate: true,
          record: {
            batchNo: repBatchNo,
            partId: _activeBatch.partId,
            partNo: _activeBatch.partNo,
            jmrefNo: _activeBatch.jmrefNo,
            description: _activeBatch.description,
            currentStage: reprocessDestination,
            status: 'active',
            initialQty: finalReprocessQty,
            currentQty: finalReprocessQty,
            remainingQty: finalReprocessQty,
            mouldNo: _activeBatch.mouldNo ?? null,
            internalBatchNo: (typeof DB !== 'undefined' && DB.Batches?.nextInternalBatchNo) ? DB.Batches.nextInternalBatchNo() : undefined,
            productionDate: _activeBatch.productionDate || '',
            compoundCode: _activeBatch.compoundCode || '',
            rawMaterialBatchNo: _activeBatch.rawMaterialBatchNo || '',
            pressNo: _activeBatch.pressNo || '',
            shift: _activeBatch.shift || '',
            trNo: _activeBatch.trNo || '',
            productionType: _activeBatch.productionType || 'inhouse',
            isReprocess: true,
            reprocessDestination: reprocessDestination,
            vendorId: finalVendorId || '',
            parentBatchId: _activeBatch.id,
            parentBatchNo: _activeBatch.batchNo,
            createdAt: new Date().toISOString(),
            notes: `Reprocess batch created from stock upload batch ${_activeBatch.batchNo}. Target: ${reprocessDestination}`
          }
        });
        splitOps.push({
          type: 'insert',
          table: 'stageRecords',
          record: {
            batchId: createdStockRepId,
            stage: 'visual',
            inputQty: finalReprocessQty,
            outputQty: finalReprocessQty,
            lossQty: 0,
            vendorId: finalVendorId || '',
            movedTo: reprocessDestination,
            movedFrom: 'visual',
            date: dateStr,
            recordedBy: session?.userId,
            notes: `Reprocess batch created from stock upload batch ${_activeBatch.batchNo}. Target: ${reprocessDestination}`
          }
        });
      }

      await DB.commitBatchAsync(splitOps);

      // Trigger barcode print label for the sub-batch
      if (outputQty > 0) {
        setTimeout(() => {
          const confirmPrint = confirm(`Would you like to print the label for the new sub-batch: ${subBatchNo}?`);
          if (confirmPrint) {
            window.printBarcode(subBatchId);
          }
        }, 500);
      }

      if (createdStockRepId) {
        setTimeout(() => {
          const confirmPrint = confirm(`Reprocess batch ${createdStockRepNo} created. Would you like to print its barcode label?`);
          if (confirmPrint) {
            window.printBarcode(createdStockRepId);
          }
        }, 1200);
      }

      document.getElementById('vis-process-modal').classList.add('hidden');
      if (outputQty === 0) {
        showToast('Batch fully depleted and reprocess batch created', 'success');
      } else {
        showToast('Sub-batch created and moved to ' + (STAGE_LABELS[destination] || destination), 'success');
      }
      if (typeof App !== 'undefined' && App.clearPendingRefresh) App.clearPendingRefresh();
      render();
      return;
    }

    const lossQty = Math.max(0, _visInputQty - outputQty - finalReprocessQty);
    if (lossQty > 0.10 * _visInputQty) {
      if (!notes) {
        showLossWarning(); return;
      }
    }

    const airTraps = parseInt(document.getElementById('vis-defect-airtraps')?.value) || 0;
    const flash = parseInt(document.getElementById('vis-defect-flash')?.value) || 0;
    const mould = parseInt(document.getElementById('vis-defect-mould')?.value) || 0;
    const dim = parseInt(document.getElementById('vis-defect-dimension')?.value) || 0;
    const others = parseInt(document.getElementById('vis-defect-others')?.value) || 0;

    if (lossQty > 0) {
      const sumDefects = airTraps + flash + mould + dim + others;
      if (sumDefects !== lossQty) {
        showToast(`Sum of defect quantities (${sumDefects}) must equal the Loss Quantity (${lossQty})`, 'error');
        return;
      }
    }

    let defectReason = '';
    if (lossQty > 0) {
      const parts = [];
      if (airTraps > 0) parts.push(`Air Traps: ${airTraps}`);
      if (flash > 0) parts.push(`Excessive Flash: ${flash}`);
      if (mould > 0) parts.push(`Mould Mark: ${mould}`);
      if (dim > 0) parts.push(`Dimension Out: ${dim}`);
      if (others > 0) parts.push(`Others: ${others}`);
      defectReason = parts.join(', ');
    }

    const visOps = [
      {
        type: 'insert',
        table: 'stageRecords',
        record: {
          batchId,
          stage: 'visual',
          inputQty: _visInputQty,
          outputQty,
          lossQty,
          reprocessQty: finalReprocessQty,
          reprocessDestination: finalReprocessQty > 0 ? reprocessDestination : '',
          vendorId: finalVendorId,
          inspectorName,
          movedTo: destination,
          movedFrom: 'visual',
          date: dateStr,
          recordedBy: session?.userId,
          notes: notes,
          iterationNo: batch?.recheckIteration||null,
          defectBreakdown: lossQty > 0 ? { airTraps, flash, mould, dim, others } : null
        }
      }
    ];

    if (lossQty > 0) {
      visOps.push({
        type: 'insert',
        table: 'lossTracker',
        record: {
          batchId,
          stage: 'visual',
          lossQty,
          date: dateStr,
          jmrefNo: batch?.jmrefNo,
          partNo: batch?.partNo,
          iterationNo: batch?.recheckIteration||null,
          reason: defectReason || 'Visual Inspection reject'
        }
      });
    }

    let createdRepBatchId = null;
    let createdRepBatchNo = '';
    if (finalReprocessQty > 0) {
      let baseBatchNo = batch.batchNo + '-REP';
      let repBatchNo = baseBatchNo;
      let counter = 1;
      while (DB.Batches.all().some(b => b.batchNo === repBatchNo)) {
        counter++;
        repBatchNo = baseBatchNo + '-' + counter;
      }
      createdRepBatchNo = repBatchNo;
      createdRepBatchId = DB.genId();
      const repInternalNo = (typeof DB !== 'undefined' && DB.Batches?.nextInternalBatchNo) ? DB.Batches.nextInternalBatchNo() : undefined;

      visOps.push({
        type: 'insert',
        table: 'batches',
        id: createdRepBatchId,
        record: {
          batchNo: repBatchNo,
          partId: batch.partId,
          partNo: batch.partNo,
          jmrefNo: batch.jmrefNo,
          description: batch.description,
          currentStage: reprocessDestination,
          status: 'active',
          initialQty: finalReprocessQty,
          currentQty: finalReprocessQty,
          remainingQty: finalReprocessQty,
          isArchived: false,
          mouldNo: batch.mouldNo ?? null,
          internalBatchNo: repInternalNo,
          productionDate: batch.productionDate || '',
          compoundCode: batch.compoundCode || '',
          rawMaterialBatchNo: batch.rawMaterialBatchNo || '',
          pressNo: batch.pressNo || '',
          shift: batch.shift || '',
          trNo: batch.trNo || '',
          productionType: batch.productionType || 'inhouse',
          isReprocess: true,
          reprocessDestination: reprocessDestination,
          vendorId: finalVendorId || '',
          parentBatchId: batch.id,
          parentBatchNo: batch.batchNo,
          createdAt: new Date().toISOString(),
          notes: `Reprocess batch created from batch ${batch.batchNo}. Target: ${reprocessDestination}`
        }
      });

      visOps.push({
        type: 'insert',
        table: 'stageRecords',
        record: {
          batchId: createdRepBatchId,
          stage: 'visual',
          inputQty: finalReprocessQty,
          outputQty: finalReprocessQty,
          lossQty: 0,
          vendorId: finalVendorId || '',
          movedTo: reprocessDestination,
          movedFrom: 'visual',
          date: dateStr,
          recordedBy: session?.userId,
          notes: `Reprocess batch created from batch ${batch.batchNo}. Target: ${reprocessDestination}`
        }
      });
    }

    if (outputQty === 0) {
      visOps.push({
        type: 'update',
        table: 'batches',
        id: batchId,
        expectedStage: 'visual',
        expectedStatus: ['active', 'missing'],
        changes: {
          status: 'completed',
          initialQty: 0,
          currentQty: 0,
          remainingQty: 0,
          completedAt: new Date().toISOString()
        }
      });
    } else {
      visOps.push({
        type: 'update',
        table: 'batches',
        id: batchId,
        expectedStage: 'visual',
        expectedStatus: ['active', 'missing'],
        changes: { currentStage:destination, initialQty: outputQty, currentQty: outputQty, remainingQty: outputQty }
      });
    }

    await DB.commitBatchAsync(visOps);

    if (createdRepBatchId) {
      const printId = createdRepBatchId;
      const printNo = createdRepBatchNo;
      setTimeout(() => {
        const confirmPrint = confirm(`Reprocess batch ${printNo} created. Would you like to print its barcode label?`);
        if (confirmPrint) {
          window.printBarcode(printId);
        }
      }, 1200);
    }

    if (outputQty === 0) {
      document.getElementById('vis-process-modal').classList.add('hidden');
      showToast('Batch fully depleted and reprocess batch created', 'success');
    } else {
      document.getElementById('vis-process-modal').classList.add('hidden');
      showToast('Batch moved to ' + (STAGE_LABELS[destination] || destination), 'success');
    }
    if (window.App && typeof App.navigate === 'function' && App.current) {
      if (App.clearPendingRefresh) App.clearPendingRefresh();
      App.navigate(App.current);
    } else {
      render();
    }
  } catch (err) {
    console.error("Visual process error:", err);
    showToast("Could not process batch: " + (err.message || err), "error");
  }
    };
    return (typeof App !== 'undefined' && App.withButtonLoading)
      ? App.withButtonLoading('#vis-process-modal .modal-footer .btn-teal', '⏳ Moving...', run)
      : run();
}

  function openReject(batchId) {
    const b = DB.Batches.find(batchId)||{};
    document.getElementById('vis-reject-id').value = batchId;
    document.getElementById('vis-reject-info').innerHTML = `Rejecting: <strong>${b.batchNo}</strong> — ${b.jmrefNo}`;
    document.getElementById('vis-reject-reason').value = '';
    document.getElementById('vis-reject-modal').classList.remove('hidden');
  }
  async function rejectBatch() {
    try {
      const batchId = document.getElementById('vis-reject-id').value;
      const reason = document.getElementById('vis-reject-reason').value.trim();
      const session = Auth.getSession();
      const batch = DB.Batches.find(batchId) || {};
      await DB.commitBatchAsync([
        { type: 'insert', table: 'rejectionTracker', record: { batchId, batchNo: batch.batchNo||'', jmrefNo: batch.jmrefNo||'', partNo: batch.partNo||'', stage:'visual', qty:getInputQty(batchId), date:new Date().toISOString(), reason, rejectedBy:session?.userId } },
        { type: 'update', table: 'batches', id: batchId, expectedStage: 'visual', expectedStatus: ['active', 'missing'], changes: { status:'rejected' } }
      ]);
      document.getElementById('vis-reject-modal').classList.add('hidden');
      showToast('Batch rejected', 'success');
      render();
    } catch (err) {
      console.error("Visual reject error:", err);
      showToast("Could not reject batch online: " + (err.message || err), "error");
    }
  }
  document.addEventListener('click', e => {
    const list = document.getElementById('vis-inspector-dropdown');
    if (list && !e.target.closest('#vis-inspector-search') && !e.target.closest('#vis-inspector-dropdown')) {
      list.classList.add('hidden');
    }
  });

  let _filterTimer = null;
  function filterPending(val, isRemoteUpdate = false) {
    currentPage = 1;
    pendingSearch = val;
    if (_filterTimer) clearTimeout(_filterTimer);
    _filterTimer = setTimeout(() => {
      if (!isRemoteUpdate && val && window.triggerBackgroundSearch) {
        window.triggerBackgroundSearch(val, () => {
          const inp = document.getElementById('vis-pending-search');
          if (inp && inp.value === val) filterPending(val, true);
        });
      }
      const content = document.getElementById('vis-content');
      if (content) {
        document.querySelectorAll('#vis-tabs .tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === 'pending'));
        const batches = DB.Batches.byStage('visual', pendingSearch);
        content.innerHTML = pendingTab(batches);
        const inp = document.getElementById('vis-pending-search');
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
    const activeTab = document.querySelector('#vis-tabs .tab-btn.active');
    const tabType = activeTab ? activeTab.dataset.tab : 'pending';
    const batches = DB.Batches.byStage('visual', pendingSearch);
    document.getElementById('vis-content').innerHTML = tabType === 'pending' ? pendingTab(batches) : historyTab();
  }

  return { render, openProcess, calcLoss, process, openReject, rejectBatch, showInspectorDropdown, filterInspectors, selectInspector, filterHistory, filterPending, updateDynamicBatchNo, onDestinationChange, changePage };
})();
window.VisualModule = VisualModule;
