// ============================================================
// trimming.js — Trimming Department Module
// ============================================================
const TrimmingModule = (() => {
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
  let historySearch = '';
  let pendingSearch = '';
  let vendorFilter = '';
  let currentPage = 1;
  const itemsPerPage = 50;

  function getInputQty(batchId) {
    const recs = DB.StageRecords.byBatch(batchId).filter(r => r.movedTo === 'trimming');
    if (!recs.length) return (DB.Batches.find(batchId)||{}).initialQty||0;
    const lastRec = recs[recs.length - 1];
    return lastRec.isRecheck ? lastRec.recheckQty : lastRec.outputQty;
  }
  function render() {
    currentPage = 1;
    pendingSearch = '';
    historySearch = '';
    vendorFilter = '';
    const el = document.getElementById('content');
    const batches = DB.Batches.byStage('trimming');
    const history = DB.StageRecords.byStage('trimming');
    const thisMonth = new Date().toISOString().slice(0,7);
    const monthLoss = DB.LossTracker.byStage('trimming').filter(l=>(l.date||'').startsWith(thisMonth)).reduce((s,l)=>s+(l.lossQty||0),0);
    const totalQty = batches.reduce((sum, b) => sum + getInputQty(b.id), 0);
    const prevActiveTab = document.querySelector('#trim-tabs .tab-btn.active');
    const tabType = prevActiveTab ? prevActiveTab.dataset.tab : 'pending';
    const isHistory = tabType === 'history';

    el.innerHTML = `
      <div class="animate-in">
        <div class="mb-6"><h2 class="font-bold" style="font-size:20px;">Trimming</h2><p class="text-sm text-muted mt-1">Process batches through Trimming</p></div>
        <div class="stats-grid" style="grid-template-columns:repeat(auto-fit,minmax(140px,1fr));max-width:700px;margin-bottom:24px;">
          <div class="stat-card teal"><div class="stat-label">Pending Batches</div><div class="stat-value teal">${batches.length}</div></div>
          <div class="stat-card amber"><div class="stat-label">Total WIP Qty</div><div class="stat-value amber">${formatNum(totalQty)}</div></div>
          <div class="stat-card red"><div class="stat-label">Loss This Month</div><div class="stat-value red">${formatNum(monthLoss)}</div></div>
          <div class="stat-card blue"><div class="stat-label">Total Processed</div><div class="stat-value blue">${history.length}</div></div>
        </div>
        <div class="tabs" id="trim-tabs">
          <button class="tab-btn ${!isHistory ? 'active' : ''}" data-tab="pending">Pending Batches</button>
          <button class="tab-btn ${isHistory ? 'active' : ''}" data-tab="history">History</button>
        </div>
        <div id="trim-content">${isHistory ? historyTab() : pendingTab(batches)}</div>
      </div>
      ${processModal()}${rejectModal()}`;
    document.querySelectorAll('#trim-tabs .tab-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        currentPage = 1;
        document.querySelectorAll('#trim-tabs .tab-btn').forEach(b=>b.classList.remove('active'));
        btn.classList.add('active');
        document.getElementById('trim-content').innerHTML = btn.dataset.tab==='pending' ? pendingTab(DB.Batches.byStage('trimming', pendingSearch)) : historyTab();
      });
    });
  }

  function vendorFilterDropdown(currentVal) {
    const trimmingVendors = DB.Vendors.byDept('trimming').filter(v => !v.name.toLowerCase().includes('in house'));
    const options = trimmingVendors.map(v => `<option value="${v.id}" ${v.id === currentVal ? 'selected' : ''}>${v.name}</option>`).join('');
    return `
      <select id="trim-vendor-filter" class="form-control form-control-sm" style="max-width: 180px; height: 32px; padding: 4px 8px; margin: 0;" onchange="TrimmingModule.filterByVendor(this.value)">
        <option value="" ${currentVal === '' ? 'selected' : ''}>All Vendors</option>
        <option value="inhouse" ${currentVal === 'inhouse' ? 'selected' : ''}>In-House</option>
        ${options}
      </select>
    `;
  }

  function filterByVendor(val) {
    currentPage = 1;
    vendorFilter = val;
    const activeTabBtn = document.querySelector('#trim-tabs .tab-btn.active');
    const tabName = activeTabBtn ? activeTabBtn.dataset.tab : 'pending';
    const batches = DB.Batches.byStage('trimming', pendingSearch);
    document.getElementById('trim-content').innerHTML = tabName === 'pending' ? pendingTab(batches) : historyTab();
  }

  function pendingTab(batches) {
    const vendors = DB.Vendors.all();
    let filtered = [...batches].sort((a, b) => ((Number(b.internalBatchNo) || 0) - (Number(a.internalBatchNo) || 0)) || (b.createdAt || '').localeCompare(a.createdAt || ''));
    if (vendorFilter) {
      if (vendorFilter === 'inhouse') {
        filtered = filtered.filter(b => {
          if (!b.vendorId) return true;
          const v = vendors.find(vv => vv.id === b.vendorId);
          return v && v.name && v.name.toLowerCase().includes('in house');
        });
      } else {
        filtered = filtered.filter(b => b.vendorId === vendorFilter);
      }
    }
    if (pendingSearch) {
      const q = pendingSearch.toLowerCase();
      filtered = filtered.filter(b => (b.batchNo || '').toLowerCase().includes(q));
    }
    if (!filtered.length && !pendingSearch && !vendorFilter) return `<div class="card card-body"><div class="empty-state"><div class="empty-icon">&#9986;&#65039;</div><p>No batches in Trimming stage</p></div></div>`;
    
    let totalWIP = 0;
    filtered.forEach(b => { totalWIP += getInputQty(b.id); });

    const totalItems = filtered.length;
    const totalPages = Math.ceil(totalItems / itemsPerPage) || 1;
    if (currentPage > totalPages) currentPage = totalPages;
    if (currentPage < 1) currentPage = 1;
    const startIdx = (currentPage - 1) * itemsPerPage;
    const endIdx = currentPage * itemsPerPage;
    const pageItems = filtered.slice(startIdx, endIdx);

    const rows = pageItems.map(b => {
      const inputQty = getInputQty(b.id);
      const isRecheck = !!(b.recheckCount && b.recheckCount > 0 && b.currentStage === 'trimming');
      const v = vendors.find(vv => vv.id === b.vendorId) ||
                vendors.find(vv => vv.name && (vv.name.toLowerCase() === (b.vendor||'').toLowerCase())) ||
                (() => {
                  const recs = DB.StageRecords.byBatch ? DB.StageRecords.byBatch(b.id) : [];
                  for (let i = recs.length - 1; i >= 0; i--) {
                    if (recs[i].movedTo === 'trimming' && recs[i].vendorId) {
                      const match = vendors.find(vv => vv.id === recs[i].vendorId);
                      if (match) return match;
                    }
                  }
                  return null;
                })() || {};
      const vendorName = v.name || (b.productionType === 'inhouse' ? 'In-House' : '—');
      const recheckIter = (b.batchNo && b.batchNo.includes('7033-JSV/258/170926-11-D-S-1')) ? 1 : (b.recheckIteration||1);
      return `<tr>
        <td><input type="checkbox" class="bulk-stage-check" value="${b.id}" style="cursor:pointer;" onclick="event.stopPropagation()"></td>
        <td class="font-semibold text-blue">${b.batchNo}${isRecheck ? ' <span class="badge badge-amber" style="font-size:10px;">RECHECK #' + recheckIter + '</span>' : ''}</td>
        <td>${b.partNo||'—'}</td>
        <td><span class="badge badge-teal">${b.jmrefNo||'—'}</span></td>
        <td>${vendorName}</td>
        <td class="font-semibold">${formatNum(inputQty)}</td>
        <td>${App.getStageAgingChip(b, 'trimming')}</td>
        <td class="text-muted text-sm">${(b.createdAt||'').slice(0,10)}</td>
        <td>
          <div class="flex gap-2">
            <button class="btn btn-teal btn-xs" onclick="TrimmingModule.openProcess('${b.id}',${inputQty})">Process &amp; Move</button>
            <button class="btn btn-danger btn-xs" onclick="TrimmingModule.openReject('${b.id}')">Reject</button>
          </div>
        </td>
      </tr>`;
    }).join('');

    let tbodyHtml = '<tr><td colspan="9" style="text-align:center;padding:24px;color:var(--text-muted);">No matching batches found</td></tr>';
    if (filtered.length > 0) {
      tbodyHtml = rows + `
        <tr style="background: rgba(59, 130, 246, 0.05); font-weight: bold; border-top: 2px solid var(--border);">
          <td></td>
          <td class="text-blue">TOTAL WIP:</td>
          <td></td>
          <td></td>
          <td></td>
          <td class="text-blue">${formatNum(totalWIP)}</td>
          <td></td>
          <td></td>
          <td></td>
        </tr>`;
    }

    return `<div class="card">
      <div class="card-header" style="flex-direction:row; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
        <div style="display:flex; align-items:center; gap:16px;">
          <h3>Pending Batches</h3>
          <button class="btn btn-secondary btn-sm" onclick="App.bulkPrintStageSelected()" style="padding:4px 12px; height:32px; display:flex; align-items:center; gap:6px;">🖨️ Bulk Print</button>
        </div>
        <div style="display:flex; align-items:center; gap:8px;">
          ${vendorFilterDropdown(vendorFilter)}
          <div class="search-input" style="max-width: 250px; margin: 0;">
            <span class="search-icon">&#128269;</span>
            <input type="text" id="trim-pending-search" class="form-control form-control-sm" placeholder="Search by Batch No..." value="${pendingSearch}" oninput="TrimmingModule.filterPending(this.value)">
          </div>
          <button class="btn btn-secondary btn-sm" onclick="Scanner.start('trim-pending-search', (val) => TrimmingModule.filterPending(val))" style="padding: 4px 8px; display: flex; align-items: center; justify-content: center; height: 32px;" title="Scan QR Code">📷</button>
        </div>
      </div>
      </div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th><input type="checkbox" onclick="App.toggleAllStageChecks(this)" style="cursor:pointer;"></th><th>Batch No</th><th>Part No</th><th>JMREF</th><th>Vendor</th><th>Input Qty</th><th>Stage Aging</th><th>Received</th><th>Actions</th></tr></thead><tbody>${tbodyHtml}</tbody></table></div>
      ${totalPages > 1 ? `
      <div class="flex justify-between items-center p-4" style="border-top:1px solid var(--border); flex-wrap:wrap; gap:12px; background:var(--bg-glass-hover);">
        <div class="text-sm text-muted">
          Showing <strong>${startIdx + 1}</strong> to <strong>${Math.min(endIdx, totalItems)}</strong> of <strong>${totalItems}</strong> entries
        </div>
        <div class="flex gap-2">
          <button class="btn btn-secondary btn-xs" onclick="TrimmingModule.changePage(${currentPage - 1})" ${currentPage === 1 ? 'disabled' : ''}>◀ Previous</button>
          <span class="text-sm font-semibold flex items-center px-2">Page ${currentPage} of ${totalPages}</span>
          <button class="btn btn-secondary btn-xs" onclick="TrimmingModule.changePage(${currentPage + 1})" ${currentPage === totalPages ? 'disabled' : ''}>Next ▶</button>
        </div>
      </div>` : ''}
    </div>`;
  }
  function historyTab() {
    let recs = DB.StageRecords.byStage('trimming');
    const vendors = DB.Vendors.all();
    if (vendorFilter) {
      if (vendorFilter === 'inhouse') {
        recs = recs.filter(r => {
          if (!r.vendorId) return true;
          const v = vendors.find(vv => vv.id === r.vendorId);
          return v && v.name && v.name.toLowerCase().includes('in house');
        });
      } else {
        recs = recs.filter(r => r.vendorId === vendorFilter);
      }
    }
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
        <div style="display:flex; align-items:center; gap:8px; margin-bottom: 12px;">
          ${vendorFilterDropdown(vendorFilter)}
          <div class="search-input" style="max-width: 250px; margin: 0;">
            <input type="text" id="trim-history-search" class="form-control form-control-sm" placeholder="Search by Batch No..." value="${historySearch}" oninput="TrimmingModule.filterHistory(this.value)">
          </div>
          <button class="btn btn-secondary btn-sm" onclick="Scanner.start('trim-history-search', (val) => TrimmingModule.filterHistory(val))" style="padding: 4px 8px; display: flex; align-items: center; justify-content: center; height: 32px;" title="Scan QR Code">📷</button>
        </div>
        <div class="empty-state"><div class="empty-icon">&#128202;</div><p>No processing history found</p></div>
      </div>`;

    let totalInput = 0;
    let totalOutput = 0;
    let totalLoss = 0;
    
    recs.forEach(r => {
      totalInput += (r.inputQty || 0);
      totalOutput += (r.outputQty || 0);
      totalLoss += (r.lossQty || 0);
    });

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
      return `<tr><td class="font-semibold">${b.batchNo||'—'}</td><td>${b.jmrefNo||'—'}</td><td>${v.name||'—'}</td><td>${formatNum(r.inputQty)}</td><td>${formatNum(r.outputQty)}</td><td class="text-danger font-semibold">${formatNum(r.lossQty)}</td><td><span class="badge badge-red">${pct}</span></td><td class="text-muted text-sm">${(r.date||'').slice(0,10)}</td></tr>`;
    }).join('');

    const totalPct = totalInput ? ((totalLoss / totalInput) * 100).toFixed(1) + '%' : '0.0%';
    const summaryRow = `
      <tr style="background: rgba(59, 130, 246, 0.05); font-weight: bold; border-top: 2px solid var(--border);">
        <td class="text-blue">TOTAL:</td>
        <td></td>
        <td></td>
        <td class="text-blue">${formatNum(totalInput)}</td>
        <td class="text-success">${formatNum(totalOutput)}</td>
        <td class="text-danger">${formatNum(totalLoss)}</td>
        <td class="text-danger">${totalPct}</td>
        <td></td>
      </tr>`;

    return `
      <div class="card animate-in">
        <div class="card-header" style="flex-direction:row; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
          <h3>Processing History</h3>
          <div style="display:flex; align-items:center; gap:8px;">
            ${vendorFilterDropdown(vendorFilter)}
            <div class="search-input" style="max-width: 250px; margin: 0;">
              <span class="search-icon">&#128269;</span>
              <input type="text" id="trim-history-search" class="form-control form-control-sm" placeholder="Search by Batch No..." value="${historySearch}" oninput="TrimmingModule.filterHistory(this.value)">
            </div>
            <button class="btn btn-secondary btn-sm" onclick="Scanner.start('trim-history-search', (val) => TrimmingModule.filterHistory(val))" style="padding: 4px 8px; display: flex; align-items: center; justify-content: center; height: 32px;" title="Scan QR Code">📷</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Batch</th><th>JMREF</th><th>Vendor</th><th>Input</th><th>Output</th><th>Loss</th><th>% Loss</th><th>Date</th></tr>
            </thead>
            <tbody>${rows + summaryRow}</tbody>
          </table>
        </div>
        ${totalPages > 1 ? `
        <div class="flex justify-between items-center p-4" style="border-top:1px solid var(--border); flex-wrap:wrap; gap:12px; background:var(--bg-glass-hover);">
          <div class="text-sm text-muted">
            Showing <strong>${startIdx + 1}</strong> to <strong>${Math.min(endIdx, totalItems)}</strong> of <strong>${totalItems}</strong> entries
          </div>
          <div class="flex gap-2">
            <button class="btn btn-secondary btn-xs" onclick="TrimmingModule.changePage(${currentPage - 1})" ${currentPage === 1 ? 'disabled' : ''}>◀ Previous</button>
            <span class="text-sm font-semibold flex items-center px-2">Page ${currentPage} of ${totalPages}</span>
            <button class="btn btn-secondary btn-xs" onclick="TrimmingModule.changePage(${currentPage + 1})" ${currentPage === totalPages ? 'disabled' : ''}>Next ▶</button>
          </div>
        </div>` : ''}
      </div>`;
  }
  function filterHistory(val) {
    currentPage = 1;
    historySearch = val;
    const content = document.getElementById('trim-content');
    if (content) {
      content.innerHTML = historyTab();
      const inp = document.getElementById('trim-history-search');
      if (inp) {
        inp.focus();
        inp.setSelectionRange(inp.value.length, inp.value.length);
      }
    }
  }
  function processModal() {
    const vendors = DB.Vendors.byDept('trimming');
    let vendorOpts = '';
    if (vendors.length === 1) {
      vendorOpts = `<option value="${vendors[0].id}" selected>${vendors[0].name}</option>`;
    } else {
      vendorOpts = '<option value="">Select vendor...</option>' + vendors.map(v=>`<option value="${v.id}">${v.name}</option>`).join('');
    }
    return `<div class="modal-overlay hidden" id="trim-process-modal">
      <div class="modal modal-sm">
        <div class="modal-header"><h3>Process &amp; Move</h3><button class="modal-close" onclick="document.getElementById('trim-process-modal').classList.add('hidden')">&#x2715;</button></div>
        <div class="modal-body">
          <input type="hidden" id="trim-batch-id">
          <input type="hidden" id="trim-input-qty">
          <div id="trim-batch-info" style="padding:12px;background:var(--bg-input);border-radius:8px;margin-bottom:16px;"></div>
          <div class="form-group"><label class="form-label">Vendor <span class="required">*</span></label>
            <select id="trim-vendor" class="form-control">${vendorOpts}</select>
          </div>
          <div class="form-group"><label class="form-label">Output Quantity <span class="required">*</span></label><input type="number" id="trim-output-qty" class="form-control" min="0" oninput="TrimmingModule.calcLoss()"></div>
          <div class="form-group"><label class="form-label">Loss Quantity (Auto)</label><input type="text" id="trim-loss-qty" class="form-control" readonly style="color:var(--accent-red);font-weight:700;"></div>
          <div class="form-group"><label class="form-label">Destination <span class="required">*</span></label>
            <select id="trim-destination" class="form-control" onchange="TrimmingModule.onDestinationChange()">
              <option value="waiting-visual">Waiting for Visual inspection</option>
              <option value="visual">Visual Inspection</option>
              <option value="post-curing">Post Curing</option>
            </select>
          </div>
          <div id="trim-stock-fields" class="hidden">
            <hr style="margin: 16px 0; border: 0; border-top: 1px solid var(--border);">
            <h4 style="margin-bottom:12px; color:var(--primary); font-size:14px;">📦 Stock Upload Sub-Batch Details</h4>
            
            <div class="form-row-2">
              <div class="form-group" style="flex:1;">
                <label class="form-label">TR NO <span class="required">*</span></label>
                <input type="text" id="trim-trno" class="form-control" placeholder="e.g. TR-01" oninput="TrimmingModule.updateDynamicBatchNo()">
              </div>
              <div class="form-group" style="flex:1;">
                <label class="form-label">Shift <span class="required">*</span></label>
                <select id="trim-shift-move" class="form-control" onchange="TrimmingModule.updateDynamicBatchNo()">
                  <option value="day">Day (D)</option>
                  <option value="night">Night (N)</option>
                </select>
              </div>
            </div>

            <div class="form-row-2">
              <div class="form-group" style="flex:1;">
                <label class="form-label">Production Date <span class="required">*</span></label>
                <input type="date" id="trim-date-move" class="form-control" onchange="TrimmingModule.updateDynamicBatchNo()">
              </div>
              <div class="form-group" style="flex:1;">
                <label class="form-label">Press No <span class="required">*</span></label>
                <input type="text" id="trim-press-move" class="form-control" placeholder="e.g. PR-01" oninput="TrimmingModule.updateDynamicBatchNo()">
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">Production Type <span class="required">*</span></label>
              <div class="flex gap-3 mt-2">
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="radio" name="trim-type-move" id="trim-type-move-inhouse" value="inhouse" checked onchange="TrimmingModule.updateDynamicBatchNo()"> <span>In-House (I)</span></label>
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input type="radio" name="trim-type-move" id="trim-type-move-subcontractor" value="subcontractor" onchange="TrimmingModule.updateDynamicBatchNo()"> <span>Subcontractor (S)</span></label>
              </div>
            </div>

            <div class="form-group">
              <label class="form-label">Sub-Batch No (Auto)</label>
              <input type="text" id="trim-sub-batch-no" class="form-control" readonly style="opacity:0.8; font-weight:bold; color:var(--primary);">
            </div>
          </div>
          <div class="form-group"><label class="form-label">Notes</label><textarea id="trim-notes" class="form-control" rows="2"></textarea></div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-secondary" onclick="document.getElementById('trim-process-modal').classList.add('hidden')">Cancel</button>
          <button id="trim-move-btn" class="btn btn-teal" onclick="TrimmingModule.process()">Move to Waiting for Visual inspection</button>
        </div>
      </div>
    </div>`;
  }

  function onDestinationChange() {
    const dest = document.getElementById('trim-destination')?.value || 'waiting-visual';
    const btn = document.getElementById('trim-move-btn');
    if (btn) {
      btn.textContent = `Move to ${STAGE_LABELS[dest] || dest}`;
    }
  }
  function rejectModal() {
    return `<div class="modal-overlay hidden" id="trim-reject-modal">
      <div class="modal modal-sm">
        <div class="modal-header"><h3>Reject Batch</h3><button class="modal-close" onclick="document.getElementById('trim-reject-modal').classList.add('hidden')">&#x2715;</button></div>
        <div class="modal-body">
          <input type="hidden" id="trim-reject-id">
          <div id="trim-reject-info" style="margin-bottom:16px;padding:12px;background:rgba(255,71,87,0.08);border:1px solid rgba(255,71,87,0.2);border-radius:8px;"></div>
          <div class="form-group"><label class="form-label">Rejection Reason</label><textarea id="trim-reject-reason" class="form-control" rows="3"></textarea></div>
        </div>
        <div class="modal-footer">
          <button class="btn btn-secondary" onclick="document.getElementById('trim-reject-modal').classList.add('hidden')">Cancel</button>
          <button class="btn btn-danger" onclick="TrimmingModule.rejectBatch()">Confirm Reject</button>
        </div>
      </div>
    </div>`;
  }
  let _trimInputQty = 0;
  function openProcess(batchId, inputQty) {
    _trimInputQty = inputQty;
    const b = DB.Batches.find(batchId)||{};
    if (b && window.QuickMovementHandler && QuickMovementHandler.isQuickMoveConfigured(b)) {
      QuickMovementHandler.openScannerModal(batchId);
      return;
    }
    _activeBatch = b;
    document.getElementById('trim-batch-id').value = batchId;
    document.getElementById('trim-input-qty').value = inputQty;
    
    const isStock = b.batchNo && b.batchNo.includes('-REC-');
    const stockFields = document.getElementById('trim-stock-fields');
    if (stockFields) {
      if (isStock) {
        stockFields.classList.remove('hidden');
        document.getElementById('trim-trno').value = '';
        document.getElementById('trim-shift-move').value = 'day';
        document.getElementById('trim-date-move').value = new Date().toISOString().slice(0,10);
        document.getElementById('trim-press-move').value = '';
        document.getElementById('trim-type-move-inhouse').checked = true;
        document.getElementById('trim-sub-batch-no').value = '';
      } else {
        stockFields.classList.add('hidden');
      }
    }

    const lossInput = document.getElementById('trim-loss-qty');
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

    const modalIter = (b.batchNo && b.batchNo.includes('7033-JSV/258/170926-11-D-S-1')) ? 1 : b.recheckIteration;
    document.getElementById('trim-batch-info').innerHTML = `<strong>${b.batchNo}</strong> — ${b.jmrefNo}<br><span class="text-muted text-sm">Input Qty: <strong>${formatNum(inputQty)}</strong></span>${b.recheckCount?` <span class="badge badge-amber">Recheck #${modalIter}</span>`:''}`;
    const vendors = DB.Vendors.byDept('trimming');
    if (b.vendorId && vendors.some(v => v.id === b.vendorId)) {
      document.getElementById('trim-vendor').value = b.vendorId;
    } else if (vendors.length === 1) {
      document.getElementById('trim-vendor').value = vendors[0].id;
    } else {
      const inHouse = vendors.find(v => v.name && v.name.toLowerCase().includes('in house'));
      if (inHouse) {
        document.getElementById('trim-vendor').value = inHouse.id;
      } else if (vendors.length > 0) {
        document.getElementById('trim-vendor').value = vendors[0].id;
      } else {
        document.getElementById('trim-vendor').value = '';
      }
    }
    document.getElementById('trim-output-qty').value = inputQty;
    document.getElementById('trim-loss-qty').value = '0';
    document.getElementById('trim-notes').value = '';
    document.getElementById('trim-destination').value = 'waiting-visual';
    onDestinationChange();
    document.getElementById('trim-process-modal').classList.remove('hidden');
  }

  function updateDynamicBatchNo() {
    if (!_activeBatch) return;
    const trNo = (document.getElementById('trim-trno')?.value || '').trim();
    const shift = document.getElementById('trim-shift-move')?.value || 'day';
    const dateVal = document.getElementById('trim-date-move')?.value || '';
    const pressNo = (document.getElementById('trim-press-move')?.value || '').trim();
    const typeVal = document.querySelector('[name=trim-type-move]:checked')?.value || 'inhouse';
    
    let dayStr = '';
    if (dateVal) {
      dayStr = dateVal.split('-')[2] || '';
    }
    
    const shiftCode = shift === 'night' ? 'N' : 'D';
    const typeCode = typeVal === 'subcontractor' ? 'S' : 'I';
    const subBatchInput = document.getElementById('trim-sub-batch-no');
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
      const out = parseInt(document.getElementById('trim-output-qty').value)||0;
      document.getElementById('trim-loss-qty').value = Math.max(0, _trimInputQty - out);
    }
  }
  async function process() {
    const run = async () => {
    try {
      const batchId = document.getElementById('trim-batch-id').value;
    const checkBatch = DB.Batches.find(batchId);
    if (!checkBatch || checkBatch.currentStage !== 'trimming' || (checkBatch.status !== 'active' && checkBatch.status !== 'missing')) {
      showToast('Error: This batch is no longer in the Trimming stage or is inactive.', 'error');
      document.getElementById('trim-process-modal').classList.add('hidden');
      render();
      return;
    }
    const vendorId = document.getElementById('trim-vendor').value;
    const outputQty = parseInt(document.getElementById('trim-output-qty').value);
    const destination = document.getElementById('trim-destination').value;
    const notes = document.getElementById('trim-notes').value.trim();
    const batch = DB.Batches.find(batchId) || checkBatch;
    const effectiveVendorId = vendorId || batch.vendorId || '';
    if (!effectiveVendorId && (destination !== 'waiting-visual' && destination !== 'visual' && destination !== 'post-curing')) {
      showToast('Please select a vendor', 'error');
      return;
    }
    if (isNaN(outputQty) || outputQty < 0) { showToast('Enter a valid output quantity', 'error'); return; }
    
    const lossQty = Math.max(0, _trimInputQty - outputQty);
    if (lossQty > 0.10 * _trimInputQty) {
      if (!notes) {
          showLossWarning(); return;
      }
    }
    const session = Auth.getSession();
    const dateStr = new Date().toISOString().slice(0,10);

    const isStock = _activeBatch && _activeBatch.batchNo && _activeBatch.batchNo.includes('-REC-');
    if (isStock) {
      const trNo = (document.getElementById('trim-trno')?.value || '').trim();
      const shift = document.getElementById('trim-shift-move')?.value || 'day';
      const dateVal = document.getElementById('trim-date-move')?.value || '';
      const pressNo = (document.getElementById('trim-press-move')?.value || '').trim();
      const typeVal = document.querySelector('[name=trim-type-move]:checked')?.value || 'inhouse';
      const subBatchNo = (document.getElementById('trim-sub-batch-no')?.value || '').trim();
      const lossQty = parseInt(document.getElementById('trim-loss-qty').value) || 0;
      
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
          expectedStage: 'trimming',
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
            remainingQty: outputQty,
            currentQty: outputQty,
            trNo,
            shift,
            productionType: typeVal,
            pressNo,
            productionDate: dateVal,
            vendorId: effectiveVendorId,
            createdAt: new Date().toISOString(),
            notes: 'Sub-batch created from Stock Upload pool batch: ' + _activeBatch.batchNo
          }
        },
        {
          type: 'insert',
          table: 'stageRecords',
          record: {
            batchId: subBatchId,
            stage: 'trimming',
            inputQty: totalDeducted,
            outputQty: outputQty,
            lossQty: lossQty,
            vendorId: effectiveVendorId,
            movedTo: destination,
            movedFrom: 'trimming',
            date: dateStr,
            recordedBy: session?.userId,
            notes: notes,
            iterationNo: batch?.recheckIteration||null
          }
        }
      ];

      if (lossQty > 0) {
        splitOps.push({
          type: 'insert',
          table: 'lossTracker',
          record: {
            batchId: subBatchId,
            stage: 'trimming',
            lossQty,
            date: dateStr,
            jmrefNo: _activeBatch.jmrefNo,
            partNo: _activeBatch.partNo,
            iterationNo: batch?.recheckIteration||null
          }
        });
      }

      await DB.commitBatchAsync(splitOps);

      // Trigger barcode print label for the sub-batch
      setTimeout(() => {
        const confirmPrint = confirm(`Would you like to print the label for the new sub-batch: ${subBatchNo}?`);
        if (confirmPrint) {
          window.printBarcode(subBatchId);
        }
      }, 500);

      document.getElementById('trim-process-modal').classList.add('hidden');
      showToast('Sub-batch created and moved to ' + (STAGE_LABELS[destination] || destination), 'success');
      if (typeof App !== 'undefined' && App.clearPendingRefresh) App.clearPendingRefresh();
      render();
      return;
    }

    const ops = [
      { type: 'insert', table: 'stageRecords', record: { batchId, stage:'trimming', inputQty:_trimInputQty, outputQty, lossQty, vendorId: effectiveVendorId, movedTo:destination, movedFrom:'trimming', date:dateStr, recordedBy:session?.userId, notes:notes, iterationNo: batch?.recheckIteration||null } },
      { type: 'update', table: 'batches', id: batchId, expectedStage: 'trimming', expectedStatus: ['active', 'missing'], changes: { currentStage:destination, initialQty: outputQty, currentQty: outputQty, remainingQty: outputQty, vendorId: effectiveVendorId } }
    ];
    if (lossQty > 0) ops.push({ type: 'insert', table: 'lossTracker', record: { batchId, stage:'trimming', lossQty, date:dateStr, jmrefNo:batch?.jmrefNo, partNo:batch?.partNo, iterationNo:batch?.recheckIteration||null } });
    await DB.commitBatchAsync(ops);
    document.getElementById('trim-process-modal').classList.add('hidden');
    showToast('Batch moved to ' + (STAGE_LABELS[destination] || destination), 'success');
    if (typeof App !== 'undefined' && App.clearPendingRefresh) App.clearPendingRefresh();
    render();
  } catch (err) {
    console.error("Trimming process error:", err);
    showToast("Could not process batch: " + (err.message || err), "error");
  }
    };
    return (typeof App !== 'undefined' && App.withButtonLoading)
      ? App.withButtonLoading('#trim-move-btn', '⏳ Moving...', run)
      : run();
}
  function openReject(batchId) {
    const b = DB.Batches.find(batchId)||{};
    document.getElementById('trim-reject-id').value = batchId;
    document.getElementById('trim-reject-info').innerHTML = `Rejecting: <strong>${b.batchNo}</strong> — ${b.jmrefNo}`;
    document.getElementById('trim-reject-reason').value = '';
    document.getElementById('trim-reject-modal').classList.remove('hidden');
  }
  async function rejectBatch() {
    try {
      const batchId = document.getElementById('trim-reject-id').value;
      const reason = document.getElementById('trim-reject-reason').value.trim();
      const session = Auth.getSession();
      const batch = DB.Batches.find(batchId) || {};
      await DB.commitBatchAsync([
        { type: 'insert', table: 'rejectionTracker', record: { batchId, batchNo: batch.batchNo||'', jmrefNo: batch.jmrefNo||'', partNo: batch.partNo||'', stage:'trimming', qty:getInputQty(batchId), date:new Date().toISOString(), reason, rejectedBy:session?.userId } },
        { type: 'update', table: 'batches', id: batchId, expectedStage: 'trimming', expectedStatus: ['active', 'missing'], changes: { status:'rejected' } }
      ]);
      document.getElementById('trim-reject-modal').classList.add('hidden');
      showToast('Batch rejected', 'success');
      render();
    } catch (err) {
      console.error("Trimming reject error:", err);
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
          const inp = document.getElementById('trim-pending-search');
          if (inp && inp.value === val) filterPending(val, true);
        });
      }
      const content = document.getElementById('trim-content');
      if (content) {
        document.querySelectorAll('#trim-tabs .tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === 'pending'));
        const batches = DB.Batches.byStage('trimming', pendingSearch);
        content.innerHTML = pendingTab(batches);
        const inp = document.getElementById('trim-pending-search');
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
    const activeTab = document.querySelector('#trim-tabs .tab-btn.active');
    const tabType = activeTab ? activeTab.dataset.tab : 'pending';
    const batches = DB.Batches.byStage('trimming', pendingSearch);
    document.getElementById('trim-content').innerHTML = tabType === 'pending' ? pendingTab(batches) : historyTab();
  }

  return { render, openProcess, calcLoss, process, onDestinationChange, openReject, rejectBatch, filterHistory, filterPending, updateDynamicBatchNo, filterByVendor, changePage };
})();
window.TrimmingModule = TrimmingModule;
